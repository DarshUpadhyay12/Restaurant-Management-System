import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BillStatus, Currency, OrderStatus, PaymentMethod, PaymentStatus, Prisma, UserRole } from '@prisma/client';

process.env.NODE_ENV = 'test';
process.env.PORT = '4000';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.DATABASE_URL = 'postgresql://postgres:test@localhost:5432/restaurant_test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-chars-12345';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-chars-12345';
process.env.GUEST_SESSION_SECRET = 'test-guest-secret-minimum-32-chars-123456';

const mockTx = {
  menuCategory: { findFirst: vi.fn() },
  kitchenStation: { findFirst: vi.fn() },
  menuItem: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  modifierGroup: { deleteMany: vi.fn() },
  auditLog: { create: vi.fn() },
  restaurant: { findUniqueOrThrow: vi.fn() },
  bill: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  order: { create: vi.fn() },
  payment: { create: vi.fn() },
};

const mockPrisma = {
  $connect: vi.fn(),
  $disconnect: vi.fn(),
  $queryRaw: vi.fn(),
  $transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
  user: { findUnique: vi.fn() },
  restaurant: { findFirst: vi.fn() },
  menuCategory: { findMany: vi.fn() },
  menuItem: { findMany: vi.fn() },
  guestSession: { findUnique: vi.fn() },
};

vi.mock('../src/config/prisma.js', () => ({ prisma: mockPrisma }));

const { createApp } = await import('../src/app.js');
const { signStaffAccessToken, signGuestSessionToken, hashToken } = await import('../src/utils/crypto.js');

const app = createApp();

