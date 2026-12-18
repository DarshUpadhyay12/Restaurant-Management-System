import { useState } from 'react';
import { Check, ChefHat, Clock, CreditCard, Wifi, WifiOff, XCircle } from 'lucide-react';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { EmptyState } from '../../../components/ui/Feedback';
import { Modal } from '../../../components/ui/Modal';
import { formatDateTime, formatINR } from '../../../lib/format';
import type { BoundSession, SessionOrdersData } from '../types';
import {
  StripeTestCardForm,
  type VerifiedStripePaymentResult,
} from './StripeTestCardForm';

const TRACKER_STEPS = [
  { status: 'PENDING_CONFIRMATION', label: 'Order Received' },
  { status: 'CONFIRMED', label: 'Confirmed' },
  { status: 'PREPARING', label: 'Preparing' },
  { status: 'READY', label: 'Ready' },
  { status: 'SERVED', label: 'Served' },
] as const;

function getStepIndex(status: string): number {
  return TRACKER_STEPS.findIndex((s) => s.status === status);
}

export function TableOrdersModal({
  open,
  onClose,
  boundSession,
  sessionOrders,
  socketConnected = false,
  stripeEnabled = false,
  stripePublishableKey = null,
  onCreateBillSettleIntent,
  onStripeBillVerified,
  onStripePaymentFailed,
}: {
  open: boolean;
  onClose: () => void;
  boundSession: BoundSession | null;
  sessionOrders: SessionOrdersData | null;
  socketConnected?: boolean;
  stripeEnabled?: boolean;
  stripePublishableKey?: string | null;
  onCreateBillSettleIntent?: (billId: string) => Promise<{
    paymentIntentId: string;
    clientSecret: string | null;
  }>;
  onStripeBillVerified?: (result: VerifiedStripePaymentResult) => Promise<void>;
  onStripePaymentFailed?: (message: string) => void;
}) {
  const [showBillCardForm, setShowBillCardForm] = useState(false);

  const remainingBalance = sessionOrders?.bill
    ? Math.max(0, Number((sessionOrders.bill.totalAmount - sessionOrders.bill.paidAmount).toFixed(2)))
    : 0;
  const canPayBillByCard = Boolean(
    stripeEnabled &&
      stripePublishableKey &&
      stripePublishableKey.startsWith('pk_test_') &&
      sessionOrders?.bill &&
      remainingBalance > 0 &&
      onCreateBillSettleIntent &&
      onStripeBillVerified,
  );
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Table Orders & Live Tracker"
      subtitle={boundSession ? `${boundSession.table.label} (${boundSession.table.zone})` : ''}
      maxWidthClass="max-w-xl"
    >
      <div className="mb-3 flex items-center justify-between rounded-xl border border-champagne bg-cream/70 px-3.5 py-2 text-xs">
        <span className="font-semibold text-walnut">Real-time status synchronization</span>
        <span
          className={`inline-flex items-center gap-1 font-semibold ${
            socketConnected ? 'text-sage' : 'text-amber'
          }`}
        >
          {socketConnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
          {socketConnected ? 'Live' : 'Syncing'}
        </span>
      </div>

      {!sessionOrders || sessionOrders.orders.length === 0 ? (
        <EmptyState
          icon={<ChefHat className="h-5 w-5" />}
          title="No orders placed yet"
          description="Select dishes from the menu to send your first order to the kitchen."
        />
      ) : (
        <div className="space-y-4">
          {sessionOrders.orders.map((ord) => {
            const currentIdx = getStepIndex(ord.status);
            const isCancelled = ord.status === 'CANCELLED';

            return (
              <div
                key={ord.id}
                className="rounded-2xl border border-champagne bg-cream/65 p-4 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-espresso">{ord.orderNumber}</span>
                    <span className="ml-2 text-xs text-walnut">
                      {ord.table?.label ?? boundSession?.table.label} ·{' '}
                      {formatDateTime(ord.createdAt)}
                    </span>
                  </div>
                  <Badge
                    tone={
                      isCancelled
                        ? 'burgundy'
                        : ord.status === 'READY' || ord.status === 'SERVED'
                          ? 'sage'
                          : 'gold'
                    }
                  >
                    {ord.status.replace('_', ' ')}
                  </Badge>
                </div>

                {/* 5-Step Progress Tracker */}
                {isCancelled ? (
                  <div className="mt-3 flex items-start gap-2 rounded-xl border border-burgundy/30 bg-burgundy/10 px-3 py-2 text-xs text-burgundy">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div>
                      <span className="font-semibold">Order Cancelled</span>
                      {ord.cancelReason && <span className="block">{ord.cancelReason}</span>}
                    </div>
                  </div>
                ) : (
                  <div className="mt-4">
                    <div className="grid grid-cols-5 gap-1">
                      {TRACKER_STEPS.map((step, idx) => {
                        const completed = idx <= currentIdx;
                        const active = idx === currentIdx;
                        return (
                          <div key={step.status} className="flex flex-col items-center text-center">
                            <div
                              className={`flex h-6 w-6 items-center justify-center rounded-full border text-[11px] font-bold transition-colors ${
                                completed
                                  ? 'border-espresso bg-espresso text-ivory'
                                  : 'border-champagne bg-ivory text-walnut'
                              } ${active ? 'ring-2 ring-antique-gold/60' : ''}`}
                            >
                              {completed ? <Check className="h-3.5 w-3.5" /> : idx + 1}
                            </div>
                            <span
                              className={`mt-1 text-[10px] leading-tight ${
                                completed ? 'font-semibold text-espresso' : 'text-walnut/80'
                              }`}
                            >
                              {step.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {ord.estimatedPrepMinutes !== null && (
                      <p className="mt-2.5 inline-flex items-center gap-1 text-xs text-walnut">
                        <Clock className="h-3.5 w-3.5 text-gold-text" />
                        Menu prep estimate: ~{ord.estimatedPrepMinutes} mins
                      </p>
                    )}
                  </div>
                )}

                {/* Items */}
                <div className="mt-3 space-y-1 border-t border-champagne/80 pt-2.5 text-xs text-walnut">
                  {ord.items.map((it) => (
                    <div key={it.id}>
                      <div className="flex justify-between">
                        <span>
                          {it.quantity} × {it.itemName}
                        </span>
                        <span className="tabular-nums font-medium">{formatINR(it.lineTotal)}</span>
                      </div>
                      {it.modifiers && it.modifiers.length > 0 && (
                        <p className="pl-4 text-[11px] text-walnut/80">
                          + {it.modifiers.map((m) => m.nameSnapshot).join(', ')}
                        </p>
                      )}
                    </div>
                  ))}
                </div>

                {ord.payments[0] && (
                  <div className="mt-2.5 flex items-center justify-between border-t border-champagne pt-2 text-xs">
                    <span className="text-walnut">
                      {ord.payments[0].method === 'CARD'
                        ? `Card${ord.payments[0].cardLast4 ? ` (${ord.payments[0].cardBrand ?? 'CARD'} •••• ${ord.payments[0].cardLast4})` : ' (Stripe Test)'}`
                        : 'Cash Payment'}
                    </span>
                    <Badge
                      tone={
                        ord.payments[0].status === 'PAID'
                          ? 'sage'
                          : ord.payments[0].status === 'VOIDED' || ord.payments[0].status === 'FAILED'
                            ? 'burgundy'
                            : 'amber'
                      }
                    >
                      {ord.payments[0].status}
                    </Badge>
                  </div>
                )}
              </div>
            );
          })}

          {sessionOrders.bill && (
            <div className="rounded-xl border border-antique-gold/50 bg-ivory p-4 text-sm">
              <div className="flex justify-between text-xs text-walnut">
                <span>Consolidated Invoice</span>
                <span className="font-semibold text-espresso">
                  {sessionOrders.bill.invoiceNumber}
                </span>
              </div>
              <div className="mt-2 space-y-1 text-xs text-walnut">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{formatINR(sessionOrders.bill.subtotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span>GST / Tax</span>
                  <span className="tabular-nums">{formatINR(sessionOrders.bill.taxAmount)}</span>
                </div>
              </div>
              <div className="mt-2 flex justify-between border-t border-champagne pt-2 font-serif text-lg font-semibold text-espresso">
                <span>Total Table Bill</span>
                <span className="tabular-nums">{formatINR(sessionOrders.bill.totalAmount)}</span>
              </div>
              <div className="mt-1 flex justify-between text-xs text-walnut">
                <span>Amount Paid</span>
                <span className="tabular-nums">{formatINR(sessionOrders.bill.paidAmount)}</span>
              </div>

              {canPayBillByCard && (
                <div className="mt-3 border-t border-champagne pt-3">
                  {!showBillCardForm ? (
                    <Button
                      size="sm"
                      variant="gold"
                      className="w-full"
                      onClick={() => setShowBillCardForm(true)}
                    >
                      <CreditCard className="h-3.5 w-3.5" />
                      <span>Pay Remaining {formatINR(remainingBalance)} by Card (Test)</span>
                    </Button>
                  ) : (
                    stripePublishableKey &&
                    onCreateBillSettleIntent &&
                    onStripeBillVerified && (
                      <div className="space-y-2">
                        <StripeTestCardForm
                          publishableKey={stripePublishableKey}
                          amountInr={remainingBalance}
                          buttonLabel="Pay Remaining Bill"
                          onCreateIntent={() => onCreateBillSettleIntent(sessionOrders.bill!.id)}
                          onVerifiedSuccess={async (res) => {
                            setShowBillCardForm(false);
                            await onStripeBillVerified(res);
                          }}
                          onPaymentFailed={onStripePaymentFailed}
                        />
                        <button
                          type="button"
                          onClick={() => setShowBillCardForm(false)}
                          className="w-full text-center text-[11px] font-semibold text-walnut hover:text-espresso"
                        >
                          Cancel Card Entry & Keep Cash Option
                        </button>
                      </div>
                    )
                  )}
                </div>
              )}
            </div>
          )}

          <p className="text-center text-[11px] text-walnut">
            Pay cash at the restaurant counter/table or settle via Stripe Test Card above.
          </p>
        </div>
      )}
    </Modal>
  );
}
