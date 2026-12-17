import { z } from 'zod';
import { OrderStatus } from '@prisma/client';

export const placeOrderSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
  specialInstructions: z.string().trim().max(500).optional(),
  items: z
    .array(
      z.object({
        menuItemId: z.string().uuid(),
        quantity: z.coerce.number().int().min(1).max(50),
        notes: z.string().trim().max(200).optional(),
        modifierOptionIds: z.array(z.string().uuid()).default([]),
      }),
    )
    .min(1, 'Order must contain at least one item')
    .max(50),
});

export const orderIdParamsSchema = z.object({
  id: z.string().uuid(),
});

export const updateOrderStatusSchema = z.object({
  status: z.nativeEnum(OrderStatus),
  reason: z.string().trim().max(300).optional(),
});

export const cancelOrderSchema = z.object({
  reason: z.string().trim().min(3, 'Cancellation reason is required').max(300),
});

export const listAdminOrdersQuerySchema = z.object({
  status: z.nativeEnum(OrderStatus).optional(),
  tableId: z.string().uuid().optional(),
  search: z.string().trim().max(80).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  delayedOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
