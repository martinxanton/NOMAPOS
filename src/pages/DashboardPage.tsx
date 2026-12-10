import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, ClipboardList, Layers, Package, Shield, ShoppingBag, Truck } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { Badge } from '@/components/ui/Badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface DashboardSummary {
  activeOrdersCount: number;
  readyOrdersCount: number;
  productsCount: number;
  unreadNotificationsCount: number;
}

export function DashboardPage() {
  const { activeBusiness, hasPermission } = useAuth();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const canView = hasPermission('dashboard.view');

  useEffect(() => {
    if (!activeBusiness || !canView) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const bizId = activeBusiness!.business_id;
        const [ordActRes, ordReadyRes, prodRes, notifRes] = await Promise.all([
          hasPermission('orders.read')
            ? supabase
                .from('orders')
                .select('id', { count: 'exact', head: true })
                .eq('business_id', bizId)
                .in('status', ['pending_deposit', 'reserved', 'preparing', 'ready'])
            : Promise.resolve({ count: 0, error: null }),
          hasPermission('orders.read')
            ? supabase
                .from('orders')
                .select('id', { count: 'exact', head: true })
                .eq('business_id', bizId)
                .eq('status', 'ready')
            : Promise.resolve({ count: 0, error: null }),
          hasPermission('products.read')
            ? supabase
                .from('products')
                .select('id', { count: 'exact', head: true })
                .eq('business_id', bizId)
                .eq('is_active', true)
            : Promise.resolve({ count: 0, error: null }),
          hasPermission('notifications.read')
            ? supabase
                .from('notifications')
                .select('id', { count: 'exact', head: true })
                .eq('business_id', bizId)
                .is('read_at', null)
                .is('dismissed_at', null)
            : Promise.resolve({ count: 0, error: null }),
        ]);

        if (ordActRes.error) throw ordActRes.error;
        if (ordReadyRes.error) throw ordReadyRes.error;
        if (prodRes.error) throw prodRes.error;
        if (notifRes.error) throw notifRes.error;

        if (!cancelled) {
          setSummary({
            activeOrdersCount: ordActRes.count ?? 0,
            readyOrdersCount: ordReadyRes.count ?? 0,
            productsCount: prodRes.count ?? 0,
            unreadNotificationsCount: notifRes.count ?? 0,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'No se pudo cargar el panel.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [activeBusiness, canView, hasPermission]);

  if (!canView) {
    return <ForbiddenState description="No cuentas con permiso para ver el dashboard operativo." />;
  }

  if (loading) return <LoadingState message="Cargando resumen operativo..." />;
  if (error) return <ErrorState message={error} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Panel Operativo · {activeBusiness?.business_name}</h1>
          <p className="text-sm text-slate-500">
            Moneda PEN · Zona horaria America/Lima · Anticipo S/ 5.00 · Reserva 48h desde stock físico.
          </p>
        </div>
        <Badge variant="success">V1 Operativa</Badge>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="flex items-center justify-between pt-5">
            <div>
              <p className="text-xs font-medium text-slate-500">Pedidos activos</p>
              <p className="mt-1 text-2xl font-bold text-slate-900">{summary?.activeOrdersCount ?? 0}</p>
            </div>
            <ClipboardList className="h-8 w-8 text-slate-400" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center justify-between pt-5">
            <div>
              <p className="text-xs font-medium text-slate-500">Listos para entregar</p>
              <p className="mt-1 text-2xl font-bold text-emerald-700">{summary?.readyOrdersCount ?? 0}</p>
            </div>
            <Truck className="h-8 w-8 text-emerald-500" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center justify-between pt-5">
            <div>
              <p className="text-xs font-medium text-slate-500">Productos activos</p>
              <p className="mt-1 text-2xl font-bold text-slate-900">{summary?.productsCount ?? 0}</p>
            </div>
            <Package className="h-8 w-8 text-slate-400" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center justify-between pt-5">
            <div>
              <p className="text-xs font-medium text-slate-500">Alertas sin leer</p>
              <p className="mt-1 text-2xl font-bold text-amber-700">{summary?.unreadNotificationsCount ?? 0}</p>
            </div>
            <Bell className="h-8 w-8 text-amber-500" />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Accesos rápidos</CardTitle>
            <CardDescription>Flujos operativos principales de V1</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2.5 sm:grid-cols-2 text-sm">
            <Link to="/pedidos" className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 hover:bg-slate-50">
              <ClipboardList className="h-4 w-4 text-slate-600" />
              <span>Pedidos y pagos</span>
            </Link>
            <Link to="/catalogo" className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 hover:bg-slate-50">
              <Package className="h-4 w-4 text-slate-600" />
              <span>Catálogo y escáner</span>
            </Link>
            <Link to="/compras" className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 hover:bg-slate-50">
              <ShoppingBag className="h-4 w-4 text-slate-600" />
              <span>Compras y envíos</span>
            </Link>
            <Link to="/preventas" className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 hover:bg-slate-50">
              <Layers className="h-4 w-4 text-slate-600" />
              <span>Cola Preventas FIFO</span>
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-slate-700" />
              Rol activo: {activeBusiness?.role_name}
            </CardTitle>
            <CardDescription>
              {(activeBusiness?.permission_codes ?? []).length} permisos verificados en PostgreSQL RLS/RPC
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
              {(activeBusiness?.permission_codes ?? []).map((code) => (
                <Badge key={code} variant="default">
                  {code}
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
