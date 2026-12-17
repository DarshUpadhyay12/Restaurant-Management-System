import { Router } from 'express';
import { QrCodeStatus, TableSessionStatus, TableStatus, UserRole } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { authenticateStaff } from '../../middleware/auth.middleware.js';
import { AppError, asyncHandler } from '../../middleware/error.middleware.js';
import { requireRoles } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { recordAuditLog } from '../../utils/audit.js';
import { qrBulkDownloadQuerySchema, qrDownloadQuerySchema } from './qr.schema.js';
import {
  buildBulkTableQrZip,
  getPrintableQrSheet,
  getSingleTableQrDownload,
  issueTableQrCodeTx,
  listTablesWithQr,
  lockTableForUpdateTx,
  renderQrAssets,
  revokeTableQrCodesTx,
} from './qr.service.js';

const updateQrConfigSchema = z.object({
  maxGuestsPerTable: z.number().int().min(1).max(30).optional(),
  sessionTtlMinutes: z.number().int().min(30).max(720).optional(),
});

const createTableSchema = z.object({
  label: z.string().trim().min(1).max(40),
  zone: z.string().trim().min(1).max(40).default('Main Hall'),
  capacity: z.number().int().min(1).max(24),
  isSelectable: z.boolean().default(true),
});

const updateTableSchema = z.object({
  label: z.string().trim().min(1).max(40).optional(),
  zone: z.string().trim().min(1).max(40).optional(),
  capacity: z.number().int().min(1).max(24).optional(),
  status: z.nativeEnum(TableStatus).optional(),
  isSelectable: z.boolean().optional(),
});

const qrReasonSchema = z.object({
  reason: z.string().trim().max(240).optional(),
});

const uuidParamSchema = z.object({
  id: z.string().uuid('Invalid table identifier'),
});

export const adminQrTablesRouter = Router();

adminQrTablesRouter.use(authenticateStaff);

adminQrTablesRouter.get(
  '/qr',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER, UserRole.WAITER, UserRole.CASHIER),
  asyncHandler(async (req, res) => {
    const restaurantId = req.staff!.restaurantId;
    const [config, restaurant, tables] = await Promise.all([
      prisma.qrConfig.findUnique({
        where: { restaurantId },
      }),
      prisma.restaurant.findUnique({
        where: { id: restaurantId },
        select: { id: true, name: true, currency: true, taxRate: true, serviceChargeRate: true },
      }),
      listTablesWithQr(restaurantId),
    ]);

    if (!restaurant) {
      throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant record not found');
    }

    res.status(200).json({
      success: true,
      data: {
        qrMode: 'INDIVIDUAL_PER_TABLE',
        restaurant,
        maxGuestsPerTable: config?.maxGuestsPerTable ?? 8,
        sessionTtlMinutes: config?.sessionTtlMinutes ?? 180,
        totalScans: tables.reduce((sum, table) => sum + (table.qrCode?.totalScans ?? 0), 0),
        activeQrCount: tables.filter((table) => table.qrCode?.status === QrCodeStatus.ACTIVE).length,
        totalTables: tables.length,
        tables,
      },
    });
  }),
);

adminQrTablesRouter.patch(
  '/qr',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER),
  validate({ body: updateQrConfigSchema }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.staff!.restaurantId;
    const existing = await prisma.qrConfig.findUnique({
      where: { restaurantId },
    });

    if (!existing) {
      throw new AppError(404, 'QR_CONFIG_NOT_FOUND', 'QR settings record not found');
    }

    const updated = await prisma.qrConfig.update({
      where: { id: existing.id },
      data: {
        maxGuestsPerTable: req.body.maxGuestsPerTable ?? existing.maxGuestsPerTable,
        sessionTtlMinutes: req.body.sessionTtlMinutes ?? existing.sessionTtlMinutes,
      },
    });

    await recordAuditLog({
      restaurantId,
      userId: req.staff!.id,
      action: 'QR_SETTINGS_UPDATED',
      entityType: 'QrConfig',
      entityId: updated.id,
      diffJson: req.body,
    });

    res.status(200).json({ success: true, data: updated });
  }),
);

