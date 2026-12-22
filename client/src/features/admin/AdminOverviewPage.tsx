import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Clock, IndianRupee, QrCode, UtensilsCrossed } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { EmptyState, SkeletonBlock } from '../../components/ui/Feedback';
import { apiRequest } from '../../lib/api';
import { formatDateTime, formatINR } from '../../lib/format';

interface OverviewResponse {
  currency: 'INR';
  kpis: {
    todayRevenueInr: number;
    totalRevenueInr: number;
    todayPaidCount: number;
    pendingCashCount: number;
    pendingCashAmountInr: number;
    activeTablesCount: number;
    totalTablesCount: number;
    availableItemsCount: number;
    totalItemsCount: number;
    todayOrdersCount: number;
    totalQrScans: number;
  };
  topItems: Array<{ name: string; quantity: number; revenueInr: number }>;
  recentPayments: Array<{
    id: string;
    invoiceNumber: string;
    orderNumber: string | null;
    tableLabel: string;
    amountInr: number;
    method: string;
    provider?: string;
    cardBrand?: string | null;
    cardLast4?: string | null;
    stripePaymentIntentId?: string | null;
    status: 'PENDING' | 'PAID' | 'FAILED' | 'VOIDED';
    receiptNumber: string | null;
    collectedByName: string | null;
    paidAt: string | null;
    createdAt: string;
  }>;
}

