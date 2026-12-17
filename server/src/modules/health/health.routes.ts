import { Router } from 'express';
import { prisma } from '../../config/prisma.js';
import { asyncHandler } from '../../middleware/error.middleware.js';

export const healthRouter = Router();

healthRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    let dbConnected = false;
    try {
      await prisma.$queryRaw`SELECT 1`;
      dbConnected = true;
    } catch {
      dbConnected = false;
    }

    const statusCode = dbConnected ? 200 : 503;
    res.status(statusCode).json({
      success: dbConnected,
      data: {
        status: dbConnected ? 'healthy' : 'degraded',
        database: dbConnected ? 'connected' : 'disconnected',
        currency: 'INR',
        paymentMode: 'CASH_ONLY',
        timestamp: new Date().toISOString(),
      },
    });
  }),
);
