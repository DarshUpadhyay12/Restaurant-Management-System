import crypto from 'node:crypto';
import {
  BillStatus,
  Currency,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { emitBillUpdated } from '../../config/socket.js';
import { AppError } from '../../middleware/error.middleware.js';
import { recordAuditLog } from '../../utils/audit.js';
import type {
  CreatePendingPaymentInput,
  MarkPaymentPaidInput,
  PaymentStrategy,
  PaymentSummary,
} from './payment.strategy.js';

function generateReceiptNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = crypto.randomBytes(5).toString('hex').toUpperCase();
  return `RCP-${datePart}-${randomPart}`;
}

export class CashPaymentService implements PaymentStrategy {
  public readonly method = PaymentMethod.CASH;

  async createPendingPayment(input: CreatePendingPaymentInput): Promise<PaymentSummary> {
    const amountDecimal = new Prisma.Decimal(input.amount);
    if (amountDecimal.lte(0)) {
      throw new AppError(400, 'INVALID_AMOUNT', 'Payment amount must be greater than zero');
    }

    const bill = await prisma.bill.findFirst({
      where: { id: input.billId, restaurantId: input.restaurantId },
    });

    if (!bill) {
      throw new AppError(404, 'BILL_NOT_FOUND', 'Bill not found');
    }
    if (bill.status === BillStatus.PAID || bill.status === BillStatus.VOIDED) {
      throw new AppError(400, 'BILL_NOT_PAYABLE', `Cannot initiate payment on a ${bill.status} bill`);
    }

    if (input.orderId) {
      const order = await prisma.order.findFirst({
        where: { id: input.orderId, restaurantId: input.restaurantId, billId: bill.id },
      });
      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Referenced order does not belong to this bill');
      }
    }

    const payment = await prisma.payment.create({
      data: {
        restaurantId: input.restaurantId,
        billId: bill.id,
        orderId: input.orderId ?? null,
        amount: amountDecimal,
        currency: Currency.INR,
        method: PaymentMethod.CASH,
        status: PaymentStatus.PENDING,
        notes: input.notes ?? null,
      },
    });

