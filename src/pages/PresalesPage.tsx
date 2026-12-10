import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, Layers, ShieldAlert, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { createIdempotencyKey, formatLimaDateTime } from '@/lib/format';
import { useAuth } from '@/contexts/AuthContext';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface PresaleQueueRow {
  order_item_id: string;
  order_id: string;
  order_number: string;
  customer_name: string;
  product_id: string;
  sku: string;
  product_name: string;
  warehouse_id: string;
  warehouse_name: string;
  quantity: number;
  presale_allocated_qty: number;
  pending_qty: number;
  available_in_warehouse: number;
  deposit_confirmed_at: string;
}

interface AllocatableBatch {
  receipt_item_id: string;
  receipt_number: string;
  purchase_number: string;
  product_id: string;
  sku: string;
  product_name: string;
  warehouse_id: string;
  warehouse_name: string;
  quantity_accepted: number;
  quantity_allocated: number;
  remaining_allocatable: number;
  warehouse_available: number;
  closed_at: string;
}

export function PresalesPage() {
  const { activeBusiness, hasAnyPermission, isOnline } = useAuth();
  const [queue, setQueue] = useState<PresaleQueueRow[]>([]);
  const [batches, setBatches] = useState<AllocatableBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Modal override manual
  const [overrideTarget, setOverrideTarget] = useState<PresaleQueueRow | null>(null);
  const [overrideBatchId, setOverrideBatchId] = useState('');
  const [overrideQty, setOverrideQty] = useState('1');
  const [overrideReason, setOverrideReason] = useState('');

  const canRead = hasAnyPermission(['orders.read', 'purchases.read', 'receipts.write']);
  const canAllocateFifo = hasAnyPermission(['receipts.write', 'orders.prepare']);
  const canOverride = hasAnyPermission(['orders.reschedule_cancel', 'receipts.discrepancies']);

  const loadData = useCallback(async () => {
    if (!activeBusiness || !canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [qRes, bRes] = await Promise.all([
        supabase.rpc('list_presale_queue', { p_business_id: activeBusiness.business_id }),
        supabase.rpc('list_allocatable_receipt_items', { p_business_id: activeBusiness.business_id }),
      ]);
      if (qRes.error) throw qRes.error;
      if (bRes.error) throw bRes.error;
      setQueue((qRes.data ?? []) as PresaleQueueRow[]);
      setBatches((bRes.data ?? []) as AllocatableBatch[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando cola de preventas.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, canRead]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!canRead) return <ForbiddenState />;

  const handleAllocateFifo = async (batch: AllocatableBatch) => {
    if (!activeBusiness || !isOnline || !canAllocateFifo) return;
    setError(null);
    setFeedback(null);
    const { data, error: aErr } = await supabase.rpc('allocate_presale_stock', {
      p_business_id: activeBusiness.business_id,
      p_receipt_item_id: batch.receipt_item_id,
      p_mode: 'fifo',
      p_idempotency_key: createIdempotencyKey('fifo'),
    });
    if (aErr) {
      setError(aErr.message);
      return;
    }
    const res = data as { allocated_units?: number; allocated_lines?: number };
    setFeedback(
      `Asignación FIFO completada: ${res.allocated_units ?? 0} unidades asignadas a ${res.allocated_lines ?? 0} líneas (reloj 48h iniciado).`
    );
    void loadData();
  };

  const handleManualOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !overrideTarget || !overrideBatchId || !isOnline || !canOverride) return;
    setError(null);
    const { error: oErr } = await supabase.rpc('allocate_presale_stock', {
      p_business_id: activeBusiness.business_id,
      p_receipt_item_id: overrideBatchId,
      p_mode: 'manual_override',
      p_target_order_item_id: overrideTarget.order_item_id,
      p_quantity: Number(overrideQty),
      p_override_reason: overrideReason.trim(),
      p_idempotency_key: createIdempotencyKey('ov'),
    });
    if (oErr) {
      setError(oErr.message);
      return;
    }
    setOverrideTarget(null);
    setFeedback('Asignación manual priorizada y registrada en auditoría.');
    void loadData();
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Preventas y Asignación FIFO</h1>
        <p className="text-sm text-slate-500">
          El stock recibido se asigna por orden cronológico de anticipo confirmado (FIFO). El reloj de 48h inicia al asignar stock físico.
        </p>
      </div>

      {feedback ? (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {feedback}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void loadData()} /> : null}

      {loading ? (
        <LoadingState message="Cargando cola FIFO y lotes recibidos..." />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Layers className="h-4 w-4" />
                Lotes recibidos disponibles para asignación FIFO ({batches.length})
              </CardTitle>
              <CardDescription>Recepciones cerradas con unidades aceptadas aún disponibles</CardDescription>
            </CardHeader>
            <CardContent>
              {batches.length === 0 ? (
                <EmptyState
                  title="Sin lotes recibidos pendientes de asignar"
                  description="Cuando cierres una recepción aceptada con productos en preventa, aparecerá aquí."
                />
              ) : (
                <div className="space-y-2.5">
                  {batches.map((b) => (
                    <div
                      key={b.receipt_item_id}
                      className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="text-xs">
                        <p className="font-semibold text-slate-900">
                          {b.product_name} <span className="font-mono text-slate-400">{b.sku}</span>
                        </p>
                        <p className="text-slate-500">
                          {b.receipt_number} ({b.purchase_number}) · {b.warehouse_name} · Cerrado: {formatLimaDateTime(b.closed_at)}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <Badge variant="success">
                          Asignables: {Math.min(Number(b.remaining_allocatable), Number(b.warehouse_available))}
                        </Badge>
                        {canAllocateFifo ? (
                          <Button size="sm" disabled={!isOnline} onClick={() => void handleAllocateFifo(b)}>
                            Asignar FIFO
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Cola FIFO de pedidos de preventa ({queue.length})</CardTitle>
              <CardDescription>Ordenados por fecha/hora de confirmación de anticipo (S/ 5)</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {queue.length === 0 ? (
                <EmptyState
                  title="Cola de preventas vacía"
                  description="No hay pedidos de preventa con anticipo confirmado esperando stock."
                />
              ) : (
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="border-b border-slate-200 text-xs text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">#</th>
                      <th className="py-2 pr-3">Pedido</th>
                      <th className="py-2 pr-3">Cliente</th>
                      <th className="py-2 pr-3">Producto</th>
                      <th className="py-2 pr-3">Anticipo confirmado</th>
                      <th className="py-2 pr-3 text-right">Pendiente / Total</th>
                      <th className="py-2 text-right">Override</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {queue.map((q, idx) => {
                      const matchingBatches = batches.filter(
                        (b) => b.product_id === q.product_id && b.warehouse_id === q.warehouse_id
                      );
                      return (
                        <tr key={q.order_item_id}>
                          <td className="py-2.5 pr-3 font-mono text-xs text-slate-500">{idx + 1}</td>
                          <td className="py-2.5 pr-3 font-mono text-xs font-semibold">{q.order_number}</td>
                          <td className="py-2.5 pr-3">{q.customer_name}</td>
                          <td className="py-2.5 pr-3">
                            <p className="font-medium text-slate-900">{q.product_name}</p>
                            <p className="text-xs text-slate-500">{q.warehouse_name}</p>
                          </td>
                          <td className="py-2.5 pr-3 text-xs text-slate-600">{formatLimaDateTime(q.deposit_confirmed_at)}</td>
                          <td className="py-2.5 pr-3 text-right font-semibold text-indigo-700">
                            {Number(q.pending_qty)} / {Number(q.quantity)}
                          </td>
                          <td className="py-2.5 text-right">
                            {canOverride && matchingBatches.length > 0 ? (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setOverrideTarget(q);
                                  setOverrideBatchId(matchingBatches[0].receipt_item_id);
                                  setOverrideQty(String(q.pending_qty));
                                  setOverrideReason('');
                                }}
                              >
                                <ShieldAlert className="h-3.5 w-3.5" />
                                Priorizar
                              </Button>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {overrideTarget ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleManualOverride} className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">
                Ajuste manual FIFO · {overrideTarget.order_number}
              </h2>
              <button type="button" onClick={() => setOverrideTarget(null)} className="rounded p-1 text-slate-500">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-amber-800">
              Esta acción queda registrada en auditoría junto a tu usuario y motivo obligatorio.
            </p>
            <select
              value={overrideBatchId}
              onChange={(e) => setOverrideBatchId(e.target.value)}
              className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
            >
              {batches
                .filter((b) => b.product_id === overrideTarget.product_id && b.warehouse_id === overrideTarget.warehouse_id)
                .map((b) => (
                  <option key={b.receipt_item_id} value={b.receipt_item_id}>
                    {b.receipt_number} (Disp: {Math.min(Number(b.remaining_allocatable), Number(b.warehouse_available))})
                  </option>
                ))}
            </select>
            <Input
              type="number"
              step="0.001"
              min="0.001"
              max={overrideTarget.pending_qty}
              value={overrideQty}
              onChange={(e) => setOverrideQty(e.target.value)}
            />
            <Input
              placeholder="Motivo obligatorio del ajuste de prioridad *"
              required
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setOverrideTarget(null)}>Cancelar</Button>
              <Button type="submit" disabled={!isOnline}>Confirmar asignación</Button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
