import { Router } from 'express';
import { OrderItemStatus, OrderStatus, UserRole } from '@prisma/client';
import { z } from 'zod';
import { authenticateStaff } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/error.middleware.js';
import { requireRoles } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import {
  getKdsQueue,
  listKdsStations,
  updateKdsOrderItemStatus,
  updateKdsOrderStatus,
} from './kds.service.js';

export const kdsRouter = Router();

const queueQuerySchema = z.object({
  stationId: z.string().uuid().optional(),
});

const orderParamsSchema = z.object({ id: z.string().uuid() });
const itemParamsSchema = z.object({ itemId: z.string().uuid() });

const kdsOrderStatusSchema = z.object({
  status: z.enum([
    OrderStatus.CONFIRMED,
    OrderStatus.PREPARING,
    OrderStatus.READY,
    OrderStatus.SERVED,
  ]),
});

const kdsItemStatusSchema = z.object({
  status: z.enum([
    OrderItemStatus.PREPARING,
    OrderItemStatus.READY,
    OrderItemStatus.SERVED,
  ]),
});

kdsRouter.use(
  authenticateStaff,
  requireRoles(
    UserRole.ADMIN,
    UserRole.MANAGER,
    UserRole.KITCHEN_STAFF,
    UserRole.WAITER,
  ),
);

kdsRouter.get(
  '/stations',
  asyncHandler(async (req, res) => {
    const stations = await listKdsStations(req.staff!.restaurantId);
    res.status(200).json({ success: true, data: stations });
  }),
);

kdsRouter.get(
  '/queue',
  validate({ query: queueQuerySchema }),
  asyncHandler(async (req, res) => {
    const stationId = typeof req.query.stationId === 'string' ? req.query.stationId : undefined;
    const queue = await getKdsQueue(req.staff!.restaurantId, stationId);
    res.status(200).json({ success: true, data: queue });
  }),
);

kdsRouter.patch(
  '/orders/:id/status',
  validate({ params: orderParamsSchema, body: kdsOrderStatusSchema }),
  asyncHandler(async (req, res) => {
    const updated = await updateKdsOrderStatus({
      actorUserId: req.staff!.id,
      actorRole: req.staff!.role,
      restaurantId: req.staff!.restaurantId,
      orderId: String(req.params.id),
      status: req.body.status,
    });
    res.status(200).json({ success: true, data: updated });
  }),
);

kdsRouter.patch(
  '/items/:itemId/status',
  validate({ params: itemParamsSchema, body: kdsItemStatusSchema }),
  asyncHandler(async (req, res) => {
    const updated = await updateKdsOrderItemStatus({
      actorUserId: req.staff!.id,
      restaurantId: req.staff!.restaurantId,
      itemId: String(req.params.itemId),
      nextStatus: req.body.status,
    });
    res.status(200).json({ success: true, data: updated });
  }),
);
