import http from 'node:http';
import request from 'supertest';
import { io as ioClient } from 'socket.io-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InventoryLogReason,
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  Prisma,
  UserRole,
} from '@prisma/client';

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
  bill: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  order: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  orderItem: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
  orderStatusHistory: { create: vi.fn() },
  payment: { create: vi.fn(), updateMany: vi.fn() },
  recipe: { findMany: vi.fn() },
  inventoryItem: {
    updateMany: vi.fn(),
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
  },
  inventoryLog: { findMany: vi.fn(), create: vi.fn() },
  auditLog: { create: vi.fn() },
};

const mockPrisma = {
  $connect: vi.fn(),
  $disconnect: vi.fn(),
  $queryRaw: vi.fn(),
  $transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
  user: { findUnique: vi.fn() },
  guestSession: { findUnique: vi.fn() },
  order: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  kitchenStation: { findMany: vi.fn(), findFirst: vi.fn() },
};

vi.mock('../src/config/prisma.js', () => ({ prisma: mockPrisma }));

const { createApp } = await import('../src/app.js');
const { initSocketServer } = await import('../src/config/socket.js');
const { signStaffAccessToken } = await import('../src/utils/crypto.js');

const app = createApp();

const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const CHEF_ID = '33333333-3333-4333-8333-333333333333';
const CASHIER_ID = '44444444-4444-4444-8444-444444444444';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';
const ITEM_ID = '66666666-6666-4666-8666-666666666666';
const INV_ID = '77777777-7777-4777-8777-777777777777';
const BILL_ID = '88888888-8888-4888-8888-888888888888';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Phase 5: Order Lifecycle, Idempotency & Inventory Transactions', () => {
  it('returns existing order on duplicate idempotencyKey without creating duplicate', async () => {
    const { signGuestSessionToken, hashToken } = await import('../src/utils/crypto.js');
    const guestToken = signGuestSessionToken(
      {
        guestSessionId: 'gs-1',
        tableSessionId: 'ts-1',
        tableId: 'tbl-1',
        restaurantId: RESTAURANT_ID,
      },
      180,
    );

    mockPrisma.guestSession.findUnique.mockResolvedValueOnce({
      id: 'gs-1',
      tableSessionId: 'ts-1',
      tokenHash: hashToken(guestToken),
      isActive: true,
      expiresAt: new Date(Date.now() + 60_000),
      userAgentHash: null,
      tableSession: { id: 'ts-1', status: 'ACTIVE', tableId: 'tbl-1', restaurantId: RESTAURANT_ID },
    });

    mockPrisma.order.findUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      orderNumber: 'ORD-EXISTING',
      tableSessionId: 'ts-1',
      status: OrderStatus.PENDING_CONFIRMATION,
      subtotal: new Prisma.Decimal('200.00'),
      items: [],
      table: { label: 'Table 1', zone: 'Main Hall' },
      bill: {
        id: BILL_ID,
        invoiceNumber: 'INV-1',
        subtotal: new Prisma.Decimal('200.00'),
        taxAmount: new Prisma.Decimal('10.00'),
        serviceCharge: new Prisma.Decimal('0.00'),
        totalAmount: new Prisma.Decimal('210.00'),
        status: 'OPEN',
      },
      payments: [
        {
          id: 'pay-1',
          method: 'CASH',
          status: PaymentStatus.PENDING,
          currency: 'INR',
          amount: new Prisma.Decimal('210.00'),
        },
      ],
    });

    const res = await request(app)
      .post('/api/v1/orders')
      .set('Cookie', [`guest_session=${guestToken}`])
      .set('Idempotency-Key', 'idem-order-key-12345')
      .send({
        items: [{ menuItemId: '99999999-9999-4999-8999-999999999999', quantity: 1 }],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.order.orderNumber).toBe('ORD-EXISTING');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('deducts inventory atomically on CONFIRMED and rejects insufficient stock without negative balance', async () => {
    const chefToken = signStaffAccessToken({
      sub: CHEF_ID,
      restaurantId: RESTAURANT_ID,
      role: UserRole.KITCHEN_STAFF,
      email: 'chef@restaurant.local',
    });

    mockPrisma.user.findUnique.mockResolvedValue({
      id: CHEF_ID,
      restaurantId: RESTAURANT_ID,
      name: 'Chef',
      email: 'chef@restaurant.local',
      role: UserRole.KITCHEN_STAFF,
      isActive: true,
      deletedAt: null,
    });

    const existingOrder = {
      id: ORDER_ID,
      orderNumber: 'ORD-5001',
      status: OrderStatus.PENDING_CONFIRMATION,
      tableId: 'tbl-1',
      tableSessionId: 'ts-1',
      billId: BILL_ID,
      table: { label: 'Table 1' },
      restaurant: { taxRate: new Prisma.Decimal('5.00'), serviceChargeRate: new Prisma.Decimal('0.00') },
      items: [{ menuItemId: 'menu-1', stationId: 'st-1', quantity: 2, modifiers: [] }],
    };

    // Case A: Insufficient stock -> 409 INSUFFICIENT_INVENTORY
    mockTx.order.findFirst.mockResolvedValueOnce(existingOrder);
    mockTx.order.updateMany.mockResolvedValue({ count: 1 });
    mockTx.recipe.findMany.mockResolvedValueOnce([
      { menuItemId: 'menu-1', inventoryItemId: INV_ID, quantityRequired: new Prisma.Decimal('1.000') },
    ]);
    mockTx.inventoryItem.updateMany.mockResolvedValueOnce({ count: 0 });
    mockTx.inventoryItem.findUnique.mockResolvedValueOnce({
      name: 'Burger Patty',
      currentStock: new Prisma.Decimal('1.000'),
      unit: 'pcs',
    });

    const lowStockRes = await request(app)
      .patch(`/api/v1/kds/orders/${ORDER_ID}/status`)
      .set('Authorization', `Bearer ${chefToken}`)
      .send({ status: OrderStatus.CONFIRMED });

    expect(lowStockRes.status).toBe(409);
    expect(lowStockRes.body.error.code).toBe('INSUFFICIENT_INVENTORY');

    // Case B: Sufficient stock -> deducts 2 pcs + logs InventoryLog & OrderStatusHistory
    mockTx.order.findFirst.mockResolvedValueOnce(existingOrder);
    mockTx.order.updateMany.mockResolvedValue({ count: 1 });
    mockTx.recipe.findMany.mockResolvedValueOnce([
      { menuItemId: 'menu-1', inventoryItemId: INV_ID, quantityRequired: new Prisma.Decimal('1.000') },
    ]);
    mockTx.inventoryItem.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.inventoryItem.findUniqueOrThrow.mockResolvedValueOnce({
      currentStock: new Prisma.Decimal('8.000'),
    });
    mockTx.order.findUniqueOrThrow.mockResolvedValueOnce({
      id: ORDER_ID,
      orderNumber: 'ORD-5001',
      status: OrderStatus.CONFIRMED,
      tableId: 'tbl-1',
      tableSessionId: 'ts-1',
      subtotal: new Prisma.Decimal('400.00'),
      updatedAt: new Date(),
    });
    mockTx.bill.findUnique.mockResolvedValueOnce({ id: BILL_ID, totalAmount: new Prisma.Decimal('420.00') });

    const okRes = await request(app)
      .patch(`/api/v1/kds/orders/${ORDER_ID}/status`)
      .set('Authorization', `Bearer ${chefToken}`)
      .send({ status: OrderStatus.CONFIRMED });

    expect(okRes.status).toBe(200);
    expect(okRes.body.data.status).toBe(OrderStatus.CONFIRMED);
    expect(mockTx.inventoryLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reason: InventoryLogReason.ORDER_DEDUCTION,
          referenceId: ORDER_ID,
        }),
      }),
    );
    expect(mockTx.orderStatusHistory.create).toHaveBeenCalledTimes(1);
  });

  it('rejects duplicate/invalid transitions and restores inventory on cancellation', async () => {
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

    // Duplicate transition SERVED -> READY rejected with 409
    mockTx.order.findFirst.mockResolvedValueOnce({
      id: ORDER_ID,
      status: OrderStatus.SERVED,
      table: { label: 'Table 1' },
      items: [],
    });

    const invalidRes = await request(app)
      .patch(`/api/v1/admin/orders/${ORDER_ID}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: OrderStatus.READY });

    expect(invalidRes.status).toBe(409);
    expect(invalidRes.body.error.code).toBe('INVALID_STATUS_TRANSITION');

    // Cancel CONFIRMED order -> restores exact ORDER_DEDUCTION log amount & recalculates bill
    mockTx.order.findFirst.mockResolvedValueOnce({
      id: ORDER_ID,
      orderNumber: 'ORD-5001',
      status: OrderStatus.CONFIRMED,
      tableId: 'tbl-1',
      tableSessionId: 'ts-1',
      billId: BILL_ID,
      table: { label: 'Table 1' },
      restaurant: { taxRate: new Prisma.Decimal('5.00'), serviceChargeRate: new Prisma.Decimal('0.00') },
      items: [{ menuItemId: 'menu-1', stationId: 'st-1', quantity: 2, modifiers: [] }],
    });
    mockTx.order.updateMany.mockResolvedValue({ count: 1 });
    mockTx.inventoryLog.findMany.mockResolvedValueOnce([
      { inventoryItemId: INV_ID, changeAmount: new Prisma.Decimal('-2.000') },
    ]);
    mockTx.inventoryItem.update.mockResolvedValueOnce({ currentStock: new Prisma.Decimal('10.000') });
    mockTx.order.findMany.mockResolvedValueOnce([]);
    mockTx.bill.findUnique.mockResolvedValue({
      id: BILL_ID,
      discountAmount: new Prisma.Decimal('0.00'),
      paidAmount: new Prisma.Decimal('0.00'),
      totalAmount: new Prisma.Decimal('0.00'),
    });
    mockTx.order.findUniqueOrThrow.mockResolvedValueOnce({
      id: ORDER_ID,
      orderNumber: 'ORD-5001',
      status: OrderStatus.CANCELLED,
      tableId: 'tbl-1',
      tableSessionId: 'ts-1',
      subtotal: new Prisma.Decimal('400.00'),
      updatedAt: new Date(),
    });

    const cancelRes = await request(app)
      .post(`/api/v1/admin/orders/${ORDER_ID}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Guest cancelled before cooking' });

    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe(OrderStatus.CANCELLED);
    expect(mockTx.inventoryLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ reason: InventoryLogReason.ORDER_RESTORE }),
      }),
    );
    expect(mockTx.payment.updateMany).toHaveBeenCalledTimes(1);
  });

  it('rejects concurrent order status update with 409 CONCURRENT_ORDER_UPDATE', async () => {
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

    mockTx.order.findFirst.mockResolvedValueOnce({
      id: ORDER_ID,
      status: OrderStatus.PENDING_CONFIRMATION,
      table: { label: 'Table 1' },
      items: [],
    });
    mockTx.order.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await request(app)
      .patch(`/api/v1/admin/orders/${ORDER_ID}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: OrderStatus.CONFIRMED });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONCURRENT_ORDER_UPDATE');
  });

  it('auto-advances parent Order to READY when all KDS items are marked READY', async () => {
    const chefToken = signStaffAccessToken({
      sub: CHEF_ID,
      restaurantId: RESTAURANT_ID,
      role: UserRole.KITCHEN_STAFF,
      email: 'chef@restaurant.local',
    });

    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: CHEF_ID,
      restaurantId: RESTAURANT_ID,
      name: 'Chef',
      email: 'chef@restaurant.local',
      role: UserRole.KITCHEN_STAFF,
      isActive: true,
      deletedAt: null,
    });

    mockTx.orderItem.findFirst.mockResolvedValueOnce({
      id: ITEM_ID,
      orderId: ORDER_ID,
      itemName: 'Burger',
      status: OrderItemStatus.PREPARING,
      stationId: 'st-1',
      order: {
        orderNumber: 'ORD-5001',
        status: OrderStatus.PREPARING,
        tableId: 'tbl-1',
        tableSessionId: 'ts-1',
        table: { label: 'Table 1' },
        items: [{ id: ITEM_ID, status: OrderItemStatus.PREPARING, stationId: 'st-1' }],
      },
    });
    mockTx.orderItem.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.orderItem.findMany.mockResolvedValueOnce([
      { id: ITEM_ID, status: OrderItemStatus.READY, stationId: 'st-1' },
    ]);
    mockTx.order.updateMany.mockResolvedValueOnce({ count: 1 });

    const res = await request(app)
      .patch(`/api/v1/kds/items/${ITEM_ID}/status`)
      .set('Authorization', `Bearer ${chefToken}`)
      .send({ status: OrderItemStatus.READY });

    expect(res.status).toBe(200);
    expect(res.body.data.orderStatus).toBe(OrderStatus.READY);
    expect(res.body.data.orderChanged).toBe(true);
  });
});

describe('Phase 5: Socket.IO Authentication & Authorization', () => {
  it('rejects unauthenticated /kds and wrong-role /kds connections', async () => {
    const srv = http.createServer(app);
    const io = initSocketServer(srv);
    await new Promise<void>((resolve) => srv.listen(0, resolve));
    const port = (srv.address() as { port: number }).port;

    try {
      // 1. No token -> connect_error
      await expect(
        new Promise((resolve, reject) => {
          const client = ioClient(`http://localhost:${port}/kds`, {
            transports: ['websocket'],
            reconnection: false,
          });
          client.on('connect', () => {
            client.close();
            resolve('connected');
          });
          client.on('connect_error', (err) => {
            client.close();
            reject(err);
          });
        }),
      ).rejects.toThrow(/UNAUTHORIZED/);

      // 2. Cashier role on /kds -> FORBIDDEN
      const cashierToken = signStaffAccessToken({
        sub: CASHIER_ID,
        restaurantId: RESTAURANT_ID,
        role: UserRole.CASHIER,
        email: 'cashier@restaurant.local',
      });
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: CASHIER_ID,
        restaurantId: RESTAURANT_ID,
        role: UserRole.CASHIER,
        isActive: true,
        deletedAt: null,
      });

      await expect(
        new Promise((resolve, reject) => {
          const client = ioClient(`http://localhost:${port}/kds`, {
            auth: { token: cashierToken },
            transports: ['websocket'],
            reconnection: false,
          });
          client.on('connect', () => {
            client.close();
            resolve('connected');
          });
          client.on('connect_error', (err) => {
            client.close();
            reject(err);
          });
        }),
      ).rejects.toThrow(/FORBIDDEN/);

      // 3. Missing guest_session cookie on /customer -> UNAUTHORIZED
      await expect(
        new Promise((resolve, reject) => {
          const client = ioClient(`http://localhost:${port}/customer`, {
            transports: ['websocket'],
            reconnection: false,
          });
          client.on('connect', () => {
            client.close();
            resolve('connected');
          });
          client.on('connect_error', (err) => {
            client.close();
            reject(err);
          });
        }),
      ).rejects.toThrow(/UNAUTHORIZED/);

      // 4. KITCHEN_STAFF on /admin -> FORBIDDEN
      const chefToken = signStaffAccessToken({
        sub: CHEF_ID,
        restaurantId: RESTAURANT_ID,
        role: UserRole.KITCHEN_STAFF,
        email: 'chef@restaurant.local',
      });
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: CHEF_ID,
        restaurantId: RESTAURANT_ID,
        role: UserRole.KITCHEN_STAFF,
        isActive: true,
        deletedAt: null,
      });

      await expect(
        new Promise((resolve, reject) => {
          const client = ioClient(`http://localhost:${port}/admin`, {
            auth: { token: chefToken },
            transports: ['websocket'],
            reconnection: false,
          });
          client.on('connect', () => {
            client.close();
            resolve('connected');
          });
          client.on('connect_error', (err) => {
            client.close();
            reject(err);
          });
        }),
      ).rejects.toThrow(/FORBIDDEN/);
    } finally {
      io.close();
      srv.close();
    }
  });
});
