import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './components/ui/Toast';
import { getStoredAccessToken } from './lib/api';

const CustomerDinePage = lazy(() =>
  import('./features/customer/CustomerDinePage').then((m) => ({ default: m.CustomerDinePage })),
);
const AdminLoginPage = lazy(() =>
  import('./features/admin/AdminLoginPage').then((m) => ({ default: m.AdminLoginPage })),
);
const AdminLayout = lazy(() =>
  import('./features/admin/AdminLayout').then((m) => ({ default: m.AdminLayout })),
);
const AdminOverviewPage = lazy(() =>
  import('./features/admin/AdminOverviewPage').then((m) => ({ default: m.AdminOverviewPage })),
);
const AdminOrdersPage = lazy(() =>
  import('./features/admin/AdminOrdersPage').then((m) => ({ default: m.AdminOrdersPage })),
);
const AdminMenuPage = lazy(() =>
  import('./features/admin/AdminMenuPage').then((m) => ({ default: m.AdminMenuPage })),
);
const KdsPage = lazy(() =>
  import('./features/kds/KdsPage').then((m) => ({ default: m.KdsPage })),
);
const AdminQrTablesPage = lazy(() =>
  import('./features/admin/AdminQrTablesPage').then((m) => ({ default: m.AdminQrTablesPage })),
);
const AdminPaymentsPage = lazy(() =>
  import('./features/admin/AdminPaymentsPage').then((m) => ({ default: m.AdminPaymentsPage })),
);
const AdminStaffPage = lazy(() =>
  import('./features/admin/AdminStaffPage').then((m) => ({ default: m.AdminStaffPage })),
);

function RequireStaffAuth({ children }: { children: ReactNode }) {
  const token = getStoredAccessToken();
  if (!token) {
    return <Navigate to="/admin/login" replace />;
  }
  return <>{children}</>;
}

function PageFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-ivory text-sm font-medium text-walnut">
      Loading FoodForest...
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <BrowserRouter>
        <Suspense fallback={<PageFallback />}>
          <Routes>
            <Route path="/" element={<Navigate to="/dine" replace />} />
            <Route path="/dine" element={<CustomerDinePage />} />

            <Route path="/admin/login" element={<AdminLoginPage />} />
            <Route
              path="/kds"
              element={
                <RequireStaffAuth>
                  <KdsPage />
                </RequireStaffAuth>
              }
            />
            <Route
              path="/admin"
              element={
                <RequireStaffAuth>
                  <AdminLayout />
                </RequireStaffAuth>
              }
            >
              <Route index element={<AdminOverviewPage />} />
              <Route path="orders" element={<AdminOrdersPage />} />
              <Route path="menu" element={<AdminMenuPage />} />
              <Route path="qr-tables" element={<AdminQrTablesPage />} />
              <Route path="payments" element={<AdminPaymentsPage />} />
              <Route path="staff" element={<AdminStaffPage />} />
            </Route>

            <Route path="*" element={<Navigate to="/dine" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </ToastProvider>
  );
}

export default App;
