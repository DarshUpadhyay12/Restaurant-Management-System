import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, IndianRupee, Printer, Receipt } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState, SkeletonBlock } from '../../components/ui/Feedback';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { apiRequest, ApiRequestError } from '../../lib/api';
import { formatDateTime, formatINR } from '../../lib/format';

interface PaymentRecord {
  id: string;
  receiptNumber: string | null;
  amount: string;
  currency: string;
  method: 'CASH' | 'CARD';
  provider: string;
  stripePaymentIntentId: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  status: 'PENDING' | 'PAID' | 'FAILED' | 'VOIDED';
  paidAt: string | null;
  createdAt: string;
  bill: {
    invoiceNumber: string;
    table: { label: string };
  };
  order: { id: string; orderNumber: string } | null;
  collectedByUser: { id: string; name: string; role: string } | null;
}

interface ReceiptDetails {
  paymentId: string;
  receiptNumber: string | null;
  invoiceNumber: string;
  method: 'CASH' | 'CARD';
  provider?: string;
  stripePaymentIntentId?: string | null;
  cardBrand?: string | null;
  cardLast4?: string | null;
  failureCode?: string | null;
  failureMessage?: string | null;
  status: string;
  currency: string;
  amountPaidInr: string;
  paidAt: string | null;
  createdAt: string;
  restaurant: { name: string; address: string | null; phone: string | null; currency: string };
  table: { label: string; zone: string };
  billSummary: {
    subtotal: string;
    taxAmount: string;
    serviceCharge: string;
    discountAmount: string;
    totalAmount: string;
    paidAmount: string;
    status: string;
  };
  orderReference: { id: string; orderNumber: string } | null;
  orders: Array<{
    id: string;
    orderNumber: string;
    items: Array<{ itemName: string; quantity: number; unitPrice: string; lineTotal: string }>;
  }>;
  collectedBy: { name: string; role: string } | null;
}

