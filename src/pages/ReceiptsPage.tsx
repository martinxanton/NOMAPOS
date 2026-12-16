import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Camera, CheckCircle2, ClipboardCheck, ImagePlus, ScanLine, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { createIdempotencyKey, formatLimaDateTime } from '@/lib/format';
import { uploadPrivateBusinessFile } from '@/lib/image';
import { useAuth } from '@/contexts/AuthContext';
import { BarcodeScannerModal } from '@/components/BarcodeScannerModal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface ReceivableShipment {
  shipment_id: string;
  purchase_id: string;
  purchase_number: string;
  supplier_name: string;
  warehouse_name: string;
  shipment_status: string;
  dispatched_at: string | null;
  open_receipt_id: string | null;
  open_receipt_status: string | null;
}

interface ReceiptItemContext {
  shipment_item_id: string;
  product_id: string;
  sku: string;
  name: string;
  quantity_ordered: number;
  quantity_dispatched: number;
  quantity_previously_accepted: number;
  draft: {
    quantity_received: number;
    quantity_accepted: number;
    discrepancy_type: string | null;
    discrepancy_resolution: string;
    discrepancy_note: string | null;
    evidence_storage_path: string | null;
  } | null;
}

interface EditableReceiptLine {
  shipment_item_id: string;
  product_id: string;
  sku: string;
  name: string;
  expected: number;
  quantity_ordered: number;
  quantity_dispatched: number;
  quantity_previously_accepted: number;
  quantity_received: string;
  quantity_accepted: string;
  discrepancy_type: string;
  discrepancy_resolution: string;
  discrepancy_note: string;
  evidence_storage_path: string;
}