adminQrTablesRouter.get(
  '/qr/bulk-download',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER),
  validate({ query: qrBulkDownloadQuerySchema }),
  asyncHandler(async (req, res) => {
    const format = (req.query.format as 'all' | 'png' | 'svg') || 'all';
    const archive = await buildBulkTableQrZip(req.staff!.restaurantId, format);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${archive.filename}"`);
    res.setHeader('X-Table-Count', String(archive.tableCount));
    res.status(200).send(archive.buffer);
  }),
);

adminQrTablesRouter.get(
  '/qr/print-sheet',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER),
  asyncHandler(async (req, res) => {
    const sheet = await getPrintableQrSheet(req.staff!.restaurantId);
    res.status(200).json({ success: true, data: sheet });
  }),
);

adminQrTablesRouter.get(
  '/tables',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER, UserRole.WAITER, UserRole.CASHIER),
  asyncHandler(async (req, res) => {
    const tables = await listTablesWithQr(req.staff!.restaurantId);
    res.status(200).json({ success: true, data: tables });
  }),
);

adminQrTablesRouter.post(
  '/tables',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER),
  validate({ body: createTableSchema }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.staff!.restaurantId;
    const userId = req.staff!.id;
    const body = req.body as z.infer<typeof createTableSchema>;

    const createdResult = await prisma.$transaction(async (tx) => {
      const table = await tx.table.create({
        data: {
          restaurantId,
          label: body.label,
          zone: body.zone,
          capacity: body.capacity,
          isSelectable: body.isSelectable,
        },
      });

      const issued = await issueTableQrCodeTx(tx, {
        restaurantId,
        tableId: table.id,
        userId,
        action: 'QR_GENERATED',
      });

      await recordAuditLog(
        {
          restaurantId,
          userId,
          action: 'TABLE_CREATED',
          entityType: 'Table',
          entityId: table.id,
          diffJson: { label: table.label, zone: table.zone, capacity: table.capacity },
        },
        tx,
      );

      return { table, issued };
    });

    const rendered = await renderQrAssets(createdResult.issued.rawToken);

    res.status(201).json({
      success: true,
      data: {
        ...createdResult.table,
        sessions: [],
        qrCode: {
          id: createdResult.issued.qrRecord.id,
          status: createdResult.issued.qrRecord.status,
          totalScans: 0,
          lastScannedAt: null,
          revokedAt: null,
          createdAt: createdResult.issued.qrRecord.createdAt.toISOString(),
          ...rendered,
        },
      },
    });
  }),
);

adminQrTablesRouter.patch(
  '/tables/:id',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER),
  validate({ params: uuidParamSchema, body: updateTableSchema }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.staff!.restaurantId;
    const userId = req.staff!.id;
    const tableId = String(req.params.id);
    const body = req.body as z.infer<typeof updateTableSchema>;

    const existing = await prisma.table.findFirst({
      where: { id: tableId, restaurantId, deletedAt: null },
    });

    if (!existing) {
      throw new AppError(404, 'TABLE_NOT_FOUND', 'Table not found');
    }

    const updated = await prisma.$transaction(async (tx) => {
      await lockTableForUpdateTx(tx, existing.id);

      const nextTable = await tx.table.update({
        where: { id: existing.id },
        data: {
          label: body.label ?? existing.label,
          zone: body.zone ?? existing.zone,
          capacity: body.capacity ?? existing.capacity,
          status: body.status ?? existing.status,
          isSelectable: body.isSelectable ?? existing.isSelectable,
        },
      });

      const isDisabled =
        nextTable.status === TableStatus.OUT_OF_SERVICE || nextTable.isSelectable === false;

      if (isDisabled) {
        await revokeTableQrCodesTx(tx, {
          restaurantId,
          tableId: nextTable.id,
          userId,
          reason: 'Table disabled or taken out of service',
        });
      }

      await recordAuditLog(
        {
          restaurantId,
          userId,
          action: 'TABLE_UPDATED',
          entityType: 'Table',
          entityId: nextTable.id,
          diffJson: body,
        },
        tx,
      );

      return nextTable;
    });

    res.status(200).json({ success: true, data: updated });
  }),
);

