import JSZip from 'jszip';
import jsQR from 'jsqr';
import request from 'supertest';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Currency, Prisma, QrCodeStatus, TableStatus, UserRole } from '@prisma/client';

process.env.NODE_ENV = 'test';
process.env.PORT = '4000';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.DATABASE_URL = 'postgresql://postgres:test@localhost:5432/restaurant_test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-chars-12345';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-chars-12345';
process.env.GUEST_SESSION_SECRET = 'test-guest-secret-minimum-32-chars-123456';

const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const WAITER_ID = '33333333-3333-4333-8333-333333333333';
const TABLE_1_ID = '44444444-4444-4444-8444-444444444444';
const TABLE_2_ID = '55555555-5555-4555-8555-555555555555';

const mockTx = {
  $queryRaw: vi.fn(),
  table: {
    create: vi.fn(),
    update: vi.fn(),
    findFirst: vi.fn(),
  },
  tableQrCode: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  tableSession: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  guestSession: {
    findUnique: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  qrConfig: {
    update: vi.fn(),
  },
  auditLog: {
    create: vi.fn(),
  },
};

const mockPrisma = {
  $connect: vi.fn(),
  $disconnect: vi.fn(),
  $queryRaw: vi.fn(),
  $transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
  user: {
    findUnique: vi.fn(),
  },
  restaurant: {
    findUnique: vi.fn(),
  },
  table: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
  tableQrCode: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
  },
  tableSession: {
    count: vi.fn(),
  },
  guestSession: {
    findUnique: vi.fn(),
  },
};

vi.mock('../src/config/prisma.js', () => ({
  prisma: mockPrisma,
}));

const { createApp } = await import('../src/app.js');
const {
  decryptQrToken,
  encryptQrToken,
  generateTableQrToken,
  hashToken,
  signStaffAccessToken,
  signGuestSessionToken,
} = await import('../src/utils/crypto.js');

function mockAdminAuth() {
  const token = signStaffAccessToken({
    sub: ADMIN_ID,
    restaurantId: RESTAURANT_ID,
    role: UserRole.ADMIN,
    email: 'admin@restaurant.local',
  });
  mockPrisma.user.findUnique.mockResolvedValue({
    id: ADMIN_ID,
    restaurantId: RESTAURANT_ID,
    name: 'Admin',
    email: 'admin@restaurant.local',
    role: UserRole.ADMIN,
    isActive: true,
    deletedAt: null,
  });
  return token;
}

