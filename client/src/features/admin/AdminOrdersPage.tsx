import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ClipboardList,
  Clock,
  Eye,
  Search,
  Wifi,
  XCircle,
} from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState, SkeletonBlock } from '../../components/ui/Feedback';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { apiRequest, ApiRequestError } from '../../lib/api';
import { formatDateTime, formatINR } from '../../lib/format';
import { useRealtimeSocket } from '../../lib/socket';

interface TableOption {
  id: string;
  label: string;
  zone: string;
}

interface OrderStatusHistoryRow {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  reason: string | null;
  createdAt: string;
  changedByUser: { id: string; name: string; role: string } | null;
}

interface AdminOrderRow {
  id: string;
  orderNumber: string;
  status: 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
  subtotal: number;
  specialInstructions: string | null;
  cancelReason: string | null;
  maxPrepMinutes: number;
  elapsedMinutes: number;
  isDelayed: boolean;
  createdAt: string;
  table: { id: string; label: string; zone: string };
  items: Array<{
    id: string;
    itemName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    status: string;
    station?: { id: string; name: string } | null;
    modifiers: Array<{ id: string; nameSnapshot: string; priceDelta: string | number }>;
  }>;
  statusHistory: OrderStatusHistoryRow[];
  payments: Array<{
    id: string;
    status: string;
    method: string;
    amount: number;
    receiptNumber: string | null;
  }>;
}

const STATUS_TABS = [
  { key: 'ALL', label: 'All' },
  { key: 'PENDING_CONFIRMATION', label: 'Pending' },
  { key: 'CONFIRMED', label: 'Confirmed' },
  { key: 'PREPARING', label: 'Preparing' },
  { key: 'READY', label: 'Ready' },
  { key: 'SERVED', label: 'Served' },
  { key: 'CANCELLED', label: 'Cancelled' },
] as const;

