import { Router, type CookieOptions } from 'express';
import { env } from '../../config/env.js';
import {
  authenticateGuest,
  extractGuestToken,
  GUEST_COOKIE_NAME,
} from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/error.middleware.js';
import {
  qrBindRateLimiter,
  qrValidateRateLimiter,
} from '../../middleware/rateLimit.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { qrBindSchema, qrTokenParamsSchema } from './qr.schema.js';
import {
  bindGuestToTableByQrToken,
  getGuestSessionDetails,
  validateTableQrToken,
} from './qr.service.js';

function guestCookieOptions(expiresAt: Date): CookieOptions {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: env.NODE_ENV === 'production' ? 'none' : 'lax',
    path: '/',
    expires: expiresAt,
  };
}

export const qrRouter = Router();

qrRouter.get(
  '/validate/:token',
  qrValidateRateLimiter,
  validate({ params: qrTokenParamsSchema }),
  asyncHandler(async (req, res) => {
    const data = await validateTableQrToken(String(req.params.token));
    res.status(200).json({ success: true, data });
  }),
);

qrRouter.post(
  '/bind',
  qrBindRateLimiter,
  validate({ body: qrBindSchema }),
  asyncHandler(async (req, res) => {
    const { token } = req.body as { token: string };
    const existingGuestToken = extractGuestToken(req);
    const result = await bindGuestToTableByQrToken({
      token,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      existingGuestToken,
    });

    res.cookie(GUEST_COOKIE_NAME, result.signedToken, guestCookieOptions(result.expiresAt));
    res.status(200).json({
      success: true,
      data: {
        ...result.session,
        guestToken: result.signedToken,
      },
    });
  }),
);

qrRouter.get(
  '/session',
  authenticateGuest,
  asyncHandler(async (req, res) => {
    const details = await getGuestSessionDetails(req.guestSession!.guestSessionId);
    res.status(200).json({ success: true, data: details });
  }),
);
