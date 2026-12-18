import { PaymentMethod, PaymentStatus } from '@prisma/client';
import { z } from 'zod';

export const createCashPaymentSchema = z.object({
  billId: z.string().uuid(),
  orderId: z.string().uuid().optional(),
  amount: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/, 'Amount must be a valid INR decimal with up to 2 decimal places'),
  notes: z.string().trim().max(250).optional(),
});

export const paymentIdParamsSchema = z.object({
  id: z.string().uuid(),
});

export const markPaidBodySchema = z.object({
  notes: z.string().trim().max(250).optional(),
});

export const listPaymentsQuerySchema = z.object({
  status: z.nativeEnum(PaymentStatus).optional(),
  method: z.nativeEnum(PaymentMethod).optional(),
});

export const createStripeIntentSchema = z
  .object({
    mode: z.enum(['CART_CHECKOUT', 'SETTLE_BILL']),
    idempotencyKey: z.string().trim().min(8).max(100),
    billId: z.string().uuid().optional(),
    specialInstructions: z.string().trim().max(500).optional(),
    items: z
      .array(
        z.object({
          menuItemId: z.string().uuid(),
          quantity: z.number().int().min(1).max(30),
          notes: z.string().trim().max(250).optional(),
          modifierOptionIds: z.array(z.string().uuid()).max(20).default([]),
        }),
      )
      .max(50)
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (val.mode === 'CART_CHECKOUT' && (!val.items || val.items.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items'],
        message: 'At least one item is required for card checkout',
      });
    }
  });

export const verifyStripeIntentSchema = z.object({
  paymentIntentId: z.string().trim().min(6).max(120),
});
