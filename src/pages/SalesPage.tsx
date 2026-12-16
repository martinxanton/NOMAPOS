import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Banknote, Plus, RotateCcw, Search, ShoppingCart, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { createIdempotencyKey, formatLimaDateTime, formatPEN } from '@/lib/format';
import { useAuth } from '@/contexts/AuthContext';
import { QuickSaleModal } from '@/components/QuickSaleModal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface SaleListRow {
  id: string;
  sale_number: string;
  order_id: string;
  order_number: string;
  customer_name: string;
  fulfillment_type: string;
  subtotal: number;
  delivery_fee: number;
  total: number;
  paid_gross: number;
  refunded_total: number;
  returns_count: number;
  sold_at: string;
  total_count: number;
}

interface PendingRefundOrderRow {
  order_id: string;
  order_number: string;
  customer_name: string;
  status: string;
  paid_gross: number;
  refunded_total: number;
  net_paid_to_resolve: number;
  cancelled_at: string | null;
}

interface SaleDetailPayload {
  sale: {
    id: string;
    sale_number: string;
    order_id: string;
    subtotal: number;
    delivery_fee: number;
    total: number;
    sold_at: string;
  };
  order: {
    id: string;
    order_number: string;
    customer_name_snapshot: string;
    customer_phone_snapshot: string;
    payment_status: string;
    deposit_required: number;
  };
  paid_gross: number;
  refunded_total: number;
  items: {
    id: string;
    sku_snapshot: string;
    product_name_snapshot: string;
    quantity: number;
    returned_qty: number;
    unit_price: number;
    unit_cost: number;
    line_total: number;
  }[];
  returns: {
    id: string;
    return_number: string;
    product_name: string;
    sku: string;
    quantity: number;
    inventory_disposition: string;
    reason: string;
    returned_at: string;
  }[];
  refunds: {
    id: string;
    amount: number;
    payment_method: string | null;
    reference_code: string | null;
    reason: string;
    sales_return_id: string | null;
    refunded_at: string;
    cash_account_name: string | null;
  }[];
}

interface CashAccountOption {
  id: string;
  name: string;
  account_type: string;
}

const PAGE_SIZE = 15;