export function AdminPaymentsPage() {
  const { notify } = useToast();
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'ALL' | 'PENDING' | 'PAID' | 'FAILED'>('ALL');
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ReceiptDetails | null>(null);

  const loadPayments = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<PaymentRecord[]>('/api/v1/payments', { auth: true });
      setPayments(data);
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to load payments',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadPayments();
  }, [loadPayments]);

  const handleMarkPaid = async (payment: PaymentRecord) => {
    setMarkingId(payment.id);
    try {
      const res = await apiRequest<{ receiptNumber: string }>(`/api/v1/payments/${payment.id}/mark-paid`, {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ notes: 'Cash collected at counter/table' }),
      });
      notify({
        type: 'success',
        title: 'Cash payment marked PAID',
        description: `Receipt ${res.receiptNumber} · Table freed & ready for next guests`,
      });
      await loadPayments();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Could not mark cash paid',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setMarkingId(null);
    }
  };

  const handleOpenReceipt = async (paymentId: string) => {
    try {
      const data = await apiRequest<ReceiptDetails>(`/api/v1/payments/${paymentId}/receipt`, {
        auth: true,
      });
      setReceipt(data);
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to load receipt',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    }
  };

  const filtered = payments.filter((p) => (filter === 'ALL' ? true : p.status === filter));

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-champagne bg-cream/70 p-4 shadow-editorial">
        <div className="flex flex-wrap gap-2">
          {(['ALL', 'PENDING', 'PAID', 'FAILED'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`rounded-xl px-4 py-2 text-xs font-semibold transition-colors ${
                filter === tab
                  ? 'bg-espresso text-ivory'
                  : 'bg-ivory text-walnut hover:bg-champagne/60'
              }`}
            >
              {tab === 'ALL'
                ? 'All Transactions'
                : tab === 'PENDING'
                  ? 'Pending'
                  : tab === 'PAID'
                    ? 'Paid'
                    : 'Failed'}
            </button>
          ))}
        </div>
        <Badge tone="gold">Cash + Stripe Test Mode · INR (₹)</Badge>
      </div>

      {loading ? (
        <SkeletonBlock className="h-80 w-full rounded-2xl" />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<IndianRupee className="h-6 w-6" />}
          title="No payment records in this view"
          description="Cash collections and Stripe Test Mode card transactions appear here automatically."
        />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-champagne bg-cream/70 shadow-editorial">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-champagne/50 text-xs uppercase tracking-wider text-walnut">
                <tr>
                  <th className="px-6 py-3 font-semibold">Invoice / Order</th>
                  <th className="px-6 py-3 font-semibold">Table</th>
                  <th className="px-6 py-3 font-semibold">Method</th>
                  <th className="px-6 py-3 font-semibold">Amount (INR)</th>
                  <th className="px-6 py-3 font-semibold">Status</th>
                  <th className="px-6 py-3 font-semibold">Transaction / Receipt</th>
                  <th className="px-6 py-3 font-semibold">Timestamp</th>
                  <th className="px-6 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-champagne/70 bg-ivory/70">
                {filtered.map((p) => (
                  <tr key={p.id} className="hover:bg-cream/80">
                    <td className="px-6 py-4 font-medium text-espresso">
                      {p.bill.invoiceNumber}
                      {p.order && (
                        <span className="block text-xs text-walnut">{p.order.orderNumber}</span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-walnut">{p.bill.table.label}</td>
                    <td className="px-6 py-4">
                      <Badge tone={p.method === 'CARD' ? 'gold' : 'neutral'}>
                        {p.method === 'CARD' ? 'CARD (TEST)' : 'CASH'}
                      </Badge>
                      {p.cardLast4 && (
                        <span className="mt-1 block text-[11px] text-walnut">
                          {p.cardBrand ?? 'CARD'} •••• {p.cardLast4}
                        </span>
                      )}
                    </td>
                    <td className="tabular-nums px-6 py-4 font-semibold text-espresso">
                      {formatINR(p.amount)}
                    </td>
                    <td className="px-6 py-4">
                      <Badge
                        tone={
                          p.status === 'PAID'
                            ? 'sage'
                            : p.status === 'PENDING'
                              ? 'amber'
                              : 'burgundy'
                        }
                      >
                        {p.status}
                      </Badge>
                    </td>
                    <td className="px-6 py-4 text-xs text-walnut">
                      {p.receiptNumber && (
                        <span className="block font-semibold text-espresso">{p.receiptNumber}</span>
                      )}
                      {p.stripePaymentIntentId && (
                        <span className="block font-mono text-[11px] text-walnut">
                          {p.stripePaymentIntentId}
                        </span>
                      )}
                      {p.collectedByUser && (
                        <span className="block">By {p.collectedByUser.name}</span>
                      )}
                      {p.status === 'FAILED' && p.failureMessage && (
                        <span className="block text-burgundy">{p.failureMessage}</span>
                      )}
                      {!p.receiptNumber && !p.stripePaymentIntentId && p.status === 'PENDING' && (
                        <span>Awaiting cash collection</span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-xs text-walnut">
                      {formatDateTime(p.paidAt ?? p.createdAt)}
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="inline-flex items-center gap-2">
                        {p.method === 'CASH' && p.status === 'PENDING' && (
                          <Button
                            size="sm"
                            isLoading={markingId === p.id}
                            onClick={() => void handleMarkPaid(p)}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Mark Paid
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void handleOpenReceipt(p.id)}
                        >
                          <Receipt className="h-3.5 w-3.5" />
                          Receipt
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Printable Invoice & Payment Receipt Modal */}
      <Modal
        open={Boolean(receipt)}
        onClose={() => setReceipt(null)}
        title="Payment Receipt & Invoice"
        maxWidthClass="max-w-lg"
      >
        {receipt && (
          <div className="space-y-5 text-sm">
            <div className="border-b border-champagne pb-4 text-center">
              <h3 className="font-serif text-2xl font-semibold text-espresso">
                {receipt.restaurant.name}
              </h3>
              <p className="mt-1 text-xs text-walnut">
                Invoice: <strong>{receipt.invoiceNumber}</strong>
                {receipt.receiptNumber && (
                  <>
                    {' '}
                    · Receipt: <strong>{receipt.receiptNumber}</strong>
                  </>
                )}
              </p>
              <p className="mt-1 text-xs text-walnut">
                Table: {receipt.table.label} ({receipt.table.zone}) · Method:{' '}
                {receipt.method === 'CARD' ? 'CARD (Stripe Test Mode)' : 'CASH'} ({receipt.status})
              </p>
              {receipt.stripePaymentIntentId && (
                <p className="mt-1 font-mono text-[11px] text-walnut">
                  Intent: {receipt.stripePaymentIntentId}
                  {receipt.cardLast4
                    ? ` · ${receipt.cardBrand ?? 'CARD'} •••• ${receipt.cardLast4}`
                    : ''}
                </p>
              )}
            </div>

            <div className="space-y-2">
              {receipt.orders.flatMap((o) =>
                o.items.map((item, idx) => (
                  <div key={`${o.id}-${idx}`} className="flex justify-between text-espresso">
                    <span>
                      {item.quantity} × {item.itemName}
                    </span>
                    <span className="tabular-nums font-medium">{formatINR(item.lineTotal)}</span>
                  </div>
                )),
              )}
            </div>

            <div className="space-y-1.5 border-t border-champagne pt-3 text-xs text-walnut">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="tabular-nums">{formatINR(receipt.billSummary.subtotal)}</span>
              </div>
              <div className="flex justify-between">
                <span>GST / Tax</span>
                <span className="tabular-nums">{formatINR(receipt.billSummary.taxAmount)}</span>
              </div>
              <div className="flex justify-between border-t border-champagne pt-2 text-base font-bold text-espresso">
                <span>Total (INR)</span>
                <span className="tabular-nums">{formatINR(receipt.billSummary.totalAmount)}</span>
              </div>
              <div className="flex justify-between text-sage font-semibold">
                <span>
                  {receipt.method === 'CARD' ? 'Card Payment Amount' : 'Cash Payment Amount'}
                </span>
                <span className="tabular-nums">{formatINR(receipt.amountPaidInr)}</span>
              </div>
            </div>

            {receipt.collectedBy && (
              <p className="rounded-xl bg-cream px-3.5 py-2 text-xs text-walnut">
                Collected by <strong>{receipt.collectedBy.name}</strong> ({receipt.collectedBy.role})
                on {formatDateTime(receipt.paidAt)}
              </p>
            )}

            <div className="no-print flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setReceipt(null)}>
                Close
              </Button>
              <Button onClick={() => window.print()}>
                <Printer className="h-4 w-4" />
                Print Receipt
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
