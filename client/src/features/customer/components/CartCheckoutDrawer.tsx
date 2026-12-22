import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowLeft,
  Banknote,
  CreditCard,
  Edit3,
  Minus,
  Plus,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { EmptyState } from '../../../components/ui/Feedback';
import { resolveApiUrl } from '../../../lib/api';
import { formatINR } from '../../../lib/format';
import type { BoundSession, CartItem } from '../types';
import {
  StripeTestCardForm,
  type VerifiedStripePaymentResult,
} from './StripeTestCardForm';

interface CartCheckoutDrawerProps {
  open: boolean;
  onClose: () => void;
  cart: CartItem[];
  boundSession: BoundSession | null;
  taxRate: number;
  serviceChargeRate: number;
  specialInstructions: string;
  onSpecialInstructionsChange: (val: string) => void;
  onUpdateQty: (key: string, delta: number) => void;
  onRemoveItem: (key: string) => void;
  onEditItem: (item: CartItem) => void;
  onPlaceCashOrder: () => Promise<void>;
  stripeEnabled: boolean;
  stripePublishableKey: string | null;
  onCreateStripeCartIntent: () => Promise<{
    paymentIntentId: string;
    clientSecret: string | null;
  }>;
  onStripeOrderVerified: (result: VerifiedStripePaymentResult) => Promise<void>;
  onStripePaymentFailed: (message: string) => void;
  onSelectTablePrompt: () => void;
  placingOrder: boolean;
}

