import Stripe from 'stripe';
import {
  BillStatus,
  Currency,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  TableSessionStatus,
} from '@prisma/client';
import { OrderStatus as SharedOrderStatus } from '@qrms/shared';
import { parseEnv } from '../../config/env.js';
import { prisma } from '../../config/prisma.js';
import { emitBillUpdated, emitOrderCreated } from '../../config/socket.js';
import { AppError } from '../../middleware/error.middleware.js';
import { recordAuditLog } from '../../utils/audit.js';
import {
  createOrderWithBillTx,
  validateAndPriceOrderItemsTx,
  type PlaceOrderItemInput,
} from '../orders/order.service.js';
import {
  generateReceiptNumber,
  settleBillAndReleaseTableIfFullyPaidTx,
} from './settlement.helper.js';

type StripeCheckoutFlow = 'CART_CHECKOUT' | 'SETTLE_BILL';

interface CartCheckoutMetadata {
  flow: StripeCheckoutFlow;
  guestSessionId: string;
  tableId: string;
  tableSessionId: string;
  specialInstructions?: string;
  items?: PlaceOrderItemInput[];
}

function generateInvoiceNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = Math.random().toString(16).slice(2, 8).toUpperCase();
  return `INV-${datePart}-${rand}`;
}

function getRuntimeStripeKeys() {
  const runtimeEnv = parseEnv(process.env);
  const secretKey = runtimeEnv.STRIPE_SECRET_KEY;
  const webhookSecret = runtimeEnv.STRIPE_WEBHOOK_SECRET;
  const publishableKey = runtimeEnv.STRIPE_PUBLISHABLE_KEY;

  if (secretKey && !secretKey.startsWith('sk_test_')) {
    throw new AppError(
      500,
      'STRIPE_LIVE_MODE_FORBIDDEN',
      'Only Stripe Test Mode secret keys (sk_test_) are permitted.',
    );
  }
  if (publishableKey && !publishableKey.startsWith('pk_test_')) {
    throw new AppError(
      500,
      'STRIPE_LIVE_MODE_FORBIDDEN',
      'Only Stripe Test Mode publishable keys (pk_test_) are permitted.',
    );
  }

  return { secretKey, webhookSecret, publishableKey };
}

export function isStripeTestModeEnabled(): boolean {
  try {
    const { secretKey } = getRuntimeStripeKeys();
    return Boolean(secretKey && secretKey.startsWith('sk_test_'));
  } catch {
    return false;
  }
}

function requireStripeClient(): {
  stripe: Stripe;
  webhookSecret?: string;
  publishableKey?: string;
} {
  const { secretKey, webhookSecret, publishableKey } = getRuntimeStripeKeys();
  if (!secretKey) {
    throw new AppError(
      503,
      'STRIPE_NOT_CONFIGURED',
      'Stripe Test Mode is not configured on the server.',
    );
  }

  return {
    stripe: new Stripe(secretKey),
    webhookSecret,
    publishableKey,
  };
}

function toPaise(amountDecimal: Prisma.Decimal): number {
  return Math.round(Number(amountDecimal.toFixed(2)) * 100);
}

function extractCardMetadata(intent: Stripe.PaymentIntent): {
  chargeId: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
} {
  const latestCharge =
    intent.latest_charge && typeof intent.latest_charge === 'object'
      ? (intent.latest_charge as Stripe.Charge)
      : null;

  const chargeId =
    typeof intent.latest_charge === 'string'
      ? intent.latest_charge
      : (latestCharge?.id ?? null);

  const cardDetails = latestCharge?.payment_method_details?.card;
  return {
    chargeId,
    cardBrand: cardDetails?.brand ? String(cardDetails.brand).toUpperCase() : null,
    cardLast4: cardDetails?.last4 ?? null,
  };
}

function parsePaymentMetadata(raw: Prisma.JsonValue | null): CartCheckoutMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.flow !== 'CART_CHECKOUT' && obj.flow !== 'SETTLE_BILL') {
    return null;
  }
  return obj as unknown as CartCheckoutMetadata;
}

