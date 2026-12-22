import { useEffect, useState, type FormEvent } from 'react';
import {
  Ban,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileArchive,
  Plus,
  Printer,
  QrCode,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState, SkeletonBlock } from '../../components/ui/Feedback';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { apiRequest, ApiRequestError, downloadAuthorizedFile } from '../../lib/api';

type TableStatus = 'AVAILABLE' | 'OCCUPIED' | 'OUT_OF_SERVICE';
type QrCodeStatus = 'ACTIVE' | 'REVOKED';

interface TableQrInfo {
  id: string;
  status: QrCodeStatus;
  totalScans: number;
  lastScannedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  customerUrl: string | null;
  qrDataUrl: string | null;
  qrSvg: string | null;
}

interface RestaurantTableRow {
  id: string;
  label: string;
  zone: string;
  capacity: number;
  status: TableStatus;
  isSelectable: boolean;
  sessions: Array<{ id: string; status: string }>;
  qrCode: TableQrInfo | null;
}

interface AdminQrOverview {
  qrMode: 'INDIVIDUAL_PER_TABLE';
  restaurant: {
    id: string;
    name: string;
    currency: string;
    taxRate: string;
    serviceChargeRate: string;
  };
  maxGuestsPerTable: number;
  sessionTtlMinutes: number;
  totalScans: number;
  activeQrCount: number;
  totalTables: number;
  tables: RestaurantTableRow[];
}

interface PrintSheetPayload {
  restaurant: {
    name: string;
    address?: string | null;
    phone?: string | null;
  };
  generatedAt: string;
  cards: Array<{
    tableId: string;
    label: string;
    zone: string;
    capacity: number;
    status: TableStatus;
    qrId: string;
    customerUrl: string;
    qrSvg: string;
  }>;
}

const TABLE_STATUS_TONE: Record<TableStatus, 'sage' | 'gold' | 'burgundy'> = {
  AVAILABLE: 'sage',
  OCCUPIED: 'gold',
  OUT_OF_SERVICE: 'burgundy',
};