export function SalesPage() {
  const { activeBusiness, hasAnyPermission, hasPermission, isOnline } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<'sales' | 'cancellations'>(() =>
    searchParams.get('tab') === 'cancellations' ? 'cancellations' : 'sales'
  );
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(0);

  const [sales, setSales] = useState<SaleListRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [pendingOrders, setPendingOrders] = useState<PendingRefundOrderRow[]>([]);
  const [cashAccounts, setCashAccounts] = useState<CashAccountOption[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Detalle de venta + devolución + reembolso
  const [detail, setDetail] = useState<SaleDetailPayload | null>(null);
  const [retItemId, setRetItemId] = useState('');
  const [retQty, setRetQty] = useState('1');
  const [retDisp, setRetDisp] = useState<'sellable' | 'unsellable' | 'no_restock'>('sellable');
  const [retReason, setRetReason] = useState('');

  const [refAccountId, setRefAccountId] = useState('');
  const [refAmount, setRefAmount] = useState('');
  const [refReturnId, setRefReturnId] = useState('');
  const [refCode, setRefCode] = useState('');
  const [refReason, setRefReason] = useState('');

  // Reembolso de cancelación y Venta rápida
  const [cancelTarget, setCancelTarget] = useState<PendingRefundOrderRow | null>(null);
  const [quickSaleOpen, setQuickSaleOpen] = useState(false);

  const canRead = hasAnyPermission(['sales.read', 'orders.read', 'reports.sensitive.view']);
  const canReturn = hasPermission('returns.create');
  const canRefund = hasPermission('refunds.authorize');
  const canQuickSale =
    hasPermission('orders.create') &&
    hasPermission('orders.payment.record') &&
    hasPermission('orders.prepare') &&
    hasPermission('orders.deliver');

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(searchInput);
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    if (!activeBusiness || !canRefund) return;
    supabase
      .from('cash_accounts')
      .select('id, name, account_type')
      .eq('business_id', activeBusiness.business_id)
      .eq('is_active', true)
      .order('name')
      .then(({ data }) => {
        const list = (data ?? []) as CashAccountOption[];
        setCashAccounts(list);
        if (list[0]) setRefAccountId(list[0].id);
      });
  }, [activeBusiness, canRefund]);

  const loadData = useCallback(async () => {
    if (!activeBusiness || !canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [sRes, pRes] = await Promise.all([
        supabase.rpc('list_sales_paginated', {
          p_business_id: activeBusiness.business_id,
          p_query: debouncedQuery,
          p_limit: PAGE_SIZE,
          p_offset: page * PAGE_SIZE,
        }),
        supabase.rpc('list_orders_pending_refund_resolution', {
          p_business_id: activeBusiness.business_id,
        }),
      ]);
      if (sRes.error) throw sRes.error;
      if (pRes.error) throw pRes.error;
      const list = (sRes.data ?? []) as SaleListRow[];
      setSales(list);
      setTotalCount(list[0]?.total_count ? Number(list[0].total_count) : 0);
      setPendingOrders((pRes.data ?? []) as PendingRefundOrderRow[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando ventas.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, canRead, debouncedQuery, page]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const t = searchParams.get('tab');
    if (t === 'cancellations') {
      setTab('cancellations');
    }
    const targetSaleId = searchParams.get('saleId');
    if (targetSaleId && activeBusiness && canRead && !detail) {
      setSearchParams({}, { replace: true });
      void openSaleDetail(targetSaleId);
    }
  }, [activeBusiness, canRead, detail, searchParams, setSearchParams]);

  if (!canRead) return <ForbiddenState />;

  const openSaleDetail = async (saleId: string) => {
    if (!activeBusiness) return;
    const { data, error: dErr } = await supabase.rpc('get_sale_detail', {
      p_business_id: activeBusiness.business_id,
      p_sale_id: saleId,
    });
    if (dErr) {
      setError(dErr.message);
      return;
    }
    const payload = data as SaleDetailPayload;
    setDetail(payload);
    const firstReturnable = payload.items.find((i) => Number(i.quantity) > Number(i.returned_qty));
    setRetItemId(firstReturnable?.id ?? '');
    setRetQty('1');
    setRetDisp('sellable');
    setRetReason('');
    setRefReturnId(payload.returns[0]?.id ?? '');
    setRefAmount('');
    setRefCode('');
    setRefReason('');
  };

  const handleCreateReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !detail || !retItemId || !isOnline || !canReturn) return;
    if (!window.confirm('¿Registrar devolución e inspección? Solo la disposición "vendible" reingresará stock físico.')) {
      return;
    }
    setError(null);
    const { error: rErr } = await supabase.rpc('create_sales_return', {
      p_business_id: activeBusiness.business_id,
      p_sale_id: detail.sale.id,
      p_sale_item_id: retItemId,
      p_quantity: Number(retQty),
      p_inventory_disposition: retDisp,
      p_reason: retReason.trim(),
      p_idempotency_key: createIdempotencyKey('ret'),
    });
    if (rErr) {
      setError(rErr.message);
      return;
    }
    setFeedback('Devolución registrada (la venta original permanece intacta).');
    await openSaleDetail(detail.sale.id);
    void loadData();
  };

  const handleRecordRefund = async (e: React.FormEvent, targetOrderId: string, targetSaleId: string | null) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canRefund || !refAccountId) return;
    if (!window.confirm(`¿Autorizar salida de caja por reembolso de ${formatPEN(refAmount)}?`)) return;
    setError(null);
    const acc = cashAccounts.find((c) => c.id === refAccountId);
    const { error: rErr } = await supabase.rpc('record_customer_refund', {
      p_business_id: activeBusiness.business_id,
      p_order_id: targetOrderId,
      p_cash_account_id: refAccountId,
      p_amount: Number(refAmount),
      p_payment_method: acc?.account_type ?? 'cash',
      p_reason: refReason.trim(),
      p_idempotency_key: createIdempotencyKey('ref'),
      p_sale_id: targetSaleId,
      p_sales_return_id: targetSaleId ? (refReturnId || null) : null,
      p_reference_code: refCode.trim() || null,
    });
    if (rErr) {
      setError(rErr.message);
      return;
    }
    setFeedback('Reembolso financiero registrado en caja.');
    setCancelTarget(null);
    if (detail && targetSaleId) await openSaleDetail(detail.sale.id);
    void loadData();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Ventas, Devoluciones y Reembolsos</h1>
          <p className="text-sm text-slate-500">
            Ventas inmutables reconocidas al entregar · Inspección de inventario separada del reembolso financiero.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canQuickSale ? (
            <Button size="sm" disabled={!isOnline} onClick={() => setQuickSaleOpen(true)}>
              <ShoppingCart className="h-4 w-4" />
              Nueva venta
            </Button>
          ) : null}
          <Button size="sm" variant={tab === 'sales' ? 'primary' : 'outline'} onClick={() => setTab('sales')}>
            Ventas ({totalCount})
          </Button>
          <Button size="sm" variant={tab === 'cancellations' ? 'primary' : 'outline'} onClick={() => setTab('cancellations')}>
            Cancelados por resolver ({pendingOrders.length})
          </Button>
        </div>
      </div>

      {feedback ? (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {feedback}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void loadData()} /> : null}

      {tab === 'sales' ? (
        <>
          <Card>
            <CardContent className="pt-4">
              <div className="relative">
                <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
                <Input
                  className="pl-9"
                  placeholder="Buscar por número de venta, pedido o cliente..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
              </div>
            </CardContent>
          </Card>

          {loading ? (
            <LoadingState message="Cargando ventas..." />
          ) : sales.length === 0 ? (
            <EmptyState
              title="Sin ventas confirmadas aún"
              description="Registra una venta rápida directamente aquí o entrega un pedido programado."
              action={
                canQuickSale ? (
                  <Button size="sm" disabled={!isOnline} onClick={() => setQuickSaleOpen(true)}>
                    <Plus className="h-4 w-4" />
                    Nueva venta
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Ventas reconocidas ({totalCount})</CardTitle>
                  <CardDescription>Snapshot inmutable al momento de entregar</CardDescription>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                    Anterior
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={(page + 1) * PAGE_SIZE >= totalCount}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Siguiente
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="border-b border-slate-200 text-xs text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Venta / Pedido</th>
                      <th className="py-2 pr-3">Cliente</th>
                      <th className="py-2 pr-3">Fecha entrega</th>
                      <th className="py-2 pr-3 text-right">Total (Deliv.)</th>
                      <th className="py-2 pr-3 text-right">Reembolsado</th>
                      <th className="py-2 pr-3 text-center">Devoluciones</th>
                      <th className="py-2 text-right">Detalle</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sales.map((s) => (
                      <tr key={s.id}>
                        <td className="py-2.5 pr-3 font-mono text-xs">
                          <p className="font-semibold text-slate-900">{s.sale_number}</p>
                          <p className="text-slate-400">{s.order_number}</p>
                        </td>
                        <td className="py-2.5 pr-3">{s.customer_name}</td>
                        <td className="py-2.5 pr-3 text-xs text-slate-500">{formatLimaDateTime(s.sold_at)}</td>
                        <td className="py-2.5 pr-3 text-right">
                          <span className="font-semibold text-slate-900">{formatPEN(s.total)}</span>
                          {Number(s.delivery_fee) > 0 ? (
                            <span className="block text-[11px] text-slate-500">Deliv: {formatPEN(s.delivery_fee)}</span>
                          ) : null}
                        </td>
                        <td className="py-2.5 pr-3 text-right text-rose-700">{formatPEN(s.refunded_total)}</td>
                        <td className="py-2.5 pr-3 text-center">
                          <Badge variant={Number(s.returns_count) > 0 ? 'warning' : 'default'}>
                            {Number(s.returns_count)}
                          </Badge>
                        </td>
                        <td className="py-2.5 text-right">
                          <Button size="sm" variant="outline" onClick={() => void openSaleDetail(s.id)}>
                            Ver / Devolver
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Pedidos cancelados / vencidos con saldo pagado por resolver</CardTitle>
            <CardDescription>Sin retención automática: el Propietario autoriza el reembolso correspondiente</CardDescription>
          </CardHeader>
          <CardContent>
            {pendingOrders.length === 0 ? (
              <EmptyState title="Sin saldos pendientes" description="No hay pedidos cancelados o vencidos con pagos sin resolver." />
            ) : (
              <div className="space-y-2.5">
                {pendingOrders.map((po) => (
                  <div key={po.order_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-sm">
                    <div>
                      <p className="font-semibold text-slate-900">
                        <span className="font-mono">{po.order_number}</span> · {po.customer_name}
                      </p>
                      <p className="text-xs text-slate-500">
                        Estado: {po.status} · Pagado: {formatPEN(po.paid_gross)} · Reembolsado: {formatPEN(po.refunded_total)}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <Badge variant="warning">Por resolver: {formatPEN(po.net_paid_to_resolve)}</Badge>
                      {canRefund ? (
                        <Button
                          size="sm"
                          onClick={() => {
                            setCancelTarget(po);
                            setRefAmount(String(po.net_paid_to_resolve));
                            setRefReason(`Reembolso por pedido ${po.status} ${po.order_number}`);
                            setRefCode('');
                          }}
                        >
                          <Banknote className="h-4 w-4" />
                          Reembolsar
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Modal Detalle de Venta */}
      {detail ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[92vh] w-full max-w-3xl space-y-5 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  {detail.sale.sale_number} · {detail.order.customer_name_snapshot}
                </h2>
                <p className="text-xs text-slate-500">
                  Pedido {detail.order.order_number} · Entregado: {formatLimaDateTime(detail.sale.sold_at)}
                </p>
              </div>
              <button type="button" onClick={() => setDetail(null)} className="rounded p-1 text-slate-500">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid gap-3 rounded-xl bg-slate-50 p-3 text-xs sm:grid-cols-4">
              <div>
                <p className="text-slate-500">Productos / Delivery</p>
                <p className="font-semibold">{formatPEN(detail.sale.subtotal)} / {formatPEN(detail.sale.delivery_fee)}</p>
              </div>
              <div>
                <p className="text-slate-500">Anticipo aplicado</p>
                <p className="font-semibold">{formatPEN(detail.order.deposit_required)}</p>
              </div>
              <div>
                <p className="text-slate-500">Pagado bruto</p>
                <p className="font-semibold text-emerald-700">{formatPEN(detail.paid_gross)}</p>
              </div>
              <div>
                <p className="text-slate-500">Reembolsado</p>
                <p className="font-semibold text-rose-700">{formatPEN(detail.refunded_total)}</p>
              </div>
            </div>

            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-1.5 pr-3">Producto</th>
                  <th className="py-1.5 pr-3 text-right">Vendida</th>
                  <th className="py-1.5 pr-3 text-right">Devuelta</th>
                  <th className="py-1.5 pr-3 text-right">Precio u.</th>
                  <th className="py-1.5 pr-3 text-right">Costo u.</th>
                  <th className="py-1.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {detail.items.map((it) => (
                  <tr key={it.id}>
                    <td className="py-2 pr-3 font-medium">
                      {it.product_name_snapshot} <span className="font-mono text-slate-400">{it.sku_snapshot}</span>
                    </td>
                    <td className="py-2 pr-3 text-right">{Number(it.quantity)}</td>
                    <td className="py-2 pr-3 text-right text-amber-700">{Number(it.returned_qty)}</td>
                    <td className="py-2 pr-3 text-right">{formatPEN(it.unit_price)}</td>
                    <td className="py-2 pr-3 text-right text-slate-500">{formatPEN(it.unit_cost)}</td>
                    <td className="py-2 text-right font-semibold">{formatPEN(it.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Formulario 1: Devolución e Inspección de Inventario */}
            {canReturn ? (
              <form onSubmit={handleCreateReturn} className="space-y-3 rounded-xl border border-slate-200 p-4">
                <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <RotateCcw className="h-4 w-4" />
                  1. Registrar devolución e inspección física
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <select
                    value={retItemId}
                    onChange={(e) => setRetItemId(e.target.value)}
                    className="h-9 rounded border border-slate-300 bg-white px-2 text-xs"
                  >
                    <option value="">Selecciona línea...</option>
                    {detail.items
                      .filter((i) => Number(i.quantity) > Number(i.returned_qty))
                      .map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.product_name_snapshot} (máx: {Number(i.quantity) - Number(i.returned_qty)})
                        </option>
                      ))}
                  </select>
                  <Input type="number" step="0.001" min="0.001" value={retQty} onChange={(e) => setRetQty(e.target.value)} className="h-9" />
                  <select
                    value={retDisp}
                    onChange={(e) => setRetDisp(e.target.value as 'sellable' | 'unsellable' | 'no_restock')}
                    className="h-9 rounded border border-slate-300 bg-white px-2 text-xs"
                  >
                    <option value="sellable">Vendible (reingresa stock)</option>
                    <option value="unsellable">No vendible (no suma stock)</option>
                    <option value="no_restock">No reingresar</option>
                  </select>
                </div>
                <Input placeholder="Motivo de devolución *" required value={retReason} onChange={(e) => setRetReason(e.target.value)} className="h-9" />
                <Button type="submit" size="sm" variant="secondary" disabled={!isOnline || !retItemId}>
                  Registrar devolución
                </Button>
              </form>
            ) : null}

            {/* Formulario 2: Reembolso Financiero Separado */}
            {canRefund && Number(detail.paid_gross) - Number(detail.refunded_total) > 0 ? (
              <form
                onSubmit={(e) => void handleRecordRefund(e, detail.order.id, detail.sale.id)}
                className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/30 p-4"
              >
                <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Banknote className="h-4 w-4" />
                  2. Autorizar reembolso financiero (separado)
                </p>
                <p className="text-xs text-slate-600">
                  Recuerda: delivery ({formatPEN(detail.sale.delivery_fee)}) y anticipo ({formatPEN(detail.order.deposit_required)}) no se devuelven automáticamente; autoriza el monto exacto a devolver (tope neto pagado: {formatPEN(Number(detail.paid_gross) - Number(detail.refunded_total))}).
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <select
                    value={refAccountId}
                    onChange={(e) => setRefAccountId(e.target.value)}
                    className="h-9 rounded border border-slate-300 bg-white px-2 text-xs"
                  >
                    {cashAccounts.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                  <Input
                    type="number"
                    step="0.01"
                    min="0.01"
                    placeholder="Monto PEN *"
                    required
                    value={refAmount}
                    onChange={(e) => setRefAmount(e.target.value)}
                    className="h-9"
                  />
                  <Input
                    placeholder="Referencia / operación"
                    value={refCode}
                    onChange={(e) => setRefCode(e.target.value)}
                    className="h-9"
                  />
                </div>
                {detail.returns.length > 0 ? (
                  <select
                    value={refReturnId}
                    onChange={(e) => setRefReturnId(e.target.value)}
                    className="h-9 w-full rounded border border-slate-300 bg-white px-2 text-xs"
                  >
                    <option value="">Vincular a devolución (opcional)</option>
                    {detail.returns.map((r) => (
                      <option key={r.id} value={r.id}>{r.return_number} · {r.product_name} ({r.quantity})</option>
                    ))}
                  </select>
                ) : null}
                <Input placeholder="Motivo del reembolso *" required value={refReason} onChange={(e) => setRefReason(e.target.value)} className="h-9" />
                <Button type="submit" size="sm" disabled={!isOnline || !refAccountId}>
                  Autorizar reembolso
                </Button>
              </form>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Modal Reembolso por Cancelación */}
      {cancelTarget ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={(e) => void handleRecordRefund(e, cancelTarget.order_id, null)}
            className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">
                Reembolso · {cancelTarget.order_number}
              </h2>
              <button type="button" onClick={() => setCancelTarget(null)} className="rounded p-1 text-slate-500">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Saldo pagado por resolver: <strong>{formatPEN(cancelTarget.net_paid_to_resolve)}</strong>
            </p>
            <select
              value={refAccountId}
              onChange={(e) => setRefAccountId(e.target.value)}
              className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
            >
              {cashAccounts.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <Input
              type="number"
              step="0.01"
              min="0.01"
              max={cancelTarget.net_paid_to_resolve}
              required
              value={refAmount}
              onChange={(e) => setRefAmount(e.target.value)}
            />
            <Input placeholder="Referencia" value={refCode} onChange={(e) => setRefCode(e.target.value)} />
            <Input placeholder="Motivo obligatorio *" required value={refReason} onChange={(e) => setRefReason(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setCancelTarget(null)}>Cancelar</Button>
              <Button type="submit" disabled={!isOnline}>Confirmar reembolso</Button>
            </div>
          </form>
        </div>
      ) : null}
      <QuickSaleModal
        open={quickSaleOpen}
        onClose={() => setQuickSaleOpen(false)}
        onCompleted={(saleId) => {
          setQuickSaleOpen(false);
          setFeedback('Venta registrada y cobrada correctamente.');
          void loadData();
          void openSaleDetail(saleId);
        }}
      />
    </div>
  );
}
