import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { Prisma, QrCodeStatus, TableSessionStatus, TableStatus } from '@prisma/client';
import { env } from '../../config/env.js';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../middleware/error.middleware.js';
import { recordAuditLog } from '../../utils/audit.js';
import { isStripeTestModeEnabled } from '../payments/stripe-payment.service.js';
import {
  decryptQrToken,
  encryptQrToken,
  generateTableQrToken,
  hashMetadata,
  hashToken,
  signGuestSessionToken,
  verifyGuestSessionToken,
} from '../../utils/crypto.js';

type TxOrClient = Prisma.TransactionClient | typeof prisma;

const DEFAULT_MAX_GUESTS_PER_TABLE = 8;
const DEFAULT_SESSION_TTL_MINUTES = 180;

export function getPrimaryCustomerBaseUrl(): string {
  const firstOrigin = env.CORS_ORIGIN.split(',')[0]?.trim() || 'http://localhost:5173';
  return firstOrigin.replace(/\/+$/, '');
}

export function buildCustomerQrUrl(rawToken: string): string {
  return `${getPrimaryCustomerBaseUrl()}/dine?t=${encodeURIComponent(rawToken)}`;
}

export function sanitizeTableFilename(label: string): string {
  const cleaned = label.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'table';
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const LOGO_CANDIDATE_PATHS = [
  path.resolve(MODULE_DIR, '../../../assets/foodforest-logo.jpg'),
  path.resolve(process.cwd(), 'assets/foodforest-logo.jpg'),
  path.resolve(process.cwd(), 'server/assets/foodforest-logo.jpg'),
  path.resolve(process.cwd(), 'client/public/foodforest-logo.jpg'),
  path.resolve(process.cwd(), '../client/public/foodforest-logo.jpg'),
];

const QR_DARK_HEX = '#111111';
const QR_LIGHT_HEX = '#FFFFFF';
const QR_QUIET_MARGIN = 4;
const QR_ERROR_CORRECTION = 'H' as const;
const QR_PREVIEW_WIDTH = 512;
const QR_DOWNLOAD_PNG_WIDTH = 768;
// Level H recovers up to 30% of codewords; keeping white border at 22.5% and logo at 18.5%
// preserves clean scan margins on mobile cameras across all densities.
const QR_BADGE_DIAMETER_RATIO = 0.225;
const QR_LOGO_DIAMETER_RATIO = 0.185;

interface BrandedLogoBadge {
  buffer: Buffer;
  base64: string;
}

let cachedLogoBadgePromise: Promise<BrandedLogoBadge | null> | null = null;

function resolveFoodForestLogoPath(): string | null {
  for (const candidate of LOGO_CANDIDATE_PATHS) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function getFoodForestLogoBadge(): Promise<BrandedLogoBadge | null> {
  if (!cachedLogoBadgePromise) {
    cachedLogoBadgePromise = (async () => {
      const logoPath = resolveFoodForestLogoPath();
      if (!logoPath) {
        return null;
      }
      const metadata = await sharp(logoPath).metadata();
      const imgWidth = metadata.width ?? 1535;
      const imgHeight = metadata.height ?? 1024;
      const cropWidth = Math.min(imgWidth, Math.round(imgHeight * 1.25));
      const artCenterX = Math.round(imgWidth * 0.4945);
      const extractLeft = Math.max(0, Math.min(imgWidth - cropWidth, artCenterX - Math.round(cropWidth / 2)));

      const buffer = await sharp(logoPath)
        .extract({
          left: extractLeft,
          top: 0,
          width: cropWidth,
          height: imgHeight,
        })
        .resize(244, 244, {
          fit: 'contain',
          background: { r: 0, g: 0, b: 0, alpha: 1 },
        })
        .extend({
          top: 6,
          bottom: 6,
          left: 6,
          right: 6,
          background: { r: 0, g: 0, b: 0, alpha: 1 },
        })
        .jpeg({ quality: 92 })
        .toBuffer();

      return {
        buffer,
        base64: buffer.toString('base64'),
      };
    })().catch((error) => {
      cachedLogoBadgePromise = null;
      throw error;
    });
  }

  return cachedLogoBadgePromise;
}

async function renderBrandedQrPng(customerUrl: string, width: number): Promise<Buffer> {
  const qrBuffer = await QRCode.toBuffer(customerUrl, {
    width,
    margin: QR_QUIET_MARGIN,
    errorCorrectionLevel: QR_ERROR_CORRECTION,
    color: { dark: QR_DARK_HEX, light: QR_LIGHT_HEX },
  });

  const badge = await getFoodForestLogoBadge();
  if (!badge) {
    return qrBuffer;
  }

  const badgePx = Math.round(width * QR_BADGE_DIAMETER_RATIO);
  const logoPx = Math.round(width * QR_LOGO_DIAMETER_RATIO);
  const logoRadius = logoPx / 2;
  const badgeRadius = badgePx / 2;

  const circleMaskSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${logoPx}" height="${logoPx}"><circle cx="${logoRadius}" cy="${logoRadius}" r="${logoRadius}" fill="#FFFFFF"/></svg>`,
  );
  const whiteBadgeSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${badgePx}" height="${badgePx}"><circle cx="${badgeRadius}" cy="${badgeRadius}" r="${badgeRadius}" fill="${QR_LIGHT_HEX}"/></svg>`,
  );

  const circularLogoBuffer = await sharp(badge.buffer)
    .resize(logoPx, logoPx)
    .composite([{ input: circleMaskSvg, blend: 'dest-in' }])
    .png()
    .toBuffer();

  return sharp(qrBuffer)
    .composite([
      { input: whiteBadgeSvg, gravity: 'center' },
      { input: circularLogoBuffer, gravity: 'center' },
    ])
    .png()
    .toBuffer();
}

