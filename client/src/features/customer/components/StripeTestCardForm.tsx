import { useMemo, useState, type FormEvent } from 'react';
import { CardElement, Elements, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { AlertCircle, CreditCard, Lock, ShieldCheck } from 'lucide-react';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { apiRequest, ApiRequestError } from '../../../lib/api';
import { formatINR } from '../../../lib/format';

const stripeInstanceCache = new Map<string, Promise<Stripe | null>>();

function getCachedStripePromise(publishableKey: string): Promise<Stripe | null> {
  if (!publishableKey.startsWith('pk_test_')) {
    return Promise.resolve(null);
  }
  const existing = stripeInstanceCache.get(publishableKey);
  if (existing) {
    return existing;
  }
  const created = loadStripe(publishableKey);
  stripeInstanceCache.set(publishableKey, created);
  return created;
}

export interface VerifiedStripePaymentResult {
  paymentId: string;
  billId: string;
  orderId: string | null;
  receiptNumber: string | null;
  stripePaymentIntentId: string | null;
  status: 'PENDING' | 'PAID' | 'FAILED' | 'VOIDED';
  method: 'CARD' | 'CASH';
  provider: string;
  cardBrand?: string | null;
  cardLast4?: string | null;
  failureCode?: string | null;
  failureMessage?: string | null;
  amountInr: number;
  paidAt?: string | null;
  tableFreed: boolean;
}

interface InnerCardFormProps {
  amountInr: number;
  buttonLabel: string;
  disabled?: boolean;
  onCreateIntent: () => Promise<{
    paymentIntentId: string;
    clientSecret: string | null;
  }>;
  onVerifiedSuccess: (result: VerifiedStripePaymentResult) => Promise<void> | void;
  onPaymentFailed?: (message: string) => void;
}

function InnerStripeCardForm({
  amountInr,
  buttonLabel,
  disabled = false,
  onCreateIntent,
  onVerifiedSuccess,
  onPaymentFailed,
}: InnerCardFormProps) {
  const stripe = useStripe();
  const elements = useElements();
  const [processing, setProcessing] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);

  const handleCardSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements || processing || disabled) return;

    const cardElement = elements.getElement(CardElement);
    if (!cardElement) {
      setCardError('Card input is still initializing. Please try again.');
      return;
    }

    setCardError(null);
    setProcessing(true);

    let intentId: string | null = null;
    try {
      const created = await onCreateIntent();
      intentId = created.paymentIntentId;
      if (!created.clientSecret) {
        throw new Error('Stripe did not return a valid client secret for this test payment.');
      }

      const confirmResult = await stripe.confirmCardPayment(created.clientSecret, {
        payment_method: { card: cardElement },
      });

      if (confirmResult.error) {
        const errorMessage =
          confirmResult.error.message || 'Your card payment could not be processed.';
        if (intentId) {
          await apiRequest<VerifiedStripePaymentResult>('/api/v1/payments/stripe/verify', {
            method: 'POST',
            body: JSON.stringify({ paymentIntentId: intentId }),
          }).catch(() => null);
        }
        setCardError(errorMessage);
        onPaymentFailed?.(errorMessage);
        return;
      }

      const verified = await apiRequest<VerifiedStripePaymentResult>(
        '/api/v1/payments/stripe/verify',
        {
          method: 'POST',
          body: JSON.stringify({
            paymentIntentId: confirmResult.paymentIntent?.id ?? intentId,
          }),
        },
      );

      if (verified.status === 'PAID') {
        await onVerifiedSuccess(verified);
      } else if (verified.status === 'FAILED') {
        const msg = verified.failureMessage || 'Card payment failed verification.';
        setCardError(msg);
        onPaymentFailed?.(msg);
      } else {
        setCardError('Payment requires additional confirmation and is not marked paid yet.');
      }
    } catch (err) {
      const msg =
        err instanceof ApiRequestError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Stripe Test Mode payment failed.';
      setCardError(msg);
      onPaymentFailed?.(msg);
    } finally {
      setProcessing(false);
    }
  };

  return (
    <form onSubmit={handleCardSubmit} className="space-y-3">
      <div className="rounded-xl border border-champagne bg-ivory p-3.5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-espresso">
            <CreditCard className="h-3.5 w-3.5 text-gold-text" />
            Card Details
          </span>
          <Badge tone="gold">Stripe Test Mode</Badge>
        </div>
        <div className="rounded-lg border border-champagne/90 bg-white px-3 py-2.5">
          <CardElement
            options={{
              hidePostalCode: true,
              style: {
                base: {
                  fontSize: '14px',
                  color: '#241712',
                  fontFamily: 'Manrope, system-ui, sans-serif',
                  '::placeholder': { color: '#8A7366' },
                },
                invalid: { color: '#8B2635' },
              },
            }}
          />
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-walnut">
          Test cards: <code className="font-semibold text-espresso">4242 4242 4242 4242</code>{' '}
          (approved) · <code className="font-semibold text-espresso">4000 0000 0000 0002</code>{' '}
          (declined). Real cards are not charged.
        </p>
      </div>

      {cardError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-burgundy/35 bg-burgundy/10 px-3.5 py-2.5 text-xs font-medium text-burgundy"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{cardError}</span>
        </div>
      )}

      <Button
        type="submit"
        variant="gold"
        size="lg"
        className="w-full"
        isLoading={processing}
        disabled={disabled || !stripe || !elements}
      >
        <Lock className="h-4 w-4" />
        <span>
          {buttonLabel} · {formatINR(amountInr)}
        </span>
      </Button>

      <p className="flex items-center justify-center gap-1 text-[11px] text-walnut">
        <ShieldCheck className="h-3.5 w-3.5 text-sage" />
        Verified securely on server via Stripe Test API
      </p>
    </form>
  );
}

export function StripeTestCardForm({
  publishableKey,
  ...rest
}: InnerCardFormProps & { publishableKey: string }) {
  const isValidTestKey = publishableKey.startsWith('pk_test_');
  const stripePromise = useMemo(
    () => (isValidTestKey ? getCachedStripePromise(publishableKey) : null),
    [isValidTestKey, publishableKey],
  );

  if (!isValidTestKey || !stripePromise) {
    return (
      <div className="rounded-xl border border-burgundy/35 bg-burgundy/10 p-3.5 text-xs text-burgundy">
        Invalid Stripe publishable key configuration. Only Stripe Test Mode (<code>pk_test_</code>)
        keys are permitted.
      </div>
    );
  }

  return (
    <Elements stripe={stripePromise}>
      <InnerStripeCardForm {...rest} />
    </Elements>
  );
}