export function AdminOrdersPage() {
  const { notify } = useToast();
  const [orders, setOrders] = useState<AdminOrderRow[]>([]);
  const [tables, setTables] = useState<TableOption[]>([]);
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [tableFilter, setTableFilter] = useState<string>('ALL');
  const [dateFilter, setDateFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [delayedOnly, setDelayedOnly] = useState(false);

  const [selectedOrder, setSelectedOrder] = useState<AdminOrderRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<AdminOrderRow | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [busy, setBusy] = useState(false);

  const loadOrders = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      if (tableFilter !== 'ALL') params.set('tableId', tableFilter);
      if (dateFilter) params.set('date', dateFilter);
      if (searchQuery.trim()) params.set('search', searchQuery.trim());
      if (delayedOnly) params.set('delayedOnly', 'true');

      const qs = params.toString() ? `?${params.toString()}` : '';
      const data = await apiRequest<AdminOrderRow[]>(`/api/v1/admin/orders${qs}`, { auth: true });
      setOrders(data);
      setSelectedOrder((prev) => (prev ? data.find((o) => o.id === prev.id) ?? null : null));
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to load orders',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [dateFilter, delayedOnly, notify, searchQuery, statusFilter, tableFilter]);

  useEffect(() => {
    apiRequest<TableOption[]>('/api/v1/admin/tables', { auth: true })
      .then(setTables)
      .catch(() => {});
  }, []);

  useEffect(() => {
    setLoading(true);
    void loadOrders();
  }, [loadOrders]);

  const { connected } = useRealtimeSocket(
    '/admin',
    true,
    {
      'order:created': () => void loadOrders(),
      'order:status_updated': () => void loadOrders(),
      'order:item_updated': () => void loadOrders(),
      'order:cancelled': () => void loadOrders(),
    },
    () => {
      void loadOrders();
    },
  );

  const handleAdvanceStatus = async (
    orderId: string,
    status: 'CONFIRMED' | 'PREPARING' | 'READY' | 'SERVED',
  ) => {
    setBusy(true);
    try {
      await apiRequest(`/api/v1/admin/orders/${orderId}/status`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({ status }),
      });
      notify({ type: 'success', title: `Order updated to ${status}` });
      await loadOrders();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to update order status',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCancelOrder = async (e: FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    setBusy(true);
    try {
      await apiRequest(`/api/v1/admin/orders/${cancelTarget.id}/cancel`, {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      notify({
        type: 'success',
        title: `Order ${cancelTarget.orderNumber} cancelled`,
        description: 'Inventory restored and unpaid cash bill adjusted.',
      });
      setCancelTarget(null);
      setCancelReason('');
      await loadOrders();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Cannot cancel order',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const getStatusBadgeTone = (status: AdminOrderRow['status']) => {
    if (status === 'SERVED' || status === 'READY') return 'sage' as const;
    if (status === 'CANCELLED') return 'burgundy' as const;
    if (status === 'PENDING_CONFIRMATION') return 'amber' as const;
    return 'gold' as const;
  };

  const getNextAction = (status: AdminOrderRow['status']) => {
    if (status === 'PENDING_CONFIRMATION') return { label: 'Confirm Order', next: 'CONFIRMED' as const };
    if (status === 'CONFIRMED') return { label: 'Start Preparing', next: 'PREPARING' as const };
    if (status === 'PREPARING') return { label: 'Mark Ready', next: 'READY' as const };
    if (status === 'READY') return { label: 'Mark Served', next: 'SERVED' as const };
    return null;
  };

  return (
    <div className="space-y-6">
      {/* Filters Toolbar */}
      <div className="space-y-4 rounded-2xl border border-champagne bg-cream/70 p-5 shadow-editorial">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setStatusFilter(tab.key)}
                className={`rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  statusFilter === tab.key
                    ? 'bg-espresso text-ivory'
                    : 'bg-ivory text-walnut hover:bg-champagne/60'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-full border border-champagne bg-ivory px-3 py-1 text-xs font-semibold text-sage">
            <Wifi className="h-3.5 w-3.5" />
            {connected ? 'Live Updates On' : 'Connecting...'}
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-walnut" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search order # (e.g. ORD-)"
              className="h-10 w-full rounded-xl border border-champagne bg-ivory pl-9 pr-3 text-sm text-espresso"
            />
          </div>

          <select
            aria-label="Filter by table"
            value={tableFilter}
            onChange={(e) => setTableFilter(e.target.value)}
            className="h-10 rounded-xl border border-champagne bg-ivory px-3 text-sm text-espresso"
          >
            <option value="ALL">All Tables</option>
            {tables.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label} ({t.zone})
              </option>
            ))}
          </select>

          <input
            type="date"
            aria-label="Filter by date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="h-10 rounded-xl border border-champagne bg-ivory px-3 text-sm text-espresso"
          />

          <label className="flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-champagne bg-ivory px-3.5 text-xs font-semibold text-espresso">
            <input
              type="checkbox"
              checked={delayedOnly}
              onChange={(e) => setDelayedOnly(e.target.checked)}
              className="h-4 w-4 accent-burgundy"
            />
            <AlertTriangle className="h-4 w-4 text-burgundy" />
            Delayed Orders Only
          </label>
        </div>
      </div>

      {/* Orders Table */}
      {loading ? (
        <SkeletonBlock className="h-80 w-full rounded-2xl" />
      ) : orders.length === 0 ? (
        <EmptyState
          icon={<ClipboardList className="h-6 w-6" />}
          title="No orders match the current filters"
          description="Incoming customer QR orders appear here live with full status history."
        />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-champagne bg-cream/70 shadow-editorial">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-champagne/50 text-xs uppercase tracking-wider text-walnut">
                <tr>
                  <th className="px-5 py-3 font-semibold">Order</th>
                  <th className="px-5 py-3 font-semibold">Table</th>
                  <th className="px-5 py-3 font-semibold">Items</th>
                  <th className="px-5 py-3 font-semibold">Subtotal</th>
                  <th className="px-5 py-3 font-semibold">Status</th>
                  <th className="px-5 py-3 font-semibold">Payment</th>
                  <th className="px-5 py-3 font-semibold">Age</th>
                  <th className="px-5 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-champagne/70 bg-ivory/75">
                {orders.map((ord) => {
                  const nextAction = getNextAction(ord.status);
                  const payment = ord.payments[0];
                  return (
                    <tr key={ord.id} className="hover:bg-cream/80">
                      <td className="px-5 py-4 font-semibold text-espresso">
                        {ord.orderNumber}
                        <span className="block text-[11px] font-normal text-walnut">
                          {formatDateTime(ord.createdAt)}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-walnut">{ord.table.label}</td>
                      <td className="px-5 py-4 text-xs text-walnut">
                        {ord.items.map((i) => `${i.quantity}× ${i.itemName}`).join(', ')}
                      </td>
                      <td className="tabular-nums px-5 py-4 font-semibold text-espresso">
                        {formatINR(ord.subtotal)}
                      </td>
                      <td className="px-5 py-4">
                        <Badge tone={getStatusBadgeTone(ord.status)}>{ord.status}</Badge>
                      </td>
                      <td className="px-5 py-4">
                        {payment ? (
                          <Badge
                            tone={
                              payment.status === 'PAID'
                                ? 'sage'
                                : payment.status === 'VOIDED' || payment.status === 'FAILED'
                                  ? 'burgundy'
                                  : 'amber'
                            }
                          >
                            {payment.method} · {payment.status}
                          </Badge>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-5 py-4 text-xs">
                        {ord.isDelayed ? (
                          <Badge tone="burgundy">Delayed ({ord.elapsedMinutes}m)</Badge>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-walnut">
                            <Clock className="h-3.5 w-3.5" />
                            {ord.elapsedMinutes}m
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-4 text-right">
                        <div className="inline-flex items-center gap-2">
                          {nextAction && (
                            <Button
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleAdvanceStatus(ord.id, nextAction.next)}
                            >
                              {nextAction.label}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setSelectedOrder(ord)}
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Details
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Order Details & Status History Modal */}
      <Modal
        open={Boolean(selectedOrder)}
        onClose={() => setSelectedOrder(null)}
        title={selectedOrder ? `Order ${selectedOrder.orderNumber}` : ''}
        subtitle={
          selectedOrder ? `${selectedOrder.table.label} (${selectedOrder.table.zone})` : ''
        }
        maxWidthClass="max-w-2xl"
      >
        {selectedOrder && (
          <div className="space-y-5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-champagne bg-cream/70 p-4">
              <div className="flex items-center gap-2">
                <Badge tone={getStatusBadgeTone(selectedOrder.status)}>
                  {selectedOrder.status}
                </Badge>
                {selectedOrder.isDelayed && <Badge tone="burgundy">Delayed</Badge>}
              </div>
              <span className="tabular-nums font-serif text-lg font-semibold text-espresso">
                Subtotal: {formatINR(selectedOrder.subtotal)}
              </span>
            </div>

            <div>
              <h3 className="font-serif text-base font-semibold text-espresso">Ordered Items</h3>
              <div className="mt-2 space-y-2">
                {selectedOrder.items.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between rounded-xl border border-champagne bg-cream/50 px-3.5 py-2.5"
                  >
                    <div>
                      <p className="font-semibold text-espresso">
                        {item.quantity} × {item.itemName}
                      </p>
                      <p className="text-xs text-walnut">
                        Station: {item.station?.name ?? 'General'} · Status: {item.status}
                      </p>
                      {item.modifiers.length > 0 && (
                        <p className="text-xs text-walnut">
                          Modifiers: {item.modifiers.map((m) => m.nameSnapshot).join(', ')}
                        </p>
                      )}
                    </div>
                    <span className="tabular-nums font-semibold text-espresso">
                      {formatINR(item.lineTotal)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Status History Timeline */}
            <div>
              <h3 className="font-serif text-base font-semibold text-espresso">Status History</h3>
              <ol className="mt-2 space-y-2 border-l-2 border-champagne pl-4">
                {selectedOrder.statusHistory.map((h) => (
                  <li key={h.id} className="text-xs">
                    <span className="font-bold text-espresso">{h.toStatus}</span>
                    {h.changedByUser && (
                      <span className="text-walnut">
                        {' '}
                        by {h.changedByUser.name} ({h.changedByUser.role})
                      </span>
                    )}
                    <span className="block text-walnut">{formatDateTime(h.createdAt)}</span>
                    {h.reason && <span className="block italic text-walnut">{h.reason}</span>}
                  </li>
                ))}
              </ol>
            </div>

            {selectedOrder.status !== 'SERVED' && selectedOrder.status !== 'CANCELLED' && (
              <div className="flex justify-end gap-2 border-t border-champagne pt-4">
                <Button
                  variant="danger"
                  onClick={() => {
                    setCancelTarget(selectedOrder);
                    setSelectedOrder(null);
                  }}
                >
                  <XCircle className="h-4 w-4" />
                  Cancel Order
                </Button>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Cancel Reason Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title={`Cancel ${cancelTarget?.orderNumber ?? ''}`}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleCancelOrder} className="space-y-4">
          <p className="text-xs text-walnut">
            Cancelling restores any deducted inventory atomically, voids unpaid PENDING cash
            records, and recalculates the table bill.
          </p>
          <div>
            <label htmlFor="cancel-reason" className="block text-sm font-semibold text-espresso">
              Cancellation Reason *
            </label>
            <input
              id="cancel-reason"
              required
              minLength={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="e.g., Guest changed order before cooking"
              className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3.5 text-sm text-espresso"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCancelTarget(null)}>
              Keep Order
            </Button>
            <Button type="submit" variant="danger" isLoading={busy}>
              Confirm Cancellation
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