export class StripePaymentService {
  getPublicConfig() {
    const { secretKey, publishableKey } = getRuntimeStripeKeys();
    return {
      enabled: Boolean(secretKey),
      mode: 'test' as const,
      publishableKey: secretKey ? (publishableKey ?? null) : null,
      currency: Currency.INR,
    };
  }

  async createPaymentIntentForGuest(input: {
    restaurantId: string;
    tableId: string;
    tableSessionId: string;
    guestSessionId: string;
    mode: StripeCheckoutFlow;
    idempotencyKey: string;
    billId?: string;
    specialInstructions?: string;
    items?: PlaceOrderItemInput[];
  }) {
    const { stripe } = requireStripeClient();

    const existing = await prisma.payment.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: { bill: { select: { tableSessionId: true } } },
    });

    if (existing) {
      if (existing.bill.tableSessionId !== input.tableSessionId) {
        throw new AppError(403, 'FORBIDDEN', 'Idempotency key belongs to another table session');
      }
      if (existing.status === PaymentStatus.PAID) {
        throw new AppError(
          409,
          'PAYMENT_ALREADY_COMPLETED',
          'This payment attempt has already been completed.',
        );
      }
      if (existing.stripePaymentIntentId) {
        const reused = await stripe.paymentIntents.retrieve(existing.stripePaymentIntentId);
        return {
          paymentId: existing.id,
          billId: existing.billId,
          paymentIntentId: reused.id,
          clientSecret: reused.client_secret,
          amountInr: Number(existing.amount.toFixed(2)),
          amountPaise: reused.amount,
          currency: Currency.INR,
          status: existing.status,
          mode: 'test' as const,
        };
      }
    }

    const prepared = await prisma.$transaction(async (tx) => {
      if (input.mode === 'CART_CHECKOUT') {
        if (!input.items || input.items.length === 0) {
          throw new AppError(400, 'EMPTY_CART', 'At least one item is required for card checkout');
        }

        const priced = await validateAndPriceOrderItemsTx(tx, input.restaurantId, input.items);

        let bill = await tx.bill.findFirst({
          where: {
            tableSessionId: input.tableSessionId,
            status: { in: [BillStatus.OPEN, BillStatus.PARTIALLY_PAID] },
          },
        });

        if (!bill) {
          bill = await tx.bill.create({
            data: {
              invoiceNumber: generateInvoiceNumber(),
              restaurantId: input.restaurantId,
              tableId: input.tableId,
              tableSessionId: input.tableSessionId,
              currency: Currency.INR,
            },
          });
        }

        return {
          bill,
          amountDecimal: priced.orderTotal,
          metadataJson: {
            flow: 'CART_CHECKOUT',
            guestSessionId: input.guestSessionId,
            tableId: input.tableId,
            tableSessionId: input.tableSessionId,
            specialInstructions: input.specialInstructions,
            items: input.items,
          } satisfies CartCheckoutMetadata,
        };
      }

      // SETTLE_BILL: pay remaining unpaid balance of active table session bill
      const bill = await tx.bill.findFirst({
        where: {
          ...(input.billId ? { id: input.billId } : {}),
          restaurantId: input.restaurantId,
          tableSessionId: input.tableSessionId,
          status: { in: [BillStatus.OPEN, BillStatus.PARTIALLY_PAID] },
        },
        orderBy: { createdAt: 'desc' },
      });

      if (!bill) {
        throw new AppError(404, 'BILL_NOT_FOUND', 'No open bill found for this table session');
      }

      const remainingBalance = bill.totalAmount.sub(bill.paidAmount);
      if (remainingBalance.lte(0)) {
        throw new AppError(409, 'BILL_ALREADY_PAID', 'This table bill is already settled');
      }

      return {
        bill,
        amountDecimal: remainingBalance,
        metadataJson: {
          flow: 'SETTLE_BILL',
          guestSessionId: input.guestSessionId,
          tableId: input.tableId,
          tableSessionId: input.tableSessionId,
        } satisfies CartCheckoutMetadata,
      };
    });

    const amountPaise = toPaise(prepared.amountDecimal);
    if (amountPaise <= 0) {
      throw new AppError(400, 'INVALID_AMOUNT', 'Payment amount must be greater than zero');
    }

    let intent: Stripe.PaymentIntent;
    try {
      intent = await stripe.paymentIntents.create(
        {
          amount: amountPaise,
          currency: 'inr',
          automatic_payment_methods: { enabled: true },
          description: `FoodForest ${input.mode === 'CART_CHECKOUT' ? 'QR Order' : 'Bill Settlement'} (${prepared.bill.invoiceNumber})`,
          metadata: {
            restaurantId: input.restaurantId,
            billId: prepared.bill.id,
            tableId: input.tableId,
            tableSessionId: input.tableSessionId,
            guestSessionId: input.guestSessionId,
            flow: input.mode,
            idempotencyKey: input.idempotencyKey,
          },
        },
        { idempotencyKey: input.idempotencyKey },
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to initiate Stripe test payment';
      throw new AppError(400, 'STRIPE_PAYMENT_INIT_FAILED', message);
    }

    const payment = await prisma.payment.create({
      data: {
        restaurantId: input.restaurantId,
        billId: prepared.bill.id,
        amount: prepared.amountDecimal,
        currency: Currency.INR,
        method: PaymentMethod.CARD,
        status: PaymentStatus.PENDING,
        provider: 'STRIPE_TEST',
        idempotencyKey: input.idempotencyKey,
        stripePaymentIntentId: intent.id,
        metadataJson: prepared.metadataJson as unknown as Prisma.InputJsonValue,
        notes: 'Stripe Test Mode payment initiated',
      },
    });

    return {
      paymentId: payment.id,
      billId: payment.billId,
      paymentIntentId: intent.id,
      clientSecret: intent.client_secret,
      amountInr: Number(prepared.amountDecimal.toFixed(2)),
      amountPaise,
      currency: Currency.INR,
      status: payment.status,
      mode: 'test' as const,
    };
  }

  private async finalizeSucceededIntentTx(
    tx: Prisma.TransactionClient,
    intent: Stripe.PaymentIntent,
  ) {
    const payment = await tx.payment.findUnique({
      where: { stripePaymentIntentId: intent.id },
      include: { bill: true },
    });

    if (!payment) {
      throw new AppError(404, 'PAYMENT_NOT_FOUND', `No payment matches intent ${intent.id}`);
    }

    if (intent.currency.toLowerCase() !== 'inr') {
      throw new AppError(400, 'PAYMENT_CURRENCY_MISMATCH', 'Unexpected payment currency');
    }

    const expectedPaise = toPaise(payment.amount);
    if (intent.amount_received < expectedPaise) {
      throw new AppError(
        400,
        'PAYMENT_AMOUNT_MISMATCH',
        'Verified Stripe received amount is lower than required order total',
      );
    }

    if (payment.status === PaymentStatus.PAID) {
      const closedSession = payment.bill.tableSessionId
        ? await tx.tableSession?.findUnique?.({
            where: { id: payment.bill.tableSessionId },
            select: { status: true },
          })
        : null;
      return {
        payment,
        alreadyProcessed: true,
        tableFreed: closedSession?.status === TableSessionStatus.CLOSED,
        createdOrderPayload: null,
        billTotalAmount: Number(payment.bill.totalAmount.toFixed(2)),
      };
    }

    const paidAt = new Date();
    const receiptNumber = payment.receiptNumber ?? generateReceiptNumber();
    const { chargeId, cardBrand, cardLast4 } = extractCardMetadata(intent);

    const claimed = await tx.payment.updateMany({
      where: {
        id: payment.id,
        status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
      },
      data: {
        status: PaymentStatus.PAID,
        receiptNumber,
        stripeChargeId: chargeId,
        cardBrand,
        cardLast4,
        failureCode: null,
        failureMessage: null,
        paidAt,
        notes: cardLast4
          ? `Stripe Test card payment (${cardBrand ?? 'CARD'} •••• ${cardLast4})`
          : 'Stripe Test card payment confirmed',
      },
    });

    if (claimed.count !== 1) {
      const latest = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
      const closedSession = payment.bill.tableSessionId
        ? await tx.tableSession?.findUnique?.({
            where: { id: payment.bill.tableSessionId },
            select: { status: true },
          })
        : null;
      return {
        payment: latest,
        alreadyProcessed: true,
        tableFreed: closedSession?.status === TableSessionStatus.CLOSED,
        createdOrderPayload: null,
        billTotalAmount: Number(payment.bill.totalAmount.toFixed(2)),
      };
    }

    const meta = parsePaymentMetadata(payment.metadataJson);
    let orderId = payment.orderId;
    let activeBill = payment.bill;
    let createdOrderPayload: {
      orderId: string;
      orderNumber: string;
      tableLabel: string;
      status: SharedOrderStatus;
      stationIds: string[];
      updatedAt: string;
    } | null = null;

    if (meta?.flow === 'CART_CHECKOUT' && !orderId && meta.items && meta.items.length > 0) {
      const existingOrder = payment.idempotencyKey
        ? await tx.order.findUnique({
            where: { idempotencyKey: payment.idempotencyKey },
            include: { items: true, table: { select: { label: true } } },
          })
        : null;

      if (existingOrder) {
        orderId = existingOrder.id;
      } else {
        const created = await createOrderWithBillTx(tx, {
          restaurantId: payment.restaurantId,
          tableId: activeBill.tableId,
          tableSessionId: activeBill.tableSessionId,
          guestSessionId: meta.guestSessionId,
          billId: activeBill.id,
          idempotencyKey: payment.idempotencyKey ?? undefined,
          specialInstructions: meta.specialInstructions,
          items: meta.items,
          statusReason: 'Customer paid via Stripe Test Mode card',
        });

        orderId = created.order.id;
        activeBill = await tx.bill.findUniqueOrThrow({ where: { id: created.updatedBill.id } });
        createdOrderPayload = {
          orderId: created.order.id,
          orderNumber: created.order.orderNumber,
          tableLabel: created.order.table.label,
          status: created.order.status as unknown as SharedOrderStatus,
          stationIds: created.stationIds,
          updatedAt: created.order.updatedAt.toISOString(),
        };

        await tx.payment.update({
          where: { id: payment.id },
          data: { orderId },
        });
      }
    } else if (meta?.flow === 'SETTLE_BILL') {
      // Void any pending CASH placeholders on the bill that are now covered online by card
      await tx.payment.updateMany({
        where: {
          billId: activeBill.id,
          method: PaymentMethod.CASH,
          status: PaymentStatus.PENDING,
        },
        data: {
          status: PaymentStatus.VOIDED,
          notes: 'Superseded by Stripe Test card bill settlement',
        },
      });
    }

    const { tableFreed } = await settleBillAndReleaseTableIfFullyPaidTx(tx, {
      billId: activeBill.id,
      tableId: activeBill.tableId,
      tableSessionId: activeBill.tableSessionId,
      billTotalAmount: activeBill.totalAmount,
      billPaidAmount: activeBill.paidAmount,
      newlyPaidAmount: payment.amount,
      settledAt: paidAt,
    });

    await recordAuditLog(
      {
        restaurantId: payment.restaurantId,
        action: 'STRIPE_PAYMENT_SUCCEEDED',
        entityType: 'Payment',
        entityId: payment.id,
        diffJson: {
          billId: activeBill.id,
          orderId,
          stripePaymentIntentId: intent.id,
          stripeChargeId: chargeId,
          cardBrand,
          cardLast4,
          amountInr: payment.amount.toFixed(2),
          receiptNumber,
          tableFreed,
        },
      },
      tx,
    );

    const updatedPayment = await tx.payment.findUniqueOrThrow({
      where: { id: payment.id },
    });

    return {
      payment: updatedPayment,
      alreadyProcessed: false,
      tableFreed,
      createdOrderPayload,
      billTotalAmount: Number(activeBill.totalAmount.toFixed(2)),
      tableId: activeBill.tableId,
      tableSessionId: activeBill.tableSessionId,
    };
  }

  private async recordFailedIntentTx(
    tx: Prisma.TransactionClient,
    intent: Stripe.PaymentIntent,
  ) {
    const payment = await tx.payment.findUnique({
      where: { stripePaymentIntentId: intent.id },
      include: { bill: true },
    });

    if (!payment) {
      throw new AppError(404, 'PAYMENT_NOT_FOUND', `No payment matches intent ${intent.id}`);
    }

    if (payment.status === PaymentStatus.PAID) {
      return { payment, alreadyPaid: true };
    }

    const failureCode = intent.last_payment_error?.code ?? 'card_declined';
    const failureMessage =
      intent.last_payment_error?.message ?? 'Your test card was declined.';
    const { chargeId, cardBrand, cardLast4 } = extractCardMetadata(intent);

    await tx.payment.updateMany({
      where: {
        id: payment.id,
        status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
      },
      data: {
        status: PaymentStatus.FAILED,
        stripeChargeId: chargeId,
        cardBrand,
        cardLast4,
        failureCode,
        failureMessage,
        notes: `Stripe Test card failure: ${failureMessage}`,
      },
    });

    await recordAuditLog(
      {
        restaurantId: payment.restaurantId,
        action: 'STRIPE_PAYMENT_FAILED',
        entityType: 'Payment',
        entityId: payment.id,
        diffJson: {
          billId: payment.billId,
          stripePaymentIntentId: intent.id,
          failureCode,
          failureMessage,
        },
      },
      tx,
    );

    const updatedPayment = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
    return { payment: updatedPayment, alreadyPaid: false };
  }

  private emitRealtimeAfterPayment(
    restaurantId: string,
    result: {
      alreadyProcessed: boolean;
      createdOrderPayload: {
        orderId: string;
        orderNumber: string;
        tableLabel: string;
        status: SharedOrderStatus;
        stationIds: string[];
        updatedAt: string;
      } | null;
      billTotalAmount: number;
      tableId?: string;
      tableSessionId?: string | null;
      payment: { billId: string };
    },
  ) {
    if (result.alreadyProcessed) {
      return;
    }

    if (result.createdOrderPayload && result.tableId && result.tableSessionId) {
      emitOrderCreated({
        orderId: result.createdOrderPayload.orderId,
        orderNumber: result.createdOrderPayload.orderNumber,
        restaurantId,
        tableId: result.tableId,
        tableLabel: result.createdOrderPayload.tableLabel,
        tableSessionId: result.tableSessionId,
        status: result.createdOrderPayload.status,
        stationIds: result.createdOrderPayload.stationIds,
        updatedAt: result.createdOrderPayload.updatedAt,
      });
    }

    if (result.tableSessionId) {
      emitBillUpdated({
        restaurantId,
        tableSessionId: result.tableSessionId,
        billId: result.payment.billId,
        totalAmount: result.billTotalAmount,
      });
    }
  }

  async verifyPaymentIntentForGuest(input: {
    restaurantId: string;
    tableSessionId: string;
    paymentIntentId: string;
  }) {
    const { stripe } = requireStripeClient();

    const existing = await prisma.payment.findUnique({
      where: { stripePaymentIntentId: input.paymentIntentId },
      include: { bill: { select: { tableSessionId: true } } },
    });

    if (!existing || existing.restaurantId !== input.restaurantId) {
      throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found');
    }
    if (existing.bill.tableSessionId !== input.tableSessionId) {
      throw new AppError(403, 'FORBIDDEN', 'Payment belongs to another table session');
    }

    const intent = await stripe.paymentIntents.retrieve(input.paymentIntentId, {
      expand: ['latest_charge'],
    });

    if (intent.status === 'succeeded') {
      const txResult = await prisma.$transaction((tx) =>
        this.finalizeSucceededIntentTx(tx, intent),
      );
      this.emitRealtimeAfterPayment(input.restaurantId, txResult);

      return {
        paymentId: txResult.payment.id,
        billId: txResult.payment.billId,
        orderId: txResult.payment.orderId,
        receiptNumber: txResult.payment.receiptNumber,
        stripePaymentIntentId: txResult.payment.stripePaymentIntentId,
        status: txResult.payment.status,
        method: txResult.payment.method,
        provider: txResult.payment.provider,
        cardBrand: txResult.payment.cardBrand,
        cardLast4: txResult.payment.cardLast4,
        amountInr: Number(txResult.payment.amount.toFixed(2)),
        paidAt: txResult.payment.paidAt,
        tableFreed: txResult.tableFreed,
        alreadyProcessed: txResult.alreadyProcessed,
      };
    }

    if (
      intent.status === 'requires_payment_method' &&
      intent.last_payment_error
    ) {
      const failed = await prisma.$transaction((tx) => this.recordFailedIntentTx(tx, intent));
      return {
        paymentId: failed.payment.id,
        billId: failed.payment.billId,
        orderId: failed.payment.orderId,
        receiptNumber: failed.payment.receiptNumber,
        stripePaymentIntentId: failed.payment.stripePaymentIntentId,
        status: failed.payment.status,
        method: failed.payment.method,
        provider: failed.payment.provider,
        failureCode: failed.payment.failureCode,
        failureMessage: failed.payment.failureMessage,
        amountInr: Number(failed.payment.amount.toFixed(2)),
        tableFreed: false,
      };
    }

    return {
      paymentId: existing.id,
      billId: existing.billId,
      orderId: existing.orderId,
      receiptNumber: existing.receiptNumber,
      stripePaymentIntentId: existing.stripePaymentIntentId,
      status: existing.status,
      stripeStatus: intent.status,
      method: existing.method,
      provider: existing.provider,
      amountInr: Number(existing.amount.toFixed(2)),
      tableFreed: false,
    };
  }

  async handleWebhook(rawBody: Buffer, signatureHeader: string | undefined) {
    const { stripe, webhookSecret } = requireStripeClient();

    if (!webhookSecret) {
      throw new AppError(
        503,
        'STRIPE_WEBHOOK_NOT_CONFIGURED',
        'Stripe webhook secret is not configured on the server.',
      );
    }

    if (!signatureHeader || !Buffer.isBuffer(rawBody)) {
      throw new AppError(
        400,
        'INVALID_WEBHOOK_SIGNATURE',
        'Missing or malformed Stripe webhook signature',
      );
    }

    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(rawBody, signatureHeader, webhookSecret);
    } catch {
      throw new AppError(
        400,
        'INVALID_WEBHOOK_SIGNATURE',
        'Stripe webhook signature verification failed',
      );
    }

    if (event.type === 'payment_intent.succeeded') {
      const pi = event.data.object as Stripe.PaymentIntent;
      const expandedIntent = await stripe.paymentIntents
        .retrieve(pi.id, { expand: ['latest_charge'] })
        .catch(() => pi);

      try {
        const outcome = await prisma.$transaction(async (tx) => {
          await tx.stripeWebhookEvent.create({
            data: {
              stripeEventId: event.id,
              eventType: event.type,
              paymentIntentId: pi.id,
            },
          });
          return this.finalizeSucceededIntentTx(tx, expandedIntent);
        });

        this.emitRealtimeAfterPayment(outcome.payment.restaurantId, outcome);
        return { received: true, duplicate: false, eventType: event.type, status: 'PAID' };
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          return { received: true, duplicate: true, eventType: event.type };
        }
        throw err;
      }
    }

    if (event.type === 'payment_intent.payment_failed') {
      const pi = event.data.object as Stripe.PaymentIntent;
      try {
        await prisma.$transaction(async (tx) => {
          await tx.stripeWebhookEvent.create({
            data: {
              stripeEventId: event.id,
              eventType: event.type,
              paymentIntentId: pi.id,
            },
          });
          return this.recordFailedIntentTx(tx, pi);
        });
        return { received: true, duplicate: false, eventType: event.type, status: 'FAILED' };
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          return { received: true, duplicate: true, eventType: event.type };
        }
        throw err;
      }
    }

    try {
      await prisma.stripeWebhookEvent.create({
        data: {
          stripeEventId: event.id,
          eventType: event.type,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { received: true, duplicate: true, eventType: event.type };
      }
      throw err;
    }

    return { received: true, duplicate: false, eventType: event.type };
  }
}

export const stripePaymentService = new StripePaymentService();
