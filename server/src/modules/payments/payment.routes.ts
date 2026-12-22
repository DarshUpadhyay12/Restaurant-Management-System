import { Router } from 'express';
import { PaymentMethod, PaymentStatus, UserRole } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import {
  authenticateGuest,
  authenticateGuestForPaymentVerify,
  authenticateStaff,
} from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/error.middleware.js';
import { requireRoles } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { cashPaymentService } from './cash-payment.service.js';
import { stripePaymentService } from './stripe-payment.service.js';
import {
  createCashPaymentSchema,
  createStripeIntentSchema,
  listPaymentsQuerySchema,
  markPaidBodySchema,
  paymentIdParamsSchema,
  verifyStripeIntentSchema,
} from './payment.schema.js';

export const paymentRouter = Router();

const CASH_COLLECTION_ROLES: UserRole[] = [
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.CASHIER,
  UserRole.WAITER,
];

paymentRouter.get(
  '/stripe/config',
  asyncHandler(async (_req, res) => {
    const config = stripePaymentService.getPublicConfig();
    res.status(200).json({ success: true, data: config });
  }),
);

paymentRouter.post(
  '/stripe/create-intent',
  authenticateGuest,
  validate({ body: createStripeIntentSchema }),
  asyncHandler(async (req, res) => {
    const headerIdem = req.headers['idempotency-key'];
    const body = req.body as {
      mode: 'CART_CHECKOUT' | 'SETTLE_BILL';
      idempotencyKey: string;
      billId?: string;
      specialInstructions?: string;
      items?: Array<{
        menuItemId: string;
        quantity: number;
        notes?: string;
        modifierOptionIds: string[];
      }>;
    };

    const idempotencyKey =
      typeof headerIdem === 'string' && headerIdem.trim().length >= 8
        ? headerIdem.trim()
        : body.idempotencyKey;

    const intentResult = await stripePaymentService.createPaymentIntentForGuest({
      restaurantId: req.guestSession!.restaurantId,
      tableId: req.guestSession!.tableId,
      tableSessionId: req.guestSession!.tableSessionId,
      guestSessionId: req.guestSession!.guestSessionId,
      mode: body.mode,
      idempotencyKey,
      billId: body.billId,
      specialInstructions: body.specialInstructions,
      items: body.items,
    });

    res.status(201).json({ success: true, data: intentResult });
  }),
);

paymentRouter.post(
  '/stripe/verify',
  authenticateGuestForPaymentVerify,
  validate({ body: verifyStripeIntentSchema }),
  asyncHandler(async (req, res) => {
    const { paymentIntentId } = req.body as { paymentIntentId: string };
    const result = await stripePaymentService.verifyPaymentIntentForGuest({
      restaurantId: req.guestSession!.restaurantId,
      tableSessionId: req.guestSession!.tableSessionId,
      paymentIntentId,
    });
    res.status(200).json({ success: true, data: result });
  }),
);

paymentRouter.post(
  '/stripe/webhook',
  asyncHandler(async (req, res) => {
    const signature = req.headers['stripe-signature'];
    const sigHeader = typeof signature === 'string' ? signature : undefined;
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
    const result = await stripePaymentService.handleWebhook(rawBody, sigHeader);
    res.status(200).json({ success: true, data: result });
  }),
);

paymentRouter.get(
  '/',
  authenticateStaff,
  requireRoles(...CASH_COLLECTION_ROLES),
  validate({ query: listPaymentsQuerySchema }),
  asyncHandler(async (req, res) => {
    const query = req.query as { status?: PaymentStatus; method?: PaymentMethod };
    const payments = await prisma.payment.findMany({
      where: {
        restaurantId: req.staff!.restaurantId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.method ? { method: query.method } : {}),
      },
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
