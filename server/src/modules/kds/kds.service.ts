import { OrderItemStatus, OrderStatus, UserRole } from '@prisma/client';
import {
  OrderItemStatus as SharedOrderItemStatus,
  OrderStatus as SharedOrderStatus,
} from '@qrms/shared';
import { prisma } from '../../config/prisma.js';
import {
  emitOrderItemUpdated,
  emitOrderStatusUpdated,
} from '../../config/socket.js';
import { AppError } from '../../middleware/error.middleware.js';
import { recordAuditLog } from '../../utils/audit.js';
import { transitionOrderStatus } from '../orders/order.service.js';

export const ALLOWED_ITEM_TRANSITIONS: Record<OrderItemStatus, OrderItemStatus[]> = {
  [OrderItemStatus.QUEUED]: [OrderItemStatus.PREPARING, OrderItemStatus.READY],
  [OrderItemStatus.PREPARING]: [OrderItemStatus.READY],
  [OrderItemStatus.READY]: [OrderItemStatus.SERVED],
  [OrderItemStatus.SERVED]: [],
  [OrderItemStatus.CANCELLED]: [],
};

export async function listKdsStations(restaurantId: string) {
  return prisma.kitchenStation.findMany({
    where: { restaurantId, isActive: true },
    orderBy: { name: 'asc' },
  });
}

export async function getKdsQueue(restaurantId: string, stationId?: string) {
  const orders = await prisma.order.findMany({
    where: {
      restaurantId,
      status: {
        in: [
          OrderStatus.PENDING_CONFIRMATION,
          OrderStatus.CONFIRMED,
          OrderStatus.PREPARING,
          OrderStatus.READY,
        ],
      },
      ...(stationId
        ? {
            items: {
              some: { stationId },
            },
          }
        : {}),
    },
    orderBy: { createdAt: 'asc' },
    include: {
      table: { select: { id: true, label: true, zone: true } },
      items: {
        ...(stationId ? { where: { stationId } } : {}),
        include: {
          station: { select: { id: true, name: true } },
          modifiers: true,
          menuItem: { select: { prepTimeMin: true } },
        },
        orderBy: { itemName: 'asc' },
      },
    },
  });

  const nowMs = Date.now();

  return orders.map((o) => {
    const prepTimes = o.items
      .map((i) => i.menuItem?.prepTimeMin)
      .filter((n): n is number => typeof n === 'number' && n > 0);
    const maxPrepMinutes = prepTimes.length > 0 ? Math.max(...prepTimes) : 15;
    const referenceStart = (o.confirmedAt ?? o.createdAt).getTime();
    const ageMinutes = Math.max(0, Math.floor((nowMs - referenceStart) / 60000));

    return {
      id: o.id,
      orderNumber: o.orderNumber,
      status: o.status,
      table: o.table,
      specialInstructions: o.specialInstructions,
      createdAt: o.createdAt,
      confirmedAt: o.confirmedAt,
      prepStartedAt: o.prepStartedAt,
      readyAt: o.readyAt,
      maxPrepMinutes,
      ageMinutes,
      isDelayed: o.status !== OrderStatus.READY && ageMinutes > maxPrepMinutes,
      items: o.items.map((i) => ({
        id: i.id,
        itemName: i.itemName,
        quantity: i.quantity,
        notes: i.notes,
        status: i.status,
        stationId: i.stationId,
        stationName: i.station?.name ?? 'General',
        prepTimeMin: i.menuItem?.prepTimeMin ?? 15,
        modifiers: i.modifiers.map((m) => ({
          id: m.id,
          nameSnapshot: m.nameSnapshot,
        })),
      })),
    };
  });
}

export async function updateKdsOrderStatus(params: {
  actorUserId: string;
  actorRole: UserRole;
  restaurantId: string;
  orderId: string;
  status: OrderStatus;
}) {
  return transitionOrderStatus({
    actorUserId: params.actorUserId,
    actorRole: params.actorRole,
    restaurantId: params.restaurantId,
    orderId: params.orderId,
    nextStatus: params.status,
  });
}

