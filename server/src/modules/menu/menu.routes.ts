import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { authenticateStaff } from '../../middleware/auth.middleware.js';
import { AppError, asyncHandler } from '../../middleware/error.middleware.js';
import { requireRoles } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import {
  createCategorySchema,
  createMenuItemSchema,
  createStationSchema,
  idParamsSchema,
  updateCategorySchema,
  updateMenuItemSchema,
} from './menu.schema.js';
import {
  createCategory,
  createMenuItem,
  createStation,
  deleteCategory,
  deleteMenuItem,
  getPublicMenuByRestaurantSlug,
  listAdminCategories,
  listAdminMenuItems,
  listAvailableMenuImages,
  listStations,
  updateCategory,
  updateMenuItem,
} from './menu.service.js';
import {
  menuImageUpload,
  verifyUploadedImageMagicBytes,
} from './upload.middleware.js';

export const publicMenuRouter = Router();

publicMenuRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const slug = typeof req.query.restaurant === 'string' ? req.query.restaurant : undefined;
    const menu = await getPublicMenuByRestaurantSlug(slug);
    res.status(200).json({ success: true, data: menu });
  }),
);

export const adminMenuRouter = Router();

const MENU_ADMIN_ROLES: UserRole[] = [UserRole.ADMIN, UserRole.MANAGER];

adminMenuRouter.use(authenticateStaff, requireRoles(...MENU_ADMIN_ROLES));

// Image Gallery & Upload for live previews in Add/Edit Dish forms
adminMenuRouter.get(
  '/images',
  asyncHandler(async (_req, res) => {
    const images = await listAvailableMenuImages();
    res.status(200).json({ success: true, data: images });
  }),
);

adminMenuRouter.post(
  '/upload-image',
  menuImageUpload.single('image'),
  verifyUploadedImageMagicBytes,
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new AppError(400, 'IMAGE_REQUIRED', 'Please select an image file to upload');
    }
    res.status(201).json({
      success: true,
      data: {
        filename: req.file.filename,
        imageUrl: `/uploads/menu/${req.file.filename}`,
        size: req.file.size,
      },
    });
  }),
);

// Categories CRUD
adminMenuRouter.get(
  '/categories',
  asyncHandler(async (req, res) => {
    const categories = await listAdminCategories(req.staff!.restaurantId);
    res.status(200).json({ success: true, data: categories });
  }),
);

adminMenuRouter.post(
  '/categories',
  validate({ body: createCategorySchema }),
  asyncHandler(async (req, res) => {
    const created = await createCategory(req.staff!.id, req.staff!.restaurantId, req.body);
    res.status(201).json({ success: true, data: created });
  }),
);

adminMenuRouter.patch(
  '/categories/:id',
  validate({ params: idParamsSchema, body: updateCategorySchema }),
  asyncHandler(async (req, res) => {
    const updated = await updateCategory(
      req.staff!.id,
      req.staff!.restaurantId,
      String(req.params.id),
      req.body,
    );
    res.status(200).json({ success: true, data: updated });
  }),
);

adminMenuRouter.delete(
  '/categories/:id',
  validate({ params: idParamsSchema }),
  asyncHandler(async (req, res) => {
    await deleteCategory(req.staff!.id, req.staff!.restaurantId, String(req.params.id));
    res.status(200).json({ success: true, data: { deleted: true } });
  }),
);

// Kitchen Stations
adminMenuRouter.get(
  '/stations',
  asyncHandler(async (req, res) => {
    const stations = await listStations(req.staff!.restaurantId);
    res.status(200).json({ success: true, data: stations });
  }),
);

adminMenuRouter.post(
  '/stations',
  validate({ body: createStationSchema }),
  asyncHandler(async (req, res) => {
    const created = await createStation(req.staff!.restaurantId, req.body);
    res.status(201).json({ success: true, data: created });
  }),
);

// Menu Items (Food) CRUD
adminMenuRouter.get(
  '/items',
  asyncHandler(async (req, res) => {
    const items = await listAdminMenuItems(req.staff!.restaurantId);
    res.status(200).json({ success: true, data: items });
  }),
);

adminMenuRouter.post(
  '/items',
  validate({ body: createMenuItemSchema }),
  asyncHandler(async (req, res) => {
    const created = await createMenuItem(req.staff!.id, req.staff!.restaurantId, req.body);
    res.status(201).json({ success: true, data: created });
  }),
);

adminMenuRouter.patch(
  '/items/:id',
  validate({ params: idParamsSchema, body: updateMenuItemSchema }),
  asyncHandler(async (req, res) => {
    const updated = await updateMenuItem(
      req.staff!.id,
      req.staff!.restaurantId,
      String(req.params.id),
      req.body,
    );
    res.status(200).json({ success: true, data: updated });
  }),
);

adminMenuRouter.delete(
  '/items/:id',
  validate({ params: idParamsSchema }),
  asyncHandler(async (req, res) => {
    await deleteMenuItem(req.staff!.id, req.staff!.restaurantId, String(req.params.id));
    res.status(200).json({ success: true, data: { deleted: true } });
  }),
);