export function CartCheckoutDrawer({
  open,
  onClose,
  cart,
  boundSession,
  taxRate,
  serviceChargeRate,
  specialInstructions,
  onSpecialInstructionsChange,
  onUpdateQty,
  onRemoveItem,
  onEditItem,
  onPlaceCashOrder,
  stripeEnabled,
  stripePublishableKey,
  onCreateStripeCartIntent,
  onStripeOrderVerified,
  onStripePaymentFailed,
  onSelectTablePrompt,
  placingOrder,
}: CartCheckoutDrawerProps) {
  const reducedMotion = useReducedMotion();
  const [step, setStep] = useState<'cart' | 'checkout'>('cart');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD'>('CASH');

  useEffect(() => {
    if (!open) {
      setStep('cart');
      setPaymentMethod('CASH');
    }
  }, [open]);

  const cardAvailable = Boolean(
    stripeEnabled && stripePublishableKey && stripePublishableKey.startsWith('pk_test_'),
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const subtotal = cart.reduce((sum, c) => sum + c.unitTotal * c.quantity, 0);
  const tax = (subtotal * taxRate) / 100;
  const serviceCharge = (subtotal * serviceChargeRate) / 100;
  const total = subtotal + tax + serviceCharge;

  const hasUnavailableItem = cart.some((c) => Boolean(c.unavailableReason) || !c.menuItem.isAvailable);

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cart-drawer-title"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reducedMotion ? 0 : 0.2 }}
            className="fixed inset-0 bg-espresso/60 backdrop-blur-sm"
            onClick={onClose}
          />

          <motion.aside
            initial={reducedMotion ? { opacity: 1 } : { x: '100%' }}
            animate={{ x: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { x: '100%' }}
            transition={{ duration: reducedMotion ? 0 : 0.25, ease: 'easeOut' }}
            className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-champagne bg-ivory shadow-editorial-lg"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-champagne bg-cream/80 px-5 py-4">
              <div className="flex items-center gap-2.5">
                {step === 'checkout' && (
                  <button
                    type="button"
                    onClick={() => setStep('cart')}
                    aria-label="Back to cart"
                    className="rounded-lg p-1.5 text-walnut hover:bg-champagne/60 hover:text-espresso"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                )}
                <div>
                  <h2 id="cart-drawer-title" className="font-serif text-xl font-semibold text-espresso">
                    {step === 'cart'
                      ? 'Your Dining Tray'
                      : paymentMethod === 'CARD'
                        ? 'Card Checkout (Test)'
                        : 'Cash Order Checkout'}
                  </h2>
                  <p className="text-xs text-walnut">
                    {boundSession
                      ? `${boundSession.table.label} · ${boundSession.table.zone}`
                      : 'Scan your table QR to check in'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close dining tray"
                className="rounded-lg p-1.5 text-walnut hover:bg-champagne/60 hover:text-espresso"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {cart.length === 0 ? (
                <EmptyState
                  icon={<ShoppingBag className="h-6 w-6" />}
                  title="Your tray is empty"
                  description="Explore the menu and select dishes to build your order."
                  action={
                    <Button variant="secondary" onClick={onClose}>
                      Browse Menu
                    </Button>
                  }
                />
              ) : step === 'cart' ? (
                <>
                  {hasUnavailableItem && (
                    <div
                      role="alert"
                      className="flex items-start gap-2.5 rounded-xl border border-burgundy/40 bg-burgundy/10 p-3 text-xs font-medium text-burgundy"
                    >
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        One or more items in your tray changed or became unavailable. Remove or edit
                        them before checking out.
                      </span>
                    </div>
                  )}

                  {cart.map((c) => (
                    <div
                      key={c.key}
                      className={`rounded-2xl border p-3.5 ${
                        c.unavailableReason
                          ? 'border-burgundy/40 bg-burgundy/5'
                          : 'border-champagne bg-cream/65'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3">
                          {c.menuItem.imageUrl && (
                            <img
                              src={resolveApiUrl(c.menuItem.imageUrl)}
                              alt={c.menuItem.name}
                              className="h-14 w-14 shrink-0 rounded-xl border border-champagne object-cover"
                            />
                          )}
                          <div>
                            <p className="font-serif text-base font-semibold text-espresso">
                              {c.menuItem.name}
                            </p>
                            <p className="tabular-nums text-xs font-semibold text-gold-text">
                              {formatINR(c.unitTotal)} × {c.quantity} ={' '}
                              {formatINR(c.unitTotal * c.quantity)}
                            </p>

                            {c.selectedModifiers.length > 0 && (
                              <ul className="mt-1 space-y-0.5 text-[11px] text-walnut">
                                {c.selectedModifiers.map((m) => (
                                  <li key={m.id}>
                                    + {m.name}
                                    {m.priceDelta > 0 ? ` (${formatINR(m.priceDelta)})` : ''}
                                  </li>
                                ))}
                              </ul>
                            )}

                            {c.notes && (
                              <p className="mt-1 text-[11px] italic text-walnut">
                                Note: {c.notes}
                              </p>
                            )}

                            {c.unavailableReason && (
                              <p className="mt-1 text-[11px] font-semibold text-burgundy">
                                {c.unavailableReason}
                              </p>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-champagne/80 pt-2.5">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onEditItem(c)}
                            className="inline-flex items-center gap-1 rounded-lg border border-champagne bg-ivory px-2.5 py-1 text-xs font-semibold text-walnut hover:text-espresso"
                          >
                            <Edit3 className="h-3 w-3" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveItem(c.key)}
                            aria-label={`Remove ${c.menuItem.name}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-burgundy/25 bg-ivory px-2.5 py-1 text-xs font-semibold text-burgundy hover:bg-burgundy/10"
                          >
                            <Trash2 className="h-3 w-3" />
                            Remove
                          </button>
                        </div>

                        <div className="flex items-center gap-1.5 rounded-lg border border-champagne bg-ivory p-0.5">
                          <button
                            type="button"
                            onClick={() => onUpdateQty(c.key, -1)}
                            aria-label={`Decrease ${c.menuItem.name} quantity`}
                            className="flex h-7 w-7 items-center justify-center rounded hover:bg-champagne/60"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <span className="tabular-nums w-5 text-center text-xs font-bold">
                            {c.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => onUpdateQty(c.key, 1)}
                            aria-label={`Increase ${c.menuItem.name} quantity`}
                            className="flex h-7 w-7 items-center justify-center rounded hover:bg-champagne/60"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </>
              ) : (
                /* Step 2: Checkout Review & Cash / Card Payment */
                <div className="space-y-4">
                  <div className="rounded-2xl border border-champagne bg-cream/70 p-4">
                    <p className="text-xs font-semibold uppercase tracking-wider text-gold-text">
                      Dining Table
                    </p>
                    {boundSession ? (
                      <p className="mt-1 font-serif text-lg font-semibold text-espresso">
                        {boundSession.table.label} ({boundSession.table.zone})
                      </p>
                    ) : (
                      <div className="mt-1 flex items-center justify-between">
                        <span className="text-sm font-medium text-burgundy">
                          No table selected yet
                        </span>
                        <Button size="sm" variant="gold" onClick={onSelectTablePrompt}>
                          Select Table
                        </Button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2.5 rounded-2xl border border-champagne bg-cream/70 p-4">
                    <p className="text-xs font-semibold uppercase tracking-wider text-walnut">
                      Order Summary ({cart.length} line{cart.length === 1 ? '' : 's'})
                    </p>
                    {cart.map((c) => (
                      <div key={c.key} className="border-b border-champagne/60 pb-2 last:border-none last:pb-0">
                        <div className="flex justify-between text-sm font-medium text-espresso">
                          <span>
                            {c.quantity} × {c.menuItem.name}
                          </span>
                          <span className="tabular-nums">{formatINR(c.unitTotal * c.quantity)}</span>
                        </div>
                        {c.selectedModifiers.length > 0 && (
                          <p className="text-[11px] text-walnut">
                            {c.selectedModifiers
                              .map((m) =>
                                m.priceDelta > 0
                                  ? `${m.name} (+${formatINR(m.priceDelta)})`
                                  : m.name,
                              )
                              .join(', ')}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>

                  <div>
                    <label
                      htmlFor="checkout-instructions"
                      className="block text-xs font-semibold text-walnut"
                    >
                      Special Table Instructions (Optional)
                    </label>
                    <input
                      id="checkout-instructions"
                      value={specialInstructions}
                      onChange={(e) => onSpecialInstructionsChange(e.target.value)}
                      maxLength={500}
                      placeholder="e.g., Serve starters first..."
                      className="mt-1.5 h-11 w-full rounded-xl border border-champagne bg-cream px-3.5 text-sm text-espresso"
                    />
                  </div>

                  <div className="space-y-3 rounded-2xl border border-antique-gold/60 bg-cream p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-espresso">
                        Select Payment Method
                      </span>
                      <Badge tone={paymentMethod === 'CARD' ? 'gold' : 'amber'}>
                        {paymentMethod === 'CARD' ? 'STRIPE TEST' : 'CASH'}
                      </Badge>
                    </div>

                    <div className={`grid gap-2 ${cardAvailable ? 'grid-cols-2' : 'grid-cols-1'}`}>
                      <button
                        type="button"
                        onClick={() => setPaymentMethod('CASH')}
                        className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors ${
                          paymentMethod === 'CASH'
                            ? 'border-espresso bg-espresso text-ivory'
                            : 'border-champagne bg-ivory text-espresso hover:bg-champagne/50'
                        }`}
                      >
                        <Banknote className="h-4 w-4" />
                        <span>Pay Cash</span>
                      </button>

                      {cardAvailable && (
                        <button
                          type="button"
                          onClick={() => setPaymentMethod('CARD')}
                          className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors ${
                            paymentMethod === 'CARD'
                              ? 'border-espresso bg-espresso text-ivory'
                              : 'border-champagne bg-ivory text-espresso hover:bg-champagne/50'
                          }`}
                        >
                          <CreditCard className="h-4 w-4" />
                          <span>Card (Test Mode)</span>
                        </button>
                      )}
                    </div>

                    {paymentMethod === 'CASH' ? (
                      <p className="text-xs leading-relaxed text-walnut">
                        Place your order now and pay cash (INR ₹) at the counter or with our staff
                        at your table.
                      </p>
                    ) : (
                      stripePublishableKey && (
                        <StripeTestCardForm
                          publishableKey={stripePublishableKey}
                          amountInr={total}
                          buttonLabel="Pay & Place Order"
                          disabled={hasUnavailableItem || !boundSession}
                          onCreateIntent={onCreateStripeCartIntent}
                          onVerifiedSuccess={onStripeOrderVerified}
                          onPaymentFailed={onStripePaymentFailed}
                        />
                      )
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Footer Totals & CTA */}
            {cart.length > 0 && (
              <div className="space-y-3 border-t border-champagne bg-cream/90 px-5 py-4">
                <div className="space-y-1 text-xs text-walnut">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span className="tabular-nums font-medium text-espresso">
                      {formatINR(subtotal)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>GST ({taxRate}%)</span>
                    <span className="tabular-nums font-medium text-espresso">
                      {formatINR(tax)}
                    </span>
                  </div>
                  {serviceChargeRate > 0 && (
                    <div className="flex justify-between">
                      <span>Service Charge ({serviceChargeRate}%)</span>
                      <span className="tabular-nums font-medium text-espresso">
                        {formatINR(serviceCharge)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-champagne pt-2 font-serif text-lg font-semibold text-espresso">
                    <span>Total (INR)</span>
                    <span className="tabular-nums text-gold-text">{formatINR(total)}</span>
                  </div>
                </div>

                {step === 'cart' ? (
                  <Button
                    className="w-full"
                    size="lg"
                    disabled={hasUnavailableItem}
                    onClick={() => {
                      if (!boundSession) {
                        onSelectTablePrompt();
                        return;
                      }
                      setStep('checkout');
                    }}
                  >
                    {boundSession ? 'Proceed to Checkout →' : 'Scan Table QR to Checkout'}
                  </Button>
                ) : paymentMethod === 'CASH' ? (
                  <Button
                    className="w-full"
                    size="lg"
                    isLoading={placingOrder}
                    disabled={hasUnavailableItem || !boundSession}
                    onClick={() => void onPlaceCashOrder()}
                  >
                    Place Order · Pay {formatINR(total)} Cash
                  </Button>
                ) : null}
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
