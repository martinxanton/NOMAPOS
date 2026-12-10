import { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { formatPEN } from '@/lib/format';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface OverviewNumbers {
  sales_gross: number;
  sales_refunds: number;
  sales_net: number;
  cogs: number;
  gross_profit: number;
  operating_expenses: number;
  operating_result: number;
  capital_contributed: number;
  capital_returned: number;
  capital_pending: number;
  cash_total: number;
  inventory_value: number;
}

interface ReportData {
  daily_sales: { day: string; sales_total: number; cogs_total: number; gross_margin: number; orders_count: number }[];
  top_products: { product_id: string; sku: string; name: string; units_sold: number; revenue: number; cogs: number; gross_profit: number }[];
  payment_methods: { method: string; total: number }[];
  slow_moving_products: { product_id: string; sku: string; name: string; physical_qty: number }[];
}

export function ReportsPage() {
  const { activeBusiness, hasPermission } = useAuth();
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [overview, setOverview] = useState<OverviewNumbers | null>(null);
  const [report, setReport] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const canView = hasPermission('reports.sensitive.view');

  const loadReports = useCallback(async () => {
    if (!activeBusiness || !canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const pFrom = fromDate ? new Date(`${fromDate}T00:00:00-05:00`).toISOString() : null;
    const pTo = toDate ? new Date(`${toDate}T23:59:59-05:00`).toISOString() : null;
    try {
      const [ovRes, repRes] = await Promise.all([
        supabase.rpc('get_financial_overview', {
          p_business_id: activeBusiness.business_id,
          p_from: pFrom,
          p_to: pTo,
        }),
        supabase.rpc('get_sales_and_products_report', {
          p_business_id: activeBusiness.business_id,
          p_from: pFrom,
          p_to: pTo,
        }),
      ]);
      if (ovRes.error) throw ovRes.error;
      if (repRes.error) throw repRes.error;
      setOverview(ovRes.data as OverviewNumbers);
      setReport(repRes.data as ReportData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando reportes.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, canView, fromDate, toDate]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  if (!canView) {
    return (
      <ForbiddenState
        title="Reportes financieros restringidos"
        description="Solo el Propietario o un Administrador con permiso explícito 'reports.sensitive.view' puede ver reportes de margen, ganancia y capital."
      />
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900">
            <BarChart3 className="h-5 w-5" />
            Reportes Gerenciales y Rentabilidad
          </h1>
          <p className="text-sm text-slate-500">
            Consultas agregadas en PostgreSQL · Zona horaria America/Lima · Moneda PEN.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="mb-1 block text-xs text-slate-600">Desde</label>
            <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="h-9" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-600">Hasta</label>
            <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="h-9" />
          </div>
          <Button size="sm" variant="outline" onClick={() => { setFromDate(''); setToDate(''); }}>
            Todo el periodo
          </Button>
        </div>
      </div>

      {error ? <ErrorState message={error} onRetry={() => void loadReports()} /> : null}
      {loading ? (
        <LoadingState message="Calculando reportes financieros..." />
      ) : overview && report ? (
        <>
          {/* Tarjetas con fórmulas visibles */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-slate-500">Ventas netas reconocidas</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">{formatPEN(overview.sales_net)}</p>
                <p className="mt-1 text-[11px] text-slate-400">
                  Entregadas ({formatPEN(overview.sales_gross)}) − Reembolsos ({formatPEN(overview.sales_refunds)})
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-slate-500">Ganancia bruta</p>
                <p className="mt-1 text-2xl font-bold text-emerald-700">{formatPEN(overview.gross_profit)}</p>
                <p className="mt-1 text-[11px] text-slate-400">
                  Ventas netas − COGS ({formatPEN(overview.cogs)})
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-slate-500">Resultado operativo</p>
                <p className={`mt-1 text-2xl font-bold ${Number(overview.operating_result) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {formatPEN(overview.operating_result)}
                </p>
                <p className="mt-1 text-[11px] text-slate-400">
                  Ganancia bruta − Gastos ({formatPEN(overview.operating_expenses)})
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-slate-500">Capital pendiente</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">{formatPEN(overview.capital_pending)}</p>
                <p className="mt-1 text-[11px] text-slate-400">
                  Aportes ({formatPEN(overview.capital_contributed)}) − Dev. ({formatPEN(overview.capital_returned)})
                </p>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Evolución de ventas y margen bruto</CardTitle>
                <CardDescription>Solo ventas entregadas (sin anticipos pendientes ni capital)</CardDescription>
              </CardHeader>
              <CardContent className="h-72">
                {report.daily_sales.length === 0 ? (
                  <EmptyState title="Sin ventas en el periodo" description="Aún no hay entregas confirmadas en el rango seleccionado." />
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={report.daily_sales}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(val) => formatPEN(Number(val))} />
                      <Bar dataKey="sales_total" name="Ventas" fill="#0f172a" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="gross_margin" name="Margen bruto" fill="#10b981" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Cobros por método de pago</CardTitle>
                <CardDescription>Distribución de pagos recibidos de clientes</CardDescription>
              </CardHeader>
              <CardContent className="h-72">
                {report.payment_methods.length === 0 ? (
                  <EmptyState title="Sin cobros en el periodo" description="Registra pagos en pedidos para visualizar la distribución." />
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={report.payment_methods} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis type="number" tick={{ fontSize: 11 }} />
                      <YAxis dataKey="method" type="category" width={90} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(val) => formatPEN(Number(val))} />
                      <Bar dataKey="total" name="Cobrado" fill="#334155" radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Productos más vendidos y rentabilidad</CardTitle>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                {report.top_products.length === 0 ? (
                  <EmptyState title="Sin ventas registradas" description="Confirma entregas para medir rentabilidad por producto." />
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 text-slate-500">
                      <tr>
                        <th className="py-2 pr-3">Producto</th>
                        <th className="py-2 pr-3 text-right">Unid.</th>
                        <th className="py-2 pr-3 text-right">Ventas</th>
                        <th className="py-2 pr-3 text-right">COGS</th>
                        <th className="py-2 text-right">Margen</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {report.top_products.map((tp) => (
                        <tr key={tp.product_id}>
                          <td className="py-2 pr-3 font-medium">{tp.name} <span className="font-mono text-slate-400">{tp.sku}</span></td>
                          <td className="py-2 pr-3 text-right">{Number(tp.units_sold)}</td>
                          <td className="py-2 pr-3 text-right">{formatPEN(tp.revenue)}</td>
                          <td className="py-2 pr-3 text-right text-slate-500">{formatPEN(tp.cogs)}</td>
                          <td className="py-2 text-right font-semibold text-emerald-700">{formatPEN(tp.gross_profit)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Productos sin movimiento en el periodo</CardTitle>
              </CardHeader>
              <CardContent>
                {report.slow_moving_products.length === 0 ? (
                  <EmptyState title="Todos con movimiento" description="Todos los productos activos tuvieron ventas en el periodo." />
                ) : (
                  <ul className="space-y-1.5 text-xs">
                    {report.slow_moving_products.map((sp) => (
                      <li key={sp.product_id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
                        <span>{sp.name} <span className="font-mono text-slate-400">{sp.sku}</span></span>
                        <span className="font-medium text-slate-600">Stock físico: {Number(sp.physical_qty)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>

          <p className="text-xs text-slate-400">
            Nota: Estos indicadores son reportes gerenciales operativos y no sustituyen estados financieros certificados ni obligaciones tributarias formales.
          </p>
        </>
      ) : null}
    </div>
  );
}
