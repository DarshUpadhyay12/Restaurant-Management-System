import crypto from 'node:crypto';
import {
  BillStatus,
  Currency,
  OrderItemStatus,
  OrderStatus,
  OrderType,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { OrderStatus as SharedOrderStatus } from '@qrms/shared';
import { prisma } from '../../config/prisma.js';
import {
  emitBillUpdated,
  emitOrderCreated,
  emitOrderStatusUpdated,
} from '../../config/socket.js';
import { AppError } from '../../middleware/error.middleware.js';
import { recordAuditLog } from '../../utils/audit.js';
import {
  deductInventoryForOrder,
  restoreInventoryForOrder,
} from '../inventory/inventory.service.js';

function generateInvoiceNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `INV-${datePart}-${rand}`;
}

function generateOrderNumber(): string {
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  const timePart = String(Date.now()).slice(-4);
  return `ORD-${timePart}${rand}`;
}

export const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PENDING_CONFIRMATION]: [OrderStatus.CONFIRMED, OrderStatus.CANCELLED],
  [OrderStatus.CONFIRMED]: [OrderStatus.PREPARING, OrderStatus.READY, OrderStatus.CANCELLED],
  [OrderStatus.PREPARING]: [OrderStatus.READY, OrderStatus.CANCELLED],
  [OrderStatus.READY]: [OrderStatus.SERVED, OrderStatus.CANCELLED],
  [OrderStatus.SERVED]: [],
  [OrderStatus.CANCELLED]: [],
};

export interface PlaceOrderItemInput {
  menuItemId: string;
  quantity: number;
  notes?: string;
  modifierOptionIds: string[];
}

export interface PreparedOrderLine {
  menuItemId: string;
  stationId: string | null;
  itemName: string;
  unitPrice: Prisma.Decimal;
  quantity: number;
  lineTotal: Prisma.Decimal;
  notes: string | null;
  modifiers: Array<{
    modifierOptionId: string;
    nameSnapshot: string;
    priceDelta: Prisma.Decimal;
  }>;
}

export interface PricedCartSummary {
  restaurant: {
    id: string;
    taxRate: Prisma.Decimal;
    serviceChargeRate: Prisma.Decimal;
  };
  orderSubtotal: Prisma.Decimal;
  orderTax: Prisma.Decimal;
  orderServiceCharge: Prisma.Decimal;
  orderTotal: Prisma.Decimal;
  preparedItems: PreparedOrderLine[];
}

/**
 * Validates selected menu items & modifiers against PostgreSQL and calculates
 * authoritative INR amounts using Decimal arithmetic.
 */
