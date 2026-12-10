import { useCallback, useEffect, useState } from 'react';
import { ArrowLeftRight, CheckCircle2, History, Search, SlidersHorizontal, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { createIdempotencyKey, formatLimaDateTime, formatPEN } from '@/lib/format';
import { useAuth } from '@/contexts/AuthContext';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface InventoryRow {
  warehouse_id: string;
  warehouse_name: string;
  product_id: string;
  sku: string;
  name: string;
  category_name: string | null;
  physical_qty: number;
  reserved_qty: number;
  available_qty: number;
  presale_committed_qty: number;
  minimum_qty: number;
  average_cost: number;
  stock_value: number;
  availability_status: 'out_of_stock' | 'low_stock' | 'available';
  total_count: number;
}

interface MovementRow {
  id: string;
  movement_type: string;
  quantity_delta: number;
  reserved_delta: number;
  unit_cost: number | null;
  reason: string | null;
  created_at: string;
  product: { sku: string; name: string } | null;
  warehouse: { name: string } | null;
  actor: { display_name: string | null; dni: string | null } | null;
}

interface WarehouseOption {
  id: string;
  name: string;
}

const PAGE_SIZE = 20;

export function InventoryPage() {
  const { activeBusiness, hasPermission, isOnline } = useAuth();
  const [tab, setTab] = useState<'balances' | 'movements'>('balances');
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const [warehouseFilter, setWarehouseFilter] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(0);

  const [rows, setRows] = useState<InventoryRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Modales operativos
  const [adjustRow, setAdjustRow] = useState<InventoryRow | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('0');
  const [adjustReason, setAdjustReason] = useState('');
  const [minimumValue, setMinimumValue] = useState('0');
  const [savingAdjust, setSavingAdjust] = useState(false);

  const [transferRow, setTransferRow] = useState<InventoryRow | null>(null);
  const [toWarehouseId, setToWarehouseId] = useState('');
  const [transferQty, setTransferQty] = useState('1');
  const [transferReason, setTransferReason] = useState('');
  const [savingTransfer, setSavingTransfer] = useState(false);

  const canRead = hasPermission('inventory.read');
  const canAdjust = hasPermission('inventory.adjust');
  const canTransfer = hasPermission('inventory.transfer');

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(searchInput);
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    if (!activeBusiness || !canRead) return;
    supabase
      .from('warehouses')
      .select('id, name')
      .eq('business_id', activeBusiness.business_id)
      .eq('is_active', true)
      .order('is_default', { ascending: false })
      .then(({ data }) => setWarehouses((data ?? []) as WarehouseOption[]));
  }, [activeBusiness, canRead]);

  const loadData = useCallback(async () => {
    if (!activeBusiness || !canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      if (tab === 'balances') {
        const { data, error: qErr } = await supabase.rpc('search_inventory_paginated', {
          p_business_id: activeBusiness.business_id,
          p_query: debouncedQuery,
          p_warehouse_id: warehouseFilter || null,
          p_only_low: onlyLow,
          p_limit: PAGE_SIZE,
          p_offset: page * PAGE_SIZE,
        });
        if (qErr) throw qErr;
        const list = (data ?? []) as InventoryRow[];
        setRows(list);
        setTotalCount(list[0]?.total_count ? Number(list[0].total_count) : 0);
      } else {
        const from = page * PAGE_SIZE;
        const to = from + PAGE_SIZE - 1;
        let query = supabase
          .from('stock_movements')
          .select(
            'id, movement_type, quantity_delta, reserved_delta, unit_cost, reason, created_at, product:products(sku, name), warehouse:warehouses(name), actor:profiles(display_name, dni)'
          )
          .eq('business_id', activeBusiness.business_id)
          .order('created_at', { ascending: false })
          .range(from, to);

        if (warehouseFilter) query = query.eq('warehouse_id', warehouseFilter);
        const { data, error: mErr } = await query;
        if (mErr) throw mErr;
        setMovements((data ?? []) as unknown as MovementRow[]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando inventario.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, canRead, debouncedQuery, onlyLow, page, tab, warehouseFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!canRead) return <ForbiddenState />;

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !adjustRow || !isOnline || !canAdjust) return;
    setSavingAdjust(true);
    setError(null);
    setFeedback(null);
    try {
      const delta = Number(adjustDelta);
      const minQty = Number(minimumValue);
      if (delta !== 0) {
        if (!adjustReason.trim()) throw new Error('El motivo del ajuste es obligatorio.');
        const { error: adjErr } = await supabase.rpc('adjust_inventory', {
          p_business_id: activeBusiness.business_id,
          p_warehouse_id: adjustRow.warehouse_id,
          p_product_id: adjustRow.product_id,
          p_quantity_delta: delta,
          p_reason: adjustReason.trim(),
          p_idempotency_key: createIdempotencyKey('adj'),
        });
        if (adjErr) throw adjErr;
      }
      if (minQty !== Number(adjustRow.minimum_qty)) {
        const { error: minErr } = await supabase.rpc('set_inventory_minimum', {
          p_business_id: activeBusiness.business_id,
          p_warehouse_id: adjustRow.warehouse_id,
          p_product_id: adjustRow.product_id,
          p_minimum_qty: minQty,
        });
        if (minErr) throw minErr;
      }
      setAdjustRow(null);
      setFeedback('Inventario actualizado mediante movimiento auditado.');
      void loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo ajustar inventario.');
    } finally {
      setSavingAdjust(false);
    }
  };

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !transferRow || !isOnline || !canTransfer) return;
    setSavingTransfer(true);
    setError(null);
    setFeedback(null);
    try {
      const qty = Number(transferQty);
      if (!toWarehouseId) throw new Error('Selecciona almacén destino.');
      if (!transferReason.trim()) throw new Error('El motivo es obligatorio.');
      const { error: trErr } = await supabase.rpc('transfer_inventory', {
        p_business_id: activeBusiness.business_id,
        p_from_warehouse_id: transferRow.warehouse_id,
        p_to_warehouse_id: toWarehouseId,
        p_product_id: transferRow.product_id,
        p_quantity: qty,
        p_reason: transferReason.trim(),
        p_idempotency_key: createIdempotencyKey('tr'),
      });
      if (trErr) throw trErr;
      setTransferRow(null);
      setFeedback('Transferencia registrada entre almacenes.');
      void loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo transferir stock.');
    } finally {
      setSavingTransfer(false);
    }
  };

  const handleReconcile = async (row: InventoryRow) => {
    if (!activeBusiness) return;
    const { data, error: rErr } = await supabase.rpc('get_inventory_reconciliation', {
      p_business_id: activeBusiness.business_id,
      p_warehouse_id: row.warehouse_id,
      p_product_id: row.product_id,
    });
    if (rErr) {
      setError(rErr.message);
      return;
    }
    const r = data as { balance_physical: number; movements_physical: number; balance_reserved: number; movements_reserved: number };
    const match = Number(r.balance_physical) === Number(r.movements_physical);
    setFeedback(
      `Reconciliación ${row.sku} (${row.warehouse_name}): Saldo físico=${r.balance_physical} vs Suma Kardex=${r.movements_physical} (${match ? 'CUADRA' : 'DESCUADRE'}).`
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Inventario y Kardex</h1>
          <p className="text-sm text-slate-500">
            Disponible = físico − reservado. Preventas no recibidas nunca suman físico.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant={tab === 'balances' ? 'primary' : 'outline'}
            onClick={() => {
              setTab('balances');
              setPage(0);
            }}
          >
            Saldos por almacén
          </Button>
          <Button
            size="sm"
            variant={tab === 'movements' ? 'primary' : 'outline'}
            onClick={() => {
              setTab('movements');
              setPage(0);
            }}
          >
            <History className="h-4 w-4" />
            Kardex inmutable
          </Button>
        </div>
      </div>

      {feedback ? (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {feedback}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void loadData()} /> : null}

      <Card>
        <CardContent className="flex flex-col gap-3 pt-4 md:flex-row md:items-center">
          {tab === 'balances' ? (
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
              <Input
                className="pl-9"
                placeholder="Buscar por nombre, SKU, marca o modelo..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>
          ) : null}
          <select
            aria-label="Filtrar almacén"
            value={warehouseFilter}
            onChange={(e) => {
              setWarehouseFilter(e.target.value);
              setPage(0);
            }}
            className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm"
          >
            <option value="">Todos los almacenes</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          {tab === 'balances' ? (
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={onlyLow}
                onChange={(e) => {
                  setOnlyLow(e.target.checked);
                  setPage(0);
                }}
                className="h-4 w-4 accent-slate-900"
              />
              Solo stock bajo / agotado
            </label>
          ) : null}
        </CardContent>
      </Card>

      {loading ? (
        <LoadingState message="Cargando inventario..." />
      ) : tab === 'balances' ? (
        rows.length === 0 ? (
          <EmptyState
            title="Sin saldos registrados"
            description="Crea productos en Catálogo o ajusta los filtros."
          />
        ) : (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle>Saldos ({totalCount})</CardTitle>
                <CardDescription>Costo promedio ponderado móvil y valorización en PEN</CardDescription>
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
                    <th className="py-2 pr-3">Producto</th>
                    <th className="py-2 pr-3">Almacén</th>
                    <th className="py-2 pr-3 text-right">Físico</th>
                    <th className="py-2 pr-3 text-right">Reservado</th>
                    <th className="py-2 pr-3 text-right">Disponible</th>
                    <th className="py-2 pr-3 text-right">Preventa comp.</th>
                    <th className="py-2 pr-3 text-right">Mínimo</th>
                    <th className="py-2 pr-3 text-right">Costo prom.</th>
                    <th className="py-2 pr-3">Estado</th>
                    <th className="py-2 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r) => (
                    <tr key={`${r.warehouse_id}-${r.product_id}`}>
                      <td className="py-2.5 pr-3">
                        <p className="font-medium text-slate-900">{r.name}</p>
                        <p className="font-mono text-xs text-slate-500">{r.sku}</p>
                      </td>
                      <td className="py-2.5 pr-3 text-xs text-slate-600">{r.warehouse_name}</td>
                      <td className="py-2.5 pr-3 text-right font-medium">{Number(r.physical_qty)}</td>
                      <td className="py-2.5 pr-3 text-right text-slate-600">{Number(r.reserved_qty)}</td>
                      <td className="py-2.5 pr-3 text-right font-bold text-slate-900">{Number(r.available_qty)}</td>
                      <td className="py-2.5 pr-3 text-right text-indigo-700">{Number(r.presale_committed_qty)}</td>
                      <td className="py-2.5 pr-3 text-right text-slate-600">{Number(r.minimum_qty)}</td>
                      <td className="py-2.5 pr-3 text-right">{formatPEN(r.average_cost)}</td>
                      <td className="py-2.5 pr-3">
                        <Badge
                          variant={
                            r.availability_status === 'out_of_stock'
                              ? 'danger'
                              : r.availability_status === 'low_stock'
                                ? 'warning'
                                : 'success'
                          }
                        >
                          {r.availability_status === 'out_of_stock'
                            ? 'Agotado'
                            : r.availability_status === 'low_stock'
                              ? 'Bajo'
                              : 'Disponible'}
                        </Badge>
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            title="Reconciliar saldo vs kardex"
                            onClick={() => void handleReconcile(r)}
                          >
                            <CheckCircle2 className="h-4 w-4" />
                          </Button>
                          {canAdjust ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={!isOnline}
                              title="Ajustar / mínimo"
                              onClick={() => {
                                setAdjustRow(r);
                                setAdjustDelta('0');
                                setAdjustReason('');
                                setMinimumValue(String(r.minimum_qty));
                              }}
                            >
                              <SlidersHorizontal className="h-4 w-4" />
                            </Button>
                          ) : null}
                          {canTransfer && warehouses.length > 1 ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={!isOnline || Number(r.available_qty) <= 0}
                              title="Transferir almacén"
                              onClick={() => {
                                setTransferRow(r);
                                const other = warehouses.find((w) => w.id !== r.warehouse_id);
                                setToWarehouseId(other?.id ?? '');
                                setTransferQty('1');
                                setTransferReason('');
                              }}
                            >
                              <ArrowLeftRight className="h-4 w-4" />
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )
      ) : movements.length === 0 ? (
        <EmptyState title="Sin movimientos" description="Aún no hay movimientos de inventario registrados." />
      ) : (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Movimientos inmutables (Kardex)</CardTitle>
              <CardDescription>Ordenados del más reciente al más antiguo</CardDescription>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                Anterior
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={movements.length < PAGE_SIZE}
                onClick={() => setPage((p) => p + 1)}
              >
                Siguiente
              </Button>
            </div>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Fecha</th>
                  <th className="py-2 pr-3">Producto</th>
                  <th className="py-2 pr-3">Almacén</th>
                  <th className="py-2 pr-3">Tipo</th>
                  <th className="py-2 pr-3 text-right">Δ Físico</th>
                  <th className="py-2 pr-3 text-right">Δ Reservado</th>
                  <th className="py-2 pr-3">Motivo</th>
                  <th className="py-2">Actor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {movements.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2 pr-3 whitespace-nowrap text-slate-600">{formatLimaDateTime(m.created_at)}</td>
                    <td className="py-2 pr-3">
                      <span className="font-medium text-slate-900">{m.product?.name ?? '—'}</span>
                      <span className="ml-1 font-mono text-slate-400">{m.product?.sku}</span>
                    </td>
                    <td className="py-2 pr-3 text-slate-600">{m.warehouse?.name ?? '—'}</td>
                    <td className="py-2 pr-3 font-mono text-slate-800">{m.movement_type}</td>
                    <td className="py-2 pr-3 text-right font-semibold">{Number(m.quantity_delta)}</td>
                    <td className="py-2 pr-3 text-right">{Number(m.reserved_delta)}</td>
                    <td className="py-2 pr-3 text-slate-600">{m.reason ?? '—'}</td>
                    <td className="py-2 text-slate-600">{m.actor?.display_name || m.actor?.dni || 'Sistema'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {/* Modal Ajuste / Stock Mínimo */}
      {adjustRow ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleAdjustSubmit} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">
                Ajuste auditado · {adjustRow.sku}
              </h2>
              <button type="button" onClick={() => setAdjustRow(null)} className="rounded p-1 text-slate-500">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Almacén: <strong>{adjustRow.warehouse_name}</strong> · Físico actual: <strong>{adjustRow.physical_qty}</strong> · Reservado: <strong>{adjustRow.reserved_qty}</strong>
            </p>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Variación de stock físico (+ entrada / - salida, 0 si solo cambia mínimo)
              </label>
              <Input type="number" step="0.001" value={adjustDelta} onChange={(e) => setAdjustDelta(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Motivo del ajuste (obligatorio si variación ≠ 0)
              </label>
              <Input value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} placeholder="Ej. Conteo cíclico / merma" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Stock mínimo de alerta</label>
              <Input type="number" step="0.001" min="0" value={minimumValue} onChange={(e) => setMinimumValue(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setAdjustRow(null)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={savingAdjust || !isOnline}>
                {savingAdjust ? 'Aplicando...' : 'Confirmar ajuste'}
              </Button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Modal Transferencia */}
      {transferRow ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleTransferSubmit} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">
                Transferir stock · {transferRow.sku}
              </h2>
              <button type="button" onClick={() => setTransferRow(null)} className="rounded p-1 text-slate-500">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Origen: <strong>{transferRow.warehouse_name}</strong> · Disponible: <strong>{transferRow.available_qty}</strong>
            </p>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Almacén destino</label>
              <select
                value={toWarehouseId}
                onChange={(e) => setToWarehouseId(e.target.value)}
                className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
              >
                {warehouses
                  .filter((w) => w.id !== transferRow.warehouse_id)
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Cantidad a transferir</label>
              <Input
                type="number"
                step="0.001"
                min="0.001"
                max={transferRow.available_qty}
                value={transferQty}
                onChange={(e) => setTransferQty(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Motivo *</label>
              <Input value={transferReason} onChange={(e) => setTransferReason(e.target.value)} placeholder="Reposición entre sedes" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setTransferRow(null)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={savingTransfer || !isOnline}>
                {savingTransfer ? 'Transfiriendo...' : 'Confirmar transferencia'}
              </Button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