async function renderBrandedQrSvg(customerUrl: string): Promise<string> {
  const baseSvg = await QRCode.toString(customerUrl, {
    type: 'svg',
    width: QR_PREVIEW_WIDTH,
    margin: QR_QUIET_MARGIN,
    errorCorrectionLevel: QR_ERROR_CORRECTION,
    color: { dark: QR_DARK_HEX, light: QR_LIGHT_HEX },
  });

  const badge = await getFoodForestLogoBadge();
  if (!badge) {
    return baseSvg;
  }

  const viewBoxMatch = baseSvg.match(/viewBox="0\s+0\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)"/i);
  const viewBoxSize = viewBoxMatch ? Number(viewBoxMatch[1]) : 49;
  const cx = viewBoxSize / 2;
  const cy = viewBoxSize / 2;
  const badgeRadius = (viewBoxSize * QR_BADGE_DIAMETER_RATIO) / 2;
  const logoRadius = (viewBoxSize * QR_LOGO_DIAMETER_RATIO) / 2;
  const logoDiameter = logoRadius * 2;
  const logoX = cx - logoRadius;
  const logoY = cy - logoRadius;
  const clipId = `ff-qr-logo-${hashToken(customerUrl).slice(0, 10)}`;

  const overlay = [
    `<defs><clipPath id="${clipId}"><circle cx="${cx.toFixed(3)}" cy="${cy.toFixed(3)}" r="${logoRadius.toFixed(3)}"/></clipPath></defs>`,
    `<circle cx="${cx.toFixed(3)}" cy="${cy.toFixed(3)}" r="${badgeRadius.toFixed(3)}" fill="${QR_LIGHT_HEX}"/>`,
    `<image href="data:image/jpeg;base64,${badge.base64}" x="${logoX.toFixed(3)}" y="${logoY.toFixed(3)}" width="${logoDiameter.toFixed(3)}" height="${logoDiameter.toFixed(3)}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clipId})"/>`,
  ].join('');

  return baseSvg.replace('</svg>', `${overlay}</svg>`);
}

export async function renderQrAssets(rawToken: string): Promise<{
  customerUrl: string;
  qrDataUrl: string;
  qrSvg: string;
}> {
  const customerUrl = buildCustomerQrUrl(rawToken);
  const [pngBuffer, qrSvg] = await Promise.all([
    renderBrandedQrPng(customerUrl, QR_PREVIEW_WIDTH),
    renderBrandedQrSvg(customerUrl),
  ]);

  return {
    customerUrl,
    qrDataUrl: `data:image/png;base64,${pngBuffer.toString('base64')}`,
    qrSvg,
  };
}

