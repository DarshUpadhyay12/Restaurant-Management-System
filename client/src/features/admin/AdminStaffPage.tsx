import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, ShieldCheck } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { SkeletonBlock } from '../../components/ui/Feedback';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { apiRequest, ApiRequestError, type StaffUser } from '../../lib/api';

interface StaffRow extends StaffUser {
  isActive: boolean;
  createdAt: string;
}

export function AdminStaffPage() {
  const { notify } = useToast();
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<StaffUser['role']>('CASHIER');
  const [saving, setSaving] = useState(false);

  const loadStaff = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<StaffRow[]>('/api/v1/admin/staff', { auth: true });
      setStaff(data);
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to load staff',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadStaff();
  }, [loadStaff]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('/api/v1/admin/staff', {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ name, email, password, role }),
      });
      notify({ type: 'success', title: 'Staff member created', description: email });
      setName('');
      setEmail('');
      setPassword('');
      setModalOpen(false);
      await loadStaff();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to create staff member',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (member: StaffRow) => {
    try {
      await apiRequest(`/api/v1/admin/staff/${member.id}`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({ isActive: !member.isActive }),
      });
      await loadStaff();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Could not update staff status',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    }
  };

  if (loading) {
    return <SkeletonBlock className="h-72 w-full rounded-2xl" />;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between rounded-2xl border border-champagne bg-cream/70 p-5 shadow-editorial">
        <div className="flex items-center gap-3">
          <ShieldCheck className="h-6 w-6 text-gold-text" />
          <div>
            <h2 className="font-serif text-xl font-semibold text-espresso">Staff & Role Access</h2>
            <p className="text-xs text-walnut">
              Manage staff roles authorized to verify cash payments and operate menus
            </p>
          </div>
        </div>
        <Button size="sm" onClick={() => setModalOpen(true)}>
          <Plus className="h-4 w-4" />
          Add Staff
        </Button>
      </div>

      <div className="overflow-hidden rounded-2xl border border-champagne bg-cream/70 shadow-editorial">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-champagne/50 text-xs uppercase tracking-wider text-walnut">
              <tr>
                <th className="px-6 py-3 font-semibold">Name</th>
                <th className="px-6 py-3 font-semibold">Email</th>
                <th className="px-6 py-3 font-semibold">Role</th>
                <th className="px-6 py-3 font-semibold">Status</th>
                <th className="px-6 py-3 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-champagne/70 bg-ivory/70">
              {staff.map((m) => (
                <tr key={m.id}>
                  <td className="px-6 py-4 font-semibold text-espresso">{m.name}</td>
                  <td className="px-6 py-4 text-walnut">{m.email}</td>
                  <td className="px-6 py-4">
                    <Badge tone="gold">{m.role}</Badge>
                  </td>
                  <td className="px-6 py-4">
                    <Badge tone={m.isActive ? 'sage' : 'burgundy'}>
                      {m.isActive ? 'Active' : 'Disabled'}
                    </Badge>
                  </td>
                  <td className="px-6 py-4 text-right">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleToggleActive(m)}
                    >
                      {m.isActive ? 'Disable' : 'Activate'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Add Staff Member"
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label htmlFor="st-name" className="block text-sm font-semibold text-espresso">
              Full Name *
            </label>
            <input
              id="st-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3.5 text-sm text-espresso"
            />
          </div>
          <div>
            <label htmlFor="st-email" className="block text-sm font-semibold text-espresso">
              Email *
            </label>
            <input
              id="st-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3.5 text-sm text-espresso"
            />
          </div>
          <div>
            <label htmlFor="st-pass" className="block text-sm font-semibold text-espresso">
              Password (min 8 chars) *
            </label>
            <input
              id="st-pass"
              type="password"
              minLength={8}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3.5 text-sm text-espresso"
            />
          </div>
          <div>
            <label htmlFor="st-role" className="block text-sm font-semibold text-espresso">
              Role
            </label>
            <select
              id="st-role"
              value={role}
              onChange={(e) => setRole(e.target.value as StaffUser['role'])}
              className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3 text-sm text-espresso"
            >
              <option value="MANAGER">MANAGER</option>
              <option value="CASHIER">CASHIER</option>
              <option value="WAITER">WAITER</option>
              <option value="KITCHEN_STAFF">KITCHEN_STAFF</option>
              <option value="ADMIN">ADMIN</option>
            </select>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={saving}>
              Create Staff
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
