import React, { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  Boxes,
  Building2,
  ChevronDown,
  ClipboardList,
  CreditCard,
  Download,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Receipt,
  Settings,
  ShoppingBag,
  Smartphone,
  Store,
  Truck,
  Users,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { usePwaInstall } from '@/hooks/usePwaInstall';
import type { PermissionCode } from '@/types/domain';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/format';

interface NavItem {
  to: string;
  label: string;
  shortLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
  permissions?: PermissionCode[];
}

interface NavSection {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  defaultOpen?: boolean;
  items: NavItem[];
}

const HOME_ITEM: NavItem = {
  to: '/',
  label: 'Inicio',
  shortLabel: 'Inicio',
  icon: LayoutDashboard,
  permissions: ['dashboard.view'],
};

const NAV_SECTIONS: NavSection[] = [
  {
    id: 'comercial',
    label: 'Comercial',
    icon: Store,
    defaultOpen: true,
    items: [
      { to: '/pedidos', label: 'Pedidos', shortLabel: 'Pedidos', icon: ClipboardList, permissions: ['orders.read', 'sales.read'] },
      { to: '/preventas', label: 'Preventas FIFO', shortLabel: 'Preventas', icon: Layers, permissions: ['orders.read', 'purchases.read', 'receipts.write'] },
      { to: '/ventas', label: 'Ventas', shortLabel: 'Ventas', icon: Receipt, permissions: ['sales.read', 'orders.read'] },
      { to: '/clientes', label: 'Clientes', shortLabel: 'Clientes', icon: Users, permissions: ['customers.read', 'customers.write'] },
    ],
  },
  {
    id: 'abastecimiento',
    label: 'Abastecimiento',
    icon: Boxes,
    defaultOpen: false,
    items: [
      { to: '/catalogo', label: 'Catálogo', shortLabel: 'Catálogo', icon: Package, permissions: ['products.read', 'products.write'] },
      { to: '/inventario', label: 'Inventario', shortLabel: 'Stock', icon: Boxes, permissions: ['inventory.read'] },
      { to: '/compras', label: 'Compras', shortLabel: 'Compras', icon: ShoppingBag, permissions: ['purchases.read', 'purchases.write'] },
      { to: '/recepciones', label: 'Recepciones', shortLabel: 'Recepción', icon: Truck, permissions: ['purchases.read', 'receipts.write', 'receipts.discrepancies'] },
    ],
  },
  {
    id: 'control',
    label: 'Finanzas y Control',
    icon: Wallet,
    defaultOpen: false,
    items: [
      {
        to: '/finanzas',
        label: 'Finanzas y Caja',
        shortLabel: 'Finanzas',
        icon: CreditCard,
        permissions: ['cash.read', 'cash.close', 'capital.manage', 'reports.sensitive.view', 'expenses.write'],
      },
      { to: '/reportes', label: 'Reportes', shortLabel: 'Reportes', icon: BarChart3, permissions: ['reports.sensitive.view'] },
      { to: '/notificaciones', label: 'Notificaciones', shortLabel: 'Alertas', icon: Bell, permissions: ['notifications.read'] },
      {
        to: '/administracion',
        label: 'Administración',
        shortLabel: 'Admin',
        icon: Settings,
        permissions: ['settings.manage', 'team.users.manage', 'team.roles.manage', 'audit.read'],
      },
    ],
  },
];

const MOBILE_PRIORITY_ROUTES = ['/', '/pedidos', '/catalogo', '/compras'];
const STORAGE_KEY = 'noma.sidebar.sections.v1';

function readStoredSections(): Record<string, boolean> {
  const defaults: Record<string, boolean> = {};
  for (const s of NAV_SECTIONS) {
    defaults[s.id] = Boolean(s.defaultOpen);
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Record<string, boolean>;
    return { ...defaults, ...parsed };
  } catch {
    return defaults;
  }
}

export function AppShell() {
  const location = useLocation();
  const { profile, businesses, activeBusiness, setActiveBusinessId, hasAnyPermission, isOnline, signOut } =
    useAuth();
  const { canNativeInstall, isInstalled, isIos, promptInstall } = usePwaInstall();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(() => readStoredSections());

  const showHome = !HOME_ITEM.permissions || hasAnyPermission(HOME_ITEM.permissions);

  const visibleSections = useMemo(
    () =>
      NAV_SECTIONS.map((section) => ({
        ...section,
        items: section.items.filter((item) => !item.permissions || hasAnyPermission(item.permissions)),
      })).filter((section) => section.items.length > 0),
    [hasAnyPermission]
  );

  const allVisibleItems = useMemo(
    () => [...(showHome ? [HOME_ITEM] : []), ...visibleSections.flatMap((s) => s.items)],
    [showHome, visibleSections]
  );

  const currentItem = useMemo(
    () =>
      allVisibleItems.find((item) =>
        item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to)
      ),
    [allVisibleItems, location.pathname]
  );

  // Abrir automáticamente la sección que contiene la ruta actual
  useEffect(() => {
    const activeSection = visibleSections.find((section) =>
      section.items.some((item) =>
        item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to)
      )
    );
    if (activeSection && !openSections[activeSection.id]) {
      setOpenSections((prev) => {
        const next = { ...prev, [activeSection.id]: true };
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          // ignore storage errors
        }
        return next;
      });
    }
  }, [location.pathname, visibleSections]);

  function toggleSection(sectionId: string) {
    setOpenSections((prev) => {
      const next = { ...prev, [sectionId]: !prev[sectionId] };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  async function handleInstallClick() {
    const result = await promptInstall();
    if (result === 'manual') {
      setInstallModalOpen(true);
    }
  }

  const mobileQuickItems = useMemo(() => {
    const picked: NavItem[] = [];
    for (const route of MOBILE_PRIORITY_ROUTES) {
      const found = allVisibleItems.find((i) => i.to === route);
      if (found) picked.push(found);
    }
    for (const item of allVisibleItems) {
      if (picked.length >= 4) break;
      if (!picked.some((p) => p.to === item.to)) picked.push(item);
    }
    return picked.slice(0, 4);
  }, [allVisibleItems]);

  const navContent = (
    <nav aria-label="Navegación principal" className="flex flex-1 flex-col gap-2 overflow-y-auto px-3 py-3">
      {showHome ? (
        <NavLink
          to={HOME_ITEM.to}
          end
          onClick={() => setMobileOpen(false)}
          className={({ isActive }) =>
            cn(
              'flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium transition-all active:scale-[0.99]',
              isActive
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
            )
          }
        >
          <HOME_ITEM.icon className="h-4 w-4 shrink-0" />
          <span>{HOME_ITEM.label}</span>
        </NavLink>
      ) : null}

      <div className="mt-1 flex flex-col gap-1.5">
        {visibleSections.map((section) => {
          const SectionIcon = section.icon;
          const isOpen = Boolean(openSections[section.id]);
          const hasActiveChild = section.items.some((item) =>
            item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to)
          );

          return (
            <div key={section.id} className="rounded-xl border border-transparent">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleSection(section.id)}
                className={cn(
                  'flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold tracking-wide uppercase transition-colors',
                  hasActiveChild && !isOpen
                    ? 'bg-slate-100 text-slate-900'
                    : 'text-slate-500 hover:bg-slate-100/80 hover:text-slate-800'
                )}
              >
                <span className="flex items-center gap-2">
                  <SectionIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>{section.label}</span>
                  {hasActiveChild && !isOpen ? (
                    <span className="h-1.5 w-1.5 rounded-full bg-slate-900" aria-hidden="true" />
                  ) : null}
                </span>
                <ChevronDown
                  className={cn(
                    'h-4 w-4 shrink-0 transition-transform duration-200',
                    isOpen ? 'rotate-180 text-slate-700' : 'text-slate-400'
                  )}
                />
              </button>

              {isOpen ? (
                <div className="mt-1 ml-2 flex flex-col gap-0.5 border-l border-slate-200 pl-2.5">
                  {section.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <NavLink
                        key={item.to}
                        to={item.to}
                        end={item.to === '/'}
                        onClick={() => setMobileOpen(false)}
                        className={({ isActive }) =>
                          cn(
                            'flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-all active:scale-[0.99]',
                            isActive
                              ? 'bg-slate-900 text-white shadow-sm'
                              : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                          )
                        }
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span>{item.label}</span>
                      </NavLink>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </nav>
  );

  const installBanner = !isInstalled ? (
    <div className="mx-3 mb-2">
      <button
        type="button"
        onClick={() => void handleInstallClick()}
        className="flex w-full items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-left transition-colors hover:border-slate-300 hover:bg-slate-100 active:scale-[0.99]"
      >
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white">
          <Download className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-slate-900">Instalar app Noma</p>
          <p className="truncate text-[11px] text-slate-500">
            {canNativeInstall ? 'Un toque en Chrome' : 'Acceso directo en tu celular'}
          </p>
        </div>
      </button>
    </div>
  ) : null;

  return (
    <div className="flex min-h-screen bg-slate-50">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-slate-900 focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-white"
      >
        Ir al contenido principal
      </a>

      {/* Sidebar desktop */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-slate-200/90 bg-white lg:flex">
        <div className="flex h-16 shrink-0 items-center gap-2.5 border-b border-slate-200/80 px-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-sm font-bold text-white shadow-sm">
            N
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-900">
              {activeBusiness?.business_name ?? 'Noma Gestión'}
            </p>
            <p className="text-[11px] text-slate-500">PEN · America/Lima</p>
          </div>
        </div>
        {navContent}
        {installBanner}
        <div className="shrink-0 border-t border-slate-200/80 p-3 text-xs text-slate-500">
          <p className="truncate font-medium text-slate-800">{profile?.display_name || 'Usuario'}</p>
          <p className="mt-0.5 truncate">
            DNI: {profile?.dni ?? '—'} · {activeBusiness?.role_name ?? 'Sin rol'}
          </p>
        </div>
      </aside>

      {/* Drawer móvil */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true">
          <div
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="safe-pb relative z-10 flex w-[82vw] max-w-xs flex-col bg-white shadow-2xl">
            <div className="safe-pt flex h-16 shrink-0 items-center justify-between border-b border-slate-200 px-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-xs font-bold text-white">
                  N
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900">
                    {activeBusiness?.business_name ?? 'Noma'}
                  </p>
                  <p className="truncate text-[11px] text-slate-500">
                    {profile?.display_name || 'Usuario'} · {activeBusiness?.role_name ?? 'Sin rol'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Cerrar menú"
                onClick={() => setMobileOpen(false)}
                className="rounded-xl p-2 text-slate-600 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {navContent}
            {installBanner}
            <div className="shrink-0 border-t border-slate-200 p-3">
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-center"
                onClick={() => {
                  setMobileOpen(false);
                  void signOut();
                }}
              >
                <LogOut className="h-4 w-4" />
                Cerrar sesión
              </Button>
            </div>
          </aside>
        </div>
      ) : null}

      {/* Contenido principal */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="safe-pt sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-slate-200/80 bg-white/95 px-3 backdrop-blur-md lg:h-16 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              aria-label="Abrir menú"
              onClick={() => setMobileOpen(true)}
              className="rounded-xl p-2 text-slate-700 hover:bg-slate-100 active:scale-95 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>

            <div className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-semibold text-slate-900 lg:text-base">
                {currentItem?.label ?? activeBusiness?.business_name ?? 'Noma'}
              </span>
              {businesses.length === 1 ? (
                <span className="truncate text-[11px] text-slate-500 lg:hidden">
                  {activeBusiness?.business_name ?? 'Sin empresa'}
                </span>
              ) : null}
            </div>

            {businesses.length > 1 ? (
              <div className="ml-1 flex items-center gap-1.5">
                <Building2 className="hidden h-4 w-4 text-slate-400 sm:block" />
                <label htmlFor="business-switcher" className="sr-only">
                  Empresa activa
                </label>
                <select
                  id="business-switcher"
                  value={activeBusiness?.business_id ?? ''}
                  onChange={(e) => setActiveBusinessId(e.target.value)}
                  className="max-w-[140px] truncate rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-800 sm:max-w-none sm:text-sm"
                >
                  {businesses.map((b) => (
                    <option key={b.business_id} value={b.business_id}>
                      {b.business_name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {!isInstalled ? (
              <button
                type="button"
                onClick={() => void handleInstallClick()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white shadow-sm transition-transform hover:bg-slate-800 active:scale-95 lg:hidden"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Instalar</span>
              </button>
            ) : null}

            {activeBusiness?.role_name ? (
              <Badge variant="info" className="hidden sm:inline-flex">
                {activeBusiness.role_name}
              </Badge>
            ) : null}

            <Link
              to="/notificaciones"
              aria-label="Notificaciones"
              className="rounded-xl p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900 active:scale-95"
            >
              <Bell className="h-4 w-4" />
            </Link>

            <Button variant="outline" size="sm" onClick={() => void signOut()} className="hidden lg:inline-flex">
              <LogOut className="h-4 w-4" />
              <span>Salir</span>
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

        <main id="main-content" className="flex-1 p-3.5 pb-24 lg:p-6 lg:pb-6">
          <Outlet />
        </main>

        {/* Barra inferior fija tipo app móvil */}
        <nav
          aria-label="Accesos rápidos móviles"
          className="safe-pb fixed inset-x-0 bottom-0 z-30 border-t border-slate-200/90 bg-white/95 shadow-[0_-4px_16px_rgba(15,23,42,0.06)] backdrop-blur-md lg:hidden"
        >
          <div className="grid grid-cols-5 px-1 py-1.5">
            {mobileQuickItems.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/'}
                  className={({ isActive }) =>
                    cn(
                      'flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium transition-all active:scale-95',
                      isActive ? 'text-slate-950' : 'text-slate-500'
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <span
                        className={cn(
                          'flex h-7 w-11 items-center justify-center rounded-full transition-colors',
                          isActive ? 'bg-slate-900 text-white' : 'text-slate-600'
                        )}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <span className={cn('truncate max-w-full px-1', isActive && 'font-semibold')}>
                        {item.shortLabel ?? item.label}
                      </span>
                    </>
                  )}
                </NavLink>
              );
            })}

            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium text-slate-500 transition-all active:scale-95"
            >
              <span className="flex h-7 w-11 items-center justify-center rounded-full text-slate-600">
                <Menu className="h-4 w-4" />
              </span>
              <span>Más</span>
            </button>
          </div>
        </nav>
      </div>

      {/* Modal guía de instalación manual (cuando Chrome aún no disparó prompt o en iOS) */}
      {installModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-3 sm:items-center" role="dialog" aria-modal="true">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white">
                  <Smartphone className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Instalar Noma en tu celular</h2>
                  <p className="text-xs text-slate-500">Se abrirá en pantalla completa como una app</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Cerrar"
                onClick={() => setInstallModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isIos ? (
              <ol className="mt-4 space-y-2.5 text-sm text-slate-700">
                <li className="flex gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">
                    1
                  </span>
                  <span>
                    En <strong>Safari</strong>, toca el botón <strong>Compartir</strong> (cuadrado con flecha hacia arriba).
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">
                    2
                  </span>
                  <span>
                    Baja y elige <strong>Agregar a pantalla de inicio</strong> → <strong>Agregar</strong>.
                  </span>
                </li>
              </ol>
            ) : (
              <ol className="mt-4 space-y-2.5 text-sm text-slate-700">
                <li className="flex gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">
                    1
                  </span>
                  <span>
                    En <strong>Google Chrome</strong>, toca el menú <strong>⋮</strong> (arriba a la derecha).
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">
                    2
                  </span>
                  <span>
                    Selecciona <strong>Instalar aplicación</strong> (o <em>Agregar a pantalla principal</em>) y confirma.
                  </span>
                </li>
              </ol>
            )}

            <div className="mt-5 flex justify-end">
              <Button size="sm" onClick={() => setInstallModalOpen(false)}>
                Entendido
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