const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const CAT_ID = '33333333-3333-4333-8333-333333333333';
const ITEM_ID = '44444444-4444-4444-8444-444444444444';
const TABLE_ID = '55555555-5555-4555-8555-555555555555';
const TABLE_SESSION_ID = '66666666-6666-4666-8666-666666666666';
const GUEST_SESSION_ID = '77777777-7777-4777-8777-777777777777';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Phase 3: Menu Images & Food CRUD', () => {
  it('lists all 10 extracted restaurant food images on /api/v1/admin/menu/images', async () => {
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

    const res = await request(app)
      .get('/api/v1/admin/menu/images')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const names = (res.body.data as Array<{ filename: string }>).map((i) => i.filename);
    expect(names).toEqual(
      expect.arrayContaining([
        'Burger.jpg',
        'French_Fries.jpg',
        'Fried_Chicken.jpg',
        'Grilled_Cheese_Sandwich.jpg',
        'Hot_Dog.jpg',
        'Noodles.jpg',
        'Pizza.jpg',
        'Sandwich.jpg',
        'Shawarma.jpg',
        'Tacos.jpg',
      ]),
    );
  });

  it('supports Create, Update, and Delete of food items with AuditLog', async () => {
    const adminToken = signStaffAccessToken({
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

    mockTx.menuCategory.findFirst.mockResolvedValueOnce({ id: CAT_ID });
    mockTx.menuItem.create.mockResolvedValueOnce({
      id: ITEM_ID,
      categoryId: CAT_ID,
      name: 'Burger',
      price: new Prisma.Decimal('199.00'),
      imageUrl: '/uploads/menu/Burger.jpg',
      isAvailable: true,
      category: { id: CAT_ID, name: 'Menu' },
      station: null,
      modifierGroups: [],
    });

    const createRes = await request(app)
      .post('/api/v1/admin/menu/items')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        categoryId: CAT_ID,
        name: 'Burger',
        price: 199,
        imageUrl: '/uploads/menu/Burger.jpg',
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.data.price).toBe(199);

    mockTx.menuItem.findFirst.mockResolvedValueOnce({ id: ITEM_ID, name: 'Burger' });
    mockTx.menuItem.update.mockResolvedValueOnce({
      id: ITEM_ID,
      name: 'Burger',
      price: new Prisma.Decimal('229.00'),
      isAvailable: true,
      category: { id: CAT_ID, name: 'Menu' },
      station: null,
      modifierGroups: [],
    });

    const updateRes = await request(app)
      .patch(`/api/v1/admin/menu/items/${ITEM_ID}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ price: 229 });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.price).toBe(229);

    mockTx.menuItem.findFirst.mockResolvedValueOnce({ id: ITEM_ID, name: 'Burger' });
    mockTx.menuItem.update.mockResolvedValueOnce({ id: ITEM_ID });

    const deleteRes = await request(app)
      .delete(`/api/v1/admin/menu/items/${ITEM_ID}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body.data.deleted).toBe(true);
    expect(mockTx.auditLog.create).toHaveBeenCalledTimes(3);
  });

  it('rejects path-traversal image URLs via Zod validation', async () => {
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

    const res = await request(app)
      .post('/api/v1/admin/menu/items')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        categoryId: CAT_ID,
        name: 'Bad Item',
        price: 100,
        imageUrl: '/uploads/menu/../../etc/passwd',
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('Phase 3: Customer Cash Order Placement', () => {
  it('computes DB prices, updates INR Bill, and creates PENDING CASH Payment', async () => {
    const guestToken = signGuestSessionToken(
      {
        guestSessionId: GUEST_SESSION_ID,
        tableSessionId: TABLE_SESSION_ID,
        tableId: TABLE_ID,
        restaurantId: RESTAURANT_ID,
      },
      180,
    );

    mockPrisma.guestSession.findUnique.mockResolvedValueOnce({
      id: GUEST_SESSION_ID,
      tableSessionId: TABLE_SESSION_ID,
      tokenHash: hashToken(guestToken),
      isActive: true,
      expiresAt: new Date(Date.now() + 60_000),
      userAgentHash: null,
      tableSession: {
        id: TABLE_SESSION_ID,
        status: 'ACTIVE',
        tableId: TABLE_ID,
        restaurantId: RESTAURANT_ID,
      },
    });

    mockTx.restaurant.findUniqueOrThrow.mockResolvedValueOnce({
      id: RESTAURANT_ID,
      taxRate: new Prisma.Decimal('5.00'),
      serviceChargeRate: new Prisma.Decimal('0.00'),
    });
    (mockTx as unknown as { menuItem: { findMany: ReturnType<typeof vi.fn> } }).menuItem.findMany =
      vi.fn().mockResolvedValueOnce([
        {
          id: ITEM_ID,
          stationId: null,
          name: 'Pizza',
          price: new Prisma.Decimal('300.00'),
          modifierGroups: [],
        },
      ]);

    mockTx.bill.findFirst.mockResolvedValueOnce(null);
    mockTx.bill.create.mockResolvedValueOnce({
      id: 'bill-1',
      invoiceNumber: 'INV-20261214-ABC',
      subtotal: new Prisma.Decimal('0.00'),
      discountAmount: new Prisma.Decimal('0.00'),
    });
    mockTx.order.create.mockResolvedValueOnce({
      id: 'ord-1',
      orderNumber: 'ORD-1001',
      status: OrderStatus.PENDING_CONFIRMATION,
      subtotal: new Prisma.Decimal('600.00'),
      updatedAt: new Date(),
      items: [
        {
          id: 'oi-1',
          stationId: null,
          itemName: 'Pizza',
          unitPrice: new Prisma.Decimal('300.00'),
          quantity: 2,
          lineTotal: new Prisma.Decimal('600.00'),
          modifiers: [],
        },
      ],
      table: { label: 'Table 1', zone: 'Main Hall' },
    });
    mockTx.bill.update.mockResolvedValueOnce({
      id: 'bill-1',
      invoiceNumber: 'INV-20261214-ABC',
      subtotal: new Prisma.Decimal('600.00'),
      taxAmount: new Prisma.Decimal('30.00'),
      serviceCharge: new Prisma.Decimal('0.00'),
      totalAmount: new Prisma.Decimal('630.00'),
      status: BillStatus.OPEN,
    });
    mockTx.payment.create.mockResolvedValueOnce({
      id: 'pay-1',
      method: PaymentMethod.CASH,
      status: PaymentStatus.PENDING,
      currency: Currency.INR,
      amount: new Prisma.Decimal('630.00'),
    });

    const res = await request(app)
      .post('/api/v1/orders')
      .set('Cookie', [`guest_session=${guestToken}`])
      .send({ items: [{ menuItemId: ITEM_ID, quantity: 2 }] });

    expect(res.status).toBe(201);
    expect(res.body.data.bill.totalAmount).toBe(630);
    expect(res.body.data.payment.method).toBe('CASH');
    expect(res.body.data.payment.status).toBe('PENDING');
  });
});