adminQrTablesRouter.post(
  '/tables/:id/qr/generate',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER),
  validate({ params: uuidParamSchema, body: qrReasonSchema }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.staff!.restaurantId;
    const userId = req.staff!.id;
    const tableId = String(req.params.id);

    const table = await prisma.table.findFirst({
      where: { id: tableId, restaurantId, deletedAt: null },
    });

    if (!table) {
      throw new AppError(404, 'TABLE_NOT_FOUND', 'Table not found');
    }

    if (table.status === TableStatus.OUT_OF_SERVICE || !table.isSelectable) {
      throw new AppError(
        409,
        'TABLE_DISABLED',
        'Enable this table before generating an active QR code.',
      );
    }

    const existingActive = await prisma.tableQrCode.findFirst({
      where: { tableId: table.id, status: QrCodeStatus.ACTIVE },
    });

    const issued = await prisma.$transaction((tx) =>
      issueTableQrCodeTx(tx, {
        restaurantId,
        tableId: table.id,
        userId,
        action: existingActive ? 'QR_REGENERATED' : 'QR_GENERATED',
        reason: (req.body as z.infer<typeof qrReasonSchema>).reason,
      }),
    );

    const rendered = await renderQrAssets(issued.rawToken);

    res.status(200).json({
      success: true,
      data: {
        id: issued.qrRecord.id,
        tableId: table.id,
        status: issued.qrRecord.status,
        totalScans: issued.qrRecord.totalScans,
        lastScannedAt: null,
        revokedAt: null,
        createdAt: issued.qrRecord.createdAt.toISOString(),
        ...rendered,
      },
    });
  }),
);

adminQrTablesRouter.post(
  '/tables/:id/qr/regenerate',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER),
  validate({ params: uuidParamSchema, body: qrReasonSchema }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.staff!.restaurantId;
    const userId = req.staff!.id;
    const tableId = String(req.params.id);

    const table = await prisma.table.findFirst({
      where: { id: tableId, restaurantId, deletedAt: null },
    });

    if (!table) {
      throw new AppError(404, 'TABLE_NOT_FOUND', 'Table not found');
    }

    if (table.status === TableStatus.OUT_OF_SERVICE || !table.isSelectable) {
      throw new AppError(
        409,
        'TABLE_DISABLED',
        'Enable this table before regenerating its QR code.',
      );
    }

    const issued = await prisma.$transaction((tx) =>
      issueTableQrCodeTx(tx, {
        restaurantId,
        tableId: table.id,
        userId,
        action: 'QR_REGENERATED',
        reason: (req.body as z.infer<typeof qrReasonSchema>).reason ?? 'Manual admin regeneration',
      }),
    );

    const rendered = await renderQrAssets(issued.rawToken);

    res.status(200).json({
      success: true,
      data: {
        id: issued.qrRecord.id,
        tableId: table.id,
        status: issued.qrRecord.status,
        totalScans: 0,
        lastScannedAt: null,
        revokedAt: null,
        createdAt: issued.qrRecord.createdAt.toISOString(),
        ...rendered,
      },
    });
  }),
);

adminQrTablesRouter.post(
  '/tables/:id/qr/revoke',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER),
  validate({ params: uuidParamSchema, body: qrReasonSchema }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.staff!.restaurantId;
    const userId = req.staff!.id;
    const tableId = String(req.params.id);

    const table = await prisma.table.findFirst({
      where: { id: tableId, restaurantId, deletedAt: null },
    });

    if (!table) {
      throw new AppError(404, 'TABLE_NOT_FOUND', 'Table not found');
    }

    const revokedCount = await prisma.$transaction((tx) =>
      revokeTableQrCodesTx(tx, {
        restaurantId,
        tableId: table.id,
        userId,
        reason: (req.body as z.infer<typeof qrReasonSchema>).reason ?? 'Revoked by administrator',
      }),
    );

    res.status(200).json({
      success: true,
      data: {
        tableId: table.id,
        revokedCount,
        status: QrCodeStatus.REVOKED,
      },
    });
  }),
);

