import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../config/prisma.js';
import {
  hashMetadata,
  hashToken,
  verifyGuestSessionToken,
  verifyStaffAccessToken,
} from '../utils/crypto.js';
import { logger } from '../utils/logger.js';
import { AppError } from './error.middleware.js';

export const GUEST_COOKIE_NAME = 'guest_session';
export const GUEST_HEADER_NAME = 'x-guest-session';
export const REFRESH_COOKIE_NAME = 'staff_refresh_token';

export function extractGuestToken(req: Request): string | undefined {
  const cookieToken = req.cookies?.[GUEST_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.trim().length > 0) {
    return cookieToken.trim();
  }
  const headerVal = req.headers[GUEST_HEADER_NAME];
  if (typeof headerVal === 'string' && headerVal.trim().length > 0) {
    return headerVal.trim();
  }
  return undefined;
}

export async function authenticateStaff(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing or malformed authorization header');
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing access token');
    }

    let payload;
    try {
      payload = verifyStaffAccessToken(token);
    } catch {
      throw new AppError(401, 'INVALID_TOKEN', 'Access token is invalid or expired');
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        restaurantId: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        deletedAt: true,
      },
    });

    if (!user || !user.isActive || user.deletedAt) {
      throw new AppError(401, 'ACCOUNT_DISABLED', 'Staff account is inactive or no longer exists');
    }

    req.staff = {
      id: user.id,
      restaurantId: user.restaurantId,
      name: user.name,
      email: user.email,
      role: user.role,
    };

    next();
  } catch (err) {
    next(err);
  }
}

export function createAuthenticateGuest(options: { allowClosedSession?: boolean } = {}) {
  return async function guestAuthMiddleware(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const token = extractGuestToken(req);
      if (!token) {
        throw new AppError(401, 'GUEST_SESSION_REQUIRED', 'Please scan the QR code placed on your table');
      }

      try {
        verifyGuestSessionToken(token);
      } catch {
        throw new AppError(401, 'GUEST_SESSION_INVALID', 'Guest table session is invalid or expired');
      }

      const tokenHash = hashToken(token);
      const guestSession = await prisma.guestSession.findUnique({
        where: { tokenHash },
        include: {
          tableSession: {
            select: {
              id: true,
              status: true,
              tableId: true,
              restaurantId: true,
              table: {
                select: {
                  status: true,
                  deletedAt: true,
                  isSelectable: true,
                  qrCodes: {
                    where: { status: 'ACTIVE' },
                    take: 1,
                    select: { id: true },
                  },
                },
              },
            },
          },
        },
      });

      if (!guestSession || guestSession.expiresAt < new Date()) {
        throw new AppError(401, 'GUEST_SESSION_EXPIRED', 'Table session has ended. Please scan your table QR again.');
      }

      // Allow payment verification calls to read receipts even if the Stripe webhook
      // finalized the payment and closed the table session milliseconds earlier.
      if (
        !options.allowClosedSession &&
        (!guestSession.isActive || guestSession.tableSession.status === 'CLOSED')
      ) {
        throw new AppError(401, 'GUEST_SESSION_EXPIRED', 'Table session has ended. Please scan your table QR again.');
      }

      const tableMeta = guestSession.tableSession.table;
      if (tableMeta) {
        if (tableMeta.deletedAt !== null || tableMeta.status === 'OUT_OF_SERVICE' || !tableMeta.isSelectable) {
          throw new AppError(403, 'TABLE_UNAVAILABLE', 'This table is currently disabled or unavailable.');
        }
        if (!tableMeta.qrCodes || tableMeta.qrCodes.length === 0) {
          throw new AppError(401, 'GUEST_SESSION_REVOKED', 'This table QR code has been revoked. Please ask a staff member.');
        }
      }

      const currentUaHash = hashMetadata(req.headers['user-agent']);
      if (guestSession.userAgentHash && currentUaHash && guestSession.userAgentHash !== currentUaHash) {
        logger.warn(
          { guestSessionId: guestSession.id, tableSessionId: guestSession.tableSessionId },
          'Guest session user-agent changed mid-session',
        );
      }

      req.guestSession = {
        guestSessionId: guestSession.id,
        tableSessionId: guestSession.tableSessionId,
        tableId: guestSession.tableSession.tableId,
        restaurantId: guestSession.tableSession.restaurantId,
      };

      next();
    } catch (err) {
      next(err);
    }
  };
}

export const authenticateGuest = createAuthenticateGuest();
export const authenticateGuestForPaymentVerify = createAuthenticateGuest({
  allowClosedSession: true,
});
export const authenticateGuestAllowClosed = authenticateGuestForPaymentVerify;