export function AdminOverviewPage() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<OverviewResponse>('/api/v1/admin/analytics/overview', { auth: true })
      .then(setData)
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-32 w-full rounded-2xl" />
          ))}
        </div>
        <SkeletonBlock className="h-80 w-full rounded-2xl" />
      </div>
    );
  }

  if (!data) {
    return (
      <EmptyState
        icon={<UtensilsCrossed className="h-6 w-6" />}
        title="Unable to load live metrics"
        description="Verify the backend database connection and refresh."
      />
    );
  }

  const kpiCards = [
    {
      label: "Today's Paid Revenue",
      value: formatINR(data.kpis.todayRevenueInr),
      sub: `${data.kpis.todayPaidCount} settled receipts today`,
      icon: IndianRupee,
    },
    {
      label: 'Pending Bills',
      value: String(data.kpis.pendingCashCount),
      sub: `${formatINR(data.kpis.pendingCashAmountInr)} awaiting collection`,
      icon: Clock,
    },
    {
      label: 'Menu Items Live',
      value: `${data.kpis.availableItemsCount} / ${data.kpis.totalItemsCount}`,
      sub: `${data.kpis.activeTablesCount} of ${data.kpis.totalTablesCount} tables occupied`,
      icon: UtensilsCrossed,
    },
    {
      label: 'Common QR Scans',
      value: String(data.kpis.totalQrScans),
      sub: `${data.kpis.todayOrdersCount} orders placed today`,
      icon: QrCode,
    },
  ];

  return (
    <div className="space-y-8">
      {/* KPI Cards */}
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpiCards.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div
              key={kpi.label}
              className="rounded-2xl border border-champagne bg-cream/70 p-5 shadow-editorial"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-[0.12em] text-walnut">
                  {kpi.label}
                </span>
                <span className="rounded-lg border border-champagne bg-ivory p-2 text-gold-text">
                  <Icon className="h-4 w-4" />
                </span>
              </div>
              <p className="tabular-nums mt-3 font-serif text-3xl font-semibold text-espresso">
                {kpi.value}
              </p>
              <p className="mt-1 text-xs text-walnut">{kpi.sub}</p>
            </div>
          );
        })}
      </section>

      {/* Real Database Top Items Chart + Quick Actions */}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="rounded-2xl border border-champagne bg-cream/65 p-6 shadow-editorial lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="font-serif text-xl font-semibold text-espresso">
                Most Ordered Dishes (Live DB)
              </h2>
              <p className="text-xs text-walnut">
                Aggregated strictly from actual PostgreSQL order items
              </p>
            </div>
          </div>

          {data.topItems.length === 0 ? (
            <EmptyState
              icon={<UtensilsCrossed className="h-5 w-5" />}
              title="No orders recorded yet"
              description="As guests place orders via the Common QR menu, top-performing dishes will appear here automatically."
            />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.topItems} margin={{ top: 10, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid stroke="#E8DCC8" strokeDasharray="3 3" />
                  <XAxis dataKey="name" tick={{ fill: '#5C4033', fontSize: 12 }} />
                  <YAxis tick={{ fill: '#5C4033', fontSize: 12 }} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FAF6EF',
                      borderColor: '#E8DCC8',
                      borderRadius: '12px',
                      color: '#241712',
                    }}
                  />
                  <Bar dataKey="quantity" name="Qty Ordered" fill="#241712" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="flex flex-col justify-between rounded-2xl border border-champagne bg-cream/65 p-6 shadow-editorial">
          <div>
            <h2 className="font-serif text-xl font-semibold text-espresso">Quick Operations</h2>
            <p className="mt-1 text-sm text-walnut">
              Manage your menu items, INR pricing, tables, and cash &amp; card collections.
            </p>
            <div className="mt-5 space-y-3">
              <Link
                to="/admin/menu"
                className="flex items-center justify-between rounded-xl border border-champagne bg-ivory px-4 py-3 text-sm font-semibold text-espresso transition-colors hover:bg-champagne/50"
              >
                <span>Open Menu & Food CRUD</span>
                <span className="text-gold-text">→</span>
              </Link>
              <Link
                to="/admin/payments"
                className="flex items-center justify-between rounded-xl border border-champagne bg-ivory px-4 py-3 text-sm font-semibold text-espresso transition-colors hover:bg-champagne/50"
              >
                <span>Manage Cash &amp; Card Payments</span>
                <Badge tone="amber">{data.kpis.pendingCashCount}</Badge>
              </Link>
              <Link
                to="/admin/qr-tables"
                className="flex items-center justify-between rounded-xl border border-champagne bg-ivory px-4 py-3 text-sm font-semibold text-espresso transition-colors hover:bg-champagne/50"
              >
                <span>Download Common QR Code</span>
                <span className="text-gold-text">→</span>
              </Link>
            </div>
          </div>

          <div className="mt-6 rounded-xl border border-champagne bg-ivory/80 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-walnut">
              Cumulative Settled Revenue
            </p>
            <p className="tabular-nums mt-1 font-serif text-2xl font-semibold text-espresso">
              {formatINR(data.kpis.totalRevenueInr)}
            </p>
          </div>
        </section>
      </div>

      {/* Recent Payments Table */}
      <section className="overflow-hidden rounded-2xl border border-champagne bg-cream/65 shadow-editorial">
        <div className="flex items-center justify-between border-b border-champagne px-6 py-4">
          <h2 className="font-serif text-xl font-semibold text-espresso">Recent Payment Activity</h2>
          <Link to="/admin/payments" className="text-sm font-semibold text-gold-text hover:underline">
            View all payments
          </Link>
        </div>

        {data.recentPayments.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<IndianRupee className="h-5 w-5" />}
              title="No payment transactions yet"
              description="Pending and settled cash & card payments appear here as soon as orders are placed."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-champagne/50 text-xs uppercase tracking-wider text-walnut">
                <tr>
                  <th className="px-6 py-3 font-semibold">Invoice / Order</th>
                  <th className="px-6 py-3 font-semibold">Table</th>
                  <th className="px-6 py-3 font-semibold">Method</th>
                  <th className="px-6 py-3 font-semibold">Amount</th>
                  <th className="px-6 py-3 font-semibold">Status</th>
                  <th className="px-6 py-3 font-semibold">Reference / Staff</th>
                  <th className="px-6 py-3 font-semibold">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-champagne/70 bg-ivory/60">
                {data.recentPayments.map((p) => (
                  <tr key={p.id} className="hover:bg-cream/80">
                    <td className="px-6 py-3.5 font-medium text-espresso">
                      {p.invoiceNumber}
                      {p.orderNumber && (
                        <span className="block text-xs text-walnut">{p.orderNumber}</span>
                      )}
                    </td>
                    <td className="px-6 py-3.5 text-walnut">{p.tableLabel}</td>
                    <td className="px-6 py-3.5">
                      <Badge tone={p.method === 'CARD' ? 'gold' : 'neutral'}>
                        {p.method}
                      </Badge>
                    </td>
                    <td className="tabular-nums px-6 py-3.5 font-semibold text-espresso">
                      {formatINR(p.amountInr)}
                    </td>
                    <td className="px-6 py-3.5">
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
                    <td className="px-6 py-3.5 text-xs text-walnut">
                      {p.collectedByName ??
                        (p.cardLast4
                          ? `${p.cardBrand ?? 'CARD'} •••• ${p.cardLast4}`
                          : p.stripePaymentIntentId ?? '—')}
                    </td>
                    <td className="px-6 py-3.5 text-xs text-walnut">
                      {formatDateTime(p.paidAt ?? p.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