export async function updateKdsOrderItemStatus(params: {
  actorUserId: string;
  restaurantId: string;
  itemId: string;
  nextStatus: OrderItemStatus;
}) {
  const txResult = await prisma.$transaction(async (tx) => {
    const item = await tx.orderItem.findFirst({
      where: { id: params.itemId, order: { restaurantId: params.restaurantId } },
      include: {
        order: {
          include: {
            table: { select: { label: true } },
            items: { select: { id: true, status: true, stationId: true } },
          },
        },
      },
    });

    if (!item) {
      throw new AppError(404, 'ORDER_ITEM_NOT_FOUND', 'Order item not found');
    }

    if (item.order.status === OrderStatus.PENDING_CONFIRMATION) {
      throw new AppError(
        409,
        'ORDER_NOT_CONFIRMED',
        'Accept/confirm the order before updating individual items',
      );
    }

    const allowedNext = ALLOWED_ITEM_TRANSITIONS[item.status] ?? [];
    if (!allowedNext.includes(params.nextStatus)) {
      throw new AppError(
        409,
        'INVALID_ITEM_STATUS_TRANSITION',
        `Cannot transition item from ${item.status} to ${params.nextStatus}`,
      );
    }

    const now = new Date();
    const claimed = await tx.orderItem.updateMany({
      where: { id: item.id, status: item.status },
      data: {
        status: params.nextStatus,
        ...(params.nextStatus === OrderItemStatus.PREPARING ? { startedAt: now } : {}),
        ...(params.nextStatus === OrderItemStatus.READY ? { completedAt: now } : {}),
      },
    });

    if (claimed.count !== 1) {
      throw new AppError(409, 'CONCURRENT_ITEM_UPDATE', 'Item status updated concurrently');
    }

    const refreshedItems = await tx.orderItem.findMany({
      where: { orderId: item.orderId, status: { not: OrderItemStatus.CANCELLED } },
      select: { id: true, status: true, stationId: true },
    });

    let nextOrderStatus: OrderStatus = item.order.status;
    if (
      refreshedItems.length > 0 &&
      refreshedItems.every(
        (ri) => ri.status === OrderItemStatus.READY || ri.status === OrderItemStatus.SERVED,
      ) &&
      (item.order.status === OrderStatus.CONFIRMED ||
        item.order.status === OrderStatus.PREPARING)
    ) {
      nextOrderStatus = OrderStatus.READY;
    } else if (
      (params.nextStatus === OrderItemStatus.PREPARING ||
        params.nextStatus === OrderItemStatus.READY) &&
      item.order.status === OrderStatus.CONFIRMED
    ) {
      nextOrderStatus = OrderStatus.PREPARING;
    }

    let orderChanged = false;
    if (nextOrderStatus !== item.order.status) {
      const orderClaim = await tx.order.updateMany({
        where: { id: item.orderId, status: item.order.status },
        data: {
          status: nextOrderStatus,
          handledByUserId: params.actorUserId,
          ...(nextOrderStatus === OrderStatus.PREPARING ? { prepStartedAt: now } : {}),
          ...(nextOrderStatus === OrderStatus.READY ? { readyAt: now } : {}),
        },
      });
      if (orderClaim.count === 1) {
        orderChanged = true;
        await tx.orderStatusHistory.create({
          data: {
            orderId: item.orderId,
            fromStatus: item.order.status,
            toStatus: nextOrderStatus,
            changedByUserId: params.actorUserId,
            reason: 'Auto-updated from kitchen item preparation',
          },
        });
      }
    }

    await recordAuditLog(
      {
        restaurantId: params.restaurantId,
        userId: params.actorUserId,
        action: 'KDS_ITEM_STATUS_UPDATED',
        entityType: 'OrderItem',
        entityId: item.id,
        diffJson: {
          orderNumber: item.order.orderNumber,
          itemName: item.itemName,
          from: item.status,
          to: params.nextStatus,
          orderStatus: nextOrderStatus,
        },
      },
      tx,
    );

    const stationIds = [
      ...new Set(
        refreshedItems
          .map((i) => i.stationId)
          .filter((sid): sid is string => typeof sid === 'string' && sid.length > 0),
      ),
    ];

    return {
      orderId: item.orderId,
      orderNumber: item.order.orderNumber,
      restaurantId: params.restaurantId,
      tableId: item.order.tableId,
      tableLabel: item.order.table.label,
      tableSessionId: item.order.tableSessionId,
      orderItemId: item.id,
      stationId: item.stationId,
      itemStatus: params.nextStatus,
      orderStatus: nextOrderStatus,
      orderChanged,
      stationIds,
      updatedAt: now.toISOString(),
    };
  });

  emitOrderItemUpdated({
    orderId: txResult.orderId,
    orderNumber: txResult.orderNumber,
    orderItemId: txResult.orderItemId,
    stationId: txResult.stationId,
    status: txResult.itemStatus as unknown as SharedOrderItemStatus,
    orderStatus: txResult.orderStatus as unknown as SharedOrderStatus,
    restaurantId: txResult.restaurantId,
    tableSessionId: txResult.tableSessionId,
    updatedAt: txResult.updatedAt,
  });

  if (txResult.orderChanged) {
    emitOrderStatusUpdated({
      orderId: txResult.orderId,
      orderNumber: txResult.orderNumber,
      restaurantId: txResult.restaurantId,
      tableId: txResult.tableId,
      tableLabel: txResult.tableLabel,
      tableSessionId: txResult.tableSessionId,
      status: txResult.orderStatus as unknown as SharedOrderStatus,
      stationIds: txResult.stationIds,
      updatedAt: txResult.updatedAt,
    });
  }

  return txResult;
}