export async function validateAndPriceOrderItemsTx(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  items: PlaceOrderItemInput[],
): Promise<PricedCartSummary> {
  const restaurant = await tx.restaurant.findUniqueOrThrow({
    where: { id: restaurantId },
  });

  const menuItemIds = [...new Set(items.map((i) => i.menuItemId))];
  const dbMenuItems = await tx.menuItem.findMany({
    where: {
      id: { in: menuItemIds },
      restaurantId,
      deletedAt: null,
      isAvailable: true,
    },
    include: {
      modifierGroups: {
        include: { options: { where: { isAvailable: true } } },
      },
    },
  });

  const menuItemMap = new Map(dbMenuItems.map((m) => [m.id, m]));
  let orderSubtotal = new Prisma.Decimal(0);
  const preparedItems: PreparedOrderLine[] = [];

  for (const itemInput of items) {
    const dbItem = menuItemMap.get(itemInput.menuItemId);
    if (!dbItem) {
      throw new AppError(
        400,
        'ITEM_UNAVAILABLE',
        'One or more selected menu items are unavailable',
      );
    }

    const optionMap = new Map(
      dbItem.modifierGroups.flatMap((g) => g.options.map((o) => [o.id, o])),
    );

    for (const group of dbItem.modifierGroups) {
      const groupOptionIds = new Set(group.options.map((o) => o.id));
      const selectedForGroup = itemInput.modifierOptionIds.filter((id) =>
        groupOptionIds.has(id),
      );
      const minReq = group.isRequired ? Math.max(1, group.minSelect) : group.minSelect;
      if (selectedForGroup.length < minReq) {
        throw new AppError(
          400,
          'MODIFIER_REQUIRED',
          `Please select at least ${minReq} option(s) for ${group.name}`,
        );
      }
      if (selectedForGroup.length > group.maxSelect) {
        throw new AppError(
          400,
          'MODIFIER_LIMIT_EXCEEDED',
          `You can select at most ${group.maxSelect} option(s) for ${group.name}`,
        );
      }
    }

    let modifierSum = new Prisma.Decimal(0);
    const itemModifiers: Array<{
      modifierOptionId: string;
      nameSnapshot: string;
      priceDelta: Prisma.Decimal;
    }> = [];

    for (const optId of itemInput.modifierOptionIds) {
      const dbOpt = optionMap.get(optId);
      if (!dbOpt) {
        throw new AppError(400, 'INVALID_MODIFIER', 'Selected modifier option is invalid');
      }
      modifierSum = modifierSum.add(dbOpt.priceDelta);
      itemModifiers.push({
        modifierOptionId: dbOpt.id,
        nameSnapshot: dbOpt.name,
        priceDelta: dbOpt.priceDelta,
      });
    }

    const unitTotal = dbItem.price.add(modifierSum);
    const lineTotal = unitTotal.mul(itemInput.quantity);
    orderSubtotal = orderSubtotal.add(lineTotal);

    preparedItems.push({
      menuItemId: dbItem.id,
      stationId: dbItem.stationId,
      itemName: dbItem.name,
      unitPrice: dbItem.price,
      quantity: itemInput.quantity,
      lineTotal,
      notes: itemInput.notes ?? null,
      modifiers: itemModifiers,
    });
  }

  const orderTax = orderSubtotal.mul(restaurant.taxRate).div(100);
  const orderServiceCharge = orderSubtotal.mul(restaurant.serviceChargeRate).div(100);
  const orderTotal = orderSubtotal.add(orderTax).add(orderServiceCharge);

  return {
    restaurant: {
      id: restaurant.id,
      taxRate: restaurant.taxRate,
      serviceChargeRate: restaurant.serviceChargeRate,
    },
    orderSubtotal,
    orderTax,
    orderServiceCharge,
    orderTotal,
    preparedItems,
  };
}

export async function createOrderWithBillTx(
  tx: Prisma.TransactionClient,
  input: {
    restaurantId: string;
    tableId: string;
    tableSessionId: string;
    guestSessionId: string;
    billId?: string;
    idempotencyKey?: string;
    specialInstructions?: string;
    items: PlaceOrderItemInput[];
    statusReason?: string;
  },
) {
  const priced = await validateAndPriceOrderItemsTx(tx, input.restaurantId, input.items);

  let bill = input.billId
    ? await tx.bill.findUnique({ where: { id: input.billId } })
    : await tx.bill.findFirst({
        where: {
          tableSessionId: input.tableSessionId,
          status: { in: [BillStatus.OPEN, BillStatus.PARTIALLY_PAID] },
        },
      });

  if (!bill) {
    bill = await tx.bill.create({
      data: {
        invoiceNumber: generateInvoiceNumber(),
        restaurantId: input.restaurantId,
        tableId: input.tableId,
        tableSessionId: input.tableSessionId,
        currency: Currency.INR,
      },
    });
  }

  const order = await tx.order.create({
    data: {
      orderNumber: generateOrderNumber(),
      restaurantId: input.restaurantId,
      tableId: input.tableId,
      tableSessionId: input.tableSessionId,
      guestSessionId: input.guestSessionId,
      billId: bill.id,
      idempotencyKey: input.idempotencyKey ?? null,
      orderType: OrderType.DINE_IN,
      status: OrderStatus.PENDING_CONFIRMATION,
      subtotal: priced.orderSubtotal,
      specialInstructions: input.specialInstructions ?? null,
      items: {
        create: priced.preparedItems.map((item) => ({
          menuItemId: item.menuItemId,
          stationId: item.stationId,
          itemName: item.itemName,
          unitPrice: item.unitPrice,
          quantity: item.quantity,
          lineTotal: item.lineTotal,
          notes: item.notes,
          status: OrderItemStatus.QUEUED,
          ...(item.modifiers.length > 0
            ? {
                modifiers: {
                  create: item.modifiers,
                },
              }
            : {}),
        })),
      },
      statusHistory: {
        create: {
          fromStatus: null,
          toStatus: OrderStatus.PENDING_CONFIRMATION,
          reason: input.statusReason ?? 'Customer placed order via Table QR',
        },
      },
    },
    include: {
      items: { include: { modifiers: true } },
      table: { select: { label: true, zone: true } },
    },
  });

  const nextSubtotal = bill.subtotal.add(priced.orderSubtotal);
  const nextTax = nextSubtotal.mul(priced.restaurant.taxRate).div(100);
  const nextService = nextSubtotal.mul(priced.restaurant.serviceChargeRate).div(100);
  const nextTotal = nextSubtotal.add(nextTax).add(nextService).sub(bill.discountAmount);

  const updatedBill = await tx.bill.update({
    where: { id: bill.id },
    data: {
      subtotal: nextSubtotal,
      taxAmount: nextTax,
      serviceCharge: nextService,
      totalAmount: nextTotal,
    },
  });

  const stationIds = [
    ...new Set(
      order.items
        .map((i) => i.stationId)
        .filter((sid): sid is string => typeof sid === 'string' && sid.length > 0),
    ),
  ];

  return { order, updatedBill, priced, stationIds };
}

