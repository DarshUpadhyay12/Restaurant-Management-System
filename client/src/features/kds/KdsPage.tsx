import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChefHat,
  Clock,
  Maximize2,
  Minimize2,
  RefreshCw,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { BrandLogo } from '../../components/ui/BrandLogo';
import { Button } from '../../components/ui/Button';
import { EmptyState, SkeletonBlock } from '../../components/ui/Feedback';
import { useToast } from '../../components/ui/Toast';
import { apiRequest, ApiRequestError } from '../../lib/api';
import { useRealtimeSocket } from '../../lib/socket';

interface KitchenStation {
  id: string;
  name: string;
  isActive: boolean;
}

interface KdsOrderItem {
  id: string;
  itemName: string;
  quantity: number;
  notes: string | null;
  status: 'QUEUED' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
  stationId: string | null;
  stationName: string;
  prepTimeMin: number;
  modifiers: Array<{ id: string; nameSnapshot: string }>;
}

interface KdsOrder {
  id: string;
  orderNumber: string;
  status: 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
  table: { id: string; label: string; zone: string };
  specialInstructions: string | null;
  createdAt: string;
  confirmedAt: string | null;
  maxPrepMinutes: number;
  ageMinutes: number;
  isDelayed: boolean;
  items: KdsOrderItem[];
}

function playNewOrderChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.45);
  } catch {
    // Ignore autoplay restriction before user interaction
  }
}