export async function renderQrPngBuffer(rawToken: string): Promise<Buffer> {
  const customerUrl = buildCustomerQrUrl(rawToken);
  return renderBrandedQrPng(customerUrl, QR_DOWNLOAD_PNG_WIDTH);
}

function assertValidTableQrRecord(qrRecord: {
  status: QrCodeStatus;
  restaurant: { isActive: boolean };
  table: { status: TableStatus; deletedAt: Date | null; isSelectable: boolean };
} | null): asserts qrRecord is NonNullable<typeof qrRecord> {
  if (!qrRecord) {
    throw new AppError(404, 'QR_NOT_FOUND', 'Invalid QR code. Please scan the QR placed on your table.');
  }
  if (qrRecord.status !== QrCodeStatus.ACTIVE) {
    throw new AppError(
      410,
      'QR_REVOKED',
      'This table QR code has been revoked or replaced. Please ask a staff member for the active QR.',
    );
  }
  if (!qrRecord.restaurant.isActive) {
    throw new AppError(403, 'RESTAURANT_INACTIVE', 'This restaurant is currently unavailable.');
  }
  if (
    qrRecord.table.deletedAt !== null ||
    qrRecord.table.status === TableStatus.OUT_OF_SERVICE ||
    !qrRecord.table.isSelectable
  ) {
    throw new AppError(
      403,
      'TABLE_UNAVAILABLE',
      'This table is currently disabled or out of service. Please ask a staff member.',
    );
  }
}

function getCurrentPaymentMode() {
  return isStripeTestModeEnabled() ? ('CASH_OR_CARD_TEST' as const) : ('CASH_ONLY' as const);
}

export async function validateTableQrToken(rawToken: string) {
  const tokenHash = hashToken(rawToken.trim());

  const qrRecord = await prisma.tableQrCode.findUnique({
    where: { tokenHash },
    include: {
      restaurant: {
        select: {
          name: true,
          currency: true,
          taxRate: true,
          serviceChargeRate: true,
          isActive: true,
        },
      },
      table: {
        select: {
          label: true,
          zone: true,
          capacity: true,
          status: true,
          deletedAt: true,
          isSelectable: true,
        },
      },
    },
  });

  assertValidTableQrRecord(qrRecord);

  return {
    restaurant: {
      name: qrRecord.restaurant.name,
      currency: qrRecord.restaurant.currency,
      taxRate: Number(qrRecord.restaurant.taxRate),
      serviceChargeRate: Number(qrRecord.restaurant.serviceChargeRate),
    },
    table: {
      label: qrRecord.table.label,
      zone: qrRecord.table.zone,
      capacity: qrRecord.table.capacity,
      status: qrRecord.table.status,
    },
    qrStatus: qrRecord.status,
    paymentMode: getCurrentPaymentMode(),
  };
}