export function AdminQrTablesPage() {
  const { notify } = useToast();
  const [overview, setOverview] = useState<AdminQrOverview | null>(null);
  const [loading, setLoading] = useState(true);

  const [maxGuests, setMaxGuests] = useState(8);
  const [sessionTtl, setSessionTtl] = useState(180);
  const [savingSettings, setSavingSettings] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newZone, setNewZone] = useState('Main Hall');
  const [newCapacity, setNewCapacity] = useState(4);
  const [creatingTable, setCreatingTable] = useState(false);

  const [previewTable, setPreviewTable] = useState<RestaurantTableRow | null>(null);
  const [printSheet, setPrintSheet] = useState<PrintSheetPayload | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadData = async () => {
    try {
      const data = await apiRequest<AdminQrOverview>('/api/v1/admin/qr', { auth: true });
      setOverview(data);
      setMaxGuests(data.maxGuestsPerTable);
      setSessionTtl(data.sessionTtlMinutes);
      setPreviewTable((prev) =>
        prev ? data.tables.find((t) => t.id === prev.id) ?? null : null,
      );
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to load Table QR overview',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await apiRequest('/api/v1/admin/qr', {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({
          maxGuestsPerTable: maxGuests,
          sessionTtlMinutes: sessionTtl,
        }),
      });
      notify({ type: 'success', title: 'Table session limits updated' });
      await loadData();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Update failed',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCreateTable = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingTable(true);
    try {
      const created = await apiRequest<RestaurantTableRow>('/api/v1/admin/tables', {
        method: 'POST',
        auth: true,
        body: JSON.stringify({
          label: newLabel.trim(),
          zone: newZone.trim(),
          capacity: newCapacity,
          isSelectable: true,
        }),
      });
      notify({
        type: 'success',
        title: `${created.label} created with unique QR code`,
      });
      setCreateOpen(false);
      setNewLabel('');
      await loadData();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Could not add table',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setCreatingTable(false);
    }
  };

  const handleGeneratePermanentQr = async (table: RestaurantTableRow) => {
    setBusyKey(`qr:${table.id}`);
    try {
      await apiRequest(`/api/v1/admin/tables/${table.id}/qr/generate`, {
        method: 'POST',
        auth: true,
        body: JSON.stringify({}),
      });
      notify({
        type: 'success',
        title: `Permanent QR active for ${table.label}`,
        description: 'Unique FoodForest cryptographic table QR is active and preserved.',
      });
      await loadData();
    } catch (err) {
      notify({
        type: 'error',
        title: 'QR action failed',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeQr = async (table: RestaurantTableRow) => {
    const confirmed = window.confirm(
      `Security confirmation: revoke the permanent QR for ${table.label}?\n\nUse this only for exceptional security situations (e.g., compromised or stolen table card). Printed cards for this table will stop working immediately.`,
    );
    if (!confirmed) {
      return;
    }

    setBusyKey(`revoke:${table.id}`);
    try {
      await apiRequest(`/api/v1/admin/tables/${table.id}/qr/revoke`, {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ reason: 'Exceptional security revocation from Admin QR & Tables dashboard' }),
      });
      notify({
        type: 'success',
        title: `QR revoked for ${table.label}`,
        description: 'Customers can no longer open new sessions with this QR.',
      });
      await loadData();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to revoke QR',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleTableAvailability = async (table: RestaurantTableRow) => {
    const disabling = table.status !== 'OUT_OF_SERVICE' && table.isSelectable;
    setBusyKey(`toggle:${table.id}`);
    try {
      await apiRequest(`/api/v1/admin/tables/${table.id}`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify(
          disabling
            ? { status: 'OUT_OF_SERVICE', isSelectable: false }
            : { status: 'AVAILABLE', isSelectable: true },
        ),
      });
      notify({
        type: 'success',
        title: disabling ? `${table.label} disabled & QR revoked` : `${table.label} enabled`,
        description: disabling
          ? 'Disabled tables invalidate active QR tokens.'
          : 'You can generate a fresh QR code for this table now.',
      });
      await loadData();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to update table status',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCloseTableSession = async (table: RestaurantTableRow) => {
    setBusyKey(`close:${table.id}`);
    try {
      await apiRequest(`/api/v1/admin/tables/${table.id}/close-session`, {
        method: 'POST',
        auth: true,
      });
      notify({ type: 'success', title: `Dining session closed for ${table.label}` });
      await loadData();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to close session',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteTable = async (table: RestaurantTableRow) => {
    setBusyKey(`delete:${table.id}`);
    try {
      await apiRequest(`/api/v1/admin/tables/${table.id}`, {
        method: 'DELETE',
        auth: true,
      });
      notify({
        type: 'success',
        title: `${table.label} removed and QR revoked`,
      });
      await loadData();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Could not delete table',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDownloadSingle = async (table: RestaurantTableRow, format: 'png' | 'svg') => {
    setBusyKey(`dl-${format}:${table.id}`);
    try {
      const safeLabel = table.label.replace(/[^a-zA-Z0-9_-]+/g, '_');
      await downloadAuthorizedFile(
        `/api/v1/admin/tables/${table.id}/qr/download?format=${format}`,
        `${safeLabel}-qr.${format}`,
      );
    } catch (err) {
      notify({
        type: 'error',
        title: `Failed to download ${format.toUpperCase()}`,
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleBulkZipDownload = async () => {
    setBusyKey('bulk-zip');
    try {
      await downloadAuthorizedFile(
        '/api/v1/admin/qr/bulk-download?format=all',
        'restaurant-table-qrs.zip',
      );
      notify({
        type: 'success',
        title: 'Bulk table QR archive downloaded',
        description: 'ZIP contains individual PNG & SVG files for all active tables.',
      });
    } catch (err) {
      notify({
        type: 'error',
        title: 'Bulk download failed',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenPrintSheet = async () => {
    setBusyKey('print-sheet');
    try {
      const sheet = await apiRequest<PrintSheetPayload>('/api/v1/admin/qr/print-sheet', {
        auth: true,
      });
      setPrintSheet(sheet);
    } catch (err) {
      notify({
        type: 'error',
        title: 'Could not prepare printable sheet',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const copyQrUrl = async (url: string, label: string) => {
    await navigator.clipboard.writeText(url);
    notify({ type: 'success', title: `Copied ${label} QR link` });
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <SkeletonBlock className="h-36 w-full rounded-2xl" />
        <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-80 w-full rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Screen UI (excluded from printer / PDF output via .no-print) */}
      <div className="no-print space-y-6">
        {/* Top Summary + Bulk Actions + Session Settings */}
        <div className="grid gap-6 xl:grid-cols-12">
          <section className="rounded-2xl border border-champagne bg-cream/70 p-6 shadow-editorial xl:col-span-7">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <Badge tone="gold">Cryptographic Individual Table QRs</Badge>
                <h2 className="mt-2 font-serif text-2xl font-semibold text-espresso">
                  {overview?.restaurant.name ?? 'Restaurant'} · Table QR Matrix
                </h2>
                <p className="mt-1 max-w-2xl text-sm text-walnut">
                  Every table carries its own permanent cryptographic QR token. Guests scan their
                  table tent card to automatically lock into their table without manual dropdowns.
                </p>
              </div>
              <ShieldCheck className="h-6 w-6 shrink-0 text-gold-text" />
            </div>

            <div className="mt-5 grid grid-cols-3 gap-3 rounded-2xl border border-champagne bg-ivory p-4 text-center">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-walnut">Active QRs</p>
                <p className="mt-1 font-serif text-2xl font-semibold text-espresso tabular-nums">
                  {overview?.activeQrCount ?? 0} / {overview?.totalTables ?? 0}
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-wider text-walnut">Total Table Scans</p>
                <p className="mt-1 font-serif text-2xl font-semibold text-gold-text tabular-nums">
                  {overview?.totalScans ?? 0}
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-wider text-walnut">Payment Mode</p>
                <p className="mt-1 font-serif text-lg font-semibold text-espresso">Cash &amp; Card (₹)</p>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap gap-2.5">
              <Button onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" />
                <span>Add Table & QR</span>
              </Button>
              <Button
                variant="secondary"
                onClick={handleBulkZipDownload}
                isLoading={busyKey === 'bulk-zip'}
                disabled={(overview?.activeQrCount ?? 0) === 0}
              >
                <FileArchive className="h-4 w-4" />
                <span>Download All QRs (ZIP)</span>
              </Button>
              <Button
                variant="gold"
                onClick={handleOpenPrintSheet}
                isLoading={busyKey === 'print-sheet'}
                disabled={(overview?.activeQrCount ?? 0) === 0}
              >
                <Printer className="h-4 w-4" />
                <span>Printable PDF Sheet</span>
              </Button>
            </div>
          </section>

          <section className="rounded-2xl border border-champagne bg-cream/70 p-6 shadow-editorial xl:col-span-5">
            <h3 className="font-serif text-lg font-semibold text-espresso">
              Guest Session Policy
            </h3>
            <p className="mt-1 text-xs text-walnut">
              Applies server-side across all individual table QR scans.
            </p>
            <form onSubmit={handleSaveSettings} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-walnut">Max Guests / Table</label>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={maxGuests}
                    onChange={(e) => setMaxGuests(Number(e.target.value))}
                    className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3 text-sm text-espresso"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-walnut">Session TTL (min)</label>
                  <input
                    type="number"
                    min={30}
                    max={720}
                    value={sessionTtl}
                    onChange={(e) => setSessionTtl(Number(e.target.value))}
                    className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3 text-sm text-espresso"
                  />
                </div>
              </div>
              <Button type="submit" variant="secondary" isLoading={savingSettings} className="w-full">
                Save Policy
              </Button>
            </form>
          </section>
        </div>

        {/* Individual Table QR Grid */}
        {!overview || overview.tables.length === 0 ? (
          <EmptyState
            icon={<QrCode className="h-6 w-6" />}
            title="No dining tables configured"
            description="Create your first table to automatically issue its unique cryptographic QR code."
            action={<Button onClick={() => setCreateOpen(true)}>Add First Table</Button>}
          />
        ) : (
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {overview.tables.map((table) => {
              const hasActiveQr = table.qrCode?.status === 'ACTIVE' && Boolean(table.qrCode.qrDataUrl);
              const isDisabled = table.status === 'OUT_OF_SERVICE' || !table.isSelectable;

              return (
                <section
                  key={table.id}
                  className="flex flex-col justify-between rounded-2xl border border-champagne bg-cream/70 p-5 shadow-editorial"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-serif text-xl font-semibold text-espresso">
                          {table.label}
                        </h3>
                        <p className="text-xs text-walnut">
                          {table.zone} · {table.capacity} seats ·{' '}
                          <span className="tabular-nums">{table.qrCode?.totalScans ?? 0} scans</span>
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <Badge tone={TABLE_STATUS_TONE[table.status]}>
                          {table.status.replace(/_/g, ' ')}
                        </Badge>
                        <Badge tone={hasActiveQr ? 'sage' : 'burgundy'}>
                          {hasActiveQr ? 'QR ACTIVE' : table.qrCode?.status === 'REVOKED' ? 'QR REVOKED' : 'NO QR'}
                        </Badge>
                      </div>
                    </div>

                    {/* Individual QR Visual */}
                    <div className="mt-4 flex flex-col items-center rounded-2xl border border-champagne bg-ivory p-4">
                      {hasActiveQr && table.qrCode?.qrDataUrl ? (
                        <>
                          <img
                            src={table.qrCode.qrDataUrl}
                            alt={`QR code for ${table.label}`}
                            className="h-44 w-44 rounded-xl border border-champagne bg-white p-2"
                          />
                          <p className="mt-2 font-serif text-sm font-semibold text-espresso">
                            {overview.restaurant.name} · {table.label}
                          </p>
                          {isDisabled && (
                            <p className="mt-1 text-[11px] font-medium text-burgundy">
                              Table disabled — permanent QR token preserved
                            </p>
                          )}
                        </>
                      ) : (
                        <div className="flex h-44 w-full flex-col items-center justify-center rounded-xl border border-dashed border-champagne bg-cream/60 p-4 text-center">
                          <Ban className="h-7 w-7 text-burgundy/70" />
                          <p className="mt-2 text-xs font-semibold text-espresso">
                            {isDisabled ? 'Table Disabled' : 'QR Code Revoked'}
                          </p>
                          <p className="mt-1 text-[11px] text-walnut">
                            {isDisabled
                              ? 'Enable this table to resume using or issuing its permanent QR code.'
                              : 'Issue a permanent QR code only if this table card needs replacement after revocation.'}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Per-table Actions */}
                  <div className="mt-4 space-y-2 border-t border-champagne pt-3.5">
                    {hasActiveQr && table.qrCode?.customerUrl && (
                      <div className="grid grid-cols-3 gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setPreviewTable(table)}
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Preview</span>
                        </Button>
                        <Button
                          size="sm"
                          variant="gold"
                          onClick={() => void handleDownloadSingle(table, 'png')}
                          isLoading={busyKey === `dl-png:${table.id}`}
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>PNG</span>
                        </Button>
                        <Button
                          size="sm"
                          variant="gold"
                          onClick={() => void handleDownloadSingle(table, 'svg')}
                          isLoading={busyKey === `dl-svg:${table.id}`}
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>SVG</span>
                        </Button>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      {!isDisabled && !hasActiveQr && (
                        <Button
                          size="sm"
                          variant="primary"
                          className="flex-1"
                          onClick={() => void handleGeneratePermanentQr(table)}
                          isLoading={busyKey === `qr:${table.id}`}
                        >
                          <QrCode className="h-3.5 w-3.5" />
                          <span>Issue Permanent QR</span>
                        </Button>
                      )}

                      {hasActiveQr && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="w-full"
                          title="Exceptional security action: permanently revoke this table QR"
                          onClick={() => void handleRevokeQr(table)}
                          isLoading={busyKey === `revoke:${table.id}`}
                        >
                          <Ban className="h-3.5 w-3.5 text-burgundy" />
                          <span className="text-burgundy">Revoke (Security Only)</span>
                        </Button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                      <button
                        type="button"
                        onClick={() => void handleToggleTableAvailability(table)}
                        disabled={busyKey === `toggle:${table.id}`}
                        className="font-semibold text-walnut hover:text-espresso hover:underline"
                      >
                        {isDisabled ? 'Enable Table' : 'Disable Table'}
                      </button>

                      <div className="flex items-center gap-3">
                        {table.sessions.length > 0 && (
                          <button
                            type="button"
                            onClick={() => void handleCloseTableSession(table)}
                            disabled={busyKey === `close:${table.id}`}
                            className="inline-flex items-center gap-1 font-semibold text-sage hover:underline"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Free Table</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDeleteTable(table)}
                          disabled={busyKey === `delete:${table.id}`}
                          aria-label={`Delete ${table.label}`}
                          className="inline-flex items-center gap-1 font-semibold text-burgundy hover:underline"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {/* Add Table Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Add Dining Table"
        subtitle="A unique, permanent cryptographic QR code will be created automatically"
      >
        <form onSubmit={handleCreateTable} className="space-y-4">
          <div>
            <label className="text-xs font-semibold text-walnut">Table Label</label>
            <input
              required
              placeholder="e.g., Table 5 or Lounge 2"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3 text-sm text-espresso"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-walnut">Zone</label>
              <input
                required
                value={newZone}
                onChange={(e) => setNewZone(e.target.value)}
                className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3 text-sm text-espresso"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-walnut">Seats</label>
              <input
                type="number"
                min={1}
                max={24}
                required
                value={newCapacity}
                onChange={(e) => setNewCapacity(Number(e.target.value))}
                className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3 text-sm text-espresso"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={creatingTable}>
              Create Table & Issue QR
            </Button>
          </div>
        </form>
      </Modal>

      {/* Single Table QR Preview Modal */}
      <Modal
        open={Boolean(previewTable)}
        onClose={() => setPreviewTable(null)}
        title={previewTable ? `${previewTable.label} · QR Preview` : 'QR Preview'}
        subtitle={
          previewTable
            ? `${overview?.restaurant.name ?? ''} · ${previewTable.zone} (${previewTable.capacity} seats)`
            : undefined
        }
        maxWidthClass="max-w-md"
      >
        {previewTable && previewTable.qrCode?.qrDataUrl && (
          <div className="space-y-4 text-center">
            <div className="mx-auto inline-block rounded-2xl border border-antique-gold/50 bg-white p-4 shadow-editorial">
              <img
                src={previewTable.qrCode.qrDataUrl}
                alt={`Preview QR for ${previewTable.label}`}
                className="mx-auto h-64 w-64"
              />
              <p className="mt-2 font-serif text-lg font-semibold text-espresso">
                {overview?.restaurant.name}
              </p>
              <p className="text-sm font-bold uppercase tracking-wider text-gold-text">
                {previewTable.label} · {previewTable.zone}
              </p>
            </div>

            {previewTable.qrCode.customerUrl && (
              <div className="flex flex-wrap justify-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    void copyQrUrl(previewTable.qrCode!.customerUrl!, previewTable.label)
                  }
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Link</span>
                </Button>
                <a
                  href={previewTable.qrCode.customerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-champagne bg-ivory px-3 py-2 text-xs font-semibold text-espresso hover:bg-cream"
                >
                  <span>Open Customer URL</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <Button
                  size="sm"
                  variant="gold"
                  onClick={() => void handleDownloadSingle(previewTable, 'png')}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>PNG</span>
                </Button>
                <Button
                  size="sm"
                  variant="gold"
                  onClick={() => void handleDownloadSingle(previewTable, 'svg')}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>SVG</span>
                </Button>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Printable Multi-Table PDF Sheet Overlay */}
      {printSheet && (
        <Modal
          open={Boolean(printSheet)}
          onClose={() => setPrintSheet(null)}
          title="Printable Table QR Sheet"
          subtitle={`${printSheet.restaurant.name} · ${printSheet.cards.length} active table QR cards`}
          maxWidthClass="max-w-5xl"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-champagne bg-cream p-3">
              <p className="text-xs text-walnut">
                Use your browser&apos;s Print dialog and choose <strong>Save as PDF</strong> or a
                physical printer for table tent cards.
              </p>
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setPrintSheet(null)}>
                  Close
                </Button>
                <Button size="sm" onClick={() => window.print()}>
                  <Printer className="h-4 w-4" />
                  <span>Print / Save as PDF</span>
                </Button>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {printSheet.cards.map((card) => (
                <PrintableQrCard
                  key={card.tableId}
                  restaurantName={printSheet.restaurant.name}
                  card={card}
                />
              ))}
            </div>
          </div>
        </Modal>
      )}
      </div>

      {/* Dedicated full-page print layout (outside .no-print so multi-page PDF prints cleanly without modal clipping) */}
      {printSheet && (
        <section
          aria-label="Printable Table QR Cards"
          className="hidden print:grid print:grid-cols-2 print:gap-6 print:p-4"
        >
          {printSheet.cards.map((card) => (
            <PrintableQrCard
              key={card.tableId}
              restaurantName={printSheet.restaurant.name}
              card={card}
              forPrint
            />
          ))}
        </section>
      )}
    </div>
  );
}

function PrintableQrCard({
  restaurantName,
  card,
  forPrint = false,
}: {
  restaurantName: string;
  card: PrintSheetPayload['cards'][number];
  forPrint?: boolean;
}) {
  return (
    <div
      className={`flex break-inside-avoid flex-col items-center rounded-2xl bg-white text-center text-espresso ${
        forPrint ? 'border border-espresso/25 p-6' : 'border border-espresso/20 p-5'
      }`}
    >
      <div
        className={forPrint ? 'h-52 w-52 [&_svg]:h-full [&_svg]:w-full' : 'h-48 w-48 [&_svg]:h-full [&_svg]:w-full'}
        dangerouslySetInnerHTML={{ __html: card.qrSvg }}
      />
      <p className={`mt-3 font-serif font-bold text-espresso ${forPrint ? 'text-xl' : 'text-lg'}`}>
        {restaurantName}
      </p>
      <p
        className={`mt-0.5 font-extrabold uppercase tracking-wider text-espresso ${
          forPrint ? 'text-lg' : 'text-base'
        }`}
      >
        {card.label}
      </p>
      <p className="mt-0.5 text-xs text-walnut">
        {card.zone} · Scan to Order · Cash &amp; Card (INR ₹)
      </p>
    </div>
  );
}
