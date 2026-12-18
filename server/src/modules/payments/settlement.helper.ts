import crypto from 'node:crypto';
import {
  BillStatus,
  OrderStatus,
  PaymentStatus,
  Prisma,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';

export function generateReceiptNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = crypto.randomBytes(5).toString('hex').toUpperCase();
  return `RCP-${datePart}-${randomPart}`;
}

/**
 * Updates a bill's settled total atomically and releases the table ONLY when
 * all bills and all non-cancelled orders in the table session have been paid.
 */
export async function settleBillAndReleaseTableIfFullyPaidTx(
  tx: Prisma.TransactionClient,
  input: {
    billId: string;
    tableId: string;
    tableSessionId: string | null;
    billTotalAmount: Prisma.Decimal;
    billPaidAmount: Prisma.Decimal;
    newlyPaidAmount: Prisma.Decimal;
    settledAt: Date;
  },
): Promise<{
  nextPaidAmount: Prisma.Decimal;
  isFullyPaid: boolean;
  tableFreed: boolean;
}> {
  const nextPaidAmount = input.billPaidAmount.add(input.newlyPaidAmount);
  const isFullyPaid = nextPaidAmount.gte(input.billTotalAmount);

  await tx.bill.update({
    where: { id: input.billId },
    data: {
      paidAmount: nextPaidAmount,
      status: isFullyPaid ? BillStatus.PAID : BillStatus.PARTIALLY_PAID,
      ...(isFullyPaid ? { settledAt: input.settledAt } : {}),
    },
  });

  let tableFreed = false;
  if (isFullyPaid && input.tableSessionId) {
    const remainingOpenBills = await tx.bill.count({
      where: {
        tableSessionId: input.tableSessionId,
        id: { not: input.billId },
        status: { in: [BillStatus.OPEN, BillStatus.PARTIALLY_PAID] },
      },
    });

    const unpaidOrdersCount =
      (await tx.order?.count?.({
        where: {
          tableSessionId: input.tableSessionId,
          status: { not: OrderStatus.CANCELLED },
          billId: { not: input.billId },
          OR: [{ bill: { is: { status: { not: BillStatus.PAID } } } }, { billId: null }],
        },
      })) ?? 0;

    const remainingPendingPayments =
      (await tx.payment?.count?.({
        where: {
          bill: { tableSessionId: input.tableSessionId },
          status: PaymentStatus.PENDING,
        },
      })) ?? 0;

    if (remainingOpenBills === 0 && unpaidOrdersCount === 0 && remainingPendingPayments === 0) {
      await tx.tableSession.updateMany({
        where: {
          id: input.tableSessionId,
          status: { in: [TableSessionStatus.ACTIVE, TableSessionStatus.BILL_REQUESTED] },
        },
        data: {
          status: TableSessionStatus.CLOSED,
          closedAt: input.settledAt,
        },
      });

      await tx.guestSession.updateMany({
        where: {
          tableSessionId: input.tableSessionId,
          isActive: true,
        },
        data: { isActive: false },
      });

      const otherActiveSessions = await tx.tableSession.count({
        where: {
          tableId: input.tableId,
          status: { in: [TableSessionStatus.ACTIVE, TableSessionStatus.BILL_REQUESTED] },
        },
      });

      if (otherActiveSessions === 0) {
        const freed = await tx.table.updateMany({
          where: {
            id: input.tableId,
            status: TableStatus.OCCUPIED,
            deletedAt: null,
          },
          data: { status: TableStatus.AVAILABLE },
        });
        tableFreed = freed.count > 0;
      }
    }
  }

  return { nextPaidAmount, isFullyPaid, tableFreed };
}