export async function bindGuestToTableByQrToken(input: {
  token: string;
  ip?: string;
  userAgent?: string;
  existingGuestToken?: string;
}) {
  const tokenHash = hashToken(input.token.trim());
  const now = new Date();

  const initialQrRecord = await prisma.tableQrCode.findUnique({
    where: { tokenHash },
    include: {
      restaurant: {
        include: {
          qrConfig: true,
        },
      },
      table: true,
    },
  });

  assertValidTableQrRecord(initialQrRecord);

  const sessionTtlMinutes =
    initialQrRecord.restaurant.qrConfig?.sessionTtlMinutes ?? DEFAULT_SESSION_TTL_MINUTES;
  const maxGuestsPerTable =
    initialQrRecord.restaurant.qrConfig?.maxGuestsPerTable ?? DEFAULT_MAX_GUESTS_PER_TABLE;

  const result = await prisma.$transaction(async (tx) => {
    // Serialize session creation / guest count enforcement per table
    if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
      await tx.$queryRaw`SELECT id FROM "Table" WHERE id = ${initialQrRecord.tableId} FOR UPDATE`;
    }

    // Re-read inside transaction to protect against concurrent revoke/disable
    const qrRecord = await tx.tableQrCode.findUnique({
      where: { tokenHash },
      include: {
        restaurant: { select: { id: true, name: true, currency: true, taxRate: true, serviceChargeRate: true, isActive: true } },
        table: true,
      },
    });
    assertValidTableQrRecord(qrRecord);

    // Reuse valid active guest session if caller already holds a valid cookie for this exact table
    if (input.existingGuestToken) {
      try {
        const verified = verifyGuestSessionToken(input.existingGuestToken);
        const existingHash = hashToken(input.existingGuestToken);
        const existingGuest = await tx.guestSession.findUnique({
          where: { tokenHash: existingHash },
          include: {
            tableSession: { select: { id: true, status: true, tableId: true } },
          },
        });

        if (
          existingGuest &&
          existingGuest.isActive &&
          existingGuest.expiresAt > now &&
          existingGuest.tableSession.status !== 'CLOSED'
        ) {
          if (
            verified.tableId === qrRecord.tableId &&
            existingGuest.tableSession.tableId === qrRecord.tableId
          ) {
            return {
              signedToken: input.existingGuestToken,
              expiresAt: existingGuest.expiresAt,
              session: {
                guestSessionId: existingGuest.id,
                tableSessionId: existingGuest.tableSessionId,
                table: {
                  id: qrRecord.table.id,
                  label: qrRecord.table.label,
                  zone: qrRecord.table.zone,
                },
                restaurant: {
                  id: qrRecord.restaurant.id,
                  name: qrRecord.restaurant.name,
                  currency: qrRecord.restaurant.currency,
                },
                paymentMode: getCurrentPaymentMode(),
                expiresAt: existingGuest.expiresAt.toISOString(),
              },
            };
          }

          // Caller scanned a different table's physical QR code: deactivate prior session token
          await tx.guestSession.update({
            where: { id: existingGuest.id },
            data: { isActive: false },
          });
        }
      } catch {
        // Ignore invalid/expired pre-existing cookie and bind a clean session
      }
    }

    let tableSession = await tx.tableSession.findFirst({
      where: {
        tableId: qrRecord.table.id,
        status: { in: [TableSessionStatus.ACTIVE, TableSessionStatus.BILL_REQUESTED] },
      },
      orderBy: { openedAt: 'desc' },
    });

    if (!tableSession) {
      tableSession = await tx.tableSession.create({
        data: {
          restaurantId: qrRecord.restaurant.id,
          tableId: qrRecord.table.id,
          status: TableSessionStatus.ACTIVE,
        },
      });
    }

    const activeGuestCount = await tx.guestSession.count({
      where: {
        tableSessionId: tableSession.id,
        isActive: true,
        expiresAt: { gt: now },
      },
    });

    if (activeGuestCount >= maxGuestsPerTable) {
      throw new AppError(
        409,
        'TABLE_GUEST_LIMIT_REACHED',
        `This table already has the maximum of ${maxGuestsPerTable} active guest sessions.`,
      );
    }

    if (qrRecord.table.status === TableStatus.AVAILABLE) {
      await tx.table.update({
        where: { id: qrRecord.table.id },
        data: { status: TableStatus.OCCUPIED },
      });
    }

    const expiresAt = new Date(now.getTime() + sessionTtlMinutes * 60 * 1000);
    const placeholderHash = hashToken(`pending-${qrRecord.table.id}-${Date.now()}-${Math.random()}`);

    const guestSession = await tx.guestSession.create({
      data: {
        tableSessionId: tableSession.id,
        tokenHash: placeholderHash,
        userAgentHash: hashMetadata(input.userAgent),
        ipHash: hashMetadata(input.ip),
        expiresAt,
      },
    });

    const signedToken = signGuestSessionToken(
      {
        guestSessionId: guestSession.id,
        tableSessionId: tableSession.id,
        tableId: qrRecord.table.id,
        restaurantId: qrRecord.restaurant.id,
      },
      sessionTtlMinutes,
    );

    await tx.guestSession.update({
      where: { id: guestSession.id },
      data: { tokenHash: hashToken(signedToken) },
    });

    await tx.tableQrCode.update({
      where: { id: qrRecord.id },
      data: {
        totalScans: { increment: 1 },
        lastScannedAt: now,
      },
    });

    if (initialQrRecord.restaurant.qrConfig) {
      await tx.qrConfig.update({
        where: { id: initialQrRecord.restaurant.qrConfig.id },
        data: {
          totalScans: { increment: 1 },
          lastScannedAt: now,
        },
      });
    }

    return {
      signedToken,
      expiresAt,
      session: {
        guestSessionId: guestSession.id,
        tableSessionId: tableSession.id,
        table: {
          id: qrRecord.table.id,
          label: qrRecord.table.label,
          zone: qrRecord.table.zone,
        },
        restaurant: {
          id: qrRecord.restaurant.id,
          name: qrRecord.restaurant.name,
          currency: qrRecord.restaurant.currency,
        },
        paymentMode: getCurrentPaymentMode(),
        expiresAt: expiresAt.toISOString(),
      },
    };
  });

  return result;
}