    return {
      id: payment.id,
      restaurantId: payment.restaurantId,
      billId: payment.billId,
      orderId: payment.orderId,
      receiptNumber: payment.receiptNumber,
      amount: payment.amount.toFixed(2),
      currency: payment.currency,
      method: payment.method,
      status: payment.status,
      collectedByUserId: payment.collectedByUserId,
      paidAt: payment.paidAt,
      createdAt: payment.createdAt,
    };
  }

  async markPaid(input: MarkPaymentPaidInput): Promise<PaymentSummary> {
    const { finalized, billTotalAmount, tableSessionId } = await prisma.$transaction(async (tx) => {
      const existing = await tx.payment.findFirst({
        where: { id: input.paymentId, restaurantId: input.restaurantId },
        include: { bill: true },
      });

      if (!existing) {
        throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found');
      }

      if (existing.status !== PaymentStatus.PENDING) {
        throw new AppError(
          409,
          'PAYMENT_ALREADY_FINALIZED',
          `Cash payment cannot be marked PAID from ${existing.status} state`,
        );
      }

      const paidAt = new Date();
      const receiptNumber = generateReceiptNumber();

      const updatedCount = await tx.payment.updateMany({
        where: { id: existing.id, status: PaymentStatus.PENDING },
        data: {
          status: PaymentStatus.PAID,
          collectedByUserId: input.staffUserId,
          paidAt,
          receiptNumber,
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
        },
      });

      if (updatedCount.count !== 1) {
        throw new AppError(409, 'CONCURRENT_PAYMENT_UPDATE', 'Payment state changed concurrently');
      }

      const nextPaidAmount = existing.bill.paidAmount.add(existing.amount);
      const isFullyPaid = nextPaidAmount.gte(existing.bill.totalAmount);

      await tx.bill.update({
        where: { id: existing.billId },
        data: {
          paidAmount: nextPaidAmount,
          status: isFullyPaid ? BillStatus.PAID : BillStatus.PARTIALLY_PAID,
          ...(isFullyPaid ? { settledAt: paidAt } : {}),
        },
      });

      let tableFreed = false;
      if (isFullyPaid && existing.bill.tableSessionId) {
        const remainingOpenBills = await tx.bill.count({
          where: {
            tableSessionId: existing.bill.tableSessionId,
            id: { not: existing.billId },
            status: { in: [BillStatus.OPEN, BillStatus.PARTIALLY_PAID] },
          },
        });

        if (remainingOpenBills === 0) {
          await tx.tableSession.updateMany({
            where: {
              id: existing.bill.tableSessionId,
              status: { in: [TableSessionStatus.ACTIVE, TableSessionStatus.BILL_REQUESTED] },
            },
            data: {
              status: TableSessionStatus.CLOSED,
              closedAt: paidAt,
            },
          });

          await tx.guestSession.updateMany({
            where: {
              tableSessionId: existing.bill.tableSessionId,
              isActive: true,
            },
            data: { isActive: false },
          });

          const otherActiveSessions = await tx.tableSession.count({
            where: {
              tableId: existing.bill.tableId,
              status: { in: [TableSessionStatus.ACTIVE, TableSessionStatus.BILL_REQUESTED] },
            },
          });

          if (otherActiveSessions === 0) {
            const freed = await tx.table.updateMany({
              where: {
                id: existing.bill.tableId,
                status: TableStatus.OCCUPIED,
                deletedAt: null,
              },
              data: { status: TableStatus.AVAILABLE },
            });
            tableFreed = freed.count > 0;
          }
        }
      }

      await recordAuditLog(
        {
          restaurantId: input.restaurantId,
          userId: input.staffUserId,
          action: 'CASH_PAYMENT_MARKED_PAID',
          entityType: 'Payment',
          entityId: existing.id,
          diffJson: {
            billId: existing.billId,
            orderId: existing.orderId,
            tableId: existing.bill.tableId,
            tableSessionId: existing.bill.tableSessionId,
            amountInr: existing.amount.toFixed(2),
            receiptNumber,
            tableFreed,
          },
        },
        tx,
      );

      const paymentRow = await tx.payment.findUniqueOrThrow({
        where: { id: existing.id },
      });

      return {
        finalized: paymentRow,
        billTotalAmount: Number(existing.bill.totalAmount),
        tableSessionId: existing.bill.tableSessionId,
      };
    });

    if (tableSessionId) {
      emitBillUpdated({
        restaurantId: input.restaurantId,
        tableSessionId,
        billId: finalized.billId,
        totalAmount: billTotalAmount,
      });
    }

    return {
      id: finalized.id,
      restaurantId: finalized.restaurantId,
      billId: finalized.billId,
      orderId: finalized.orderId,
      receiptNumber: finalized.receiptNumber,
      amount: finalized.amount.toFixed(2),
      currency: finalized.currency,
      method: finalized.method,
      status: finalized.status,
      collectedByUserId: finalized.collectedByUserId,
      paidAt: finalized.paidAt,
      createdAt: finalized.createdAt,
    };
  }

  async getReceipt(paymentId: string, restaurantId: string) {
    const payment = await prisma.payment.findFirst({
      where: { id: paymentId, restaurantId },
      include: {
        restaurant: { select: { name: true, address: true, phone: true, currency: true } },
        collectedByUser: { select: { id: true, name: true, role: true } },
        order: { select: { id: true, orderNumber: true } },
        bill: {
          include: {
            table: { select: { label: true, zone: true } },
            orders: {
              select: {
                id: true,
                orderNumber: true,
                subtotal: true,
                items: {
                  select: {
                    itemName: true,
                    quantity: true,
                    unitPrice: true,
                    lineTotal: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!payment) {
      throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found');
    }

    return {
      paymentId: payment.id,
      receiptNumber: payment.receiptNumber,
      invoiceNumber: payment.bill.invoiceNumber,
      method: payment.method,
      status: payment.status,
      currency: payment.currency,
      amountPaidInr: payment.amount.toFixed(2),
      paidAt: payment.paidAt,
      createdAt: payment.createdAt,
      restaurant: payment.restaurant,
      table: payment.bill.table,
      billSummary: {
        subtotal: payment.bill.subtotal.toFixed(2),
        taxAmount: payment.bill.taxAmount.toFixed(2),
        serviceCharge: payment.bill.serviceCharge.toFixed(2),
        discountAmount: payment.bill.discountAmount.toFixed(2),
        totalAmount: payment.bill.totalAmount.toFixed(2),
        paidAmount: payment.bill.paidAmount.toFixed(2),
        status: payment.bill.status,
      },
      orderReference: payment.order,
      orders: payment.bill.orders,
      collectedBy: payment.collectedByUser,
    };
  }
}

export const cashPaymentService = new CashPaymentService();
