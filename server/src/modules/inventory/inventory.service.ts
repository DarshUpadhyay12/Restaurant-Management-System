import { InventoryLogReason, Prisma } from '@prisma/client';
import { AppError } from '../../middleware/error.middleware.js';

interface OrderItemForRecipe {
  menuItemId: string;
  quantity: number;
  modifiers: Array<{ modifierOptionId: string }>;
}

async function computeOrderIngredientRequirements(
  tx: Prisma.TransactionClient,
  items: OrderItemForRecipe[],
): Promise<Map<string, Prisma.Decimal>> {
  const requiredMap = new Map<string, Prisma.Decimal>();

  const menuItemIds = [...new Set(items.map((i) => i.menuItemId))];
  const modifierOptionIds = [
    ...new Set(items.flatMap((i) => i.modifiers.map((m) => m.modifierOptionId))),
  ];

  const [itemRecipes, modRecipes] = await Promise.all([
    menuItemIds.length > 0
      ? tx.recipe.findMany({ where: { menuItemId: { in: menuItemIds } } })
      : Promise.resolve([]),
    modifierOptionIds.length > 0
      ? tx.recipe.findMany({ where: { modifierOptionId: { in: modifierOptionIds } } })
      : Promise.resolve([]),
  ]);

  const addQty = (inventoryItemId: string, qty: Prisma.Decimal) => {
    if (qty.lte(0)) return;
    const prev = requiredMap.get(inventoryItemId) ?? new Prisma.Decimal(0);
    requiredMap.set(inventoryItemId, prev.add(qty));
  };

  for (const item of items) {
    for (const r of itemRecipes) {
      if (r.menuItemId === item.menuItemId) {
        addQty(r.inventoryItemId, r.quantityRequired.mul(item.quantity));
      }
    }
    for (const mod of item.modifiers) {
      for (const r of modRecipes) {
        if (r.modifierOptionId === mod.modifierOptionId) {
          addQty(r.inventoryItemId, r.quantityRequired.mul(item.quantity));
        }
      }
    }
  }

  return requiredMap;
}

export async function deductInventoryForOrder(
  tx: Prisma.TransactionClient,
  params: {
    orderId: string;
    actorUserId: string;
    items: OrderItemForRecipe[];
  },
): Promise<boolean> {
  // Idempotency guard: only deduct once per order
  const lockClaim = await tx.order.updateMany({
    where: { id: params.orderId, inventoryDeductedAt: null },
    data: { inventoryDeductedAt: new Date() },
  });

  if (lockClaim.count !== 1) {
    return false;
  }

  const requiredMap = await computeOrderIngredientRequirements(tx, params.items);
  const sortedIds = [...requiredMap.keys()].sort();

  for (const inventoryItemId of sortedIds) {
    const qty = requiredMap.get(inventoryItemId)!;

    const updated = await tx.inventoryItem.updateMany({
      where: {
        id: inventoryItemId,
        currentStock: { gte: qty },
      },
      data: {
        currentStock: { decrement: qty },
      },
    });

    if (updated.count !== 1) {
      const stockItem = await tx.inventoryItem.findUnique({
        where: { id: inventoryItemId },
        select: { name: true, currentStock: true, unit: true },
      });
      throw new AppError(
        409,
        'INSUFFICIENT_INVENTORY',
        stockItem
          ? `Insufficient stock for ${stockItem.name} (available: ${stockItem.currentStock.toString()} ${stockItem.unit}, required: ${qty.toString()} ${stockItem.unit})`
          : 'Insufficient inventory for order',
      );
    }

    const after = await tx.inventoryItem.findUniqueOrThrow({
      where: { id: inventoryItemId },
      select: { currentStock: true },
    });

    await tx.inventoryLog.create({
      data: {
        inventoryItemId,
        changeAmount: qty.neg(),
        balanceAfter: after.currentStock,
        reason: InventoryLogReason.ORDER_DEDUCTION,
        referenceId: params.orderId,
        actorUserId: params.actorUserId,
        notes: 'Order confirmed inventory deduction',
      },
    });
  }

  return true;
}

export async function restoreInventoryForOrder(
  tx: Prisma.TransactionClient,
  params: {
    orderId: string;
    actorUserId: string;
    items: OrderItemForRecipe[];
  },
): Promise<boolean> {
  // Only restore if previously deducted and not yet restored
  const lockClaim = await tx.order.updateMany({
    where: {
      id: params.orderId,
      inventoryDeductedAt: { not: null },
      inventoryRestoredAt: null,
    },
    data: { inventoryRestoredAt: new Date() },
  });

  if (lockClaim.count !== 1) {
    return false;
  }

  // Restore exact quantities recorded in ORDER_DEDUCTION logs so recipe edits never skew rollback
  const deductionLogs = await tx.inventoryLog.findMany({
    where: {
      referenceId: params.orderId,
      reason: InventoryLogReason.ORDER_DEDUCTION,
    },
    select: {
      inventoryItemId: true,
      changeAmount: true,
    },
  });

  const restoreMap = new Map<string, Prisma.Decimal>();
  for (const log of deductionLogs) {
    const qtyToRestore = log.changeAmount.abs();
    if (qtyToRestore.lte(0)) continue;
    const prev = restoreMap.get(log.inventoryItemId) ?? new Prisma.Decimal(0);
    restoreMap.set(log.inventoryItemId, prev.add(qtyToRestore));
  }

  const sortedIds = [...restoreMap.keys()].sort();

  for (const inventoryItemId of sortedIds) {
    const qty = restoreMap.get(inventoryItemId)!;

    const after = await tx.inventoryItem.update({
      where: { id: inventoryItemId },
      data: {
        currentStock: { increment: qty },
      },
      select: { currentStock: true },
    });

    await tx.inventoryLog.create({
      data: {
        inventoryItemId,
        changeAmount: qty,
        balanceAfter: after.currentStock,
        reason: InventoryLogReason.ORDER_RESTORE,
        referenceId: params.orderId,
        actorUserId: params.actorUserId,
        notes: 'Cancelled order inventory restoration',
      },
    });
  }

  return true;
}