export async function getGuestSessionDetails(guestSessionId: string) {
  const session = await prisma.guestSession.findUnique({
    where: { id: guestSessionId },
    include: {
      tableSession: {
        include: {
          table: {
            include: {
              qrCodes: {
                where: { status: QrCodeStatus.ACTIVE },
                take: 1,
                select: { id: true, status: true },
              },
            },
          },
          restaurant: {
            select: {
              id: true,
              name: true,
              currency: true,
              taxRate: true,
              serviceChargeRate: true,
            },
          },
        },
      },
    },
  });

  if (!session || !session.isActive || session.tableSession.status === 'CLOSED') {
    throw new AppError(401, 'GUEST_SESSION_EXPIRED', 'Guest table session is no longer active');
  }

  const { table, restaurant } = session.tableSession;
  if (table.deletedAt !== null || table.status === TableStatus.OUT_OF_SERVICE || !table.isSelectable) {
    throw new AppError(403, 'TABLE_UNAVAILABLE', 'This table is currently disabled or unavailable.');
  }
  if (table.qrCodes.length === 0) {
    throw new AppError(401, 'GUEST_SESSION_REVOKED', 'This table QR code has been revoked.');
  }

  return {
    guestSessionId: session.id,
    tableSessionId: session.tableSessionId,
    table: {
      id: table.id,
      label: table.label,
      zone: table.zone,
    },
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      currency: restaurant.currency,
    },
    paymentMode: getCurrentPaymentMode(),
    expiresAt: session.expiresAt.toISOString(),
    qrStatus: QrCodeStatus.ACTIVE,
  };
}

export async function lockTableForUpdateTx(tx: TxOrClient, tableId: string): Promise<void> {
  if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
    await tx.$queryRaw`SELECT id FROM "Table" WHERE id = ${tableId} FOR UPDATE`;
  }
}

export async function issueTableQrCodeTx(
  tx: TxOrClient,
  input: {
    restaurantId: string;
    tableId: string;
    userId: string;
    action: 'QR_GENERATED';
    reason?: string;
  },
) {
  await lockTableForUpdateTx(tx, input.tableId);

  // Permanent QR invariant: preserve an already-ACTIVE table QR and never replace or rotate it.
  const existingActive = await tx.tableQrCode.findFirst?.({
    where: {
      tableId: input.tableId,
      status: QrCodeStatus.ACTIVE,
    },
    orderBy: { createdAt: 'desc' },
  });

  if (existingActive) {
    const rawToken = decryptQrToken(existingActive.tokenEncrypted, {
      restaurantId: input.restaurantId,
      tableId: input.tableId,
    });
    return { qrRecord: existingActive, rawToken, created: false };
  }

  const rawToken = generateTableQrToken();
  const created = await tx.tableQrCode.create({
    data: {
      restaurantId: input.restaurantId,
      tableId: input.tableId,
      tokenHash: hashToken(rawToken),
      tokenEncrypted: encryptQrToken(rawToken, {
        restaurantId: input.restaurantId,
        tableId: input.tableId,
      }),
      status: QrCodeStatus.ACTIVE,
      createdByUserId: input.userId,
    },
  });

  await recordAuditLog(
    {
      restaurantId: input.restaurantId,
      userId: input.userId,
      action: input.action,
      entityType: 'TableQrCode',
      entityId: created.id,
      diffJson: {
        tableId: input.tableId,
        ...(input.reason ? { reason: input.reason } : {}),
      },
    },
    tx,
  );

  return { qrRecord: created, rawToken, created: true };
}

