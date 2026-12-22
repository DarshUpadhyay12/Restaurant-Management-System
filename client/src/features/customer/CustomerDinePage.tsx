import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import {
  AlertCircle,
  ArrowLeft,
  Banknote,
  CheckCircle2,
  ChefHat,
  CreditCard,
  QrCode,
  Search,
  ShoppingBag,
  ShoppingCart,
  Sparkles,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { BrandLogo } from '../../components/ui/BrandLogo';
import { Button } from '../../components/ui/Button';
import { EmptyState, SkeletonBlock } from '../../components/ui/Feedback';
import { LuxuryDishCard } from '../../components/ui/LuxuryDishCard';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import {
  apiRequest,
  ApiRequestError,
  clearStoredGuestToken,
  getStoredGuestToken,
  resolveApiUrl,
  setStoredGuestToken,
} from '../../lib/api';
import { formatINR } from '../../lib/format';
import { useRealtimeSocket } from '../../lib/socket';
import { CartCheckoutDrawer } from './components/CartCheckoutDrawer';
import { DishCustomizationSheet } from './components/DishCustomizationSheet';
import { LiveOrderStatusView } from './components/LiveOrderStatusView';
import type { VerifiedStripePaymentResult } from './components/StripeTestCardForm';
import { TableOrdersModal } from './components/TableOrdersModal';
import {
  reconcileCartWithMenu,
  type BoundSession,
  type CartItem,
  type CartModifierSnapshot,
  type CustomerMenuItem,
  type MenuResponse,
  type SessionOrdersData,
  type StripePublicConfig,
} from './types';

function readSavedCart(storageKey: string): CartItem[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as CartItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function CustomerDinePage() {
  const [searchParams] = useSearchParams();
  const qrToken = searchParams.get('t')?.trim() || '';
  const reducedMotion = useReducedMotion();
  const { notify } = useToast();

  const [qrError, setQrError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [menu, setMenu] = useState<MenuResponse | null>(null);
  const [boundSession, setBoundSession] = useState<BoundSession | null>(null);
  const [loading, setLoading] = useState(true);

  const [activeCategoryId, setActiveCategoryId] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [detailItem, setDetailItem] = useState<CustomerMenuItem | null>(null);
  const [editingCartItem, setEditingCartItem] = useState<CartItem | null>(null);

  const cartStorageKey = boundSession ? `qrms_cart_${boundSession.table.id}` : null;
  const [cart, setCart] = useState<CartItem[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [placingOrder, setPlacingOrder] = useState(false);
  const idempotencyKeyRef = useRef<string>(crypto.randomUUID());

  const [sessionOrders, setSessionOrders] = useState<SessionOrdersData | null>(null);
  const [ordersModalOpen, setOrdersModalOpen] = useState(false);
  const [liveStatusMode, setLiveStatusMode] = useState(false);
  const [sessionSettled, setSessionSettled] = useState(false);
  const [aiPreviewOpen, setAiPreviewOpen] = useState(false);
  const [stripeConfig, setStripeConfig] = useState<StripePublicConfig | null>(null);
  const [verifiedReceipt, setVerifiedReceipt] = useState<VerifiedStripePaymentResult | null>(null);
  const billSettleIdemRef = useRef<string>(crypto.randomUUID());

  const envPublishableKey = (import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY ?? '').trim();
  const activePublishableKey = useMemo(() => {
    const candidate = envPublishableKey || stripeConfig?.publishableKey || '';
    return candidate.startsWith('pk_test_') ? candidate : null;
  }, [envPublishableKey, stripeConfig?.publishableKey]);
  const stripeEnabled = Boolean(stripeConfig?.enabled && activePublishableKey);

  useEffect(() => {
    if (!cartStorageKey) return;
    localStorage.setItem(cartStorageKey, JSON.stringify(cart));
    idempotencyKeyRef.current = crypto.randomUUID();
  }, [cart, cartStorageKey]);

  const refreshSessionOrders = useCallback(async () => {
    try {
      const data = await apiRequest<SessionOrdersData>('/api/v1/orders/my-session', {
        preserveGuestToken: true,
      });
      setSessionOrders(data);
    } catch {
      // Guest session not bound or expired
    }
  }, []);

  const { connected: customerSocketConnected } = useRealtimeSocket(
    '/customer',
    Boolean(boundSession || liveStatusMode),
    {
      'order:created': () => void refreshSessionOrders(),
      'order:status_updated': (payload) => {
        void refreshSessionOrders();
        const p = payload as { orderNumber?: string; status?: string };
        if (p?.orderNumber && p?.status) {
          notify({
            type: 'success',
            title: `Order ${p.orderNumber}: ${p.status.replace('_', ' ')}`,
          });
        }
      },
      'order:cancelled': () => void refreshSessionOrders(),
      'bill:updated': () => void refreshSessionOrders(),
    },
    () => {
      void refreshSessionOrders();
    },
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    setQrError(null);
    setLoadError(null);

    const resolveSessionPromise = qrToken
      ? apiRequest<BoundSession>('/api/v1/qr/bind', {
          method: 'POST',
          body: JSON.stringify({ token: qrToken }),
        }).catch((err) => {
          throw { source: 'qr' as const, err };
        })
      : apiRequest<BoundSession>('/api/v1/qr/session', {
          preserveGuestToken: true,
        }).catch(() => null);

    Promise.all([
      apiRequest<MenuResponse>('/api/v1/menu').catch((err) => {
        throw { source: 'menu' as const, err };
      }),
      resolveSessionPromise,
      apiRequest<StripePublicConfig>('/api/v1/payments/stripe/config').catch(() => null),
    ])
      .then(async ([menuData, session, stripeCfg]) => {
        if (!active) return;
        setMenu(menuData);
        setStripeConfig(stripeCfg);
        if (session) {
          if (session.guestToken) {
            setStoredGuestToken(session.guestToken);
          }
          setBoundSession(session);
          setSessionSettled(false);
          setLiveStatusMode(false);
          const saved = readSavedCart(`qrms_cart_${session.table.id}`);
          setCart(reconcileCartWithMenu(saved, menuData.categories));
          void refreshSessionOrders();
        } else {
          setBoundSession(null);
          setCart((prev) => reconcileCartWithMenu(prev, menuData.categories));
          if (!qrToken && getStoredGuestToken()) {
            const existingOrders = await apiRequest<SessionOrdersData>('/api/v1/orders/my-session', {
              preserveGuestToken: true,
            }).catch(() => null);
            if (!active) return;
            if (existingOrders && existingOrders.orders.length > 0) {
              setSessionOrders(existingOrders);
              setSessionSettled(true);
              setLiveStatusMode(true);
            } else {
              clearStoredGuestToken();
            }
          }
        }
      })
      .catch((failure: { source?: 'qr' | 'menu'; err?: unknown }) => {
        if (!active) return;
        const rawErr = failure?.err ?? failure;
        const msg =
          rawErr instanceof ApiRequestError
            ? rawErr.message
            : 'Unable to reach the restaurant server. Please ensure the backend & database are running.';
        if (failure?.source === 'qr') {
          clearStoredGuestToken();
          setBoundSession(null);
          setQrError(msg);
        } else {
          setLoadError(msg);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [qrToken, reloadSeq, refreshSessionOrders]);

  const handleConfirmDish = (payload: {
    menuItem: CustomerMenuItem;
    quantity: number;
    notes: string;
    selectedOptionIds: string[];
    selectedModifiers: CartModifierSnapshot[];
    unitTotal: number;
    replacingCartKey?: string;
  }) => {
    const newKey = `${payload.menuItem.id}:${[...payload.selectedOptionIds].sort().join(',')}:${payload.notes}`;

    setCart((prev) => {
      const base = payload.replacingCartKey
        ? prev.filter((c) => c.key !== payload.replacingCartKey)
        : prev;

      const existing = base.find((c) => c.key === newKey);
      if (existing) {
        return base.map((c) =>
          c.key === newKey
            ? {
                ...c,
                quantity: payload.replacingCartKey
                  ? payload.quantity
                  : c.quantity + payload.quantity,
                unavailableReason: undefined,
              }
            : c,
        );
      }

      return [
        ...base,
        {
          key: newKey,
          menuItem: payload.menuItem,
          quantity: payload.quantity,
          notes: payload.notes,
          selectedOptionIds: payload.selectedOptionIds,
          selectedModifiers: payload.selectedModifiers,
          unitTotal: payload.unitTotal,
        },
      ];
    });

    notify({
      type: 'success',
      title: payload.replacingCartKey
        ? `Updated ${payload.menuItem.name}`
        : `Added ${payload.menuItem.name} to tray`,
    });
    setDetailItem(null);
    setEditingCartItem(null);
  };

  const updateCartQty = (key: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.key === key ? { ...c, quantity: c.quantity + delta } : c))
        .filter((c) => c.quantity > 0),
    );
  };

  const removeCartItem = (key: string) => {
    setCart((prev) => prev.filter((c) => c.key !== key));
  };

  const handleEditCartItem = (cartItem: CartItem) => {
    setCartOpen(false);
    setEditingCartItem(cartItem);
    setDetailItem(cartItem.menuItem);
  };

  const handleSelectTablePrompt = () => {
    setCartOpen(false);
    window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
    notify({
      type: 'error',
      title: 'Scan Your Table QR Code',
      description: 'Scan the unique QR code placed on your table before confirming your order.',
    });
  };

  const taxRate = Number(menu?.restaurant.taxRate ?? 5);
  const serviceChargeRate = Number(menu?.restaurant.serviceChargeRate ?? 0);

  const cartTotals = useMemo(() => {
    const subtotal = cart.reduce((sum, c) => sum + c.unitTotal * c.quantity, 0);
    const tax = (subtotal * taxRate) / 100;
    const serviceCharge = (subtotal * serviceChargeRate) / 100;
    const total = subtotal + tax + serviceCharge;
    const count = cart.reduce((sum, c) => sum + c.quantity, 0);
    return { subtotal, tax, serviceCharge, total, count };
  }, [cart, serviceChargeRate, taxRate]);

  const handlePlaceCashOrder = async () => {
    if (!boundSession) {
      handleSelectTablePrompt();
      return;
    }

    setPlacingOrder(true);
    try {
      const result = await apiRequest<{
        order: { orderNumber: string };
        bill: { invoiceNumber: string; totalAmount: number };
      }>('/api/v1/orders', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKeyRef.current,
        },
        body: JSON.stringify({
          idempotencyKey: idempotencyKeyRef.current,
          specialInstructions: specialInstructions.trim() || undefined,
          items: cart.map((c) => ({
            menuItemId: c.menuItem.id,
            quantity: c.quantity,
            notes: c.notes || undefined,
            modifierOptionIds: c.selectedOptionIds,
          })),
        }),
      });

      idempotencyKeyRef.current = crypto.randomUUID();

      setCart([]);
      setSpecialInstructions('');
      setCartOpen(false);
      await refreshSessionOrders();
      setOrdersModalOpen(true);

      notify({
        type: 'success',
        title: `Order ${result.order.orderNumber} placed`,
        description: `Bill ${result.bill.invoiceNumber} (${formatINR(result.bill.totalAmount)}) is open — pay cash at your table or pay by card from Live Status.`,
      });
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        (err.code.startsWith('GUEST_SESSION_') || err.code === 'TABLE_UNAVAILABLE')
      ) {
        setCartOpen(false);
        setBoundSession(null);
      }
      notify({
        type: 'error',
        title: 'Could not place order',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setPlacingOrder(false);
    }
  };

  const handleCreateStripeCartIntent = async () => {
    try {
      return await apiRequest<{
        paymentIntentId: string;
        clientSecret: string | null;
      }>('/api/v1/payments/stripe/create-intent', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKeyRef.current,
        },
        body: JSON.stringify({
          mode: 'CART_CHECKOUT',
          idempotencyKey: idempotencyKeyRef.current,
          specialInstructions: specialInstructions.trim() || undefined,
          items: cart.map((c) => ({
            menuItemId: c.menuItem.id,
            quantity: c.quantity,
            notes: c.notes || undefined,
            modifierOptionIds: c.selectedOptionIds,
          })),
        }),
      });
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        (err.code.startsWith('GUEST_SESSION_') || err.code === 'TABLE_UNAVAILABLE')
      ) {
        setCartOpen(false);
        setBoundSession(null);
      }
      throw err;
    }
  };

  const handleCreateBillSettleIntent = async (billId: string) => {
    try {
      return await apiRequest<{
        paymentIntentId: string;
        clientSecret: string | null;
      }>('/api/v1/payments/stripe/create-intent', {
        method: 'POST',
        headers: {
          'Idempotency-Key': billSettleIdemRef.current,
        },
        body: JSON.stringify({
          mode: 'SETTLE_BILL',
          billId,
          idempotencyKey: billSettleIdemRef.current,
        }),
      });
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        (err.code.startsWith('GUEST_SESSION_') || err.code === 'TABLE_UNAVAILABLE')
      ) {
        setOrdersModalOpen(false);
        setBoundSession(null);
      }
      throw err;
    }
  };

  const handleStripePaymentVerified = async (verified: VerifiedStripePaymentResult) => {
    idempotencyKeyRef.current = crypto.randomUUID();
    billSettleIdemRef.current = crypto.randomUUID();

    setCart([]);
    setSpecialInstructions('');
    setCartOpen(false);
    setOrdersModalOpen(false);
    setVerifiedReceipt(verified);

    if (verified.tableFreed) {
      setSessionSettled(true);
    }
    setLiveStatusMode(true);
    await refreshSessionOrders();

    notify({
      type: 'success',
      title: 'Card Payment Confirmed (Test Mode)',
      description: `Receipt ${verified.receiptNumber ?? ''} · ${formatINR(verified.amountInr)} paid`,
    });
  };

  const handleFinishLiveStatusSession = () => {
    setVerifiedReceipt(null);
    setLiveStatusMode(false);
    if (sessionSettled) {
      clearStoredGuestToken();
      setBoundSession(null);
      setSessionOrders(null);
      setSessionSettled(false);
      if (qrToken) {
        setReloadSeq((n) => n + 1);
      }
    }
  };

  const handleStripePaymentFailed = (message: string) => {
    idempotencyKeyRef.current = crypto.randomUUID();
    billSettleIdemRef.current = crypto.randomUUID();
    notify({
      type: 'error',
      title: 'Card payment failed',
      description: message,
    });
  };

  const filteredCategories = useMemo(() => {
    if (!menu) return [];
    const q = searchQuery.trim().toLowerCase();
    return menu.categories
      .filter((c) => activeCategoryId === 'ALL' || c.id === activeCategoryId)
      .map((c) => ({
        ...c,
        items: c.items.filter(
          (item) =>
            q === '' ||
            item.name.toLowerCase().includes(q) ||
            item.description.toLowerCase().includes(q),
        ),
      }))
      .filter((c) => c.items.length > 0);
  }, [activeCategoryId, menu, searchQuery]);

  const heroImage =
    menu?.categories.flatMap((c) => c.items).find((i) => i.name === 'Pizza')?.imageUrl ??
    menu?.categories.flatMap((c) => c.items).find((i) => i.imageUrl)?.imageUrl ??
    null;

  const totalDishCount = useMemo(
    () => menu?.categories.reduce((sum, c) => sum + c.items.length, 0) ?? 0,
    [menu],
  );

  const itemQuantitiesInCart = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of cart) {
      counts[item.menuItem.id] = (counts[item.menuItem.id] ?? 0) + item.quantity;
    }
    return counts;
  }, [cart]);

  const verifiedReceiptModal = (
    <Modal
      open={Boolean(verifiedReceipt)}
      onClose={() => setVerifiedReceipt(null)}
      title="Payment Confirmed (Stripe Test Mode)"
      subtitle={
        verifiedReceipt?.receiptNumber
          ? `Receipt ${verifiedReceipt.receiptNumber}`
          : 'Verified online payment'
      }
      maxWidthClass="max-w-md"
    >
      {verifiedReceipt && (
        <div className="space-y-4 text-sm text-espresso">
          <div className="rounded-2xl border border-sage/40 bg-sage/10 p-4">
            <div className="flex items-center gap-2 font-semibold text-sage">
              <CheckCircle2 className="h-5 w-5" />
              <span>Test Card Payment Verified</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-walnut">
              {verifiedReceipt.tableFreed
                ? 'All orders for your table session are paid in full and the table has been released.'
                : 'Payment recorded toward your table bill.'}
            </p>
          </div>

          <div className="space-y-2 rounded-xl border border-champagne bg-cream/65 p-4 text-xs">
            <div className="flex justify-between">
              <span className="text-walnut">Amount Paid</span>
              <span className="tabular-nums font-bold text-espresso">
                {formatINR(verifiedReceipt.amountInr)}
              </span>
            </div>
            {verifiedReceipt.cardLast4 && (
              <div className="flex justify-between">
                <span className="text-walnut">Card</span>
                <span className="font-semibold text-espresso">
                  {verifiedReceipt.cardBrand ?? 'CARD'} •••• {verifiedReceipt.cardLast4}
                </span>
              </div>
            )}
            {verifiedReceipt.stripePaymentIntentId && (
              <div className="flex justify-between gap-2">
                <span className="text-walnut">Transaction ID</span>
                <span className="truncate font-mono text-[11px] text-espresso">
                  {verifiedReceipt.stripePaymentIntentId}
                </span>
              </div>
            )}
          </div>

          <Button className="w-full" onClick={() => setVerifiedReceipt(null)}>
            Done
          </Button>
        </div>
      )}
    </Modal>
  );

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
        <SkeletonBlock className="h-64 w-full rounded-3xl" />
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-80 w-full rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ivory p-6">
        <div className="max-w-md">
          <EmptyState
            icon={<AlertCircle className="h-6 w-6 text-burgundy" />}
            title="Unable to Load Restaurant Menu"
            description={loadError}
            action={
              <Button onClick={() => setReloadSeq((n) => n + 1)}>
                Retry Connection
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  if (qrError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ivory p-6">
        <div className="max-w-md">
          <EmptyState
            icon={<AlertCircle className="h-6 w-6 text-burgundy" />}
            title="Table QR Code Unavailable"
            description={qrError}
            action={
              <Link
                to="/dine"
                className="inline-flex rounded-xl bg-espresso px-5 py-2.5 text-sm font-semibold text-ivory"
              >
                Back to Table QR Check-In
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  // Dedicated Full-Page Live Order Status screen after payment or when tracking
  if (liveStatusMode) {
    const activeTableLabel =
      boundSession?.table.label ?? sessionOrders?.orders[0]?.table?.label ?? 'Your Table';

    return (
      <div className="min-h-screen bg-ivory text-espresso">
        <header className="sticky top-0 z-30 border-b border-champagne/90 bg-ivory/95 backdrop-blur-md">
          <div className="mx-auto flex h-16 max-w-4xl items-center justify-between gap-3 px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <BrandLogo size="md" />
              <div className="min-w-0">
                <span className="block truncate font-serif text-lg font-semibold leading-none text-espresso">
                  {boundSession?.restaurant.name ?? menu?.restaurant.name ?? 'FoodForest'}
                </span>
                <p className="mt-1 truncate text-[11px] font-medium uppercase tracking-[0.14em] text-gold-text">
                  {activeTableLabel} · Live Order Status
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {!sessionSettled && boundSession ? (
                <Button size="sm" variant="secondary" onClick={() => setLiveStatusMode(false)}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back to Menu</span>
                </Button>
              ) : (
                <Button size="sm" variant="primary" onClick={handleFinishLiveStatusSession}>
                  <span>{qrToken ? 'Start New Order' : 'Done · New Scan'}</span>
                </Button>
              )}
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
          <div className="overflow-hidden rounded-3xl border border-antique-gold/45 bg-espresso px-6 py-6 text-ivory shadow-editorial-lg sm:px-8">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-antique-gold/60 bg-walnut/40 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-gold-champagne">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {verifiedReceipt?.status === 'PAID' || sessionSettled
                    ? 'Payment Confirmed · Order Live'
                    : 'Live Order Status'}
                </span>
                <h1 className="mt-3 font-serif text-2xl font-semibold tracking-tight sm:text-3xl">
                  Live Kitchen & Table Tracker
                </h1>
                <p className="mt-1.5 text-sm text-champagne/90">
                  Track your dishes in real time from kitchen confirmation until served at{' '}
                  <strong className="text-ivory">{activeTableLabel}</strong>.
                </p>
              </div>

              {verifiedReceipt && (
                <div className="rounded-2xl border border-antique-gold/45 bg-ivory/10 px-4 py-3 text-right backdrop-blur-sm">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-gold-champagne">
                    Paid Via Stripe Test
                  </p>
                  <p className="mt-0.5 tabular-nums font-serif text-xl font-semibold text-ivory">
                    {formatINR(verifiedReceipt.amountInr)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-champagne/85">
                    {verifiedReceipt.receiptNumber ?? ''}
                    {verifiedReceipt.cardLast4
                      ? ` · ${verifiedReceipt.cardBrand ?? 'CARD'} •••• ${verifiedReceipt.cardLast4}`
                      : ''}
                  </p>
                </div>
              )}
            </div>
          </div>

          <LiveOrderStatusView
            boundSession={boundSession}
            sessionOrders={sessionOrders}
            socketConnected={customerSocketConnected}
            stripeEnabled={stripeEnabled}
            stripePublishableKey={activePublishableKey}
            sessionSettled={sessionSettled}
            onCreateBillSettleIntent={handleCreateBillSettleIntent}
            onStripeBillVerified={handleStripePaymentVerified}
            onStripePaymentFailed={handleStripePaymentFailed}
          />

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-champagne bg-cream/70 p-4 text-xs text-walnut">
            <span>
              {sessionSettled
                ? 'Your bill is settled. This live tracker stays active so you can follow preparation until served.'
                : 'Want to add more dishes? Return to the menu anytime.'}
            </span>
            {!sessionSettled && boundSession ? (
              <Button size="sm" variant="gold" onClick={() => setLiveStatusMode(false)}>
                Order More Dishes
              </Button>
            ) : (
              <Button size="sm" variant="secondary" onClick={handleFinishLiveStatusSession}>
                {qrToken ? 'Start New Order' : 'Return to Table Check-In'}
              </Button>
            )}
          </div>
        </main>

        {verifiedReceiptModal}
      </div>
    );
  }

  // Enforce strict QR-first workflow: customer must scan their table QR code first to open the menu
  if (!boundSession) {
    return (
      <div className="flex min-h-screen flex-col justify-between bg-ivory px-4 py-10 text-espresso sm:px-6">
        <div className="mx-auto w-full max-w-xl">
          <div className="overflow-hidden rounded-3xl border border-antique-gold/45 bg-cream/80 shadow-editorial-lg">
            <div className="bg-espresso px-6 py-8 text-center text-ivory sm:px-10">
              <div className="mx-auto flex justify-center">
                <BrandLogo size="xl" />
              </div>
              <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.2em] text-gold-champagne">
                Table QR Check-In
              </p>
              <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight sm:text-4xl">
                {menu?.restaurant.name ?? 'FoodForest'}
              </h1>
              <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-champagne/90">
                Scan the unique QR code placed on your dining table to open the menu and start
                ordering for your table.
              </p>
            </div>

            <div className="space-y-4 p-6 sm:p-8">
              <div className="rounded-2xl border border-champagne bg-ivory p-4">
                <p className="text-xs font-bold uppercase tracking-wider text-gold-text">
                  How Ordering Works
                </p>
                <ol className="mt-3 space-y-2.5 text-sm text-walnut">
                  <li className="flex items-start gap-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-espresso text-[11px] font-bold text-gold-champagne">
                      1
                    </span>
                    <span>
                      <strong className="text-espresso">Scan Your Table QR Code:</strong> Point your
                      camera at the QR tent card on your table.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-espresso text-[11px] font-bold text-gold-champagne">
                      2
                    </span>
                    <span>
                      <strong className="text-espresso">Menu Opens Automatically:</strong> Your
                      table is identified automatically so you can add any dish straight to your
                      cart.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-espresso text-[11px] font-bold text-gold-champagne">
                      3
                    </span>
                    <span>
                      <strong className="text-espresso">Pay by Cash or Card:</strong> Confirm your
                      order and pay using Cash or Card (Stripe Test Mode) in INR (₹).
                    </span>
                  </li>
                </ol>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-walnut">
                <span>Already seated? Refresh after scanning your table QR.</span>
                <Link
                  to="/admin/login"
                  className="font-semibold text-gold-text underline underline-offset-2 hover:text-espresso"
                >
                  Staff / Admin Login →
                </Link>
              </div>
            </div>
          </div>
        </div>
        {verifiedReceiptModal}
      </div>
    );
  }

  return (
    <div className="min-h-screen overflow-x-clip bg-ivory pb-28 text-espresso">
      {/* Sticky Luxury Editorial Header with Top-Right Cart Icon */}
      <header className="sticky top-0 z-30 border-b border-champagne/90 bg-ivory/92 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <BrandLogo size="md" />
            <div className="flex min-w-0 flex-col justify-center">
              <span className="block truncate font-serif text-lg font-semibold leading-none tracking-tight text-espresso sm:text-xl">
                {boundSession?.restaurant.name ?? menu?.restaurant.name ?? 'FoodForest'}
              </span>
              <p className="mt-1 truncate text-[11px] font-medium uppercase tracking-[0.14em] text-gold-text">
                {boundSession
                  ? `${boundSession.table.label} · Cash & Card · INR ₹`
                  : 'Table QR Dining · Cash & Card · INR ₹'}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
            {boundSession && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setOrdersModalOpen(true)}
                className="hidden sm:inline-flex"
              >
                <ChefHat className="h-4 w-4 text-gold-text" />
                <span>{boundSession.table.label}</span>
                {sessionOrders && sessionOrders.orders.length > 0 && (
                  <span className="rounded-full bg-espresso px-1.5 py-0.5 text-[10px] font-bold text-gold-champagne">
                    {sessionOrders.orders.length}
                  </span>
                )}
              </Button>
            )}

            <button
              type="button"
              onClick={() => setCartOpen(true)}
              aria-label={`Open dining cart (${cartTotals.count} items)`}
              className="group relative inline-flex h-10 items-center gap-2.5 rounded-full border border-antique-gold/70 bg-espresso px-3.5 text-ivory shadow-editorial transition-all duration-200 hover:bg-walnut active:scale-[0.98] sm:px-4"
            >
              <span className="relative flex items-center justify-center">
                <ShoppingCart className="h-4 w-4 text-gold-champagne transition-transform duration-200 group-hover:-translate-y-0.5" />
                {cartTotals.count > 0 && (
                  <span className="absolute -right-2 -top-2 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-antique-gold px-1 text-[10px] font-extrabold text-espresso sm:hidden">
                    {cartTotals.count}
                  </span>
                )}
              </span>

              <span className="hidden text-xs font-semibold tracking-wide sm:inline">Cart</span>

              <span className="hidden h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-antique-gold/25 px-1.5 text-[11px] font-bold text-gold-champagne tabular-nums sm:inline-flex">
                {cartTotals.count}
              </span>

              {cartTotals.count > 0 && (
                <span className="hidden border-l border-ivory/20 pl-2.5 text-xs font-semibold text-gold-champagne tabular-nums md:inline">
                  {formatINR(cartTotals.total)}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Luxury Editorial Hero + Verified Table Status Card */}
      <section className="mx-auto max-w-6xl px-4 pt-5 sm:px-6 sm:pt-7">
        <motion.div
          initial={reducedMotion ? undefined : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reducedMotion ? 0 : 0.45, ease: 'easeOut' }}
          className="relative overflow-hidden rounded-3xl border border-antique-gold/40 bg-espresso text-ivory shadow-editorial-lg"
        >
          {heroImage && (
            <img
              src={resolveApiUrl(heroImage)}
              alt="Signature restaurant dish"
              className="absolute inset-0 h-full w-full scale-105 object-cover opacity-35"
            />
          )}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-antique-gold via-gold-champagne to-antique-gold opacity-85" />
          <div className="relative z-10 grid gap-6 bg-gradient-to-r from-espresso/95 via-espresso/85 to-espresso/60 p-6 sm:p-10 lg:grid-cols-12 lg:items-center">
            <div className="lg:col-span-7">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-antique-gold/60 bg-espresso/75 px-3.5 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-gold-champagne backdrop-blur-sm">
                <UtensilsCrossed className="h-3.5 w-3.5" />
                Curated Table Dining
              </span>
              <h1 className="mt-4 font-serif text-3xl font-semibold leading-tight tracking-tight sm:text-5xl">
                {menu?.restaurant.name ?? 'FoodForest'}
              </h1>
              <div className="mt-4 h-px w-28 bg-gradient-to-r from-antique-gold to-transparent" />
              <p className="mt-4 max-w-xl text-sm leading-relaxed text-champagne/90 sm:text-base">
                Explore freshly prepared signatures, tailor every portion to your palate, and pay
                conveniently by cash or card.
              </p>

              <div className="mt-6 flex flex-wrap items-center gap-2.5 text-xs font-medium text-champagne">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-ivory/15 bg-espresso/70 px-3 py-1 backdrop-blur-sm">
                  <Sparkles className="h-3.5 w-3.5 text-gold-champagne" />
                  <span>{totalDishCount} Fresh Dishes</span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-ivory/15 bg-espresso/70 px-3 py-1 backdrop-blur-sm">
                  <CreditCard className="h-3.5 w-3.5 text-gold-champagne" />
                  <Banknote className="h-3.5 w-3.5 text-gold-champagne" />
                  <span>Cash &amp; Card · INR (₹)</span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-ivory/15 bg-espresso/70 px-3 py-1 backdrop-blur-sm">
                  <span>GST {taxRate}%</span>
                </span>
              </div>
            </div>

            <div className="rounded-2xl border border-antique-gold/50 bg-ivory/95 p-5 text-espresso shadow-editorial backdrop-blur-md lg:col-span-5">
              {boundSession ? (
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sage">
                      <CheckCircle2 className="h-5 w-5" />
                      <span className="text-xs font-bold uppercase tracking-wider">
                        Table Verified Automatically
                      </span>
                    </div>
                    <span className="rounded-full bg-sage/10 px-2.5 py-0.5 text-[11px] font-semibold text-sage">
                      Seated
                    </span>
                  </div>
                  <div>
                    <p className="font-serif text-2xl font-semibold text-espresso">
                      {boundSession.table.label}
                    </p>
                    <p className="mt-0.5 text-xs text-walnut">
                      {boundSession.table.zone} · Orders link automatically to your table bill.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-champagne bg-cream/80 p-3 text-center">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-walnut">
                        In Cart
                      </p>
                      <p className="tabular-nums font-serif text-lg font-semibold text-espresso">
                        {cartTotals.count} {cartTotals.count === 1 ? 'item' : 'items'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-walnut">
                        Active Orders
                      </p>
                      <p className="tabular-nums font-serif text-lg font-semibold text-gold-text">
                        {sessionOrders?.orders.length ?? 0}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
                    <Button
                      size="sm"
                      variant="primary"
                      className="flex-1"
                      onClick={() => setOrdersModalOpen(true)}
                    >
                      <ChefHat className="h-4 w-4 text-gold-champagne" />
                      <span>Track Orders & Bill</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="gold"
                      onClick={() => setCartOpen(true)}
                    >
                      <ShoppingCart className="h-4 w-4" />
                      <span>Cart ({cartTotals.count})</span>
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-gold-text">
                    <QrCode className="h-5 w-5" />
                    <span className="text-xs font-bold uppercase tracking-wider">
                      Table QR Required to Order
                    </span>
                  </div>
                  <p className="font-serif text-xl font-semibold text-espresso">
                    Scan the QR Code on Your Table
                  </p>
                  <p className="text-xs leading-relaxed text-walnut">
                    Every table has its own unique QR code for automatic check-in. Browse our menu
                    below and scan your table tent card whenever you&apos;re ready to place an
                    order.
                  </p>
                </div>
              )}
            </div>
          </div>
        </motion.div>
      </section>

      {/* Live Order Status Banner (shown when table has active orders) */}
      {boundSession && sessionOrders && sessionOrders.orders.length > 0 && (
        <section className="mx-auto mt-4 max-w-6xl px-4 sm:px-6">
          <button
            type="button"
            onClick={() => setOrdersModalOpen(true)}
            className="flex w-full flex-wrap items-center justify-between gap-3 rounded-2xl border border-antique-gold/50 bg-cream px-5 py-3 text-left shadow-editorial transition-colors hover:bg-champagne/40"
          >
            <div className="flex items-center gap-3">
              <ChefHat className="h-5 w-5 text-gold-text" />
              <div>
                <p className="text-sm font-semibold text-espresso">
                  Latest Order {sessionOrders.orders[0]!.orderNumber} ·{' '}
                  <span className="text-gold-text">
                    {sessionOrders.orders[0]!.status.replace('_', ' ')}
                  </span>
                </p>
                <p className="text-xs text-walnut">
                  {boundSession.table.label} · Tap to view live 5-step progress &amp; table bill
                </p>
              </div>
            </div>
            <span className="text-xs font-bold text-espresso underline underline-offset-2">
              Track Order →
            </span>
          </button>
        </section>
      )}

      {/* Sticky Category Rail & Dish Search (positioned cleanly below the h-16 header) */}
      {menu && menu.categories.length > 0 && (
        <nav
          aria-label="Menu navigation and search"
          className="sticky top-16 z-20 mt-6 border-y border-champagne bg-ivory/95 backdrop-blur-md"
        >
          <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <div className="flex gap-2 overflow-x-auto pb-1 sm:pb-0">
              <button
                type="button"
                onClick={() => setActiveCategoryId('ALL')}
                className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${
                  activeCategoryId === 'ALL'
                    ? 'bg-espresso text-ivory'
                    : 'border border-champagne bg-cream text-walnut hover:bg-champagne/60'
                }`}
              >
                All Dishes
              </button>
              {menu.categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategoryId(cat.id)}
                  className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${
                    activeCategoryId === cat.id
                      ? 'bg-espresso text-ivory'
                      : 'border border-champagne bg-cream text-walnut hover:bg-champagne/60'
                  }`}
                >
                  {cat.name} ({cat.items.length})
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-walnut" />
              <input
                type="search"
                aria-label="Search menu items"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search dishes..."
                className="h-9 w-full rounded-full border border-champagne bg-cream pl-9 pr-8 text-xs text-espresso placeholder:text-walnut/65"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-2 text-walnut hover:text-espresso"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </nav>
      )}

      {/* Menu Grid */}
      <main className="mx-auto mt-8 max-w-6xl space-y-10 px-4 sm:px-6">
        {filteredCategories.length === 0 ? (
          <EmptyState
            icon={<UtensilsCrossed className="h-6 w-6" />}
            title={searchQuery ? 'No matching dishes found' : 'Menu is being updated'}
            description={
              searchQuery
                ? 'Try a different keyword or clear your search filter.'
                : 'Check back in a moment or ask our staff for assistance.'
            }
            action={
              searchQuery ? (
                <Button variant="secondary" onClick={() => setSearchQuery('')}>
                  Clear Search
                </Button>
              ) : undefined
            }
          />
        ) : (
          filteredCategories.map((category) => (
            <section key={category.id} className="scroll-mt-24">
              <div className="mb-5 flex items-baseline justify-between border-b border-champagne pb-2.5">
                <h2 className="font-serif text-2xl font-semibold text-espresso sm:text-3xl">
                  {category.name}
                </h2>
                <span className="text-xs font-medium text-walnut">
                  {category.items.length} {category.items.length === 1 ? 'item' : 'items'}
                </span>
              </div>

              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                {category.items.map((item) => (
                  <LuxuryDishCard
                    key={item.id}
                    name={item.name}
                    description={item.description}
                    priceInr={item.price}
                    dietaryTags={item.dietaryTags}
                    prepTimeMin={item.prepTimeMin}
                    imageUrl={item.imageUrl}
                    isAvailable={item.isAvailable}
                    inCartCount={itemQuantitiesInCart[item.id] ?? 0}
                    onSelect={() => {
                      setEditingCartItem(null);
                      setDetailItem(item);
                    }}
                  />
                ))}
              </div>
            </section>
          ))
        )}
      </main>

      {/* Editorial Footer */}
      <footer className="mx-auto mt-14 max-w-6xl border-t border-champagne px-4 pt-6 text-xs text-walnut sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="font-serif text-sm font-semibold text-espresso">
              {menu?.restaurant.name ?? 'FoodForest'}
            </span>
            <span className="mx-2 text-champagne">|</span>
            <span>
              Individual Table QR Ordering · Cash &amp; Card Accepted (INR ₹)
            </span>
          </div>
          <Link
            to="/admin/login"
            className="rounded-lg border border-champagne bg-cream px-3 py-1.5 font-semibold text-walnut transition-colors hover:bg-champagne/60 hover:text-espresso"
          >
            Staff Login
          </Link>
        </div>
      </footer>

      {/* Floating Tray Summary Bar (Mobile quick bar — Top-Right Cart icon stays visible everywhere) */}
      {cartTotals.count > 0 && (
        <motion.div
          initial={reducedMotion ? undefined : { opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          className="fixed bottom-4 left-4 right-4 z-30 mx-auto max-w-2xl md:hidden"
        >
          <button
            type="button"
            onClick={() => setCartOpen(true)}
            className="flex w-full items-center justify-between rounded-2xl border border-antique-gold/60 bg-espresso px-5 py-3.5 text-ivory shadow-editorial-lg transition-transform active:scale-[0.99]"
          >
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-walnut text-gold-champagne">
                <ShoppingBag className="h-4 w-4" />
              </span>
              <div className="text-left">
                <p className="text-sm font-semibold">
                  {cartTotals.count} {cartTotals.count === 1 ? 'item' : 'items'} in tray
                </p>
                <p className="text-xs text-champagne/80">Cash &amp; Card accepted</p>
              </div>
            </div>
            <div className="text-right">
              <span className="tabular-nums font-serif text-xl font-semibold text-gold-champagne">
                {formatINR(cartTotals.total)}
              </span>
              <span className="block text-[11px] text-champagne/80">Review & Checkout →</span>
            </div>
          </button>
        </motion.div>
      )}

      {/* Floating AI Restaurant Assistant Slot (Phase 6) */}
      <button
        type="button"
        onClick={() => setAiPreviewOpen(true)}
        aria-label="AI Restaurant Assistant"
        className={`fixed right-5 z-30 inline-flex items-center gap-2 rounded-full border border-antique-gold bg-cream px-4 py-2.5 text-xs font-semibold text-espresso shadow-editorial-lg transition-all hover:scale-105 ${
          cartTotals.count > 0
            ? 'bottom-[calc(6rem+env(safe-area-inset-bottom))] md:bottom-[calc(1.25rem+env(safe-area-inset-bottom))]'
            : 'bottom-[calc(1.25rem+env(safe-area-inset-bottom))]'
        }`}
      >
        <Sparkles className="h-4 w-4 text-gold-text" />
        <span className="hidden sm:inline">Dining Assistant</span>
      </button>

      {/* Responsive Mobile Bottom-Sheet / Desktop Modal for Dish Customization */}
      <DishCustomizationSheet
        item={detailItem}
        editingCartItem={editingCartItem}
        onClose={() => {
          setDetailItem(null);
          setEditingCartItem(null);
        }}
        onConfirm={handleConfirmDish}
      />

      {/* Slide-over Dining Tray & Checkout Drawer */}
      <CartCheckoutDrawer
        open={cartOpen}
        onClose={() => setCartOpen(false)}
        cart={cart}
        boundSession={boundSession}
        taxRate={taxRate}
        serviceChargeRate={serviceChargeRate}
        specialInstructions={specialInstructions}
        onSpecialInstructionsChange={setSpecialInstructions}
        onUpdateQty={updateCartQty}
        onRemoveItem={removeCartItem}
        onEditItem={handleEditCartItem}
        onPlaceCashOrder={handlePlaceCashOrder}
        stripeEnabled={stripeEnabled}
        stripePublishableKey={activePublishableKey}
        onCreateStripeCartIntent={handleCreateStripeCartIntent}
        onStripeOrderVerified={handleStripePaymentVerified}
        onStripePaymentFailed={handleStripePaymentFailed}
        onSelectTablePrompt={handleSelectTablePrompt}
        placingOrder={placingOrder}
      />

      {/* Active Table Session Orders & Bill Modal */}
      <TableOrdersModal
        open={ordersModalOpen}
        onClose={() => setOrdersModalOpen(false)}
        boundSession={boundSession}
        sessionOrders={sessionOrders}
        socketConnected={customerSocketConnected}
        stripeEnabled={stripeEnabled}
        stripePublishableKey={activePublishableKey}
        sessionSettled={sessionSettled}
        onCreateBillSettleIntent={handleCreateBillSettleIntent}
        onStripeBillVerified={handleStripePaymentVerified}
        onStripePaymentFailed={handleStripePaymentFailed}
      />

      {/* Verified Stripe Test Payment Receipt Modal */}
      {verifiedReceiptModal}

      {/* AI Restaurant Assistant Slot Modal (Phase 8) */}
      <Modal
        open={aiPreviewOpen}
        onClose={() => setAiPreviewOpen(false)}
        title="AI Restaurant Assistant"
        subtitle="Grounded in live PostgreSQL menu & order data"
        maxWidthClass="max-w-md"
      >
        <p className="text-sm leading-relaxed text-walnut">
          The AI Restaurant Assistant slot is reserved in the customer dining interface and will be
          activated in Phase 8 using server-side database grounding (no exposed API keys, no
          fabricated menu details).
        </p>
      </Modal>
    </div>
  );
}
