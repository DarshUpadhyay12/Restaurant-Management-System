import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

process.env.NODE_ENV = 'test';
process.env.PORT = '4000';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.DATABASE_URL = 'postgresql://postgres:test@localhost:5432/restaurant_test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-chars-12345';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-chars-12345';
process.env.GUEST_SESSION_SECRET = 'test-guest-secret-minimum-32-chars-123456';

const mockTx = {
  restaurant: { findUniqueOrThrow: vi.fn() },
  menuItem: { findMany: vi.fn() },
  bill: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  order: { create: vi.fn() },
  payment: { create: vi.fn() },
};

const mockPrisma = {
  $connect: vi.fn(),
  $disconnect: vi.fn(),
  $queryRaw: vi.fn(),
  $transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
  restaurant: { findFirst: vi.fn() },
  menuCategory: { findMany: vi.fn() },
  guestSession: { findUnique: vi.fn() },
};

vi.mock('../src/config/prisma.js', () => ({ prisma: mockPrisma }));

const { createApp } = await import('../src/app.js');
const { signGuestSessionToken, hashToken } = await import('../src/utils/crypto.js');

const app = createApp();

const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_ID = '44444444-4444-4444-8444-444444444444';
const OPT_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OPT_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TABLE_ID = '55555555-5555-4555-8555-555555555555';
const TABLE_SESSION_ID = '66666666-6666-4666-8666-666666666666';
const GUEST_SESSION_ID = '77777777-7777-4777-8777-777777777777';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Phase 4: Public Menu & Required Modifier Constraints', () => {
  it('returns both available and unavailable non-deleted dishes on GET /api/v1/menu', async () => {
    mockPrisma.restaurant.findFirst.mockResolvedValueOnce({
      id: RESTAURANT_ID,
      name: 'Spice Garden Bistro',
      slug: 'spice-garden-bistro',
      currency: 'INR',
      taxRate: new Prisma.Decimal('5.00'),
      serviceChargeRate: new Prisma.Decimal('0.00'),
    });

    mockPrisma.menuCategory.findMany.mockResolvedValueOnce([
      {
        id: 'cat-1',
        name: 'Menu',
        description: null,
        sortOrder: 1,
        items: [
          {
            id: ITEM_ID,
            categoryId: 'cat-1',
            stationId: null,
            station: null,
            name: 'Burger',
            description: '',
            price: new Prisma.Decimal('200.00'),
            imageUrl: '/uploads/menu/Burger.jpg',
            isAvailable: true,
            prepTimeMin: 15,
            dietaryTags: [],
            allergens: [],
            modifierGroups: [],
          },
          {
            id: 'item-2',
            categoryId: 'cat-1',
            stationId: null,
            station: null,
            name: 'Tacos',
            description: '',
            price: new Prisma.Decimal('110.00'),
            imageUrl: '/uploads/menu/Tacos.jpg',
            isAvailable: false,
            prepTimeMin: 15,
            dietaryTags: [],
            allergens: [],
            modifierGroups: [],
          },
        ],
      },
    ]);

    const res = await request(app).get('/api/v1/menu');
    expect(res.status).toBe(200);
    expect(res.body.data.categories[0].items).toHaveLength(2);
    expect(res.body.data.categories[0].items[0].price).toBe(200);
    expect(res.body.data.categories[0].items[1].isAvailable).toBe(false);
  });

  it('rejects customer order missing required modifier group or exceeding maxSelect', async () => {
    const guestToken = signGuestSessionToken(
      {
        guestSessionId: GUEST_SESSION_ID,
        tableSessionId: TABLE_SESSION_ID,
        tableId: TABLE_ID,
        restaurantId: RESTAURANT_ID,
      },
      180,
    );

    const mockGuest = {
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
    };

    const mockMenuWithGroup = [
      {
        id: ITEM_ID,
        stationId: null,
        name: 'Burger',
        price: new Prisma.Decimal('200.00'),
        modifierGroups: [
          {
            id: 'grp-1',
            name: 'Spice Level',
            isRequired: true,
            minSelect: 1,
            maxSelect: 1,
            options: [
              { id: OPT_1, name: 'Mild', priceDelta: new Prisma.Decimal('0.00') },
              { id: OPT_2, name: 'Hot', priceDelta: new Prisma.Decimal('20.00') },
            ],
          },
        ],
      },
    ];

    // Missing required modifier
    mockPrisma.guestSession.findUnique.mockResolvedValueOnce(mockGuest);
    mockTx.restaurant.findUniqueOrThrow.mockResolvedValueOnce({
      id: RESTAURANT_ID,
      taxRate: new Prisma.Decimal('5.00'),
      serviceChargeRate: new Prisma.Decimal('0.00'),
    });
    mockTx.menuItem.findMany.mockResolvedValueOnce(mockMenuWithGroup);

    const missingRes = await request(app)
      .post('/api/v1/orders')
      .set('Cookie', [`guest_session=${guestToken}`])
      .send({ items: [{ menuItemId: ITEM_ID, quantity: 1, modifierOptionIds: [] }] });

    expect(missingRes.status).toBe(400);
    expect(missingRes.body.error.code).toBe('MODIFIER_REQUIRED');

    // Exceeding maxSelect = 1
    mockPrisma.guestSession.findUnique.mockResolvedValueOnce(mockGuest);
    mockTx.restaurant.findUniqueOrThrow.mockResolvedValueOnce({
      id: RESTAURANT_ID,
      taxRate: new Prisma.Decimal('5.00'),
      serviceChargeRate: new Prisma.Decimal('0.00'),
    });
    mockTx.menuItem.findMany.mockResolvedValueOnce(mockMenuWithGroup);

    const exceedRes = await request(app)
      .post('/api/v1/orders')
      .set('Cookie', [`guest_session=${guestToken}`])
      .send({ items: [{ menuItemId: ITEM_ID, quantity: 1, modifierOptionIds: [OPT_1, OPT_2] }] });

    expect(exceedRes.status).toBe(400);
    expect(exceedRes.body.error.code).toBe('MODIFIER_LIMIT_EXCEEDED');
  });
});