export async function revokeTableQrCodesTx(
  tx: TxOrClient,
  input: {
    restaurantId: string;
    tableId: string;
    userId: string;
    reason?: string;
  },
) {
  await lockTableForUpdateTx(tx, input.tableId);
  const now = new Date();
  const activeQrs = await tx.tableQrCode.findMany({
    where: {
      restaurantId: input.restaurantId,
      tableId: input.tableId,
      status: QrCodeStatus.ACTIVE,
    },
    select: { id: true },
  });

  if (activeQrs.length === 0) {
    return 0;
  }

  await tx.tableQrCode.updateMany({
    where: {
      id: { in: activeQrs.map((q) => q.id) },
      status: QrCodeStatus.ACTIVE,
    },
    data: {
      status: QrCodeStatus.REVOKED,
      revokedByUserId: input.userId,
      revokedAt: now,
    },
  });

  // Deactivate existing guest sessions tied to this table so revoked QR access stops immediately
  const openSessions = await tx.tableSession.findMany({
    where: {
      tableId: input.tableId,
      status: { in: [TableSessionStatus.ACTIVE, TableSessionStatus.BILL_REQUESTED] },
    },
    select: { id: true },
  });

  if (openSessions.length > 0) {
    await tx.guestSession.updateMany({
      where: {
        tableSessionId: { in: openSessions.map((s) => s.id) },
        isActive: true,
      },
      data: { isActive: false },
    });
  }

  for (const q of activeQrs) {
    await recordAuditLog(
      {
        restaurantId: input.restaurantId,
        userId: input.userId,
        action: 'QR_REVOKED',
        entityType: 'TableQrCode',
        entityId: q.id,
        diffJson: {
          tableId: input.tableId,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      },
      tx,
    );
  }

  return activeQrs.length;
}

export async function listTablesWithQr(restaurantId: string) {
  const tables = await prisma.table.findMany({
    where: { restaurantId, deletedAt: null },
    orderBy: { label: 'asc' },
    include: {
      sessions: {
        where: { status: { in: [TableSessionStatus.ACTIVE, TableSessionStatus.BILL_REQUESTED] } },
        select: { id: true, status: true, openedAt: true },
      },
      qrCodes: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: {
          id: true,
          tokenEncrypted: true,
          status: true,
          totalScans: true,
          lastScannedAt: true,
          revokedAt: true,
          createdAt: true,
        },
      },
    },
  });

  return Promise.all(
    tables.map(async (table) => {
      const latestQr = table.qrCodes[0] ?? null;
      let qrDetails: {
        id: string;
        status: QrCodeStatus;
        totalScans: number;
        lastScannedAt: string | null;
        revokedAt: string | null;
        createdAt: string;
        customerUrl: string | null;
        qrDataUrl: string | null;
        qrSvg: string | null;
      } | null = null;

      if (latestQr) {
        let rendered: { customerUrl: string; qrDataUrl: string; qrSvg: string } | null = null;
        if (latestQr.status === QrCodeStatus.ACTIVE) {
          const rawToken = decryptQrToken(latestQr.tokenEncrypted, {
            restaurantId,
            tableId: table.id,
          });
          rendered = await renderQrAssets(rawToken);
        }

        qrDetails = {
          id: latestQr.id,
          status: latestQr.status,
          totalScans: latestQr.totalScans,
          lastScannedAt: latestQr.lastScannedAt ? latestQr.lastScannedAt.toISOString() : null,
          revokedAt: latestQr.revokedAt ? latestQr.revokedAt.toISOString() : null,
          createdAt: latestQr.createdAt.toISOString(),
          customerUrl: rendered?.customerUrl ?? null,
          qrDataUrl: rendered?.qrDataUrl ?? null,
          qrSvg: rendered?.qrSvg ?? null,
        };
      }

      return {
        id: table.id,
        label: table.label,
        zone: table.zone,
        capacity: table.capacity,
        status: table.status,
        isSelectable: table.isSelectable,
        createdAt: table.createdAt.toISOString(),
        sessions: table.sessions,
        qrCode: qrDetails,
      };
    }),
  );
}

