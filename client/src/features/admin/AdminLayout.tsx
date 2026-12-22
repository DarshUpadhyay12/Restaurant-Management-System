import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  ChefHat,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  ExternalLink,
  IndianRupee,
  LayoutDashboard,
  LogOut,
  Menu,
  QrCode,
  ShieldCheck,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { BrandLogo } from '../../components/ui/BrandLogo';
import {
  apiRequest,
  clearStaffAuthSession,
  getStoredStaffUser,
  type StaffUser,
} from '../../lib/api';

const SIDEBAR_STORAGE_KEY = 'qrms_admin_sidebar_collapsed';

const NAV_ITEMS = [
  { to: '/admin', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/admin/orders', label: 'Orders', icon: ClipboardList, end: false },
  { to: '/admin/menu', label: 'Menu & Food CRUD', icon: UtensilsCrossed, end: false },
  { to: '/admin/qr-tables', label: 'Common QR & Tables', icon: QrCode, end: false },
  { to: '/admin/payments', label: 'Cash Payments', icon: IndianRupee, end: false },
  { to: '/admin/staff', label: 'Staff & RBAC', icon: ShieldCheck, end: false, adminOnly: true },
];

export function AdminLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<StaffUser | null>(() => getStoredStaffUser());
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
  });
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    apiRequest<StaffUser>('/api/v1/auth/me', { auth: true })
      .then((me) => setUser(me))
      .catch(() => {
        clearStaffAuthSession();
        navigate('/admin/login', { replace: true });
      });
  }, [navigate]);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      return next;
    });
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // Clear local session regardless
    }
    clearStaffAuthSession();
    navigate('/admin/login', { replace: true });
  };

  const visibleNavItems = NAV_ITEMS.filter(
    (item) => !item.adminOnly || user?.role === 'ADMIN',
  );

  const currentPageTitle =
    visibleNavItems.find((item) =>
      item.end ? location.pathname === item.to : location.pathname.startsWith(item.to),
    )?.label ?? 'Dashboard';

  return (
    <div className="flex min-h-screen bg-ivory text-espresso">
      {/* Desktop Collapsible Espresso Sidebar */}
      <aside
        id="admin-sidebar"
        aria-label="Admin navigation"
        className={`no-print hidden shrink-0 flex-col bg-espresso text-ivory transition-all duration-300 lg:flex ${
          collapsed ? 'w-[78px]' : 'w-[264px]'
        }`}
      >
        <div className="flex h-16 items-center justify-between gap-2 border-b border-walnut/50 px-3.5">
          {!collapsed ? (
            <div className="flex min-w-0 items-center gap-3">
              <BrandLogo size="md" />
              <div className="flex min-w-0 flex-col justify-center">
                <span className="block truncate font-serif text-lg font-semibold leading-none tracking-tight text-ivory">
                  FoodForest
                </span>
                <span className="mt-1 block truncate text-[10px] font-medium uppercase tracking-[0.18em] text-gold-champagne">
                  Management Suite
                </span>
              </div>
            </div>
          ) : (
            <BrandLogo size="sm" className="mx-auto" />
          )}
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            aria-controls="admin-sidebar"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="shrink-0 rounded-lg p-1.5 text-champagne transition-colors hover:bg-walnut/50 hover:text-ivory"
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        <nav className="flex-1 space-y-1.5 px-3 py-5">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-walnut/70 text-gold-champagne shadow-sm'
                      : 'text-champagne/85 hover:bg-walnut/40 hover:text-ivory'
                  }`
                }
              >
                <Icon className="h-5 w-5 shrink-0" />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-walnut/50 p-3">
          {!collapsed && user && (
            <div className="mb-3 rounded-xl bg-walnut/35 px-3 py-2.5">
              <p className="truncate text-sm font-semibold text-ivory">{user.name}</p>
              <p className="truncate text-xs text-gold-champagne">{user.role}</p>
            </div>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-walnut/60 px-3 py-2 text-sm font-medium text-champagne transition-colors hover:bg-burgundy/80 hover:text-ivory"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!collapsed && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true">
          <div
            className="fixed inset-0 bg-espresso/60 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 flex w-72 flex-col bg-espresso text-ivory shadow-editorial-lg">
            <div className="flex h-16 items-center justify-between border-b border-walnut/50 px-4">
              <div className="flex min-w-0 items-center gap-3">
                <BrandLogo size="md" />
                <div className="flex min-w-0 flex-col justify-center">
                  <span className="block truncate font-serif text-lg font-semibold leading-none tracking-tight text-ivory">
                    FoodForest
                  </span>
                  <span className="mt-1 block truncate text-[10px] font-medium uppercase tracking-[0.18em] text-gold-champagne">
                    Management Suite
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation menu"
                className="rounded-lg p-1.5 text-champagne hover:bg-walnut/50"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1.5 p-4">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      `flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium ${
                        isActive
                          ? 'bg-walnut/70 text-gold-champagne'
                          : 'text-champagne/85 hover:bg-walnut/40'
                      }`
                    }
                  >
                    <Icon className="h-5 w-5" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </nav>
            <div className="border-t border-walnut/50 p-4">
              <button
                type="button"
                onClick={handleLogout}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-walnut/60 py-2.5 text-sm font-medium text-champagne hover:bg-burgundy"
              >
                <LogOut className="h-4 w-4" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-30 flex h-16 items-center justify-between border-b border-champagne bg-ivory/90 px-4 backdrop-blur-md sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-lg p-2 text-espresso hover:bg-champagne/50 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div>
              <h1 className="font-serif text-xl font-semibold text-espresso">{currentPageTitle}</h1>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden rounded-full border border-champagne bg-cream px-3 py-1 text-xs font-semibold text-walnut sm:inline-flex">
              INR (₹) · Cash &amp; Card
            </span>
            <Link
              to="/kds"
              className="inline-flex items-center gap-1.5 rounded-lg border border-espresso bg-espresso px-3 py-1.5 text-xs font-semibold text-ivory transition-colors hover:bg-walnut"
            >
              <ChefHat className="h-3.5 w-3.5 text-gold-champagne" />
              <span>Kitchen KDS</span>
            </Link>
            <Link
              to="/dine"
              className="inline-flex items-center gap-1.5 rounded-lg border border-antique-gold bg-cream px-3 py-1.5 text-xs font-semibold text-gold-text transition-colors hover:bg-champagne/60"
            >
              <span>Customer QR View</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
