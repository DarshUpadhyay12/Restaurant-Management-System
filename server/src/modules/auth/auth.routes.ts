import { Router, type CookieOptions } from 'express';
import { UserRole } from '@prisma/client';
import { env } from '../../config/env.js';
import {
  authenticateStaff,
  REFRESH_COOKIE_NAME,
} from '../../middleware/auth.middleware.js';
import { AppError, asyncHandler } from '../../middleware/error.middleware.js';
import { authRateLimiter } from '../../middleware/rateLimit.middleware.js';
import { requireRoles } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import {
  createStaffSchema,
  loginSchema,
  staffIdParamsSchema,
  updateStaffSchema,
} from './auth.schema.js';
import {
  createStaffMember,
  listStaff,
  loginStaff,
  logoutStaff,
  rotateRefreshToken,
  updateStaffMember,
} from './auth.service.js';

function refreshCookieOptions(expires?: Date): CookieOptions {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: env.NODE_ENV === 'production' ? 'none' : 'strict',
    path: '/api/v1/auth',
    ...(expires ? { expires } : {}),
  };
}

export const authRouter = Router();

authRouter.post(
  '/login',
  authRateLimiter,
  validate({ body: loginSchema }),
  asyncHandler(async (req, res) => {
    const { email, password } = req.body as { email: string; password: string };
    const result = await loginStaff(email, password);

    res.cookie(REFRESH_COOKIE_NAME, result.rawRefreshToken, refreshCookieOptions(result.refreshExpiresAt));
    res.status(200).json({
      success: true,
      data: {
        accessToken: result.accessToken,
        user: result.user,
      },
    });
  }),
);

authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const rawRefreshToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    if (!rawRefreshToken) {
      throw new AppError(401, 'MISSING_REFRESH_TOKEN', 'Refresh token cookie is required');
    }

    const result = await rotateRefreshToken(rawRefreshToken);
    res.cookie(REFRESH_COOKIE_NAME, result.rawRefreshToken, refreshCookieOptions(result.refreshExpiresAt));
    res.status(200).json({
      success: true,
      data: {
        accessToken: result.accessToken,
      },
    });
  }),
);

authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const rawRefreshToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    await logoutStaff(rawRefreshToken);
    res.clearCookie(REFRESH_COOKIE_NAME, refreshCookieOptions());
    res.status(200).json({
      success: true,
      data: { loggedOut: true },
    });
  }),
);

authRouter.get(
  '/me',
  authenticateStaff,
  asyncHandler(async (req, res) => {
    res.status(200).json({
      success: true,
      data: req.staff,
    });
  }),
);

export const staffAdminRouter = Router();

staffAdminRouter.use(authenticateStaff, requireRoles(UserRole.ADMIN));

staffAdminRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const staff = await listStaff(req.staff!.restaurantId);
    res.status(200).json({ success: true, data: staff });
  }),
);

staffAdminRouter.post(
  '/',
  validate({ body: createStaffSchema }),
  asyncHandler(async (req, res) => {
    const created = await createStaffMember(
      req.staff!.id,
      req.staff!.restaurantId,
      req.body,
    );
    res.status(201).json({ success: true, data: created });
  }),
);

staffAdminRouter.patch(
  '/:id',
  validate({ params: staffIdParamsSchema, body: updateStaffSchema }),
  asyncHandler(async (req, res) => {
    const updated = await updateStaffMember(
      req.staff!.id,
      req.staff!.restaurantId,
      String(req.params.id),
      req.body,
    );
    res.status(200).json({ success: true, data: updated });
  }),
);
