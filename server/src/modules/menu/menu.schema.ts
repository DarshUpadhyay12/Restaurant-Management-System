import { z } from 'zod';

export const idParamsSchema = z.object({
  id: z.string().uuid(),
});

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional(),
  sortOrder: z.coerce.number().int().min(0).max(999).default(0),
  isVisible: z.boolean().default(true),
});

export const updateCategorySchema = createCategorySchema.partial();

export const createStationSchema = z.object({
  name: z.string().trim().min(1).max(80),
  isActive: z.boolean().default(true),
});

const modifierOptionInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  priceDelta: z.union([z.number().min(0), z.string().regex(/^\d+(\.\d{1,2})?$/)]),
  isAvailable: z.boolean().default(true),
});

const modifierGroupInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  isRequired: z.boolean().default(false),
  minSelect: z.coerce.number().int().min(0).default(0),
  maxSelect: z.coerce.number().int().min(1).default(1),
  options: z.array(modifierOptionInputSchema).min(1),
});

export const createMenuItemSchema = z.object({
  categoryId: z.string().uuid(),
  stationId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).default(''),
  price: z.union([
    z.number().min(0),
    z.string().regex(/^\d+(\.\d{1,2})?$/, 'Price must be a valid INR amount'),
  ]),
  imageUrl: z
    .string()
    .trim()
    .max(500)
    .refine(
      (val) =>
        val === '' ||
        /^\/uploads\/menu\/[a-zA-Z0-9._-]+\.(jpg|jpeg|png|webp)$/i.test(val) ||
        /^https?:\/\/[^\s]+\.(jpg|jpeg|png|webp)(\?[^\s]*)?$/i.test(val),
      'Image URL must be a valid /uploads/menu/<file> or HTTP(S) image URL',
    )
    .nullable()
    .optional(),
  isAvailable: z.boolean().default(true),
  prepTimeMin: z.coerce.number().int().min(1).max(180).default(15),
  dietaryTags: z.array(z.string().trim().min(1).max(30)).default([]),
  allergens: z.array(z.string().trim().min(1).max(40)).default([]),
  modifierGroups: z.array(modifierGroupInputSchema).optional(),
});

export const updateMenuItemSchema = createMenuItemSchema.partial();
