import type RealStripe from 'stripe';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BillStatus,
  Currency,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  QrCodeStatus,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';

process.env.NODE_ENV = 'test';
process.env.PORT = '4000';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.DATABASE_URL = 'postgresql://postgres:test@localhost:5432/restaurant_test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-chars-12345';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-chars-12345';
process.env.GUEST_SESSION_SECRET = 'test-guest-secret-minimum-32-chars-123456';
const TEST_STRIPE_SECRET = ['sk', 'test', 'dummy_foodforest_secret'].join('_');
const TEST_STRIPE_PUB = ['pk', 'test', 'dummy_foodforest_pub'].join('_');
const TEST_WEBHOOK_SECRET = ['whsec', 'test', 'dummy_foodforest_webhook'].join('_');

process.env.STRIPE_SECRET_KEY = TEST_STRIPE_SECRET;
process.env.STRIPE_PUBLISHABLE_KEY = TEST_STRIPE_PUB;
process.env.STRIPE_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;

const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const TABLE_ID = '22222222-2222-4222-8222-222222222222';
const TABLE_SESSION_ID = '33333333-3333-4333-8333-333333333333';
const GUEST_SESSION_ID = '44444444-4444-4444-8444-444444444444';
const BILL_ID = '55555555-5555-4555-8555-555555555555';
const PAYMENT_ID = '66666666-6666-4666-8666-666666666666';
const MENU_ITEM_ID = '77777777-7777-4777-8777-777777777777';

const { mockCreatePaymentIntent, mockRetrievePaymentIntent } = vi.hoisted(() => ({
  mockCreatePaymentIntent: vi.fn(),
  mockRetrievePaymentIntent: vi.fn(),
}));

vi.mock('stripe', async () => {
  const actual = await vi.importActual<{ default: typeof RealStripe }>('stripe');
  const ActualStripe = actual.default;
  const webhookHelper = new ActualStripe(['sk', 'test', 'webhook_helper'].join('_'));
  class MockStripe {
    paymentIntents = {
      create: mockCreatePaymentIntent,
      retrieve: mockRetrievePaymentIntent,
    };
    webhooks = {
      constructEvent: (payload: string | Buffer, header: string, secret: string) =>
        webhookHelper.webhooks.constructEvent(payload, header, secret),
    };
    static webhooks = ActualStripe.webhooks;
  }
  return { default: MockStripe };
});

const Stripe = (await import('stripe')).default as unknown as typeof RealStripe;

