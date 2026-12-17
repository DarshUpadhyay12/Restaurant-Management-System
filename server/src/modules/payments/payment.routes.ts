import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { authenticateStaff } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/error.middleware.js';
import { requireRoles } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { cashPaymentService } from './cash-payment.service.js';
import {
  createCashPaymentSchema,
  markPaidBodySchema,
  paymentIdParamsSchema,
} from './payment.schema.js';

export const paymentRouter = Router();

const CASH_COLLECTION_ROLES: UserRole[] = [
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.CASHIER,
  UserRole.WAITER,
];

paymentRouter.get(
  '/',
  authenticateStaff,
  requireRoles(...CASH_COLLECTION_ROLES),
  asyncHandler(async (req, res) => {
    const payments = await prisma.payment.findMany({
      where: { restaurantId: req.staff!.restaurantId },
      include: {
        bill: { select: { invoiceNumber: true, table: { select: { label: true } } } },
        order: { select: { id: true, orderNumber: true } },
        collectedByUser: { select: { id: true, name: true, role: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.status(200).json({ success: true, data: payments });
  }),
);

paymentRouter.post(
  '/cash',
  authenticateStaff,
  requireRoles(...CASH_COLLECTION_ROLES),
  validate({ body: createCashPaymentSchema }),
  asyncHandler(async (req, res) => {
    const { billId, orderId, amount, notes } = req.body as {
      billId: string;
      orderId?: string;
      amount: string;
      notes?: string;
    };

    const payment = await cashPaymentService.createPendingPayment({
      restaurantId: req.staff!.restaurantId,
      billId,
      orderId,
      amount,
      notes,
    });

    res.status(201).json({ success: true, data: payment });
  }),
);

paymentRouter.post(
  '/:id/mark-paid',
  authenticateStaff,
  requireRoles(...CASH_COLLECTION_ROLES),
  validate({ params: paymentIdParamsSchema, body: markPaidBodySchema }),
  asyncHandler(async (req, res) => {
    const { notes } = req.body as { notes?: string };
    const updated = await cashPaymentService.markPaid({
      restaurantId: req.staff!.restaurantId,
      paymentId: String(req.params.id),
      staffUserId: req.staff!.id,
      notes,
    });

    res.status(200).json({ success: true, data: updated });
  }),
);

paymentRouter.get(
  '/:id/receipt',
  authenticateStaff,
  requireRoles(...CASH_COLLECTION_ROLES),
  validate({ params: paymentIdParamsSchema }),
  asyncHandler(async (req, res) => {
    const receipt = await cashPaymentService.getReceipt(
      String(req.params.id),
      req.staff!.restaurantId,
    );
    res.status(200).json({ success: true, data: receipt });
  }),
);