export async function placeCustomerOrder(input: {
  restaurantId: string;
  tableId: string;
  tableSessionId: string;
  guestSessionId: string;
  idempotencyKey?: string;
  specialInstructions?: string;
  items: PlaceOrderItemInput[];
}) {
  if (input.idempotencyKey) {
    const existing = await prisma.order.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: {
        items: { include: { modifiers: true } },
        table: { select: { label: true, zone: true } },
        bill: true,
        payments: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    if (existing && existing.tableSessionId === input.tableSessionId) {
      const payment = existing.payments[0];
      return {
        order: {
          ...existing,
          subtotal: Number(existing.subtotal.toFixed(2)),
          items: existing.items.map((i) => ({
            ...i,
            unitPrice: Number(i.unitPrice.toFixed(2)),
            lineTotal: Number(i.lineTotal.toFixed(2)),
          })),
        },
        bill: existing.bill
          ? {
              id: existing.bill.id,
              invoiceNumber: existing.bill.invoiceNumber,
              subtotal: Number(existing.bill.subtotal.toFixed(2)),
              taxAmount: Number(existing.bill.taxAmount.toFixed(2)),
              serviceCharge: Number(existing.bill.serviceCharge.toFixed(2)),
              totalAmount: Number(existing.bill.totalAmount.toFixed(2)),
              status: existing.bill.status,
            }
          : null,
        payment: payment
          ? {
              id: payment.id,
              method: payment.method,
              status: payment.status,
              currency: payment.currency,
              amount: Number(payment.amount.toFixed(2)),
            }
          : null,
      };
    }
  }

  let txResult;
  try {
    txResult = await prisma.$transaction(async (tx) => {
    const { order, updatedBill, priced, stationIds } = await createOrderWithBillTx(tx, {
      restaurantId: input.restaurantId,
      tableId: input.tableId,
      tableSessionId: input.tableSessionId,
      guestSessionId: input.guestSessionId,
      idempotencyKey: input.idempotencyKey,
      specialInstructions: input.specialInstructions,
      items: input.items,
      statusReason: 'Customer placed cash order via Table QR',
    });

    const cashPayment = await tx.payment.create({
      data: {
        restaurantId: input.restaurantId,
        billId: updatedBill.id,
        orderId: order.id,
        amount: priced.orderTotal,
        currency: Currency.INR,
        method: PaymentMethod.CASH,
        status: PaymentStatus.PENDING,
        provider: 'CASH',
        notes: 'Awaiting cash payment at restaurant',
      },
    });

    return {
      stationIds,
      order: {
        ...order,
        subtotal: Number(order.subtotal.toFixed(2)),
        items: order.items.map((i) => ({
          ...i,
          unitPrice: Number(i.unitPrice.toFixed(2)),
          lineTotal: Number(i.lineTotal.toFixed(2)),
        })),
      },
      bill: {
        id: updatedBill.id,
        invoiceNumber: updatedBill.invoiceNumber,
        subtotal: Number(updatedBill.subtotal.toFixed(2)),
        taxAmount: Number(updatedBill.taxAmount.toFixed(2)),
        serviceCharge: Number(updatedBill.serviceCharge.toFixed(2)),
        totalAmount: Number(updatedBill.totalAmount.toFixed(2)),
        status: updatedBill.status,
      },
      payment: {
        id: cashPayment.id,
        method: cashPayment.method,
        status: cashPayment.status,
        currency: cashPayment.currency,
        amount: Number(cashPayment.amount.toFixed(2)),
      },
    };
  });
  } catch (err) {
    if (
      input.idempotencyKey &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      const winner = await prisma.order.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: {
          items: { include: { modifiers: true } },
          table: { select: { label: true, zone: true } },
          bill: true,
          payments: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
      });
      if (winner && winner.tableSessionId === input.tableSessionId) {
        const payment = winner.payments[0];
        return {
          order: {
            ...winner,
            subtotal: Number(winner.subtotal.toFixed(2)),
            items: winner.items.map((i) => ({
              ...i,
              unitPrice: Number(i.unitPrice.toFixed(2)),
              lineTotal: Number(i.lineTotal.toFixed(2)),
            })),
          },
          bill: winner.bill
            ? {
                id: winner.bill.id,
                invoiceNumber: winner.bill.invoiceNumber,
                subtotal: Number(winner.bill.subtotal.toFixed(2)),
                taxAmount: Number(winner.bill.taxAmount.toFixed(2)),
                serviceCharge: Number(winner.bill.serviceCharge.toFixed(2)),
                totalAmount: Number(winner.bill.totalAmount.toFixed(2)),
                status: winner.bill.status,
              }
            : null,
          payment: payment
            ? {
                id: payment.id,
                method: payment.method,
                status: payment.status,
                currency: payment.currency,
                amount: Number(payment.amount.toFixed(2)),
              }
            : null,
        };
      }
    }
    throw err;
  }

  emitOrderCreated({
    orderId: txResult.order.id,
    orderNumber: txResult.order.orderNumber,
    restaurantId: input.restaurantId,
    tableId: input.tableId,
    tableLabel: txResult.order.table.label,
    tableSessionId: input.tableSessionId,
    status: txResult.order.status as unknown as SharedOrderStatus,
    stationIds: txResult.stationIds,
    updatedAt: txResult.order.updatedAt.toISOString(),
  });

  emitBillUpdated({
    restaurantId: input.restaurantId,
    tableSessionId: input.tableSessionId,
    billId: txResult.bill.id,
    totalAmount: txResult.bill.totalAmount,
  });

  return {
    order: txResult.order,
    bill: txResult.bill,
    payment: txResult.payment,
  };
}

