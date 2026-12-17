import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { UserRole } from '@prisma/client';
import { AppError } from './error.middleware.js';

export function requireRoles(...allowedRoles: UserRole[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.staff) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }

    if (!allowedRoles.includes(req.staff.role)) {
      next(
        new AppError(
          403,
          'FORBIDDEN',
          `Role ${req.staff.role} is not authorized to perform this action`,
        ),
      );
      return;
    }

    next();
  };
}