adminQrTablesRouter.get(
  '/tables/:id/qr/download',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER, UserRole.WAITER, UserRole.CASHIER),
  validate({ params: uuidParamSchema, query: qrDownloadQuerySchema }),
  asyncHandler(async (req, res) => {
    const format = (req.query.format as 'png' | 'svg') || 'png';
    const file = await getSingleTableQrDownload(
      req.staff!.restaurantId,
      String(req.params.id),
      format,
    );

    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.status(200).send(file.data);
  }),
);

adminQrTablesRouter.post(
  '/tables/:id/close-session',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER, UserRole.WAITER, UserRole.CASHIER),
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.staff!.restaurantId;
    const tableId = String(req.params.id);

    await prisma.$transaction(async (tx) => {
      const table = await tx.table.findFirst({
        where: { id: tableId, restaurantId, deletedAt: null },
      });

      if (!table) {
        throw new AppError(404, 'TABLE_NOT_FOUND', 'Table not found');
      }

      const openSessions = await tx.tableSession.findMany({
        where: {
          tableId: table.id,
          status: { in: [TableSessionStatus.ACTIVE, TableSessionStatus.BILL_REQUESTED] },
        },
        select: { id: true },
      });

      if (openSessions.length > 0) {
        const sessionIds = openSessions.map((s) => s.id);
        await tx.tableSession.updateMany({
          where: { id: { in: sessionIds } },
          data: { status: TableSessionStatus.CLOSED, closedAt: new Date() },
        });
        await tx.guestSession.updateMany({
          where: { tableSessionId: { in: sessionIds }, isActive: true },
          data: { isActive: false },
        });
      }

      if (table.status !== TableStatus.OUT_OF_SERVICE) {
        await tx.table.update({
          where: { id: table.id },
          data: { status: TableStatus.AVAILABLE },
        });
      }

      await recordAuditLog(
        {
          restaurantId,
          userId: req.staff!.id,
          action: 'TABLE_SESSION_CLOSED',
          entityType: 'Table',
          entityId: table.id,
        },
        tx,
      );
    });

    res.status(200).json({ success: true, data: { tableId, status: TableStatus.AVAILABLE } });
  }),
);

adminQrTablesRouter.delete(
  '/tables/:id',
  requireRoles(UserRole.ADMIN, UserRole.MANAGER),
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.staff!.restaurantId;
    const userId = req.staff!.id;
    const tableId = String(req.params.id);

    const existing = await prisma.table.findFirst({
      where: { id: tableId, restaurantId, deletedAt: null },
    });

    if (!existing) {
      throw new AppError(404, 'TABLE_NOT_FOUND', 'Table not found');
    }

    await prisma.$transaction(async (tx) => {
      await lockTableForUpdateTx(tx, existing.id);

      const activeSessions = await tx.tableSession.count({
        where: {
          tableId: existing.id,
          status: { in: [TableSessionStatus.ACTIVE, TableSessionStatus.BILL_REQUESTED] },
        },
      });

      if (activeSessions > 0) {
        throw new AppError(
          409,
          'TABLE_HAS_ACTIVE_SESSION',
          'Close the active table session before deleting this table.',
        );
      }

      await revokeTableQrCodesTx(tx, {
        restaurantId,
        tableId: existing.id,
        userId,
        reason: 'Table deleted by administrator',
      });

      await tx.table.update({
        where: { id: existing.id },
        data: {
          deletedAt: new Date(),
          isSelectable: false,
          status: TableStatus.OUT_OF_SERVICE,
        },
      });

      await recordAuditLog(
        {
          restaurantId,
          userId,
          action: 'TABLE_DELETED',
          entityType: 'Table',
          entityId: existing.id,
          diffJson: { label: existing.label },
        },
        tx,
      );
    });

    res.status(200).json({ success: true, data: { deleted: true } });
  }),
);