export async function getGuestSessionOrders(tableSessionId: string) {
  const orders = await prisma.order.findMany({
    where: { tableSessionId },
    orderBy: { createdAt: 'desc' },
    include: {
      table: { select: { label: true, zone: true } },
      items: {
        include: {
          modifiers: true,
          menuItem: { select: { prepTimeMin: true } },
        },
      },
      statusHistory: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          fromStatus: true,
          toStatus: true,
          reason: true,
          createdAt: true,
        },
      },
      payments: {
        select: {
          id: true,
          status: true,
          method: true,
          provider: true,
          stripePaymentIntentId: true,
          cardBrand: true,
          cardLast4: true,
          failureCode: true,
          failureMessage: true,
          currency: true,
          amount: true,
          receiptNumber: true,
          paidAt: true,
        },
      },
    },
  });

  const bill = await prisma.bill.findFirst({
    where: { tableSessionId },
    orderBy: { createdAt: 'desc' },
  });

  return {
    orders: orders.map((o) => {
      const prepTimes = o.items
        .map((i) => i.menuItem?.prepTimeMin)
        .filter((n): n is number => typeof n === 'number' && n > 0);
      const estimatedPrepMinutes =
        o.status === OrderStatus.SERVED || o.status === OrderStatus.CANCELLED || prepTimes.length === 0
          ? null
          : Math.max(...prepTimes);

      return {
        ...o,
        subtotal: Number(o.subtotal.toFixed(2)),
        estimatedPrepMinutes,
        items: o.items.map((i) => ({
          ...i,
          unitPrice: Number(i.unitPrice.toFixed(2)),
          lineTotal: Number(i.lineTotal.toFixed(2)),
        })),
        payments: o.payments.map((p) => ({
          ...p,
          amount: Number(p.amount.toFixed(2)),
        })),
      };
    }),
    bill: bill
      ? {
          id: bill.id,
          invoiceNumber: bill.invoiceNumber,
          subtotal: Number(bill.subtotal.toFixed(2)),
          taxAmount: Number(bill.taxAmount.toFixed(2)),
          serviceCharge: Number(bill.serviceCharge.toFixed(2)),
          discountAmount: Number(bill.discountAmount.toFixed(2)),
          totalAmount: Number(bill.totalAmount.toFixed(2)),
          paidAmount: Number(bill.paidAmount.toFixed(2)),
          status: bill.status,
        }
      : null,
  };
}

