import bcrypt from 'bcryptjs';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BillStatus,
  Currency,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  QrCodeStatus,
  TableStatus,
  UserRole,
} from '@prisma/client';

// Set safe test-only environment before importing app/env
process.env.NODE_ENV = 'test';
process.env.PORT = '4000';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.DATABASE_URL = 'postgresql://postgres:test@localhost:5432/restaurant_test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-chars-12345';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-chars-12345';
process.env.GUEST_SESSION_SECRET = 'test-guest-secret-minimum-32-chars-123456';
process.env.STRIPE_SECRET_KEY = '';
process.env.STRIPE_PUBLISHABLE_KEY = '';
process.env.STRIPE_WEBHOOK_SECRET = '';

const mockTx = {
  staffRefreshToken: {
    updateMany: vi.fn(),
    create: vi.fn(),
  },
  user: {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  auditLog: {
    create: vi.fn(),
  },
  tableSession: {
    findFirst: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  table: {
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  guestSession: {
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    findUnique: vi.fn(),
  },
  tableQrCode: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  qrConfig: {
    update: vi.fn(),
  },
  payment: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    findUniqueOrThrow: vi.fn(),
  },
  bill: {
    count: vi.fn(),
    update: vi.fn(),
  },
};

const mockPrisma = {
  $connect: vi.fn(),
  $disconnect: vi.fn(),
  $queryRaw: vi.fn(),
  $transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
  user: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  staffRefreshToken: {
    create: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  qrConfig: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  tableQrCode: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
  table: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
  },
  guestSession: {
    findUnique: vi.fn(),
  },
  bill: {
    findFirst: vi.fn(),
  },
  order: {
    findFirst: vi.fn(),
  },
  payment: {
    findMany: vi.fn(),
    create: vi.fn(),
    findFirst: vi.fn(),
  },
};

vi.mock('../src/config/prisma.js', () => ({
  prisma: mockPrisma,
}));

const { createApp } = await import('../src/app.js');
const { parseEnv } = await import('../src/config/env.js');
const { signStaffAccessToken, hashToken } = await import('../src/utils/crypto.js');

const app = createApp();

const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const WAITER_ID = '33333333-3333-4333-8333-333333333333';
const TABLE_ID = '44444444-4444-4444-8444-444444444444';
const BILL_ID = '55555555-5555-4555-8555-555555555555';
const ORDER_ID = '66666666-6666-4666-8666-666666666666';
const PAYMENT_ID = '77777777-7777-4777-8777-777777777777';

let adminPasswordHash: string;

beforeAll(async () => {
  adminPasswordHash = await bcrypt.hash('StrongPass123!', 10);
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Environment & Healthcheck', () => {
  it('fails fast when required env secrets are too short or missing', () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://localhost/test',
        JWT_ACCESS_SECRET: 'short',
      }),
    ).toThrow(/Invalid environment configuration/);
  });

  it('GET /api/v1/health returns 200 when PostgreSQL is reachable', async () => {
    mockPrisma.$queryRaw.mockResolvedValueOnce([{ '?column?': 1 }]);
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.database).toBe('connected');
    expect(res.body.data.currency).toBe('INR');
    expect(res.body.data.paymentMode).toBe('CASH_ONLY');
  });

  it('GET / returns 200 status info and disallowed CORS Origin returns 403', async () => {
    const rootRes = await request(app).get('/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.body.success).toBe(true);
    expect(rootRes.body.health).toBe('/api/v1/health');

    const corsRes = await request(app)
      .get('/api/v1/menu')
      .set('Origin', 'https://untrusted-origin.example.com');
    expect(corsRes.status).toBe(403);
    expect(corsRes.body.error.code).toBe('CORS_ORIGIN_FORBIDDEN');
  });

  it('GET /api/v1/health returns 503 when PostgreSQL is unreachable', async () => {
    mockPrisma.$queryRaw.mockRejectedValueOnce(new Error('Connection refused'));
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.data.status).toBe('degraded');
  });
});