export function ReceiptsPage() {
  const { activeBusiness, hasAnyPermission, hasPermission, isOnline } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [shipments, setShipments] = useState<ReceivableShipment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [hasPendingPresales, setHasPendingPresales] = useState(false);

  const [activeShipment, setActiveShipment] = useState<ReceivableShipment | null>(null);
  const [openReceiptId, setOpenReceiptId] = useState<string | null>(null);
  const [lines, setLines] = useState<EditableReceiptLine[]>([]);
  const [receiptNotes, setReceiptNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  const canRead = hasAnyPermission(['purchases.read', 'receipts.write', 'receipts.discrepancies']);
  const canWrite = hasPermission('receipts.write');
  const canResolveDiscrepancies = hasPermission('receipts.discrepancies');

  const loadQueue = useCallback(async () => {
    if (!activeBusiness || !canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { data, error: qErr } = await supabase.rpc('list_receivable_shipments', {
        p_business_id: activeBusiness.business_id,
      });
      if (qErr) throw qErr;
      setShipments((data ?? []) as ReceivableShipment[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando cola de recepciones.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, canRead]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    const targetShipmentId = searchParams.get('shipmentId');
    if (!targetShipmentId || !shipments.length || activeShipment || !canWrite) return;
    const match = shipments.find((s) => s.shipment_id === targetShipmentId);
    if (match) {
      setSearchParams({}, { replace: true });
      void openCounting(match);
    }
  }, [activeShipment, canWrite, searchParams, setSearchParams, shipments]);

  if (!canRead) return <ForbiddenState />;

  const openCounting = async (sh: ReceivableShipment) => {
    if (!activeBusiness) return;
    setError(null);
    const { data, error: cErr } = await supabase.rpc('get_shipment_receipt_context', {
      p_business_id: activeBusiness.business_id,
      p_shipment_id: sh.shipment_id,
    });
    if (cErr) {
      setError(cErr.message);
      return;
    }
    const ctx = data as {
      open_receipt: { id: string; notes: string | null } | null;
      items: ReceiptItemContext[];
    };
    setActiveShipment(sh);
    setOpenReceiptId(ctx.open_receipt?.id ?? null);
    setReceiptNotes(ctx.open_receipt?.notes ?? '');
    setLines(
      (ctx.items ?? []).map((it) => {
        const expected = Math.max(0, Number(it.quantity_dispatched) - Number(it.quantity_previously_accepted));
        return {
          shipment_item_id: it.shipment_item_id,
          product_id: it.product_id,
          sku: it.sku,
          name: it.name,
          expected,
          quantity_ordered: Number(it.quantity_ordered),
          quantity_dispatched: Number(it.quantity_dispatched),
          quantity_previously_accepted: Number(it.quantity_previously_accepted),
          quantity_received: String(it.draft?.quantity_received ?? expected),
          quantity_accepted: String(it.draft?.quantity_accepted ?? expected),
          discrepancy_type: it.draft?.discrepancy_type ?? '',
          discrepancy_resolution: it.draft?.discrepancy_resolution ?? 'none',
          discrepancy_note: it.draft?.discrepancy_note ?? '',
          evidence_storage_path: it.draft?.evidence_storage_path ?? '',
        };
      })
    );
  };

  const handleEvidenceUpload = async (shipmentItemId: string, file: File | null) => {
    if (!file || !activeBusiness || !activeShipment) return;
    try {
      const path = await uploadPrivateBusinessFile({
        businessId: activeBusiness.business_id,
        folder: 'receipts',
        entityId: activeShipment.shipment_id,
        file,
      });
      setLines((prev) =>
        prev.map((l) => (l.shipment_item_id === shipmentItemId ? { ...l, evidence_storage_path: path } : l))
      );
      setFeedback('Evidencia subida a Storage privado.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo subir la evidencia.');
    }
  };

  const handleScanCount = async (code: string) => {
    setScannerOpen(false);
    if (!activeBusiness) return;
    const { data } = await supabase.rpc('scan_product_lookup', {
      p_business_id: activeBusiness.business_id,
      p_code: code,
    });
    const hit = (data ?? [])[0] as { product_id: string; name: string } | undefined;
    if (!hit) {
      setError(`Código "${code}" no encontrado en el catálogo.`);
      return;
    }
    const foundLine = lines.find((l) => l.product_id === hit.product_id);
    if (!foundLine) {
      setError(`El producto "${hit.name}" no pertenece a este envío.`);
      return;
    }
    setLines((prev) =>
      prev.map((l) =>
        l.product_id === hit.product_id
          ? {
              ...l,
              quantity_received: String(Number(l.quantity_received || 0) + 1),
              quantity_accepted: String(Number(l.quantity_accepted || 0) + 1),
            }
          : l
      )
    );
    setFeedback(`+1 contado para ${hit.name}`);
  };

  const submitReceipt = async (confirm: boolean) => {
    if (!activeBusiness || !activeShipment || !isOnline || !canWrite) return;
    if (confirm && !window.confirm('¿Confirmar y cerrar esta recepción? Solo las cantidades aceptadas ingresarán a stock y actualizarán el costo promedio ponderado.')) {
      return;
    }
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const payload = lines.map((l) => ({
        shipment_item_id: l.shipment_item_id,
        quantity_received: Number(l.quantity_received || 0),
        quantity_accepted: Number(l.quantity_accepted || 0),
        discrepancy_type: l.discrepancy_type || null,
        discrepancy_resolution: l.discrepancy_resolution || 'none',
        discrepancy_note: l.discrepancy_note.trim() || null,
        evidence_storage_path: l.evidence_storage_path || null,
      }));

      const { error: rErr } = await supabase.rpc('save_or_confirm_receipt', {
        p_business_id: activeBusiness.business_id,
        p_receipt_id: openReceiptId,
        p_shipment_id: activeShipment.shipment_id,
        p_confirm: confirm,
        p_notes: receiptNotes.trim() || null,
        p_items: payload,
        p_idempotency_key: createIdempotencyKey(confirm ? 'rcpt_ok' : 'rcpt_save'),
      });
      if (rErr) throw rErr;

      setActiveShipment(null);
      let presalesWaiting = false;
      if (confirm) {
        const { data: qData } = await supabase.rpc('list_presale_queue', {
          p_business_id: activeBusiness.business_id,
        });
        const receivedProductIds = new Set(lines.filter((l) => Number(l.quantity_accepted || 0) > 0).map((l) => l.product_id));
        presalesWaiting = ((qData ?? []) as { product_id: string }[]).some((q) => receivedProductIds.has(q.product_id));
      }
      setHasPendingPresales(presalesWaiting);
      setFeedback(
        confirm
          ? presalesWaiting
            ? 'Recepción cerrada: stock ingresado y existen preventas pendientes esperando asignación FIFO.'
            : 'Recepción cerrada: stock aceptado ingresado y costo promedio ponderado actualizado.'
          : 'Conteo parcial guardado como borrador.'
      );
      void loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al procesar recepción.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Recepciones y Conciliación</h1>
        <p className="text-sm text-slate-500">
          Compara ordenado, despachado, recibido y aceptado. Solo lo aceptado vendible ingresa a stock.
        </p>
      </div>

      {feedback ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          <span>{feedback}</span>
          {hasPendingPresales ? (
            <Link to="/preventas" className="font-semibold underline">
              Asignar a preventas FIFO ahora →
            </Link>
          ) : null}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void loadQueue()} /> : null}

      {loading ? (
        <LoadingState message="Cargando envíos pendientes de recepción..." />
      ) : shipments.length === 0 ? (
        <EmptyState
          title="Sin envíos pendientes por recibir"
          description="Despacha un envío desde el módulo de Compras para habilitar su conteo y recepción."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {shipments.map((sh) => (
            <Card key={sh.shipment_id}>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="font-mono text-sm">{sh.purchase_number}</CardTitle>
                  <CardDescription>{sh.supplier_name} · {sh.warehouse_name}</CardDescription>
                </div>
                <Badge variant={sh.open_receipt_status === 'with_differences' ? 'warning' : 'info'}>
                  {sh.open_receipt_status === 'with_differences'
                    ? 'Observado (con diferencias)'
                    : sh.open_receipt_status === 'counting'
                      ? 'En conteo'
                      : sh.shipment_status === 'partially_received'
                        ? 'Recibido parcial'
                        : 'Despachado (pendiente)'}
                </Badge>
              </CardHeader>
              <CardContent className="flex items-center justify-between text-xs text-slate-600">
                <span>Despachado: {formatLimaDateTime(sh.dispatched_at)}</span>
                {canWrite ? (
                  <Button size="sm" onClick={() => void openCounting(sh)}>
                    <ClipboardCheck className="h-4 w-4" />
                    Contar / Recibir
                  </Button>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Modal de Conteo y Conciliación */}
      {activeShipment ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[92vh] w-full max-w-4xl space-y-4 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Recepción · {activeShipment.purchase_number} ({activeShipment.warehouse_name})
                </h2>
                <p className="text-xs text-slate-500">Proveedor: {activeShipment.supplier_name}</p>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => setScannerOpen(true)}>
                  <ScanLine className="h-4 w-4" />
                  Escanear +1
                </Button>
                <button type="button" onClick={() => setActiveShipment(null)} className="rounded p-1 text-slate-500">
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="space-y-3">
              {lines.map((l) => {
                const rec = Number(l.quantity_received || 0);
                const acc = Number(l.quantity_accepted || 0);
                const hasDiff = rec !== l.expected || acc < rec;
                return (
                  <div
                    key={l.shipment_item_id}
                    className={`space-y-3 rounded-xl border p-4 ${hasDiff ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200'}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-slate-900">{l.name}</p>
                        <p className="text-xs text-slate-500">
                          SKU: <span className="font-mono">{l.sku}</span> · Ordenado: {l.quantity_ordered} · Despachado: {l.quantity_dispatched} · Pendiente: {l.expected}
                        </p>
                      </div>
                      {hasDiff ? <Badge variant="warning">Con diferencia</Badge> : <Badge variant="success">Conforme</Badge>}
                    </div>

                    <div className="grid gap-3 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-700">Cant. recibida física</label>
                        <Input
                          type="number"
                          step="0.001"
                          min="0"
                          value={l.quantity_received}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((row) =>
                                row.shipment_item_id === l.shipment_item_id
                                  ? { ...row, quantity_received: e.target.value }
                                  : row
                              )
                            )
                          }
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-700">Cant. aceptada vendible</label>
                        <Input
                          type="number"
                          step="0.001"
                          min="0"
                          max={rec}
                          value={l.quantity_accepted}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((row) =>
                                row.shipment_item_id === l.shipment_item_id
                                  ? { ...row, quantity_accepted: e.target.value }
                                  : row
                              )
                            )
                          }
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-700">Tipo diferencia</label>
                        <select
                          disabled={!hasDiff}
                          value={l.discrepancy_type}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((row) =>
                                row.shipment_item_id === l.shipment_item_id
                                  ? { ...row, discrepancy_type: e.target.value }
                                  : row
                              )
                            )
                          }
                          className="h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs disabled:bg-slate-100"
                        >
                          <option value="">Ninguna</option>
                          <option value="missing">Faltante</option>
                          <option value="damaged">Dañado</option>
                          <option value="extra">Sobrante</option>
                          <option value="wrong_item">Incorrecto</option>
                          <option value="other">Otro</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-700">Resolución</label>
                        <select
                          disabled={!hasDiff || !canResolveDiscrepancies}
                          value={l.discrepancy_resolution}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((row) =>
                                row.shipment_item_id === l.shipment_item_id
                                  ? { ...row, discrepancy_resolution: e.target.value }
                                  : row
                              )
                            )
                          }
                          className="h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs disabled:bg-slate-100"
                        >
                          <option value="none">Sin diferencia</option>
                          <option value="pending">Pendiente</option>
                          <option value="accepted_shortage">Aceptar faltante</option>
                          <option value="returned_to_supplier">Devuelto a proveedor</option>
                          <option value="supplier_credit">Nota de crédito</option>
                          <option value="extra_accepted">Sobrante aceptado</option>
                        </select>
                      </div>
                    </div>

                    {hasDiff ? (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Input
                          placeholder="Observación de discrepancia"
                          value={l.discrepancy_note}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((row) =>
                                row.shipment_item_id === l.shipment_item_id
                                  ? { ...row, discrepancy_note: e.target.value }
                                  : row
                              )
                            )
                          }
                        />
                        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-700">
                          <ImagePlus className="h-4 w-4" />
                          <span>{l.evidence_storage_path ? 'Evidencia adjuntada' : 'Adjuntar foto evidencia (privado)'}</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            className="hidden"
                            onChange={(e) => void handleEvidenceUpload(l.shipment_item_id, e.target.files?.[0] ?? null)}
                          />
                        </label>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <Input
              placeholder="Notas generales de recepción (opcional)"
              value={receiptNotes}
              onChange={(e) => setReceiptNotes(e.target.value)}
            />

            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
              <Button variant="outline" onClick={() => setActiveShipment(null)}>Cancelar</Button>
              <Button variant="secondary" disabled={saving || !isOnline} onClick={() => void submitReceipt(false)}>
                <Camera className="h-4 w-4" />
                Guardar borrador
              </Button>
              <Button disabled={saving || !isOnline} onClick={() => void submitReceipt(true)}>
                <CheckCircle2 className="h-4 w-4" />
                Confirmar y cerrar recepción
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <BarcodeScannerModal
        open={scannerOpen}
        title="Escanear producto recibido (+1)"
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => void handleScanCount(code)}
      />
    </div>
  );
}