export async function listAdminOrders(
  restaurantId: string,
  filters: {
    status?: OrderStatus;
    tableId?: string;
    search?: string;
    date?: string;
    delayedOnly?: boolean;
  } = {},
) {
  let createdAtFilter: Prisma.DateTimeFilter | undefined;
  if (filters.date) {
    const start = new Date(`${filters.date}T00:00:00.000Z`);
    const end = new Date(`${filters.date}T23:59:59.999Z`);
    createdAtFilter = { gte: start, lte: end };
  }

  const orders = await prisma.order.findMany({
    where: {
      restaurantId,
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.tableId ? { tableId: filters.tableId } : {}),
      ...(filters.search
        ? { orderNumber: { contains: filters.search, mode: 'insensitive' } }
        : {}),
      ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: 150,
    include: {
      table: { select: { id: true, label: true, zone: true } },
      handledByUser: { select: { id: true, name: true, role: true } },
      items: {
        include: {
          modifiers: true,
          station: { select: { id: true, name: true } },
          menuItem: { select: { prepTimeMin: true } },
        },
      },
      statusHistory: {
        orderBy: { createdAt: 'asc' },
        include: {
          changedByUser: { select: { id: true, name: true, role: true } },
        },
      },
      payments: {
        select: {
          id: true,
          status: true,
          method: true,
          provider: true,
          stripePaymentIntentId: true,
          cardBrand: true,
          cardLast4: true,
          failureCode: true,
          failureMessage: true,
          amount: true,
          receiptNumber: true,
          paidAt: true,
        },
      },
    },
  });

  const nowMs = Date.now();
  const mapped = orders.map((o) => {
    const prepTimes = o.items
      .map((i) => i.menuItem?.prepTimeMin)
      .filter((n): n is number => typeof n === 'number' && n > 0);
    const maxPrepMin = prepTimes.length > 0 ? Math.max(...prepTimes) : 15;
    const referenceStart = (o.confirmedAt ?? o.createdAt).getTime();
    const elapsedMinutes = Math.max(0, Math.floor((nowMs - referenceStart) / 60000));
    const isActive =
      o.status === OrderStatus.PENDING_CONFIRMATION ||
      o.status === OrderStatus.CONFIRMED ||
      o.status === OrderStatus.PREPARING;
    const isDelayed = isActive && elapsedMinutes > maxPrepMin;

    return {
      ...o,
      subtotal: Number(o.subtotal.toFixed(2)),
      maxPrepMinutes: maxPrepMin,
      elapsedMinutes,
      isDelayed,
      items: o.items.map((i) => ({
        ...i,
        unitPrice: Number(i.unitPrice.toFixed(2)),
        lineTotal: Number(i.lineTotal.toFixed(2)),
      })),
      payments: o.payments.map((p) => ({
        ...p,
        amount: Number(p.amount.toFixed(2)),
      })),
    };
  });

  return filters.delayedOnly ? mapped.filter((o) => o.isDelayed) : mapped;
}

export async function getAdminOrderById(restaurantId: string, orderId: string) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, restaurantId },
    include: {
      table: { select: { id: true, label: true, zone: true } },
      handledByUser: { select: { id: true, name: true, role: true } },
      bill: true,
      items: {
        include: {
          modifiers: true,
          station: { select: { id: true, name: true } },
          menuItem: { select: { prepTimeMin: true } },
        },
      },
      statusHistory: {
        orderBy: { createdAt: 'asc' },
        include: {
          changedByUser: { select: { id: true, name: true, role: true } },
        },
      },
      payments: {
        include: {
          collectedByUser: { select: { id: true, name: true, role: true } },
        },
      },
    },
  });

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  }

  return {
    ...order,
    subtotal: Number(order.subtotal.toFixed(2)),
    items: order.items.map((i) => ({
      ...i,
      unitPrice: Number(i.unitPrice.toFixed(2)),
      lineTotal: Number(i.lineTotal.toFixed(2)),
    })),
    payments: order.payments.map((p) => ({
      ...p,
      amount: Number(p.amount.toFixed(2)),
    })),
  };
}