describe('Authentication & RBAC', () => {
  it('logs in staff, sets httpOnly refresh cookie, and rejects invalid passwords', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: ADMIN_ID,
      restaurantId: RESTAURANT_ID,
      name: 'Admin User',
      email: 'admin@restaurant.local',
      passwordHash: adminPasswordHash,
      role: UserRole.ADMIN,
      isActive: true,
      deletedAt: null,
    });
    mockPrisma.staffRefreshToken.create.mockResolvedValue({ id: 'rt-1' });

    const okRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@restaurant.local', password: 'StrongPass123!' });

    expect(okRes.status).toBe(200);
    expect(okRes.body.data.accessToken).toBeTruthy();
    expect(okRes.headers['set-cookie']?.[0]).toContain('HttpOnly');
    expect(okRes.headers['set-cookie']?.[0]).toContain('SameSite=Strict');

    const badRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@restaurant.local', password: 'WrongPassword!' });

    expect(badRes.status).toBe(401);
    expect(badRes.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rotates refresh token and blocks token reuse', async () => {
    const rawToken = 'valid-refresh-token-123';
    mockPrisma.staffRefreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-1',
      userId: ADMIN_ID,
      tokenHash: hashToken(rawToken),
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: ADMIN_ID,
        restaurantId: RESTAURANT_ID,
        email: 'admin@restaurant.local',
        role: UserRole.ADMIN,
        isActive: true,
        deletedAt: null,
      },
    });
    mockTx.staffRefreshToken.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.staffRefreshToken.create.mockResolvedValueOnce({ id: 'rt-2' });

    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`staff_refresh_token=${rawToken}`]);

    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.data.accessToken).toBeTruthy();

    // Reuse attempt where token is already revoked
    mockPrisma.staffRefreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-1',
      userId: ADMIN_ID,
      tokenHash: hashToken(rawToken),
      revokedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: ADMIN_ID,
        restaurantId: RESTAURANT_ID,
        email: 'admin@restaurant.local',
        role: UserRole.ADMIN,
        isActive: true,
        deletedAt: null,
      },
    });

    const reuseRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`staff_refresh_token=${rawToken}`]);

    expect(reuseRes.status).toBe(401);
  });

  it('enforces RBAC on /api/v1/admin/staff (401 unauth, 403 non-admin, 201 admin)', async () => {
    const unauth = await request(app).get('/api/v1/admin/staff');
    expect(unauth.status).toBe(401);

    const waiterToken = signStaffAccessToken({
      sub: WAITER_ID,
      restaurantId: RESTAURANT_ID,
      role: UserRole.WAITER,
      email: 'waiter@restaurant.local',
    });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: WAITER_ID,
      restaurantId: RESTAURANT_ID,
      name: 'Waiter',
      email: 'waiter@restaurant.local',
      role: UserRole.WAITER,
      isActive: true,
      deletedAt: null,
    });

    const forbidden = await request(app)
      .get('/api/v1/admin/staff')
      .set('Authorization', `Bearer ${waiterToken}`);
    expect(forbidden.status).toBe(403);

    const adminToken = signStaffAccessToken({
      sub: ADMIN_ID,
      restaurantId: RESTAURANT_ID,
      role: UserRole.ADMIN,
      email: 'admin@restaurant.local',
    });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: ADMIN_ID,
      restaurantId: RESTAURANT_ID,
      name: 'Admin',
      email: 'admin@restaurant.local',
      role: UserRole.ADMIN,
      isActive: true,
      deletedAt: null,
    });
    mockTx.user.create.mockResolvedValueOnce({
      id: WAITER_ID,
      restaurantId: RESTAURANT_ID,
      name: 'New Cashier',
      email: 'cashier@restaurant.local',
      role: UserRole.CASHIER,
      isActive: true,
      createdAt: new Date(),
    });

    const created = await request(app)
      .post('/api/v1/admin/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'New Cashier',
        email: 'cashier@restaurant.local',
        password: 'CashierPass123!',
        role: UserRole.CASHIER,
      });

    expect(created.status).toBe(201);
    expect(created.body.data.role).toBe(UserRole.CASHIER);
  });

  it('returns 400 VALIDATION_ERROR for malformed Zod input', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'not-an-email', password: '123' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('Individual Table QR Validation & Session Binding (No Dropdown / No PINs)', () => {
  it('validates a table QR token and automatically binds the guest session cookie to that table', async () => {
    const rawToken = 'cryptographic_table_token_example_123456';
    const tokenHash = hashToken(rawToken);

    mockPrisma.tableQrCode.findUnique.mockResolvedValueOnce({
      id: 'qr-table-1',
      restaurantId: RESTAURANT_ID,
      tableId: TABLE_ID,
      tokenHash,
      status: QrCodeStatus.ACTIVE,
      restaurant: {
        id: RESTAURANT_ID,
        name: 'Spice Garden Bistro',
        currency: Currency.INR,
        taxRate: new Prisma.Decimal(5),
        serviceChargeRate: new Prisma.Decimal(0),
        isActive: true,
      },
      table: {
        id: TABLE_ID,
        label: 'Table 1',
        zone: 'Main Hall',
        capacity: 4,
        status: TableStatus.AVAILABLE,
        deletedAt: null,
        isSelectable: true,
      },
    });

    const validateRes = await request(app).get(`/api/v1/qr/validate/${rawToken}`);
    expect(validateRes.status).toBe(200);
    expect(validateRes.body.data.table.label).toBe('Table 1');
    expect(validateRes.body.data.table.id).toBeUndefined();
    expect(validateRes.body.data.restaurant.currency).toBe('INR');

    const qrRecordForBind = {
      id: 'qr-table-1',
      restaurantId: RESTAURANT_ID,
      tableId: TABLE_ID,
      tokenHash,
      status: QrCodeStatus.ACTIVE,
      restaurant: {
        id: RESTAURANT_ID,
        name: 'Spice Garden Bistro',
        currency: Currency.INR,
        taxRate: new Prisma.Decimal(5),
        serviceChargeRate: new Prisma.Decimal(0),
        isActive: true,
        qrConfig: { id: 'qr-cfg-1', maxGuestsPerTable: 8, sessionTtlMinutes: 180 },
      },
      table: {
        id: TABLE_ID,
        label: 'Table 1',
        zone: 'Main Hall',
        status: TableStatus.AVAILABLE,
        deletedAt: null,
        isSelectable: true,
      },
    };

    mockPrisma.tableQrCode.findUnique.mockResolvedValueOnce(qrRecordForBind);
    mockTx.tableQrCode.findUnique.mockResolvedValueOnce(qrRecordForBind);
    mockTx.tableSession.findFirst.mockResolvedValueOnce(null);
    mockTx.tableSession.create.mockResolvedValueOnce({ id: 'ts-1', tableId: TABLE_ID });
    mockTx.guestSession.count.mockResolvedValueOnce(0);
    mockTx.guestSession.create.mockResolvedValueOnce({ id: 'gs-1' });
    mockTx.guestSession.update.mockResolvedValueOnce({});
    mockTx.tableQrCode.update.mockResolvedValueOnce({});
    mockTx.qrConfig.update.mockResolvedValueOnce({});

    const bindRes = await request(app)
      .post('/api/v1/qr/bind')
      .send({ token: rawToken });

    expect(bindRes.status).toBe(200);
    expect(bindRes.body.data.table.label).toBe('Table 1');
    expect(bindRes.body.data.guestToken).toBeTruthy();
    expect(bindRes.headers['set-cookie']?.[0]).toContain('guest_session=');
    expect(bindRes.headers['set-cookie']?.[0]).toContain('HttpOnly');

    // Verify X-Guest-Session header fallback works when cross-site mobile browsers block third-party cookies
    mockPrisma.guestSession.findUnique.mockResolvedValue({
      id: 'gs-1',
      tableSessionId: 'ts-1',
      tokenHash: hashToken(bindRes.body.data.guestToken),
      isActive: true,
      expiresAt: new Date(Date.now() + 60_000),
      tableSession: {
        id: 'ts-1',
        status: 'ACTIVE',
        tableId: TABLE_ID,
        restaurantId: RESTAURANT_ID,
        table: {
          id: TABLE_ID,
          label: 'Table 1',
          zone: 'Main Hall',
          status: TableStatus.OCCUPIED,
          deletedAt: null,
          isSelectable: true,
          qrCodes: [{ id: 'qr-table-1', status: QrCodeStatus.ACTIVE }],
        },
        restaurant: {
          id: RESTAURANT_ID,
          name: 'Spice Garden Bistro',
          currency: Currency.INR,
          taxRate: new Prisma.Decimal(5),
          serviceChargeRate: new Prisma.Decimal(0),
        },
      },
    });

    const headerSessionRes = await request(app)
      .get('/api/v1/qr/session')
      .set('X-Guest-Session', bindRes.body.data.guestToken);

    expect(headerSessionRes.status).toBe(200);
    expect(headerSessionRes.body.data.table.label).toBe('Table 1');
  });

  it('rejects frontend-supplied tableId manipulation and revoked QR tokens on bind', async () => {
    const tamperedRes = await request(app)
      .post('/api/v1/qr/bind')
      .send({ token: 'cryptographic_table_token_example_123456', tableId: TABLE_ID });

    expect(tamperedRes.status).toBe(400);
    expect(tamperedRes.body.error.code).toBe('VALIDATION_ERROR');

    mockPrisma.tableQrCode.findUnique.mockResolvedValueOnce({
      id: 'qr-revoked',
      status: QrCodeStatus.REVOKED,
      restaurant: { isActive: true },
      table: { status: TableStatus.AVAILABLE, deletedAt: null, isSelectable: true },
    });

    const revokedRes = await request(app)
      .post('/api/v1/qr/bind')
      .send({ token: 'revoked_table_token_example_123456' });

    expect(revokedRes.status).toBe(410);
    expect(revokedRes.body.error.code).toBe('QR_REVOKED');
  });
});

describe('CASH-ONLY Payments & Receipts', () => {
  it('creates PENDING cash payment and lets authorized staff mark it PAID with audit & receipt', async () => {
    const cashierToken = signStaffAccessToken({
      sub: WAITER_ID,
      restaurantId: RESTAURANT_ID,
      role: UserRole.CASHIER,
      email: 'cashier@restaurant.local',
    });

    mockPrisma.user.findUnique.mockResolvedValue({
      id: WAITER_ID,
      restaurantId: RESTAURANT_ID,
      name: 'Rohan Cashier',
      email: 'cashier@restaurant.local',
      role: UserRole.CASHIER,
      isActive: true,
      deletedAt: null,
    });

    mockPrisma.bill.findFirst.mockResolvedValueOnce({
      id: BILL_ID,
      restaurantId: RESTAURANT_ID,
      status: BillStatus.OPEN,
    });
    mockPrisma.order.findFirst.mockResolvedValueOnce({
      id: ORDER_ID,
      billId: BILL_ID,
    });
    mockPrisma.payment.create.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      billId: BILL_ID,
      orderId: ORDER_ID,
      receiptNumber: null,
      amount: new Prisma.Decimal('450.00'),
      currency: Currency.INR,
      method: PaymentMethod.CASH,
      status: PaymentStatus.PENDING,
      collectedByUserId: null,
      paidAt: null,
      createdAt: new Date(),
    });

    const createRes = await request(app)
      .post('/api/v1/payments/cash')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ billId: BILL_ID, orderId: ORDER_ID, amount: '450.00' });

    expect(createRes.status).toBe(201);
    expect(createRes.body.data.status).toBe(PaymentStatus.PENDING);
    expect(createRes.body.data.method).toBe(PaymentMethod.CASH);
    expect(createRes.body.data.currency).toBe(Currency.INR);

    // Mark PAID by authorized cashier
    const paidAt = new Date();
    mockTx.payment.findFirst.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      billId: BILL_ID,
      orderId: ORDER_ID,
      amount: new Prisma.Decimal('450.00'),
      status: PaymentStatus.PENDING,
      bill: {
        id: BILL_ID,
        tableId: TABLE_ID,
        tableSessionId: 'ts-paid-1',
        totalAmount: new Prisma.Decimal('450.00'),
        paidAmount: new Prisma.Decimal('0.00'),
      },
    });
    mockTx.payment.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.bill.count.mockResolvedValueOnce(0);
    mockTx.tableSession.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.guestSession.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.tableSession.count.mockResolvedValueOnce(0);
    mockTx.table.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.payment.findUniqueOrThrow.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      billId: BILL_ID,
      orderId: ORDER_ID,
      receiptNumber: 'RCP-20261214-ABC123',
      amount: new Prisma.Decimal('450.00'),
      currency: Currency.INR,
      method: PaymentMethod.CASH,
      status: PaymentStatus.PAID,
      collectedByUserId: WAITER_ID,
      paidAt,
      createdAt: new Date(),
    });

    const markRes = await request(app)
      .post(`/api/v1/payments/${PAYMENT_ID}/mark-paid`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ notes: 'Received INR 450 cash' });

    expect(markRes.status).toBe(200);
    expect(markRes.body.data.status).toBe(PaymentStatus.PAID);
    expect(markRes.body.data.collectedByUserId).toBe(WAITER_ID);
    expect(markRes.body.data.receiptNumber).toMatch(/^RCP-/);
    expect(mockTx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(mockTx.tableSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'ts-paid-1' }),
        data: expect.objectContaining({ status: 'CLOSED' }),
      }),
    );
    expect(mockTx.guestSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tableSessionId: 'ts-paid-1', isActive: true }),
        data: { isActive: false },
      }),
    );
    expect(mockTx.table.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: TABLE_ID, status: TableStatus.OCCUPIED }),
        data: { status: TableStatus.AVAILABLE },
      }),
    );

    // Prevent double-marking a PAID payment
    mockTx.payment.findFirst.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      status: PaymentStatus.PAID,
      bill: { id: BILL_ID },
    });

    const doubleRes = await request(app)
      .post(`/api/v1/payments/${PAYMENT_ID}/mark-paid`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({});

    expect(doubleRes.status).toBe(409);
    expect(doubleRes.body.error.code).toBe('PAYMENT_ALREADY_FINALIZED');

    // Receipt retrieval
    mockPrisma.payment.findFirst.mockResolvedValueOnce({
      id: PAYMENT_ID,
      receiptNumber: 'RCP-20261214-ABC1234567',
      method: PaymentMethod.CASH,
      status: PaymentStatus.PAID,
      currency: Currency.INR,
      amount: new Prisma.Decimal('450.00'),
      paidAt,
      createdAt: new Date(),
      restaurant: { name: 'Spice Garden Bistro', address: null, phone: null, currency: Currency.INR },
      collectedByUser: { id: WAITER_ID, name: 'Rohan Cashier', role: UserRole.CASHIER },
      order: { id: ORDER_ID, orderNumber: 'ORD-001' },
      bill: {
        invoiceNumber: 'INV-20261214-001',
        subtotal: new Prisma.Decimal('428.57'),
        taxAmount: new Prisma.Decimal('21.43'),
        serviceCharge: new Prisma.Decimal('0.00'),
        discountAmount: new Prisma.Decimal('0.00'),
        totalAmount: new Prisma.Decimal('450.00'),
        paidAmount: new Prisma.Decimal('450.00'),
        status: BillStatus.PAID,
        table: { label: 'Table 1', zone: 'Main Hall' },
        orders: [],
      },
    });

    const receiptRes = await request(app)
      .get(`/api/v1/payments/${PAYMENT_ID}/receipt`)
      .set('Authorization', `Bearer ${cashierToken}`);

    expect(receiptRes.status).toBe(200);
    expect(receiptRes.body.data.currency).toBe('INR');
    expect(receiptRes.body.data.method).toBe('CASH');
    expect(receiptRes.body.data.receiptNumber).toBe('RCP-20261214-ABC1234567');
  });

  it('forbids KITCHEN_STAFF from marking cash payments PAID', async () => {
    const kitchenToken = signStaffAccessToken({
      sub: WAITER_ID,
      restaurantId: RESTAURANT_ID,
      role: UserRole.KITCHEN_STAFF,
      email: 'chef@restaurant.local',
    });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: WAITER_ID,
      restaurantId: RESTAURANT_ID,
      name: 'Chef',
      email: 'chef@restaurant.local',
      role: UserRole.KITCHEN_STAFF,
      isActive: true,
      deletedAt: null,
    });

    const res = await request(app)
      .post(`/api/v1/payments/${PAYMENT_ID}/mark-paid`)
      .set('Authorization', `Bearer ${kitchenToken}`)
      .send({});

    expect(res.status).toBe(403);
  });
});
