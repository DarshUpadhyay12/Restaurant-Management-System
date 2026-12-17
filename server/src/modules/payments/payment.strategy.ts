import type { Currency, PaymentMethod, PaymentStatus } from '@prisma/client';

export interface CreatePendingPaymentInput {
  restaurantId: string;
  billId: string;
  orderId?: string;
  amount: string; // Decimal string to prevent float rounding drift
  notes?: string;
}

export interface MarkPaymentPaidInput {
  restaurantId: string;
  paymentId: string;
  staffUserId: string;
  notes?: string;
}

export interface PaymentSummary {
  id: string;
  restaurantId: string;
  billId: string;
  orderId: string | null;
  receiptNumber: string | null;
  amount: string;
  currency: Currency;
  method: PaymentMethod;
  status: PaymentStatus;
  collectedByUserId: string | null;
  paidAt: Date | null;
  createdAt: Date;
}

export interface PaymentStrategy {
  readonly method: PaymentMethod;
  createPendingPayment(input: CreatePendingPaymentInput): Promise<PaymentSummary>;
  markPaid(input: MarkPaymentPaidInput): Promise<PaymentSummary>;
}
