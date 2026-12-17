import { z } from 'zod';

export const qrTokenParamsSchema = z.object({
  token: z.string().trim().min(16, 'Invalid QR token format').max(128),
});

export const qrBindSchema = z
  .object({
    token: z.string().trim().min(16, 'Invalid QR token format').max(128),
  })
  .strict();

export const qrDownloadQuerySchema = z.object({
  format: z.enum(['png', 'svg']).default('png'),
});

export const qrBulkDownloadQuerySchema = z.object({
  format: z.enum(['all', 'png', 'svg']).default('all'),
});