export async function transitionOrderStatus(params: {
  actorUserId: string;
  actorRole: UserRole;
  restaurantId: string;
  orderId: string;
  nextStatus: OrderStatus;
  reason?: string;
}) {
  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.order.findFirst({
      where: { id: params.orderId, restaurantId: params.restaurantId },
      include: {
        table: { select: { label: true } },
        restaurant: true,
        items: { include: { modifiers: true } },
      },
    });

    if (!existing) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    const allowedNext = ALLOWED_ORDER_TRANSITIONS[existing.status] ?? [];
    if (!allowedNext.includes(params.nextStatus)) {
      throw new AppError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Cannot transition order from ${existing.status} to ${params.nextStatus}`,
      );
    }

    if (
      params.nextStatus === OrderStatus.CANCELLED &&
      (existing.status === OrderStatus.PREPARING || existing.status === OrderStatus.READY) &&
      params.actorRole !== UserRole.ADMIN &&
      params.actorRole !== UserRole.MANAGER
    ) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only ADMIN or MANAGER can cancel an order after preparation has started',
      );
    }

    const now = new Date();
    const claimed = await tx.order.updateMany({
      where: { id: existing.id, status: existing.status },
      data: {
        status: params.nextStatus,
        handledByUserId: params.actorUserId,
        ...(params.nextStatus === OrderStatus.CONFIRMED ? { confirmedAt: now } : {}),
        ...(params.nextStatus === OrderStatus.PREPARING ? { prepStartedAt: now } : {}),
        ...(params.nextStatus === OrderStatus.READY ? { readyAt: now } : {}),
        ...(params.nextStatus === OrderStatus.SERVED ? { servedAt: now } : {}),
        ...(params.nextStatus === OrderStatus.CANCELLED
          ? { cancelledAt: now, cancelReason: params.reason ?? 'Cancelled by staff' }
          : {}),
      },
    });

    if (claimed.count !== 1) {
      throw new AppError(
        409,
        'CONCURRENT_ORDER_UPDATE',
        'Order status was changed concurrently. Please refresh.',
      );
    }

    // Inventory integration
    let inventoryDeducted = false;
    let inventoryRestored = false;
    if (params.nextStatus === OrderStatus.CONFIRMED) {
      inventoryDeducted = await deductInventoryForOrder(tx, {
        orderId: existing.id,
        actorUserId: params.actorUserId,
        items: existing.items,
      });
    } else if (params.nextStatus === OrderStatus.CANCELLED) {
      inventoryRestored = await restoreInventoryForOrder(tx, {
        orderId: existing.id,
        actorUserId: params.actorUserId,
        items: existing.items,
      });
    }

    // Sync OrderItem statuses appropriately
    if (params.nextStatus === OrderStatus.PREPARING) {
      await tx.orderItem.updateMany({
        where: { orderId: existing.id, status: OrderItemStatus.QUEUED },
        data: { status: OrderItemStatus.PREPARING, startedAt: now },
      });
    } else if (params.nextStatus === OrderStatus.READY) {
      await tx.orderItem.updateMany({
        where: {
          orderId: existing.id,
          status: { in: [OrderItemStatus.QUEUED, OrderItemStatus.PREPARING] },
        },
        data: { status: OrderItemStatus.READY, completedAt: now },
      });
    } else if (params.nextStatus === OrderStatus.SERVED) {
      await tx.orderItem.updateMany({
        where: {
          orderId: existing.id,
          status: { in: [OrderItemStatus.QUEUED, OrderItemStatus.PREPARING, OrderItemStatus.READY] },
        },
        data: { status: OrderItemStatus.SERVED },
      });
    } else if (params.nextStatus === OrderStatus.CANCELLED) {
      await tx.orderItem.updateMany({
        where: { orderId: existing.id, status: { not: OrderItemStatus.CANCELLED } },
        data: { status: OrderItemStatus.CANCELLED },
      });

      // Void unpaid PENDING cash payments for this cancelled order
      await tx.payment.updateMany({
        where: { orderId: existing.id, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.VOIDED, notes: 'Voided due to order cancellation' },
      });

      // Recalculate consolidated Bill excluding cancelled orders
      if (existing.billId) {
        const activeOrders = await tx.order.findMany({
          where: { billId: existing.billId, status: { not: OrderStatus.CANCELLED } },
          select: { subtotal: true },
        });
        const newSubtotal = activeOrders.reduce(
          (acc, o) => acc.add(o.subtotal),
          new Prisma.Decimal(0),
        );
        const bill = await tx.bill.findUnique({ where: { id: existing.billId } });
        if (bill) {
          const newTax = newSubtotal.mul(existing.restaurant.taxRate).div(100);
          const newService = newSubtotal.mul(existing.restaurant.serviceChargeRate).div(100);
          const rawTotal = newSubtotal.add(newTax).add(newService).sub(bill.discountAmount);
          const newTotal = rawTotal.lt(0) ? new Prisma.Decimal(0) : rawTotal;
          await tx.bill.update({
            where: { id: bill.id },
            data: {
              subtotal: newSubtotal,
              taxAmount: newTax,
              serviceCharge: newService,
              totalAmount: newTotal,
              status:
                activeOrders.length === 0 && bill.paidAmount.eq(0)
                  ? BillStatus.VOIDED
                  : bill.paidAmount.gte(newTotal) && newTotal.gt(0)
                    ? BillStatus.PAID
                    : bill.paidAmount.gt(0)
                      ? BillStatus.PARTIALLY_PAID
                      : BillStatus.OPEN,
            },
          });
        }
      }
    }

    await tx.orderStatusHistory.create({
      data: {
        orderId: existing.id,
        fromStatus: existing.status,
        toStatus: params.nextStatus,
        changedByUserId: params.actorUserId,
        reason: params.reason ?? null,
      },
    });

    await recordAuditLog(
      {
        restaurantId: params.restaurantId,
        userId: params.actorUserId,
        action:
          params.nextStatus === OrderStatus.CANCELLED
            ? 'ORDER_CANCELLED'
            : 'ORDER_STATUS_UPDATED',
        entityType: 'Order',
        entityId: existing.id,
        diffJson: {
          orderNumber: existing.orderNumber,
          from: existing.status,
          to: params.nextStatus,
          reason: params.reason ?? null,
          inventoryDeducted,
          inventoryRestored,
        },
      },
      tx,
    );

    const updatedOrder = await tx.order.findUniqueOrThrow({
      where: { id: existing.id },
    });

    const updatedBill = existing.billId
      ? await tx.bill.findUnique({ where: { id: existing.billId } })
      : null;

    const stationIds = [
      ...new Set(
        existing.items
          .map((i) => i.stationId)
          .filter((sid): sid is string => typeof sid === 'string' && sid.length > 0),
      ),
    ];

    return {
      order: {
        ...updatedOrder,
        subtotal: Number(updatedOrder.subtotal.toFixed(2)),
      },
      tableLabel: existing.table.label,
      stationIds,
      updatedBill: updatedBill
        ? {
            id: updatedBill.id,
            totalAmount: Number(updatedBill.totalAmount.toFixed(2)),
          }
        : null,
    };
  });

  emitOrderStatusUpdated({
    orderId: result.order.id,
    orderNumber: result.order.orderNumber,
    restaurantId: params.restaurantId,
    tableId: result.order.tableId,
    tableLabel: result.tableLabel,
    tableSessionId: result.order.tableSessionId,
    status: result.order.status as unknown as SharedOrderStatus,
    stationIds: result.stationIds,
    updatedAt: result.order.updatedAt.toISOString(),
  });

  if (result.updatedBill) {
    emitBillUpdated({
      restaurantId: params.restaurantId,
      tableSessionId: result.order.tableSessionId,
      billId: result.updatedBill.id,
      totalAmount: result.updatedBill.totalAmount,
    });
  }

  return result.order;
}

export async function updateOrderStatus(
  actorUserId: string,
  restaurantId: string,
  orderId: string,
  status: OrderStatus,
  actorRole: UserRole = UserRole.ADMIN,
  reason?: string,
) {
  return transitionOrderStatus({
    actorUserId,
    actorRole,
    restaurantId,
    orderId,
    nextStatus: status,
    reason,
  });
}
