import { Router } from 'express';
import { PaymentMethod, PaymentStatus, TableStatus, UserRole } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { authenticateStaff } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/error.middleware.js';
import { requireRoles } from '../../middleware/rbac.middleware.js';

export const analyticsRouter = Router();

analyticsRouter.use(
  authenticateStaff,
  requireRoles(UserRole.ADMIN, UserRole.MANAGER, UserRole.CASHIER),
);

analyticsRouter.get(
  '/overview',
  asyncHandler(async (req, res) => {
    const restaurantId = req.staff!.restaurantId;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [
      paidTodayAgg,
      totalPaidAgg,
      pendingCashCount,
      pendingCashAgg,
      activeTablesCount,
      totalTablesCount,
      availableItemsCount,
      totalItemsCount,
      todayOrdersCount,
      qrConfig,
      recentPayments,
      topOrderItems,
    ] = await Promise.all([
      prisma.payment.aggregate({
        where: { restaurantId, status: PaymentStatus.PAID, paidAt: { gte: startOfToday } },
        _sum: { amount: true },
        _count: true,
      }),
      prisma.payment.aggregate({
        where: { restaurantId, status: PaymentStatus.PAID },
        _sum: { amount: true },
      }),
      prisma.payment.count({
        where: { restaurantId, method: PaymentMethod.CASH, status: PaymentStatus.PENDING },
      }),
      prisma.payment.aggregate({
        where: { restaurantId, method: PaymentMethod.CASH, status: PaymentStatus.PENDING },
        _sum: { amount: true },
      }),
      prisma.table.count({
        where: { restaurantId, deletedAt: null, status: TableStatus.OCCUPIED },
      }),
      prisma.table.count({
        where: { restaurantId, deletedAt: null },
      }),
      prisma.menuItem.count({
        where: { restaurantId, deletedAt: null, isAvailable: true },
      }),
      prisma.menuItem.count({
        where: { restaurantId, deletedAt: null },
      }),
      prisma.order.count({
        where: { restaurantId, createdAt: { gte: startOfToday } },
      }),
      prisma.qrConfig.findUnique({
        where: { restaurantId },
        select: { totalScans: true, lastScannedAt: true, publicQrCodeSlug: true },
      }),
      prisma.payment.findMany({
        where: { restaurantId },
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: {
          bill: { select: { invoiceNumber: true, table: { select: { label: true } } } },
          order: { select: { orderNumber: true } },
          collectedByUser: { select: { name: true } },
        },
      }),
      prisma.orderItem.groupBy({
        by: ['itemName'],
        where: { order: { restaurantId } },
        _sum: { quantity: true, lineTotal: true },
        orderBy: { _sum: { quantity: 'desc' } },
        take: 6,
      }),
    ]);

    res.status(200).json({
      success: true,
      data: {
        currency: 'INR',
        kpis: {
          todayRevenueInr: Number((paidTodayAgg._sum.amount ?? 0).toString()),
          totalRevenueInr: Number((totalPaidAgg._sum.amount ?? 0).toString()),
          todayPaidCount: paidTodayAgg._count,
          pendingCashCount,
          pendingCashAmountInr: Number((pendingCashAgg._sum.amount ?? 0).toString()),
          activeTablesCount,
          totalTablesCount,
          availableItemsCount,
          totalItemsCount,
          todayOrdersCount,
          totalQrScans: qrConfig?.totalScans ?? 0,
        },
        topItems: topOrderItems.map((row) => ({
          name: row.itemName,
          quantity: row._sum.quantity ?? 0,
          revenueInr: Number((row._sum.lineTotal ?? 0).toString()),
        })),
        recentPayments: recentPayments.map((p) => ({
          id: p.id,
          invoiceNumber: p.bill.invoiceNumber,
          orderNumber: p.order?.orderNumber ?? null,
          tableLabel: p.bill.table.label,
          amountInr: Number(p.amount.toFixed(2)),
          method: p.method,
          provider: p.provider,
          cardBrand: p.cardBrand,
          cardLast4: p.cardLast4,
          stripePaymentIntentId: p.stripePaymentIntentId,
          status: p.status,
          receiptNumber: p.receiptNumber,
          collectedByName: p.collectedByUser?.name ?? null,
          paidAt: p.paidAt,
          createdAt: p.createdAt,
        })),
      },
    });
  }),
);
