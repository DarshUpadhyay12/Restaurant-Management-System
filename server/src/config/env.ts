import 'dotenv/config';
import { z } from 'zod';

const optionalTrimmed = () =>
  z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().max(65535).default(4000),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  GUEST_SESSION_SECRET: z.string().min(32, 'GUEST_SESSION_SECRET must be at least 32 characters'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_DAYS: z.coerce.number().int().positive().default(7),
  LLM_API_KEY: z.string().optional(),
  LLM_BASE_URL: z.string().optional(),
  LLM_MODEL: z.string().optional(),
  STRIPE_SECRET_KEY: optionalTrimmed().refine((v) => !v || v.startsWith('sk_test_'), {
    message:
      'STRIPE_SECRET_KEY must be a Stripe Test Mode key starting with sk_test_ (live keys are rejected)',
  }),
  STRIPE_WEBHOOK_SECRET: optionalTrimmed().refine((v) => !v || v.startsWith('whsec_'), {
    message: 'STRIPE_WEBHOOK_SECRET must start with whsec_',
  }),
  STRIPE_PUBLISHABLE_KEY: optionalTrimmed().refine((v) => !v || v.startsWith('pk_test_'), {
    message:
      'STRIPE_PUBLISHABLE_KEY must be a Stripe Test Mode key starting with pk_test_ (live keys are rejected)',
  }),
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data;
}

export const env: Env = parseEnv();