export async function getSingleTableQrDownload(
  restaurantId: string,
  tableId: string,
  format: 'png' | 'svg',
) {
  const table = await prisma.table.findFirst({
    where: { id: tableId, restaurantId, deletedAt: null },
    include: {
      qrCodes: {
        where: { status: QrCodeStatus.ACTIVE },
        take: 1,
      },
    },
  });

  if (!table) {
    throw new AppError(404, 'TABLE_NOT_FOUND', 'Table not found');
  }

  const activeQr = table.qrCodes[0];
  if (!activeQr) {
    throw new AppError(404, 'ACTIVE_QR_NOT_FOUND', 'This table does not have an active QR code. Generate one first.');
  }

  const rawToken = decryptQrToken(activeQr.tokenEncrypted, {
    restaurantId,
    tableId: table.id,
  });

  const safeName = sanitizeTableFilename(table.label);

  if (format === 'svg') {
    const { qrSvg } = await renderQrAssets(rawToken);
    return {
      contentType: 'image/svg+xml; charset=utf-8',
      filename: `${safeName}-qr.svg`,
      data: Buffer.from(qrSvg, 'utf8'),
    };
  }

  const pngBuffer = await renderQrPngBuffer(rawToken);
  return {
    contentType: 'image/png',
    filename: `${safeName}-qr.png`,
    data: pngBuffer,
  };
}

export async function buildBulkTableQrZip(
  restaurantId: string,
  format: 'all' | 'png' | 'svg',
) {
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { name: true, slug: true },
  });

  const tables = await prisma.table.findMany({
    where: { restaurantId, deletedAt: null },
    orderBy: { label: 'asc' },
    include: {
      qrCodes: {
        where: { status: QrCodeStatus.ACTIVE },
        take: 1,
      },
    },
  });

  const zip = new JSZip();
  const manifestLines: string[] = [
    `${restaurant?.name ?? 'Restaurant'} - Individual Table QR Codes`,
    `Generated At: ${new Date().toISOString()}`,
    '',
  ];
  let includedCount = 0;

  for (const table of tables) {
    const activeQr = table.qrCodes[0];
    if (!activeQr) continue;

    const rawToken = decryptQrToken(activeQr.tokenEncrypted, {
      restaurantId,
      tableId: table.id,
    });
    const safeName = sanitizeTableFilename(table.label);
    const customerUrl = buildCustomerQrUrl(rawToken);

    if (format === 'all' || format === 'png') {
      const pngBuffer = await renderQrPngBuffer(rawToken);
      zip.file(`png/${safeName}-qr.png`, pngBuffer);
    }

    if (format === 'all' || format === 'svg') {
      const { qrSvg } = await renderQrAssets(rawToken);
      zip.file(`svg/${safeName}-qr.svg`, qrSvg);
    }

    manifestLines.push(`${table.label} (${table.zone}, Seats ${table.capacity}) -> ${customerUrl}`);
    includedCount += 1;
  }

  if (includedCount === 0) {
    throw new AppError(404, 'NO_ACTIVE_QRS', 'No tables currently have an active QR code to download.');
  }

  zip.file('table-qr-links.txt', manifestLines.join('\n'));
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const zipSlug = sanitizeTableFilename(restaurant?.slug ?? 'restaurant');

  return {
    buffer,
    filename: `${zipSlug}-table-qr-codes.zip`,
    tableCount: includedCount,
  };
}

export async function getPrintableQrSheet(restaurantId: string) {
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { name: true, address: true, phone: true },
  });

  if (!restaurant) {
    throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
  }

  const tables = await prisma.table.findMany({
    where: { restaurantId, deletedAt: null },
    orderBy: { label: 'asc' },
    include: {
      qrCodes: {
        where: { status: QrCodeStatus.ACTIVE },
        take: 1,
      },
    },
  });

  const cards = [];
  for (const table of tables) {
    const activeQr = table.qrCodes[0];
    if (!activeQr) continue;
    const rawToken = decryptQrToken(activeQr.tokenEncrypted, {
      restaurantId,
      tableId: table.id,
    });
    const { customerUrl, qrSvg } = await renderQrAssets(rawToken);
    cards.push({
      tableId: table.id,
      label: table.label,
      zone: table.zone,
      capacity: table.capacity,
      status: table.status,
      qrId: activeQr.id,
      customerUrl,
      qrSvg,
    });
  }

  return {
    restaurant,
    generatedAt: new Date().toISOString(),
    cards,
  };
}