export function KdsPage() {
  const { notify } = useToast();
  const [stations, setStations] = useState<KitchenStation[]>([]);
  const [selectedStationId, setSelectedStationId] = useState<string>('ALL');
  const [orders, setOrders] = useState<KdsOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const loadStations = useCallback(async () => {
    try {
      const data = await apiRequest<KitchenStation[]>('/api/v1/kds/stations', { auth: true });
      setStations(data);
    } catch {
      // Handled by queue load
    }
  }, []);

  const loadQueue = useCallback(async () => {
    try {
      const qs = selectedStationId !== 'ALL' ? `?stationId=${selectedStationId}` : '';
      const data = await apiRequest<KdsOrder[]>(`/api/v1/kds/queue${qs}`, { auth: true });
      setOrders(data);
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to load kitchen queue',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [notify, selectedStationId]);

  useEffect(() => {
    void loadStations();
  }, [loadStations]);

  useEffect(() => {
    setLoading(true);
    void loadQueue();
  }, [loadQueue]);

  // Live 1-second timer for accurate order age display
  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const { connected, socket } = useRealtimeSocket(
    '/kds',
    true,
    {
      'order:created': () => {
        if (!mutedRef.current) playNewOrderChime();
        void loadQueue();
      },
      'order:status_updated': () => void loadQueue(),
      'order:item_updated': () => void loadQueue(),
      'order:cancelled': () => void loadQueue(),
    },
    () => {
      void loadQueue();
    },
  );

  useEffect(() => {
    if (socket && selectedStationId !== 'ALL') {
      socket.emit('kds:subscribe_station', selectedStationId);
    }
  }, [selectedStationId, socket]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen().catch(() => {});
    } else {
      await document.exitFullscreen().catch(() => {});
    }
  };

  const handleOrderTransition = async (
    orderId: string,
    status: 'CONFIRMED' | 'PREPARING' | 'READY' | 'SERVED',
  ) => {
    setBusyId(orderId);
    try {
      await apiRequest(`/api/v1/kds/orders/${orderId}/status`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({ status }),
      });
      await loadQueue();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Cannot update order status',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleItemTransition = async (
    itemId: string,
    status: 'PREPARING' | 'READY' | 'SERVED',
  ) => {
    setBusyId(itemId);
    try {
      await apiRequest(`/api/v1/kds/items/${itemId}/status`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({ status }),
      });
      await loadQueue();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Cannot update item status',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  };

  const queues = useMemo(() => {
    const incoming = orders.filter(
      (o) => o.status === 'PENDING_CONFIRMATION' || o.status === 'CONFIRMED',
    );
    const preparing = orders.filter((o) => o.status === 'PREPARING');
    const ready = orders.filter((o) => o.status === 'READY');
    return { incoming, preparing, ready };
  }, [orders]);

  const formatElapsed = (ord: KdsOrder) => {
    const startMs = new Date(ord.confirmedAt ?? ord.createdAt).getTime();
    const totalSec = Math.max(0, Math.floor((nowTick - startMs) / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return {
      text: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
      delayed: ord.status !== 'READY' && mins >= ord.maxPrepMinutes,
    };
  };

  const renderTicket = (ord: KdsOrder) => {
    const elapsed = formatElapsed(ord);
    return (
      <article
        key={ord.id}
        className={`flex flex-col rounded-2xl border bg-ivory p-4 shadow-editorial ${
          elapsed.delayed ? 'border-burgundy ring-1 ring-burgundy/30' : 'border-champagne'
        }`}
      >
        {/* Ticket Header */}
        <div className="flex items-start justify-between gap-2 border-b border-champagne pb-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-serif text-xl font-bold text-espresso">
                {ord.table.label}
              </span>
              <Badge tone={ord.status === 'PENDING_CONFIRMATION' ? 'amber' : 'gold'}>
                {ord.status.replace('_', ' ')}
              </Badge>
            </div>
            <p className="mt-0.5 text-xs font-semibold text-walnut">
              {ord.orderNumber} · {ord.table.zone}
            </p>
          </div>

          <div className="text-right">
            <span
              className={`tabular-nums inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold ${
                elapsed.delayed
                  ? 'bg-burgundy/15 text-burgundy'
                  : 'bg-cream text-espresso'
              }`}
            >
              {elapsed.delayed ? (
                <AlertTriangle className="h-3.5 w-3.5" />
              ) : (
                <Clock className="h-3.5 w-3.5 text-gold-text" />
              )}
              {elapsed.text}
            </span>
            <p className="mt-0.5 text-[11px] text-walnut">Target {ord.maxPrepMinutes}m</p>
          </div>
        </div>

        {/* Items List */}
        <ul className="mt-3 flex-1 space-y-2.5">
          {ord.items.map((item) => {
            const canCheck =
              ord.status !== 'PENDING_CONFIRMATION' &&
              (item.status === 'QUEUED' || item.status === 'PREPARING');
            const nextItemStatus = item.status === 'QUEUED' ? 'PREPARING' : 'READY';

            return (
              <li
                key={item.id}
                className={`rounded-xl border p-2.5 ${
                  item.status === 'READY'
                    ? 'border-sage/40 bg-sage/10'
                    : item.status === 'PREPARING'
                      ? 'border-antique-gold/50 bg-cream'
                      : 'border-champagne bg-cream/60'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-espresso">
                      <span className="tabular-nums mr-1.5 inline-block rounded bg-espresso px-1.5 py-0.5 text-xs text-ivory">
                        {item.quantity}×
                      </span>
                      {item.itemName}
                    </p>
                    <p className="mt-0.5 text-[11px] font-medium text-gold-text">
                      {item.stationName} · {item.status}
                    </p>
                    {item.modifiers.length > 0 && (
                      <p className="mt-1 text-xs text-walnut">
                        + {item.modifiers.map((m) => m.nameSnapshot).join(', ')}
                      </p>
                    )}
                    {item.notes && (
                      <p className="mt-1 text-xs font-medium italic text-burgundy">
                        Note: {item.notes}
                      </p>
                    )}
                  </div>

                  {canCheck && (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleItemTransition(item.id, nextItemStatus)}
                      className="shrink-0 rounded-lg border border-espresso bg-ivory px-2.5 py-1.5 text-[11px] font-bold text-espresso transition-colors hover:bg-espresso hover:text-ivory disabled:opacity-50"
                    >
                      {item.status === 'QUEUED' ? 'Start' : 'Done'}
                    </button>
                  )}
                  {item.status === 'READY' && (
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sage text-ivory">
                      <Check className="h-4 w-4" />
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>

        {ord.specialInstructions && (
          <p className="mt-3 rounded-xl border border-amber/30 bg-amber/10 px-3 py-2 text-xs font-semibold text-amber">
            Table Note: {ord.specialInstructions}
          </p>
        )}

        {/* Order-Level Action Button */}
        <div className="mt-4 border-t border-champagne pt-3">
          {ord.status === 'PENDING_CONFIRMATION' && (
            <Button
              size="sm"
              className="w-full"
              isLoading={busyId === ord.id}
              onClick={() => void handleOrderTransition(ord.id, 'CONFIRMED')}
            >
              Accept & Confirm Order
            </Button>
          )}
          {ord.status === 'CONFIRMED' && (
            <Button
              size="sm"
              className="w-full"
              isLoading={busyId === ord.id}
              onClick={() => void handleOrderTransition(ord.id, 'PREPARING')}
            >
              Start Preparing All
            </Button>
          )}
          {ord.status === 'PREPARING' && (
            <Button
              size="sm"
              variant="gold"
              className="w-full"
              isLoading={busyId === ord.id}
              onClick={() => void handleOrderTransition(ord.id, 'READY')}
            >
              Mark Order READY
            </Button>
          )}
          {ord.status === 'READY' && (
            <Button
              size="sm"
              variant="secondary"
              className="w-full"
              isLoading={busyId === ord.id}
              onClick={() => void handleOrderTransition(ord.id, 'SERVED')}
            >
              Mark SERVED (Bump Ticket)
            </Button>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="min-h-screen bg-ivory text-espresso">
      {/* High-Contrast Espresso KDS Top Bar */}
      <header className="sticky top-0 z-30 border-b border-walnut/40 bg-espresso px-4 py-3 text-ivory shadow-editorial sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              to="/admin"
              className="inline-flex items-center gap-1.5 rounded-lg border border-walnut/60 px-3 py-1.5 text-xs font-semibold text-champagne hover:bg-walnut/50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Admin
            </Link>
            <div className="flex items-center gap-3">
              <BrandLogo size="sm" />
              <div className="flex flex-col justify-center">
                <h1 className="font-serif text-xl font-semibold leading-none text-ivory">
                  FoodForest · Kitchen Display
                </h1>
                <p className="mt-1 text-[11px] text-champagne/80">
                  Live station routing & preparation queue
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                connected
                  ? 'bg-sage/25 text-gold-champagne'
                  : 'bg-burgundy/30 text-champagne'
              }`}
            >
              {connected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              {connected ? 'Live Sync' : 'Reconnecting'}
            </span>

            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              aria-label={muted ? 'Unmute new order sound' : 'Mute new order sound'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-walnut/60 px-3 py-1.5 text-xs font-semibold text-champagne hover:bg-walnut/50"
            >
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              <span className="hidden sm:inline">{muted ? 'Muted' : 'Sound On'}</span>
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label="Toggle full-screen KDS"
              className="inline-flex items-center gap-1.5 rounded-lg border border-walnut/60 px-3 py-1.5 text-xs font-semibold text-champagne hover:bg-walnut/50"
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">Full Screen</span>
            </button>

            <button
              type="button"
              onClick={() => void loadQueue()}
              aria-label="Refresh kitchen queue"
              className="inline-flex items-center gap-1.5 rounded-lg border border-walnut/60 px-3 py-1.5 text-xs font-semibold text-champagne hover:bg-walnut/50"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Station Selector Tabs */}
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setSelectedStationId('ALL')}
            className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${
              selectedStationId === 'ALL'
                ? 'bg-gold-champagne text-espresso'
                : 'border border-walnut/60 text-champagne hover:bg-walnut/40'
            }`}
          >
            All Stations ({orders.length})
          </button>
          {stations.map((st) => (
            <button
              key={st.id}
              type="button"
              onClick={() => setSelectedStationId(st.id)}
              className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${
                selectedStationId === st.id
                  ? 'bg-gold-champagne text-espresso'
                  : 'border border-walnut/60 text-champagne hover:bg-walnut/40'
              }`}
            >
              {st.name}
            </button>
          ))}
        </div>
      </header>

      {/* 3-Column Kitchen Queue Board */}
      <main className="p-4 sm:p-6">
        {loading ? (
          <div className="grid gap-6 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <SkeletonBlock key={i} className="h-96 w-full rounded-2xl" />
            ))}
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-3">
            {/* Queue 1: Incoming / New */}
            <section className="space-y-4 rounded-2xl border border-champagne bg-cream/60 p-4">
              <div className="flex items-center justify-between border-b border-champagne pb-2.5">
                <h2 className="font-serif text-lg font-semibold text-espresso">
                  New & Confirmed
                </h2>
                <Badge tone="amber">{queues.incoming.length}</Badge>
              </div>
              {queues.incoming.length === 0 ? (
                <EmptyState
                  icon={<ChefHat className="h-5 w-5" />}
                  title="No incoming orders"
                  description="New customer QR orders appear here automatically."
                />
              ) : (
                <div className="space-y-4">{queues.incoming.map(renderTicket)}</div>
              )}
            </section>

            {/* Queue 2: Preparing */}
            <section className="space-y-4 rounded-2xl border border-champagne bg-cream/60 p-4">
              <div className="flex items-center justify-between border-b border-champagne pb-2.5">
                <h2 className="font-serif text-lg font-semibold text-espresso">Preparing</h2>
                <Badge tone="gold">{queues.preparing.length}</Badge>
              </div>
              {queues.preparing.length === 0 ? (
                <EmptyState
                  icon={<Clock className="h-5 w-5" />}
                  title="Nothing cooking"
                  description="Accepted orders move here once preparation starts."
                />
              ) : (
                <div className="space-y-4">{queues.preparing.map(renderTicket)}</div>
              )}
            </section>

            {/* Queue 3: Ready */}
            <section className="space-y-4 rounded-2xl border border-champagne bg-cream/60 p-4">
              <div className="flex items-center justify-between border-b border-champagne pb-2.5">
                <h2 className="font-serif text-lg font-semibold text-espresso">Ready to Serve</h2>
                <Badge tone="sage">{queues.ready.length}</Badge>
              </div>
              {queues.ready.length === 0 ? (
                <EmptyState
                  icon={<Check className="h-5 w-5" />}
                  title="No completed tickets"
                  description="Ready dishes wait here until served to the table."
                />
              ) : (
                <div className="space-y-4">{queues.ready.map(renderTicket)}</div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
