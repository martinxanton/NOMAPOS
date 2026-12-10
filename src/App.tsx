import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '@/contexts/AuthContext';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { AppShell } from '@/components/layout/AppShell';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { LoadingState } from '@/components/ui/StateView';
import { LoginPage } from '@/pages/LoginPage';

const DashboardPage = lazy(() => import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const NotificationsPage = lazy(() => import('@/pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage })));
const AdminPage = lazy(() => import('@/pages/AdminPage').then((m) => ({ default: m.AdminPage })));
const CatalogPage = lazy(() => import('@/pages/CatalogPage').then((m) => ({ default: m.CatalogPage })));
const InventoryPage = lazy(() => import('@/pages/InventoryPage').then((m) => ({ default: m.InventoryPage })));
const PurchasesPage = lazy(() => import('@/pages/PurchasesPage').then((m) => ({ default: m.PurchasesPage })));
const ReceiptsPage = lazy(() => import('@/pages/ReceiptsPage').then((m) => ({ default: m.ReceiptsPage })));
const CustomersPage = lazy(() => import('@/pages/CustomersPage').then((m) => ({ default: m.CustomersPage })));
const OrdersPage = lazy(() => import('@/pages/OrdersPage').then((m) => ({ default: m.OrdersPage })));
const PresalesPage = lazy(() => import('@/pages/PresalesPage').then((m) => ({ default: m.PresalesPage })));
const SalesPage = lazy(() => import('@/pages/SalesPage').then((m) => ({ default: m.SalesPage })));
const FinancePage = lazy(() => import('@/pages/FinancePage').then((m) => ({ default: m.FinancePage })));
const ReportsPage = lazy(() => import('@/pages/ReportsPage').then((m) => ({ default: m.ReportsPage })));

function PageSuspense({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<LoadingState message="Cargando módulo..." />}>{children}</Suspense>;
}

export function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              element={
                <ProtectedRoute>
                  <AppShell />
                </ProtectedRoute>
              }
            >
              <Route
                path="/"
                element={
                  <ProtectedRoute requiredAny={['dashboard.view']}>
                    <PageSuspense><DashboardPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/notificaciones"
                element={
                  <ProtectedRoute requiredAny={['notifications.read']}>
                    <PageSuspense><NotificationsPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/administracion"
                element={
                  <ProtectedRoute
                    requiredAny={['settings.manage', 'team.users.manage', 'team.roles.manage', 'audit.read']}
                  >
                    <PageSuspense><AdminPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/catalogo"
                element={
                  <ProtectedRoute requiredAny={['products.read', 'products.write']}>
                    <PageSuspense><CatalogPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/inventario"
                element={
                  <ProtectedRoute requiredAny={['inventory.read']}>
                    <PageSuspense><InventoryPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/compras"
                element={
                  <ProtectedRoute requiredAny={['purchases.read', 'purchases.write']}>
                    <PageSuspense><PurchasesPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/recepciones"
                element={
                  <ProtectedRoute requiredAny={['purchases.read', 'receipts.write', 'receipts.discrepancies']}>
                    <PageSuspense><ReceiptsPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/clientes"
                element={
                  <ProtectedRoute requiredAny={['customers.read', 'customers.write', 'orders.create']}>
                    <PageSuspense><CustomersPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/pedidos"
                element={
                  <ProtectedRoute requiredAny={['orders.read', 'sales.read']}>
                    <PageSuspense><OrdersPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/preventas"
                element={
                  <ProtectedRoute requiredAny={['orders.read', 'purchases.read', 'receipts.write']}>
                    <PageSuspense><PresalesPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/ventas"
                element={
                  <ProtectedRoute requiredAny={['sales.read', 'orders.read', 'reports.sensitive.view']}>
                    <PageSuspense><SalesPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/finanzas"
                element={
                  <ProtectedRoute requiredAny={['cash.read', 'cash.close', 'capital.manage', 'reports.sensitive.view', 'expenses.write']}>
                    <PageSuspense><FinancePage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/reportes"
                element={
                  <ProtectedRoute requiredAny={['reports.sensitive.view']}>
                    <PageSuspense><ReportsPage /></PageSuspense>
                  </ProtectedRoute>
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