describe('Individual Table QR Security, Lifecycle & Admin Bulk Exports', () => {
  const app = createApp();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('generates distinct cryptographic tokens and binds AES-256-GCM ciphertext with table AAD', () => {
    const tokens = new Set(Array.from({ length: 20 }, () => generateTableQrToken()));
    expect(tokens.size).toBe(20);

    const raw = generateTableQrToken();
    const cipher = encryptQrToken(raw, { restaurantId: RESTAURANT_ID, tableId: TABLE_1_ID });
    expect(cipher).not.toContain(raw);

    const decrypted = decryptQrToken(cipher, { restaurantId: RESTAURANT_ID, tableId: TABLE_1_ID });
    expect(decrypted).toBe(raw);

    // Cross-table ciphertext transplant must fail authentication tag check
    expect(() =>
      decryptQrToken(cipher, { restaurantId: RESTAURANT_ID, tableId: TABLE_2_ID }),
    ).toThrow();
  });

  it('creates a new table with an automatic unique QR code and audit log', async () => {
    const adminToken = mockAdminAuth();
    mockTx.table.create.mockResolvedValueOnce({
      id: TABLE_1_ID,
      restaurantId: RESTAURANT_ID,
      label: 'VIP Booth 1',
      zone: 'Private Lounge',
      capacity: 6,
      status: TableStatus.AVAILABLE,
      isSelectable: true,
      createdAt: new Date(),
    });
    mockTx.tableQrCode.findFirst.mockResolvedValueOnce(null);
    mockTx.tableQrCode.create.mockImplementationOnce(async ({ data }) => ({
      id: 'qr-new-1',
      ...data,
      totalScans: 0,
      createdAt: new Date(),
    }));

    const res = await request(app)
      .post('/api/v1/admin/tables')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ label: 'VIP Booth 1', zone: 'Private Lounge', capacity: 6 });

    expect(res.status).toBe(201);
    expect(res.body.data.qrCode.status).toBe(QrCodeStatus.ACTIVE);
    expect(res.body.data.qrCode.customerUrl).toMatch(/\/dine\?t=/);
    expect(res.body.data.qrCode.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(res.body.data.qrCode.qrSvg).toContain('<svg');
    expect(mockTx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'QR_GENERATED', entityType: 'TableQrCode' }),
      }),
    );
  });

  it('preserves existing permanent QR on generate, blocks regenerate, and allows security revoke', async () => {
    const adminToken = mockAdminAuth();
    const existingToken = generateTableQrToken();
    const encryptedExisting = encryptQrToken(existingToken, {
      restaurantId: RESTAURANT_ID,
      tableId: TABLE_1_ID,
    });

    // 1. Endpoint /qr/regenerate must reject rotation with 410
    const regenRes = await request(app)
      .post(`/api/v1/admin/tables/${TABLE_1_ID}/qr/regenerate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Should be disabled' });

    expect(regenRes.status).toBe(410);
    expect(regenRes.body.error.code).toBe('QR_PERMANENT_NO_REGENERATE');

    // 2. Endpoint /qr/generate returns the exact existing permanent QR without creating or revoking
    mockPrisma.table.findFirst.mockResolvedValueOnce({
      id: TABLE_1_ID,
      restaurantId: RESTAURANT_ID,
      label: 'Table 1',
      status: TableStatus.AVAILABLE,
      isSelectable: true,
      deletedAt: null,
    });
    mockTx.tableQrCode.findFirst.mockResolvedValueOnce({
      id: 'qr-permanent-1',
      restaurantId: RESTAURANT_ID,
      tableId: TABLE_1_ID,
      tokenHash: hashToken(existingToken),
      tokenEncrypted: encryptedExisting,
      status: QrCodeStatus.ACTIVE,
      totalScans: 14,
      lastScannedAt: new Date('2026-12-18T08:00:00Z'),
      createdAt: new Date('2026-12-14T08:00:00Z'),
    });

    const genExistingRes = await request(app)
      .post(`/api/v1/admin/tables/${TABLE_1_ID}/qr/generate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(genExistingRes.status).toBe(200);
    expect(genExistingRes.body.data.id).toBe('qr-permanent-1');
    expect(genExistingRes.body.data.customerUrl).toContain(existingToken);
    expect(genExistingRes.body.data.totalScans).toBe(14);
    expect(mockTx.tableQrCode.create).not.toHaveBeenCalled();
    expect(mockTx.tableQrCode.updateMany).not.toHaveBeenCalled();

    // 3. Exceptional security revoke invalidates token; validation then rejects with 410 QR_REVOKED
    mockPrisma.table.findFirst.mockResolvedValueOnce({
      id: TABLE_1_ID,
      restaurantId: RESTAURANT_ID,
      label: 'Table 1',
      status: TableStatus.AVAILABLE,
      isSelectable: true,
      deletedAt: null,
    });
    mockTx.tableQrCode.findMany.mockResolvedValueOnce([{ id: 'qr-permanent-1' }]);
    mockTx.tableQrCode.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.tableSession.findMany.mockResolvedValueOnce([]);

    const revokeRes = await request(app)
      .post(`/api/v1/admin/tables/${TABLE_1_ID}/qr/revoke`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Physical table card compromised' });

    expect(revokeRes.status).toBe(200);
    expect(revokeRes.body.data.revokedCount).toBe(1);

    mockPrisma.tableQrCode.findUnique.mockResolvedValueOnce({
      id: 'qr-permanent-1',
      status: QrCodeStatus.REVOKED,
      restaurant: { isActive: true },
      table: { status: TableStatus.AVAILABLE, deletedAt: null, isSelectable: true },
    });

    const scanRevokedRes = await request(app).get(`/api/v1/qr/validate/${existingToken}`);
    expect(scanRevokedRes.status).toBe(410);
    expect(scanRevokedRes.body.error.code).toBe('QR_REVOKED');
  });

  it('preserves permanent QR token while blocking guest sessions when table is disabled', async () => {
    const adminToken = mockAdminAuth();
    mockPrisma.table.findFirst.mockResolvedValueOnce({
      id: TABLE_1_ID,
      restaurantId: RESTAURANT_ID,
      label: 'Table 1',
      zone: 'Main Hall',
      capacity: 4,
      status: TableStatus.AVAILABLE,
      isSelectable: true,
      deletedAt: null,
    });
    mockTx.table.update.mockResolvedValueOnce({
      id: TABLE_1_ID,
      restaurantId: RESTAURANT_ID,
      label: 'Table 1',
      zone: 'Main Hall',
      capacity: 4,
      status: TableStatus.OUT_OF_SERVICE,
      isSelectable: false,
    });
    mockTx.tableSession.findMany.mockResolvedValueOnce([{ id: 'ts-1' }]);
    mockTx.guestSession.updateMany.mockResolvedValueOnce({ count: 1 });

    const disableRes = await request(app)
      .patch(`/api/v1/admin/tables/${TABLE_1_ID}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: TableStatus.OUT_OF_SERVICE, isSelectable: false });

    expect(disableRes.status).toBe(200);
    expect(mockTx.tableQrCode.updateMany).not.toHaveBeenCalled();
    expect(mockTx.guestSession.updateMany).toHaveBeenCalled();

    // Guest session middleware rejects orders/session access if table is OUT_OF_SERVICE
    const guestJwt = signGuestSessionToken(
      {
        guestSessionId: 'gs-disabled',
        tableSessionId: 'ts-1',
        tableId: TABLE_1_ID,
        restaurantId: RESTAURANT_ID,
      },
      60,
    );
    mockPrisma.guestSession.findUnique.mockResolvedValueOnce({
      id: 'gs-disabled',
      tableSessionId: 'ts-1',
      tokenHash: hashToken(guestJwt),
      isActive: true,
      expiresAt: new Date(Date.now() + 60_000),
      tableSession: {
        id: 'ts-1',
        status: 'ACTIVE',
        tableId: TABLE_1_ID,
        restaurantId: RESTAURANT_ID,
        table: {
          status: TableStatus.OUT_OF_SERVICE,
          deletedAt: null,
          isSelectable: false,
          qrCodes: [],
        },
      },
    });

    const sessionRes = await request(app)
      .get('/api/v1/qr/session')
      .set('Cookie', [`guest_session=${guestJwt}`]);

    expect(sessionRes.status).toBe(403);
    expect(sessionRes.body.error.code).toBe('TABLE_UNAVAILABLE');
  });

  it('forbids KITCHEN_STAFF from QR admin mutations and downloads bulk ZIP + SVG + PNG + print sheet for ADMIN', async () => {
    const kitchenToken = signStaffAccessToken({
      sub: WAITER_ID,
      restaurantId: RESTAURANT_ID,
      role: UserRole.KITCHEN_STAFF,
      email: 'kitchen@restaurant.local',
    });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: WAITER_ID,
      restaurantId: RESTAURANT_ID,
      name: 'Kitchen',
      email: 'kitchen@restaurant.local',
      role: UserRole.KITCHEN_STAFF,
      isActive: true,
      deletedAt: null,
    });

    const forbidden = await request(app)
      .post(`/api/v1/admin/tables/${TABLE_1_ID}/qr/regenerate`)
      .set('Authorization', `Bearer ${kitchenToken}`)
      .send({});
    expect(forbidden.status).toBe(403);

    const adminToken = mockAdminAuth();
    const raw1 = generateTableQrToken();
    const raw2 = generateTableQrToken();
    const enc1 = encryptQrToken(raw1, { restaurantId: RESTAURANT_ID, tableId: TABLE_1_ID });
    const enc2 = encryptQrToken(raw2, { restaurantId: RESTAURANT_ID, tableId: TABLE_2_ID });

    mockPrisma.restaurant.findUnique.mockResolvedValueOnce({
      name: 'Spice Garden Bistro',
      slug: 'spice-garden-bistro',
    });
    mockPrisma.table.findMany.mockResolvedValueOnce([
      {
        id: TABLE_1_ID,
        label: 'Table 1',
        zone: 'Main Hall',
        capacity: 2,
        qrCodes: [{ id: 'q1', tokenEncrypted: enc1 }],
      },
      {
        id: TABLE_2_ID,
        label: 'Table 2',
        zone: 'Window',
        capacity: 4,
        qrCodes: [{ id: 'q2', tokenEncrypted: enc2 }],
      },
    ]);

    const zipRes = await request(app)
      .get('/api/v1/admin/qr/bulk-download?format=all')
      .set('Authorization', `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    expect(zipRes.status).toBe(200);
    expect(zipRes.headers['content-type']).toContain('application/zip');
    const zip = await JSZip.loadAsync(zipRes.body as Buffer);
    expect(Object.keys(zip.files)).toEqual(
      expect.arrayContaining([
        'png/Table_1-qr.png',
        'svg/Table_1-qr.svg',
        'png/Table_2-qr.png',
        'svg/Table_2-qr.svg',
        'table-qr-links.txt',
      ]),
    );

    // Single SVG download (Supertest stores non-JSON image/* payloads in Buffer res.body)
    mockPrisma.table.findFirst.mockResolvedValueOnce({
      id: TABLE_1_ID,
      label: 'Table 1',
      qrCodes: [{ id: 'q1', tokenEncrypted: enc1 }],
    });
    const svgRes = await request(app)
      .get(`/api/v1/admin/tables/${TABLE_1_ID}/qr/download?format=svg`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers['content-type']).toContain('image/svg+xml');
    const svgBody = Buffer.isBuffer(svgRes.body) ? svgRes.body.toString('utf8') : svgRes.text;
    expect(svgBody).toContain('<svg');
    expect(svgBody).toContain('data:image/jpeg;base64,');
    expect(svgBody).toContain('fill="#FFFFFF"');

    // Single PNG download + cryptographic Level H camera decodability check with centered FoodForest logo
    mockPrisma.table.findFirst.mockResolvedValueOnce({
      id: TABLE_1_ID,
      label: 'Table 1',
      qrCodes: [{ id: 'q1', tokenEncrypted: enc1 }],
    });
    const pngRes = await request(app)
      .get(`/api/v1/admin/tables/${TABLE_1_ID}/qr/download?format=png`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers['content-type']).toContain('image/png');
    expect(Buffer.isBuffer(pngRes.body)).toBe(true);
    expect((pngRes.body as Buffer).subarray(0, 4).toString('hex')).toBe('89504e47');

    const rawPng = await sharp(pngRes.body as Buffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const decodedPng = jsQR(
      new Uint8ClampedArray(rawPng.data),
      rawPng.info.width,
      rawPng.info.height,
    );
    expect(decodedPng?.data).toContain(`/dine?t=${raw1}`);

    // Bulk ZIP PNG must also decode cleanly with centered logo
    const zipPngBytes = await zip.file('png/Table_1-qr.png')!.async('nodebuffer');
    const rawZipPng = await sharp(zipPngBytes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const decodedZipPng = jsQR(
      new Uint8ClampedArray(rawZipPng.data),
      rawZipPng.info.width,
      rawZipPng.info.height,
    );
    expect(decodedZipPng?.data).toContain(`/dine?t=${raw1}`);

    // Print sheet payload
    mockPrisma.restaurant.findUnique.mockResolvedValueOnce({
      name: 'FoodForest',
      address: 'MG Road',
      phone: '+91 90000 00000',
    });
    mockPrisma.table.findMany.mockResolvedValueOnce([
      {
        id: TABLE_1_ID,
        label: 'Table 1',
        zone: 'Main Hall',
        capacity: 2,
        status: TableStatus.AVAILABLE,
        qrCodes: [{ id: 'q1', tokenEncrypted: enc1 }],
      },
    ]);
    const sheetRes = await request(app)
      .get('/api/v1/admin/qr/print-sheet')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(sheetRes.status).toBe(200);
    expect(sheetRes.body.data.restaurant.name).toBe('FoodForest');
    expect(sheetRes.body.data.cards).toHaveLength(1);
    expect(sheetRes.body.data.cards[0].label).toBe('Table 1');
    expect(sheetRes.body.data.cards[0].qrSvg).toContain('<svg');
    expect(sheetRes.body.data.cards[0].qrSvg).toContain('data:image/jpeg;base64,');
  });
});
