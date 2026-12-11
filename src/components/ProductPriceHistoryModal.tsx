import { useEffect, useState } from 'react';
import { TrendingUp, X } from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { supabase } from '@/lib/supabase';
import { formatLimaDateTime, formatPEN } from '@/lib/format';
import { useAuth } from '@/contexts/AuthContext';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateView';

export interface PriceHistoryTarget {
  id: string;
  sku: string;
  name: string;
  sale_price: number;
  reference_cost: number;
}

interface PriceHistoryRow {
  id: string;
  source: 'catalog_create' | 'catalog_update' | 'purchase_receipt';
  sale_price: number;
  cost_value: number;
  previous_sale_price: number | null;
  previous_cost_value: number | null;
  margin_amount: number;
  margin_pct: number;
  notes: string | null;
  recorded_at: string;
}

const SOURCE_LABELS: Record<PriceHistoryRow['source'], { label: string; variant: 'default' | 'info' | 'success' }> = {
  catalog_create: { label: 'Registro inicial', variant: 'default' },
  catalog_update: { label: 'Edición catálogo', variant: 'info' },
  purchase_receipt: { label: 'Recepción compra', variant: 'success' },
};

function formatShortLimaDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('es-PE', {
      timeZone: 'America/Lima',
      day: '2-digit',
      month: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export default function ProductPriceHistoryModal({
  product,
  onClose,
}: {
  product: PriceHistoryTarget | null;
  onClose: () => void;
}) {
  const { activeBusiness } = useAuth();
  const [rows, setRows] = useState<PriceHistoryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!product || !activeBusiness) return;
    let cancelled = false;
    const loadHistory = async () => {
      setLoading(true);
      setError(null);
      try {
        const { data, error: rpcErr } = await supabase.rpc('get_product_price_history', {
          p_business_id: activeBusiness.business_id,
          p_product_id: product.id,
          p_limit: 80,
        });
        if (cancelled) return;
        if (rpcErr) {
          setError(rpcErr.message);
          setRows([]);
        } else {
          const mapped = ((data ?? []) as PriceHistoryRow[]).map((r) => ({
            ...r,
            sale_price: Number(r.sale_price),
            cost_value: Number(r.cost_value),
            previous_sale_price: r.previous_sale_price !== null ? Number(r.previous_sale_price) : null,
            previous_cost_value: r.previous_cost_value !== null ? Number(r.previous_cost_value) : null,
            margin_amount: Number(r.margin_amount),
            margin_pct: Number(r.margin_pct),
          }));
          setRows(mapped);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void loadHistory();

    return () => {
      cancelled = true;
    };
  }, [activeBusiness, product]);

  if (!product) return null;

  const latest = rows[rows.length - 1];
  const currentSale = latest ? latest.sale_price : Number(product.sale_price);
  const currentCost = latest ? latest.cost_value : Number(product.reference_cost);
  const currentMargin = currentSale - currentCost;
  const currentMarginPct = currentSale > 0 ? (currentMargin / currentSale) * 100 : 0;

  const chartData = rows.map((r, idx) => ({
    idx: idx + 1,
    dateLabel: formatShortLimaDate(r.recorded_at),
    fullDate: formatLimaDateTime(r.recorded_at),
    venta: r.sale_price,
    costo: r.cost_value,
    origen: SOURCE_LABELS[r.source]?.label ?? r.source,
  }));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white">
              <TrendingUp className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Historial de costo y venta · {product.name}
              </h2>
              <p className="font-mono text-xs text-slate-500">{product.sku}</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Cerrar"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Resumen actual */}
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Precio de venta actual</p>
            <p className="mt-0.5 text-lg font-semibold text-slate-900">{formatPEN(currentSale)}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Último costo registrado</p>
            <p className="mt-0.5 text-lg font-semibold text-slate-900">{formatPEN(currentCost)}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Margen bruto actual</p>
            <p
              className={`mt-0.5 text-lg font-semibold ${
                currentMargin < 0 ? 'text-rose-600' : 'text-emerald-700'
              }`}
            >
              {formatPEN(currentMargin)} ({currentMarginPct.toFixed(1)}%)
            </p>
          </div>
        </div>

        <div className="mt-5">
          {loading ? (
            <LoadingState message="Cargando historial de precios y costos..." />
          ) : error ? (
            <ErrorState message={error} />
          ) : rows.length === 0 ? (
            <EmptyState
              title="Sin movimientos registrados"
              description="Cuando edites el precio de venta o cierres una recepción de compra, aparecerán aquí."
            />
          ) : (
            <div className="space-y-5">
              {/* Gráfico evolutivo */}
              <div className="rounded-xl border border-slate-200 p-4">
                <p className="mb-3 text-xs font-semibold text-slate-700">
                  Evolución en el tiempo (PEN)
                </p>
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData} margin={{ top: 5, right: 16, left: 0, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="dateLabel" tick={{ fontSize: 11, fill: '#64748b' }} />
                      <YAxis
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        tickFormatter={(v) => `S/ ${v}`}
                        width={62}
                      />
                      <Tooltip
                        formatter={(value: number, name: string) => [
                          formatPEN(value),
                          name === 'venta' ? 'Precio de venta' : 'Costo',
                        ]}
                        labelFormatter={(_, payload) => {
                          const p = payload?.[0]?.payload as { fullDate?: string; origen?: string } | undefined;
                          return p ? `${p.fullDate} · ${p.origen}` : '';
                        }}
                      />
                      <Legend
                        formatter={(value) => (value === 'venta' ? 'Precio de venta' : 'Costo')}
                      />
                      <Line
                        type="monotone"
                        dataKey="venta"
                        stroke="#0f172a"
                        strokeWidth={2.5}
                        dot={{ r: 4 }}
                        activeDot={{ r: 6 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="costo"
                        stroke="#0ea5e9"
                        strokeWidth={2.5}
                        dot={{ r: 4 }}
                        activeDot={{ r: 6 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Tabla de cambios */}
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <tr>
                      <th className="p-2.5">Fecha</th>
                      <th className="p-2.5">Origen</th>
                      <th className="p-2.5 text-right">Costo</th>
                      <th className="p-2.5 text-right">Precio venta</th>
                      <th className="p-2.5 text-right">Margen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...rows].reverse().map((r) => {
                      const src = SOURCE_LABELS[r.source] ?? { label: r.source, variant: 'default' as const };
                      return (
                        <tr key={r.id}>
                          <td className="p-2.5 whitespace-nowrap text-slate-600">
                            {formatLimaDateTime(r.recorded_at)}
                          </td>
                          <td className="p-2.5">
                            <Badge variant={src.variant}>{src.label}</Badge>
                            {r.notes ? (
                              <p className="mt-0.5 text-[11px] text-slate-500">{r.notes}</p>
                            ) : null}
                          </td>
                          <td className="p-2.5 text-right font-medium text-slate-800">
                            {formatPEN(r.cost_value)}
                          </td>
                          <td className="p-2.5 text-right font-medium text-slate-900">
                            {formatPEN(r.sale_price)}
                          </td>
                          <td className="p-2.5 text-right">
                            <span className={r.margin_amount < 0 ? 'font-medium text-rose-600' : 'font-medium text-emerald-700'}>
                              {formatPEN(r.margin_amount)} ({r.margin_pct}%)
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cerrar
          </Button>
        </div>
      </div>
    </div>
  );
}
