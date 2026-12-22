import { Router } from 'express';
import { OrderStatus, UserRole } from '@prisma/client';
import {
  authenticateGuest,
  authenticateGuestAllowClosed,
  authenticateStaff,
} from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/error.middleware.js';
import { requireRoles } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import {
  cancelOrderSchema,
  listAdminOrdersQuerySchema,
  orderIdParamsSchema,
  placeOrderSchema,
  updateOrderStatusSchema,
} from './order.schema.js';
import {
  getAdminOrderById,
  getGuestSessionOrders,
  listAdminOrders,
  placeCustomerOrder,
  transitionOrderStatus,
} from './order.service.js';

export const customerOrdersRouter = Router();

customerOrdersRouter.post(
  '/',
  authenticateGuest,
  validate({ body: placeOrderSchema }),
  asyncHandler(async (req, res) => {
    const headerIdem = req.headers['idempotency-key'];
    const idempotencyKey =
      req.body.idempotencyKey ??
      (typeof headerIdem === 'string' && headerIdem.trim().length >= 8
        ? headerIdem.trim()
        : undefined);

    const result = await placeCustomerOrder({
      restaurantId: req.guestSession!.restaurantId,
      tableId: req.guestSession!.tableId,
      tableSessionId: req.guestSession!.tableSessionId,
      guestSessionId: req.guestSession!.guestSessionId,
      idempotencyKey,
      specialInstructions: req.body.specialInstructions,
      items: req.body.items,
    });
    res.status(201).json({ success: true, data: result });
  }),
);

customerOrdersRouter.get(
  '/my-session',
  authenticateGuestAllowClosed,
  asyncHandler(async (req, res) => {
    const data = await getGuestSessionOrders(req.guestSession!.tableSessionId);
    res.status(200).json({ success: true, data });
  }),
);

export const adminOrdersRouter = Router();

adminOrdersRouter.use(
  authenticateStaff,
  requireRoles(
    UserRole.ADMIN,
    UserRole.MANAGER,
    UserRole.CASHIER,
    UserRole.WAITER,
    UserRole.KITCHEN_STAFF,
  ),
);

adminOrdersRouter.get(
  '/',
  validate({ query: listAdminOrdersQuerySchema }),
  asyncHandler(async (req, res) => {
    const query = req.query as {
      status?: OrderStatus;
      tableId?: string;
      search?: string;
      date?: string;
      delayedOnly?: boolean;
    };
    const orders = await listAdminOrders(req.staff!.restaurantId, query);
    res.status(200).json({ success: true, data: orders });
  }),
);

adminOrdersRouter.get(
  '/:id',
  validate({ params: orderIdParamsSchema }),
  asyncHandler(async (req, res) => {
    const order = await getAdminOrderById(req.staff!.restaurantId, String(req.params.id));
    res.status(200).json({ success: true, data: order });
  }),
);

adminOrdersRouter.patch(
  '/:id/status',
  validate({ params: orderIdParamsSchema, body: updateOrderStatusSchema }),
  asyncHandler(async (req, res) => {
    const updated = await transitionOrderStatus({
      actorUserId: req.staff!.id,
      actorRole: req.staff!.role,
      restaurantId: req.staff!.restaurantId,
      orderId: String(req.params.id),
      nextStatus: req.body.status,
      reason: req.body.reason,
    });
    res.status(200).json({ success: true, data: updated });
  }),
);

adminOrdersRouter.post(
  '/:id/cancel',
  validate({ params: orderIdParamsSchema, body: cancelOrderSchema }),
  asyncHandler(async (req, res) => {
    const updated = await transitionOrderStatus({
      actorUserId: req.staff!.id,
      actorRole: req.staff!.role,
      restaurantId: req.staff!.restaurantId,
      orderId: String(req.params.id),
      nextStatus: OrderStatus.CANCELLED,
      reason: req.body.reason,
    });
    res.status(200).json({ success: true, data: updated });
  }),
);
