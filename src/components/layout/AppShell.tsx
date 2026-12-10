import React, { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  Boxes,
  Building2,
  ClipboardList,
  CreditCard,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Receipt,
  Settings,
  ShoppingBag,
  Truck,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import type { PermissionCode } from '@/types/domain';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/format';

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  permissions?: PermissionCode[];
  phaseReady?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Inicio', icon: LayoutDashboard, permissions: ['dashboard.view'], phaseReady: true },
  { to: '/pedidos', label: 'Pedidos', icon: ClipboardList, permissions: ['orders.read', 'sales.read'], phaseReady: true },
  { to: '/preventas', label: 'Preventas FIFO', icon: Layers, permissions: ['orders.read', 'purchases.read', 'receipts.write'], phaseReady: true },
  { to: '/catalogo', label: 'Catálogo', icon: Package, permissions: ['products.read', 'products.write'], phaseReady: true },
  { to: '/inventario', label: 'Inventario', icon: Boxes, permissions: ['inventory.read'], phaseReady: true },
  { to: '/compras', label: 'Compras', icon: ShoppingBag, permissions: ['purchases.read', 'purchases.write'], phaseReady: true },
  { to: '/recepciones', label: 'Recepciones', icon: Truck, permissions: ['purchases.read', 'receipts.write', 'receipts.discrepancies'], phaseReady: true },
  { to: '/clientes', label: 'Clientes', icon: Users, permissions: ['customers.read', 'customers.write'], phaseReady: true },
  { to: '/ventas', label: 'Ventas', icon: Receipt, permissions: ['sales.read', 'orders.read'], phaseReady: true },
  { to: '/finanzas', label: 'Finanzas y Caja', icon: CreditCard, permissions: ['cash.read', 'cash.close', 'capital.manage', 'reports.sensitive.view', 'expenses.write'], phaseReady: true },
  { to: '/reportes', label: 'Reportes', icon: BarChart3, permissions: ['reports.sensitive.view'], phaseReady: true },
  { to: '/notificaciones', label: 'Notificaciones', icon: Bell, permissions: ['notifications.read'], phaseReady: true },
  {
    to: '/administracion',
    label: 'Administración',
    icon: Settings,
    permissions: ['settings.manage', 'team.users.manage', 'team.roles.manage', 'audit.read'],
    phaseReady: true,
  },
];

export function AppShell() {
  const { profile, businesses, activeBusiness, setActiveBusinessId, hasAnyPermission, isOnline, signOut } =
    useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  const visibleItems = NAV_ITEMS.filter(
    (item) => !item.permissions || hasAnyPermission(item.permissions)
  );

  const navContent = (
    <nav aria-label="Navegación principal" className="flex flex-1 flex-col gap-1 p-3">
      {visibleItems.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            onClick={() => setMobileOpen(false)}
            className={({ isActive }) =>
              cn(
                'flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              )
            }
          >
            <span className="flex items-center gap-2.5">
              <Icon className="h-4 w-4 shrink-0" />
              <span>{item.label}</span>
            </span>
            {!item.phaseReady ? (
              <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                Pronto
              </span>
            ) : null}
          </NavLink>
        );
      })}
    </nav>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-slate-900 focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-white"
      >
        Ir al contenido principal
      </a>
      {/* Sidebar desktop */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-16 items-center gap-2.5 border-b border-slate-200 px-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-sm font-bold text-white">
            N
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-900">
              {activeBusiness?.business_name ?? 'Noma Gestión'}
            </p>
            <p className="text-xs text-slate-500">PEN · America/Lima</p>
          </div>
        </div>
        {navContent}
        <div className="border-t border-slate-200 p-3 text-xs text-slate-500">
          <p className="font-medium text-slate-800">{profile?.display_name || 'Usuario'}</p>
          <p>DNI: {profile?.dni ?? '—'}</p>
          <p className="mt-0.5">Rol: {activeBusiness?.role_name ?? 'Sin rol'}</p>
        </div>
      </aside>

      {/* Drawer móvil */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileOpen(false)} />
          <aside className="relative z-10 flex w-72 flex-col bg-white shadow-xl">
            <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4">
              <span className="font-semibold text-slate-900">
                {activeBusiness?.business_name ?? 'Noma'}
              </span>
              <button
                type="button"
                aria-label="Cerrar menú"
                onClick={() => setMobileOpen(false)}
                className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {navContent}
          </aside>
        </div>
      ) : null}

      {/* Contenido principal */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-4 backdrop-blur lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label="Abrir menú"
              onClick={() => setMobileOpen(true)}
              className="rounded-lg p-2 text-slate-700 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            {businesses.length > 1 ? (
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-slate-500" />
                <label htmlFor="business-switcher" className="sr-only">
                  Empresa activa
                </label>
                <select
                  id="business-switcher"
                  value={activeBusiness?.business_id ?? ''}
                  onChange={(e) => setActiveBusinessId(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-800"
                >
                  {businesses.map((b) => (
                    <option key={b.business_id} value={b.business_id}>
                      {b.business_name}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <span className="text-sm font-medium text-slate-700">
                {activeBusiness?.business_name ?? 'Sin empresa asignada'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {activeBusiness?.role_name ? (
              <Badge variant="info" className="hidden sm:inline-flex">
                {activeBusiness.role_name}
              </Badge>
            ) : null}
            <Link
              to="/notificaciones"
              aria-label="Notificaciones"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              <Bell className="h-4 w-4" />
            </Link>
            <Button variant="outline" size="sm" onClick={() => void signOut()}>
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Salir</span>
            </Button>
          </div>
        </header>

        {!isOnline ? (
          <div
            role="status"
            className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900 lg:px-6"
          >
            <WifiOff className="h-4 w-4 shrink-0" />
            <span>
              Sin conexión a internet. Las operaciones críticas (pagos, reservas, recepciones, entregas y caja) están bloqueadas hasta restablecer la red.
            </span>
          </div>
        ) : null}

        <main id="main-content" className="flex-1 p-4 lg:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
