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