const mockTx = {
  restaurant: {
    findUniqueOrThrow: vi.fn(),
  },
  menuItem: {
    findMany: vi.fn(),
  },
  bill: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
  },
  order: {
    findUnique: vi.fn(),
    create: vi.fn(),
    count: vi.fn(),
  },
  payment: {
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    count: vi.fn(),
  },
  tableSession: {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
    count: vi.fn(),
  },
  guestSession: {
    updateMany: vi.fn(),
  },
  table: {
    updateMany: vi.fn(),
  },
  stripeWebhookEvent: {
    create: vi.fn(),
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
  guestSession: {
    findUnique: vi.fn(),
  },
  payment: {
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  stripeWebhookEvent: {
    create: vi.fn(),
  },
  order: {
    findMany: vi.fn(),
  },
  bill: {
    findFirst: vi.fn(),
  },
};

vi.mock('../src/config/prisma.js', () => ({
  prisma: mockPrisma,
}));

const { createApp } = await import('../src/app.js');
const { parseEnv } = await import('../src/config/env.js');
const { hashToken, signGuestSessionToken } = await import('../src/utils/crypto.js');

function mockValidGuestCookie() {
  const token = signGuestSessionToken(
    {
      guestSessionId: GUEST_SESSION_ID,
      tableSessionId: TABLE_SESSION_ID,
      tableId: TABLE_ID,
      restaurantId: RESTAURANT_ID,
    },
    60,
  );
  mockPrisma.guestSession.findUnique.mockResolvedValue({
    id: GUEST_SESSION_ID,
    tableSessionId: TABLE_SESSION_ID,
    tokenHash: hashToken(token),
    isActive: true,
    expiresAt: new Date(Date.now() + 60_000),
    tableSession: {
      id: TABLE_SESSION_ID,
      restaurantId: RESTAURANT_ID,
      tableId: TABLE_ID,
      status: TableSessionStatus.ACTIVE,
      table: {
        status: TableStatus.OCCUPIED,
        deletedAt: null,
        isSelectable: true,
        qrCodes: [{ id: 'qr-1', status: QrCodeStatus.ACTIVE }],
      },
    },
  });
  return `guest_session=${token}`;
}

describe('Stripe Test Mode Payments, Webhooks, Idempotency & Table Release', () => {
  const app = createApp();

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_SECRET_KEY = TEST_STRIPE_SECRET;
    process.env.STRIPE_PUBLISHABLE_KEY = TEST_STRIPE_PUB;
    process.env.STRIPE_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
  });

  it('strictly rejects live Stripe API keys and returns test-only public config', async () => {
    expect(() =>
      parseEnv({
        ...process.env,
        STRIPE_SECRET_KEY: ['sk', 'live', 'dummy_forbidden_key'].join('_'),
      }),
    ).toThrow(/STRIPE_SECRET_KEY/);

    expect(() =>
      parseEnv({
        ...process.env,
        STRIPE_PUBLISHABLE_KEY: ['pk', 'live', 'dummy_forbidden_key'].join('_'),
      }),
    ).toThrow(/STRIPE_PUBLISHABLE_KEY/);

    const configRes = await request(app).get('/api/v1/payments/stripe/config');
    expect(configRes.status).toBe(200);
    expect(configRes.body.data).toEqual({
      enabled: true,
      mode: 'test',
      publishableKey: TEST_STRIPE_PUB,
      currency: Currency.INR,
    });
    expect(JSON.stringify(configRes.body)).not.toContain('sk_test_');
    expect(JSON.stringify(configRes.body)).not.toContain('whsec_');

    mockPrisma.$queryRaw.mockResolvedValueOnce([{ '?column?': 1 }]);
    const healthRes = await request(app).get('/api/v1/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.data.paymentMode).toBe('CASH_OR_CARD_TEST');
  });

  it('creates an idempotent PaymentIntent using server-computed INR paise totals', async () => {
    const cookie = mockValidGuestCookie();

    mockPrisma.payment.findUnique.mockResolvedValueOnce(null);
    mockTx.restaurant.findUniqueOrThrow.mockResolvedValueOnce({
      id: RESTAURANT_ID,
      taxRate: new Prisma.Decimal('5.00'),
      serviceChargeRate: new Prisma.Decimal('0.00'),
    });
    mockTx.menuItem.findMany.mockResolvedValueOnce([
      {
        id: MENU_ITEM_ID,
        name: 'Burger',
        stationId: null,
        price: new Prisma.Decimal('200.00'),
        modifierGroups: [],
      },
    ]);
    mockTx.bill.findFirst.mockResolvedValueOnce({
      id: BILL_ID,
      invoiceNumber: 'INV-20261218-TEST1',
      subtotal: new Prisma.Decimal('0.00'),
      taxAmount: new Prisma.Decimal('0.00'),
      serviceCharge: new Prisma.Decimal('0.00'),
      discountAmount: new Prisma.Decimal('0.00'),
      totalAmount: new Prisma.Decimal('0.00'),
      paidAmount: new Prisma.Decimal('0.00'),
      status: BillStatus.OPEN,
    });

    mockCreatePaymentIntent.mockResolvedValueOnce({
      id: 'pi_test_create_1',
      client_secret: 'pi_test_create_1_secret_abc',
      amount: 21000,
      currency: 'inr',
    });

    mockPrisma.payment.create.mockResolvedValueOnce({
      id: PAYMENT_ID,
      billId: BILL_ID,
      amount: new Prisma.Decimal('210.00'),
      status: PaymentStatus.PENDING,
      stripePaymentIntentId: 'pi_test_create_1',
    });

    const createRes = await request(app)
      .post('/api/v1/payments/stripe/create-intent')
      .set('Cookie', [cookie])
      .send({
        mode: 'CART_CHECKOUT',
        idempotencyKey: 'idem-stripe-cart-001',
        items: [{ menuItemId: MENU_ITEM_ID, quantity: 1, modifierOptionIds: [] }],
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.data.paymentIntentId).toBe('pi_test_create_1');
    expect(createRes.body.data.amountInr).toBe(210);
    expect(createRes.body.data.amountPaise).toBe(21000);
    expect(createRes.body.data.mode).toBe('test');
    expect(mockCreatePaymentIntent).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 21000, currency: 'inr' }),
      { idempotencyKey: 'idem-stripe-cart-001' },
    );

    // Repeating same idempotencyKey returns existing PaymentIntent cleanly without duplicate charge
    mockPrisma.payment.findUnique.mockResolvedValueOnce({
      id: PAYMENT_ID,
      billId: BILL_ID,
      amount: new Prisma.Decimal('210.00'),
      status: PaymentStatus.PENDING,
      stripePaymentIntentId: 'pi_test_create_1',
      bill: { tableSessionId: TABLE_SESSION_ID },
    });
    mockRetrievePaymentIntent.mockResolvedValueOnce({
      id: 'pi_test_create_1',
      client_secret: 'pi_test_create_1_secret_abc',
      amount: 21000,
    });

    const retryRes = await request(app)
      .post('/api/v1/payments/stripe/create-intent')
      .set('Cookie', [cookie])
      .send({
        mode: 'CART_CHECKOUT',
        idempotencyKey: 'idem-stripe-cart-001',
        items: [{ menuItemId: MENU_ITEM_ID, quantity: 1, modifierOptionIds: [] }],
      });

    expect(retryRes.status).toBe(201);
    expect(retryRes.body.data.paymentIntentId).toBe('pi_test_create_1');
    expect(mockCreatePaymentIntent).toHaveBeenCalledTimes(1);
    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
  });

  it('verifies successful card payment, creates order, and releases table ONLY when all orders are paid', async () => {
    const cookie = mockValidGuestCookie();

    // Case A: Table still has an unpaid order / pending payment -> table MUST stay OCCUPIED
    mockPrisma.payment.findUnique.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      billId: BILL_ID,
      stripePaymentIntentId: 'pi_test_partial_1',
      bill: { tableSessionId: TABLE_SESSION_ID },
    });
    mockRetrievePaymentIntent.mockResolvedValueOnce({
      id: 'pi_test_partial_1',
      status: 'succeeded',
      currency: 'inr',
      amount_received: 21000,
      latest_charge: {
        id: 'ch_test_partial_1',
        payment_method_details: { card: { brand: 'visa', last4: '4242' } },
      },
    });
    mockTx.payment.findUnique.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      billId: BILL_ID,
      orderId: 'ord-partial-2',
      amount: new Prisma.Decimal('210.00'),
      status: PaymentStatus.PENDING,
      receiptNumber: null,
      idempotencyKey: 'idem-partial-1',
      metadataJson: {
        flow: 'SETTLE_BILL',
        guestSessionId: GUEST_SESSION_ID,
        tableId: TABLE_ID,
        tableSessionId: TABLE_SESSION_ID,
      },
      bill: {
        id: BILL_ID,
        tableId: TABLE_ID,
        tableSessionId: TABLE_SESSION_ID,
        totalAmount: new Prisma.Decimal('420.00'), // Another unpaid order exists!
        paidAmount: new Prisma.Decimal('0.00'),
      },
    });
    mockTx.payment.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    mockTx.bill.update.mockResolvedValueOnce({});
    mockTx.payment.findUniqueOrThrow.mockResolvedValueOnce({
      id: PAYMENT_ID,
      billId: BILL_ID,
      orderId: 'ord-partial-2',
      receiptNumber: 'RCP-20261218-PARTIAL',
      stripePaymentIntentId: 'pi_test_partial_1',
      status: PaymentStatus.PAID,
      method: PaymentMethod.CARD,
      provider: 'STRIPE_TEST',
      cardBrand: 'VISA',
      cardLast4: '4242',
      amount: new Prisma.Decimal('210.00'),
      paidAt: new Date(),
    });

    const partialRes = await request(app)
      .post('/api/v1/payments/stripe/verify')
      .set('Cookie', [cookie])
      .send({ paymentIntentId: 'pi_test_partial_1' });

    expect(partialRes.status).toBe(200);
    expect(partialRes.body.data.status).toBe(PaymentStatus.PAID);
    expect(partialRes.body.data.tableFreed).toBe(false);
    expect(mockTx.table.updateMany).not.toHaveBeenCalled();

    // Case B: Remaining table balance paid and zero unpaid orders remain -> table IS released
    vi.clearAllMocks();
    mockValidGuestCookie();
    mockPrisma.payment.findUnique.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      billId: BILL_ID,
      stripePaymentIntentId: 'pi_test_full_1',
      bill: { tableSessionId: TABLE_SESSION_ID },
    });
    mockRetrievePaymentIntent.mockResolvedValueOnce({
      id: 'pi_test_full_1',
      status: 'succeeded',
      currency: 'inr',
      amount_received: 21000,
      latest_charge: {
        id: 'ch_test_full_1',
        payment_method_details: { card: { brand: 'visa', last4: '4242' } },
      },
    });
    mockTx.payment.findUnique.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      billId: BILL_ID,
      orderId: null,
      amount: new Prisma.Decimal('210.00'),
      status: PaymentStatus.PENDING,
      receiptNumber: null,
      idempotencyKey: 'idem-full-cart-1',
      metadataJson: {
        flow: 'CART_CHECKOUT',
        guestSessionId: GUEST_SESSION_ID,
        tableId: TABLE_ID,
        tableSessionId: TABLE_SESSION_ID,
        items: [{ menuItemId: MENU_ITEM_ID, quantity: 1, modifierOptionIds: [] }],
      },
      bill: {
        id: BILL_ID,
        tableId: TABLE_ID,
        tableSessionId: TABLE_SESSION_ID,
        totalAmount: new Prisma.Decimal('0.00'),
        paidAmount: new Prisma.Decimal('0.00'),
      },
    });
    mockTx.payment.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.order.findUnique.mockResolvedValueOnce(null);
    mockTx.restaurant.findUniqueOrThrow.mockResolvedValueOnce({
      id: RESTAURANT_ID,
      taxRate: new Prisma.Decimal('5.00'),
      serviceChargeRate: new Prisma.Decimal('0.00'),
    });
    mockTx.menuItem.findMany.mockResolvedValueOnce([
      {
        id: MENU_ITEM_ID,
        name: 'Burger',
        stationId: null,
        price: new Prisma.Decimal('200.00'),
        modifierGroups: [],
      },
    ]);
    mockTx.bill.findUnique.mockResolvedValueOnce({
      id: BILL_ID,
      tableId: TABLE_ID,
      tableSessionId: TABLE_SESSION_ID,
      subtotal: new Prisma.Decimal('0.00'),
      discountAmount: new Prisma.Decimal('0.00'),
      totalAmount: new Prisma.Decimal('0.00'),
      paidAmount: new Prisma.Decimal('0.00'),
    });
    mockTx.order.create.mockResolvedValueOnce({
      id: 'ord-paid-full-1',
      orderNumber: 'ORD-STRIPE1',
      status: OrderStatus.PENDING_CONFIRMATION,
      updatedAt: new Date(),
      table: { label: 'Table 1', zone: 'Main Hall' },
      items: [{ id: 'oi-1', stationId: null }],
    });
    mockTx.bill.update.mockResolvedValue({});
    mockTx.bill.findUniqueOrThrow.mockResolvedValueOnce({
      id: BILL_ID,
      tableId: TABLE_ID,
      tableSessionId: TABLE_SESSION_ID,
      totalAmount: new Prisma.Decimal('210.00'),
      paidAmount: new Prisma.Decimal('0.00'),
    });
    mockTx.bill.count.mockResolvedValueOnce(0);
    mockTx.order.count.mockResolvedValueOnce(0);
    mockTx.payment.count.mockResolvedValueOnce(0);
    mockTx.tableSession.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.guestSession.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.tableSession.count.mockResolvedValueOnce(0);
    mockTx.table.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.payment.findUniqueOrThrow.mockResolvedValueOnce({
      id: PAYMENT_ID,
      billId: BILL_ID,
      orderId: 'ord-paid-full-1',
      receiptNumber: 'RCP-20261218-FULL1',
      stripePaymentIntentId: 'pi_test_full_1',
      status: PaymentStatus.PAID,
      method: PaymentMethod.CARD,
      provider: 'STRIPE_TEST',
      cardBrand: 'VISA',
      cardLast4: '4242',
      amount: new Prisma.Decimal('210.00'),
      paidAt: new Date(),
    });

    const fullRes = await request(app)
      .post('/api/v1/payments/stripe/verify')
      .set('Cookie', [cookie])
      .send({ paymentIntentId: 'pi_test_full_1' });

    expect(fullRes.status).toBe(200);
    expect(fullRes.body.data.status).toBe(PaymentStatus.PAID);
    expect(fullRes.body.data.cardLast4).toBe('4242');
    expect(fullRes.body.data.tableFreed).toBe(true);
    expect(mockTx.order.create).toHaveBeenCalledTimes(1);
    expect(mockTx.table.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: TABLE_ID, status: TableStatus.OCCUPIED }),
        data: { status: TableStatus.AVAILABLE },
      }),
    );
  });

  it('records simulated failed card payments via verified webhook without creating orders or freeing table', async () => {
    const payload = JSON.stringify({
      id: 'evt_test_failed_1',
      object: 'event',
      type: 'payment_intent.payment_failed',
      data: {
        object: {
          id: 'pi_test_fail_1',
          object: 'payment_intent',
          currency: 'inr',
          amount: 21000,
          status: 'requires_payment_method',
          last_payment_error: {
            code: 'card_declined',
            message: 'Your card was declined.',
          },
        },
      },
    });
    const sig = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: process.env.STRIPE_WEBHOOK_SECRET!,
    });

    mockTx.stripeWebhookEvent.create.mockResolvedValueOnce({ id: 'swe-1' });
    mockTx.payment.findUnique.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      billId: BILL_ID,
      status: PaymentStatus.PENDING,
      bill: { id: BILL_ID },
    });
    mockTx.payment.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.payment.findUniqueOrThrow.mockResolvedValueOnce({
      id: PAYMENT_ID,
      status: PaymentStatus.FAILED,
      failureCode: 'card_declined',
      failureMessage: 'Your card was declined.',
    });

    const failWebhookRes = await request(app)
      .post('/api/v1/payments/stripe/webhook')
      .set('stripe-signature', sig)
      .set('Content-Type', 'application/json')
      .send(payload);

    expect(failWebhookRes.status).toBe(200);
    expect(failWebhookRes.body.data.status).toBe('FAILED');
    expect(mockTx.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: PaymentStatus.FAILED,
          failureCode: 'card_declined',
          failureMessage: 'Your card was declined.',
        }),
      }),
    );
    expect(mockTx.order.create).not.toHaveBeenCalled();
    expect(mockTx.table.updateMany).not.toHaveBeenCalled();
  });

  it('rejects invalid webhook signatures and ignores duplicate webhook events idempotently', async () => {
    const payload = JSON.stringify({
      id: 'evt_test_dup_1',
      object: 'event',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_test_dup_1',
          object: 'payment_intent',
          currency: 'inr',
          amount_received: 21000,
          status: 'succeeded',
        },
      },
    });

    // 1. Forged / invalid signature must be rejected with 400 and touch zero DB tables
    const invalidSigRes = await request(app)
      .post('/api/v1/payments/stripe/webhook')
      .set('stripe-signature', 't=123,v1=deadbeef_forged_signature')
      .set('Content-Type', 'application/json')
      .send(payload);

    expect(invalidSigRes.status).toBe(400);
    expect(invalidSigRes.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    expect(mockTx.payment.updateMany).not.toHaveBeenCalled();

    // 2. Duplicate signed webhook hits P2002 on stripeEventId -> returns 200 duplicate without side effects
    const validSig = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: process.env.STRIPE_WEBHOOK_SECRET!,
    });
    mockRetrievePaymentIntent.mockResolvedValueOnce({
      id: 'pi_test_dup_1',
      currency: 'inr',
      amount_received: 21000,
      status: 'succeeded',
    });
    mockTx.stripeWebhookEvent.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );

    const dupRes = await request(app)
      .post('/api/v1/payments/stripe/webhook')
      .set('stripe-signature', validSig)
      .set('Content-Type', 'application/json')
      .send(payload);

    expect(dupRes.status).toBe(200);
    expect(dupRes.body.data.received).toBe(true);
    expect(dupRes.body.data.duplicate).toBe(true);
    expect(mockTx.payment.updateMany).not.toHaveBeenCalled();
    expect(mockTx.order.create).not.toHaveBeenCalled();
  });

  it('allows /stripe/verify to confirm PAID receipt even after webhook already closed the table session', async () => {
    const token = signGuestSessionToken(
      {
        guestSessionId: GUEST_SESSION_ID,
        tableSessionId: TABLE_SESSION_ID,
        tableId: TABLE_ID,
        restaurantId: RESTAURANT_ID,
      },
      60,
    );
    const cookie = `guest_session=${token}`;
    const closedSessionRecord = {
      id: GUEST_SESSION_ID,
      tableSessionId: TABLE_SESSION_ID,
      tokenHash: hashToken(token),
      isActive: false,
      expiresAt: new Date(Date.now() + 60_000),
      tableSession: {
        id: TABLE_SESSION_ID,
        restaurantId: RESTAURANT_ID,
        tableId: TABLE_ID,
        status: TableSessionStatus.CLOSED,
        table: {
          status: TableStatus.AVAILABLE,
          deletedAt: null,
          isSelectable: true,
          qrCodes: [{ id: 'qr-1', status: QrCodeStatus.ACTIVE }],
        },
      },
    };

    mockPrisma.guestSession.findUnique.mockResolvedValueOnce(closedSessionRecord);
    mockPrisma.payment.findUnique.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      billId: BILL_ID,
      stripePaymentIntentId: 'pi_test_webhook_first_1',
      bill: { tableSessionId: TABLE_SESSION_ID },
    });
    mockRetrievePaymentIntent.mockResolvedValueOnce({
      id: 'pi_test_webhook_first_1',
      status: 'succeeded',
      currency: 'inr',
      amount_received: 21000,
      latest_charge: {
        id: 'ch_test_webhook_first_1',
        payment_method_details: { card: { brand: 'visa', last4: '4242' } },
      },
    });
    mockTx.payment.findUnique.mockResolvedValueOnce({
      id: PAYMENT_ID,
      restaurantId: RESTAURANT_ID,
      billId: BILL_ID,
      orderId: 'ord-webhook-first-1',
      receiptNumber: 'RCP-20261222-RACE1',
      stripePaymentIntentId: 'pi_test_webhook_first_1',
      status: PaymentStatus.PAID,
      method: PaymentMethod.CARD,
      provider: 'STRIPE_TEST',
      cardBrand: 'VISA',
      cardLast4: '4242',
      amount: new Prisma.Decimal('210.00'),
      paidAt: new Date(),
      bill: {
        id: BILL_ID,
        tableId: TABLE_ID,
        tableSessionId: TABLE_SESSION_ID,
        totalAmount: new Prisma.Decimal('210.00'),
        paidAmount: new Prisma.Decimal('210.00'),
      },
    });
    mockTx.tableSession.findUnique.mockResolvedValueOnce({
      status: TableSessionStatus.CLOSED,
    });

    const verifyRes = await request(app)
      .post('/api/v1/payments/stripe/verify')
      .set('Cookie', [cookie])
      .send({ paymentIntentId: 'pi_test_webhook_first_1' });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.status).toBe(PaymentStatus.PAID);
    expect(verifyRes.body.data.receiptNumber).toBe('RCP-20261222-RACE1');
    expect(verifyRes.body.data.tableFreed).toBe(true);
    expect(verifyRes.body.data.alreadyProcessed).toBe(true);

    // Closed sessions CAN still read their own live order tracker via /orders/my-session
    mockPrisma.guestSession.findUnique.mockResolvedValueOnce(closedSessionRecord);
    mockPrisma.order.findMany.mockResolvedValueOnce([
      {
        id: 'ord-webhook-first-1',
        orderNumber: 'ORD-LIVE-1',
        status: OrderStatus.PREPARING,
        subtotal: new Prisma.Decimal('200.00'),
        taxAmount: new Prisma.Decimal('10.00'),
        totalAmount: new Prisma.Decimal('210.00'),
        createdAt: new Date(),
        updatedAt: new Date(),
        table: { label: 'Patio 1', zone: 'Patio' },
        items: [],
        statusHistory: [],
        payments: [
          {
            id: PAYMENT_ID,
            status: PaymentStatus.PAID,
            method: PaymentMethod.CARD,
            provider: 'STRIPE_TEST',
            stripePaymentIntentId: 'pi_test_webhook_first_1',
            cardBrand: 'VISA',
            cardLast4: '4242',
            failureCode: null,
            failureMessage: null,
            currency: Currency.INR,
            amount: new Prisma.Decimal('210.00'),
            receiptNumber: 'RCP-20261222-RACE1',
            paidAt: new Date(),
          },
        ],
      },
    ]);
    mockPrisma.bill.findFirst.mockResolvedValueOnce({
      id: BILL_ID,
      invoiceNumber: 'INV-20261222-1',
      status: BillStatus.PAID,
      subtotal: new Prisma.Decimal('200.00'),
      taxAmount: new Prisma.Decimal('10.00'),
      serviceCharge: new Prisma.Decimal('0.00'),
      discountAmount: new Prisma.Decimal('0.00'),
      totalAmount: new Prisma.Decimal('210.00'),
      paidAmount: new Prisma.Decimal('210.00'),
      settledAt: new Date(),
    });

    const liveTrackRes = await request(app)
      .get('/api/v1/orders/my-session')
      .set('Cookie', [cookie]);

    expect(liveTrackRes.status).toBe(200);
    expect(liveTrackRes.body.data.orders).toHaveLength(1);
    expect(liveTrackRes.body.data.orders[0].orderNumber).toBe('ORD-LIVE-1');
    expect(liveTrackRes.body.data.bill.status).toBe(BillStatus.PAID);

    // Closed sessions must still be rejected on normal order placement
    mockPrisma.guestSession.findUnique.mockResolvedValueOnce(closedSessionRecord);
    const closedOrderRes = await request(app)
      .post('/api/v1/orders')
      .set('Cookie', [cookie])
      .send({ items: [{ menuItemId: MENU_ITEM_ID, quantity: 1, modifierOptionIds: [] }] });

    expect(closedOrderRes.status).toBe(401);
    expect(closedOrderRes.body.error.code).toBe('GUEST_SESSION_EXPIRED');
  });
});
