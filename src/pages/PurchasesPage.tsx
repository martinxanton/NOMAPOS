import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera, CreditCard, ExternalLink, Paperclip, Plus, Receipt, Search, Send, Trash2, Truck, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { createIdempotencyKey, formatLimaDateTime, formatPEN } from '@/lib/format';
import { createSignedFileUrl, uploadPrivateBusinessFile } from '@/lib/image';
import { calculatePurchaseLandedCosts } from '@/lib/landedCost';
import { useAuth } from '@/contexts/AuthContext';
import { ProductPicker, type PickedProduct } from '@/components/ProductPicker';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface PurchaseListRow {
  id: string;
  purchase_number: string;
  supplier_name: string;
  status: string;
  payment_terms: 'cash' | 'credit';
  payment_status: 'unpaid' | 'partial' | 'paid';
  total_amount: number;
  paid_total: number;
  purchased_at: string;
  total_count: number;
}

interface SupplierRow {
  id: string;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  is_active: boolean;
}

interface CashAccountOption {
  id: string;
  name: string;
  account_type: string;
}

interface WarehouseOption {
  id: string;
  name: string;
}

interface PurchaseLineDraft {
  product: PickedProduct | null;
  quantity_ordered: string;
  unit_cost: string;
}

interface AdditionalCostDraft {
  label: string;
  amount: string;
  notes: string;
  file: File | null;
}

interface AttachmentDraft {
  label: string;
  file: File;
}

interface PurchaseDetailPayload {
  purchase: {
    id: string;
    purchase_number: string;
    supplier_name: string;
    batch_label: string | null;
    status: string;
    payment_terms: string;
    payment_status: string;
    subtotal: number;
    additional_costs_total: number;
    total_amount: number;
    landed_total: number;
    purchased_at: string;
    notes: string | null;
  };
  paid_total: number;
  items: {
    id: string;
    product_id: string;
    sku: string;
    name: string;
    quantity_ordered: number;
    unit_cost: number;
    allocated_extra_unit_cost: number;
    landed_unit_cost: number;
    line_total: number;
    quantity_dispatched: number;
    quantity_accepted: number;
  }[];
  additional_costs: {
    id: string;
    label: string;
    amount: number;
    receipt_storage_path: string | null;
    notes: string | null;
    incurred_at: string;
  }[];
  attachments: {
    id: string;
    label: string | null;
    storage_path: string;
    created_at: string;
  }[];
  shipments: {
    id: string;
    status: string;
    warehouse_name: string;
    dispatched_at: string | null;
    notes: string | null;
  }[];
  receipts: {
    id: string;
    receipt_number: string;
    status: string;
    received_at: string;
    closed_at: string | null;
  }[];
  payments: {
    id: string;
    amount: number;
    payment_method: string;
    reference_code: string | null;
    paid_at: string;
  }[];
}

const PAGE_SIZE = 15;

export function PurchasesPage() {
  const { activeBusiness, hasAnyPermission, hasPermission, isOnline } = useAuth();
  const [tab, setTab] = useState<'purchases' | 'suppliers'>('purchases');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(0);

  const [purchases, setPurchases] = useState<PurchaseListRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [cashAccounts, setCashAccounts] = useState<CashAccountOption[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [lastDispatchedShipmentId, setLastDispatchedShipmentId] = useState<string | null>(null);

  // Nueva compra
  const [newPurchaseOpen, setNewPurchaseOpen] = useState(false);
  const [purSupplierId, setPurSupplierId] = useState('');
  const [purTerms, setPurTerms] = useState<'cash' | 'credit'>('cash');
  const [purDate, setPurDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [purBatchLabel, setPurBatchLabel] = useState('');
  const [purNotes, setPurNotes] = useState('');
  const [purLines, setPurLines] = useState<PurchaseLineDraft[]>([{ product: null, quantity_ordered: '1', unit_cost: '0' }]);
  const [purExtraCosts, setPurExtraCosts] = useState<AdditionalCostDraft[]>([]);
  const [purAttachments, setPurAttachments] = useState<AttachmentDraft[]>([]);
  const [creatingPurchase, setCreatingPurchase] = useState(false);

  // Proveedor inline dentro de Nueva Compra
  const [inlineSupOpen, setInlineSupOpen] = useState(false);
  const [inlineSupName, setInlineSupName] = useState('');
  const [inlineSupPhone, setInlineSupPhone] = useState('');

  // Detalle de compra
  const [detail, setDetail] = useState<PurchaseDetailPayload | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payCashAccountId, setPayCashAccountId] = useState('');
  const [payRef, setPayRef] = useState('');

  // Gastos adicionales y boletas editables en Detalle de Compra
  const [newCostLabel, setNewCostLabel] = useState('');
  const [newCostAmount, setNewCostAmount] = useState('');
  const [newCostNotes, setNewCostNotes] = useState('');
  const [newCostFile, setNewCostFile] = useState<File | null>(null);
  const [editingCostId, setEditingCostId] = useState<string | null>(null);
  const [savingCost, setSavingCost] = useState(false);
  const [newAttLabel, setNewAttLabel] = useState('');
  const [uploadingAtt, setUploadingAtt] = useState(false);

  const [shipWarehouseId, setShipWarehouseId] = useState('');
  const [shipQtys, setShipQtys] = useState<Record<string, string>>({});
  const [shipOpen, setShipOpen] = useState(false);

  // Form proveedor en tab Proveedores
  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supContact, setSupContact] = useState('');

  const canRead = hasAnyPermission(['purchases.read', 'purchases.write']);
  const canWrite = hasPermission('purchases.write');
  const canPaySupplier = hasPermission('supplier_payments.write');
  const canDispatch = hasPermission('shipments.write');

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(searchInput);
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadLookups = useCallback(async () => {
    if (!activeBusiness || !canRead) return;
    const bizId = activeBusiness.business_id;
    const [supRes, whRes, caRes] = await Promise.all([
      supabase.from('suppliers').select('id, name, contact_name, phone, email, address, is_active').eq('business_id', bizId).order('name'),
      supabase.from('warehouses').select('id, name').eq('business_id', bizId).eq('is_active', true).order('is_default', { ascending: false }),
      canPaySupplier
        ? supabase.from('cash_accounts').select('id, name, account_type').eq('business_id', bizId).eq('is_active', true).order('name')
        : Promise.resolve({ data: [], error: null }),
    ]);
    setSuppliers((supRes.data ?? []) as SupplierRow[]);
    setWarehouses((whRes.data ?? []) as WarehouseOption[]);
    setCashAccounts((caRes.data ?? []) as CashAccountOption[]);
  }, [activeBusiness, canPaySupplier, canRead]);

  const loadPurchases = useCallback(async () => {
    if (!activeBusiness || !canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { data, error: pErr } = await supabase.rpc('list_purchases_paginated', {
        p_business_id: activeBusiness.business_id,
        p_query: debouncedQuery,
        p_status: statusFilter || null,
        p_limit: PAGE_SIZE,
        p_offset: page * PAGE_SIZE,
      });
      if (pErr) throw pErr;
      const list = (data ?? []) as PurchaseListRow[];
      setPurchases(list);
      setTotalCount(list[0]?.total_count ? Number(list[0].total_count) : 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando compras.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, canRead, debouncedQuery, page, statusFilter]);

  useEffect(() => {
    void loadLookups();
  }, [loadLookups]);

  useEffect(() => {
    void loadPurchases();
  }, [loadPurchases]);

  if (!canRead) return <ForbiddenState />;

  const openDetail = async (purchaseId: string) => {
    if (!activeBusiness) return;
    const { data, error: dErr } = await supabase.rpc('get_purchase_detail', {
      p_business_id: activeBusiness.business_id,
      p_purchase_id: purchaseId,
    });
    if (dErr) {
      setError(dErr.message);
      return;
    }
    const payload = data as PurchaseDetailPayload;
    setDetail(payload);
    setPayAmount(String(Math.max(0, Number(payload.purchase.total_amount) - Number(payload.paid_total))));
    setPayCashAccountId(cashAccounts[0]?.id ?? '');
    setPayRef('');
    setShipWarehouseId(warehouses[0]?.id ?? '');
    const initQtys: Record<string, string> = {};
    for (const it of payload.items) {
      const rem = Math.max(0, Number(it.quantity_ordered) - Number(it.quantity_dispatched));
      if (rem > 0) initQtys[it.id] = String(rem);
    }
    setShipQtys(initQtys);
    setShipOpen(false);
  };

  const handleInlineCreateSupplier = async () => {
    if (!activeBusiness || !isOnline || !canWrite || !inlineSupName.trim()) return;
    setError(null);
    const { data: newSupId, error: sErr } = await supabase.rpc('upsert_supplier', {
      p_business_id: activeBusiness.business_id,
      p_name: inlineSupName.trim(),
      p_phone: inlineSupPhone.trim() || null,
    });
    if (sErr) {
      setError(sErr.message);
      return;
    }
    setInlineSupName('');
    setInlineSupPhone('');
    setInlineSupOpen(false);
    await loadLookups();
    if (newSupId) setPurSupplierId(newSupId as string);
  };

  const handleCreatePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canWrite) return;
    setError(null);
    setFeedback(null);
    setCreatingPurchase(true);
    try {
      if (!purSupplierId) throw new Error('Selecciona o crea un proveedor primero.');
      const validLines = purLines
        .filter((l) => l.product && Number(l.quantity_ordered) > 0)
        .map((l) => ({
          product_id: l.product!.id,
          quantity_ordered: Number(l.quantity_ordered),
          unit_cost: Number(l.unit_cost || 0),
        }));
      if (validLines.length === 0) throw new Error('Agrega al menos una línea con producto válido.');

      const batchKey = crypto.randomUUID();

      // Subir fotos opcionales de gastos adicionales
      const preparedCosts: { label: string; amount: number; receipt_storage_path: string | null; notes: string | null }[] = [];
      for (const ec of purExtraCosts) {
        if (!ec.label.trim() && !ec.amount) continue;
        if (!ec.label.trim()) throw new Error('Cada gasto adicional debe tener una etiqueta (ej. Taxi, Envío, Comida).');
        let receiptPath: string | null = null;
        if (ec.file) {
          receiptPath = await uploadPrivateBusinessFile({
            businessId: activeBusiness.business_id,
            folder: 'expenses',
            entityId: batchKey,
            file: ec.file,
          });
        }
        preparedCosts.push({
          label: ec.label.trim(),
          amount: Number(ec.amount || 0),
          receipt_storage_path: receiptPath,
          notes: ec.notes.trim() || null,
        });
      }

      // Subir boletas/comprobantes adjuntos de la compra
      const preparedAttachments: { label: string | null; storage_path: string }[] = [];
      for (const att of purAttachments) {
        const storagePath = await uploadPrivateBusinessFile({
          businessId: activeBusiness.business_id,
          folder: 'receipts',
          entityId: batchKey,
          file: att.file,
        });
        preparedAttachments.push({
          label: att.label.trim() || att.file.name,
          storage_path: storagePath,
        });
      }

      const purchasedAtIso = purDate ? `${purDate}T12:00:00-05:00` : new Date().toISOString();

      const { data: purId, error: cErr } = await supabase.rpc('create_purchase', {
        p_business_id: activeBusiness.business_id,
        p_supplier_id: purSupplierId,
        p_payment_terms: purTerms,
        p_notes: purNotes.trim() || null,
        p_items: validLines,
        p_idempotency_key: createIdempotencyKey('pur'),
        p_purchased_at: purchasedAtIso,
        p_batch_label: purBatchLabel.trim() || null,
        p_additional_costs: preparedCosts,
        p_attachments: preparedAttachments,
      });
      if (cErr) throw cErr;
      setNewPurchaseOpen(false);
      setFeedback('Lote de compra creado con costos prorrateados. Puedes editar gastos, adjuntar boletas o despachar desde el detalle.');
      await loadPurchases();
      if (purId) await openDetail(purId as string);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la compra.');
    } finally {
      setCreatingPurchase(false);
    }
  };

  const handleSaveDetailAdditionalCost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !detail || !isOnline || !canWrite || !newCostLabel.trim()) return;
    setSavingCost(true);
    setError(null);
    try {
      let receiptPath: string | null = null;
      if (newCostFile) {
        receiptPath = await uploadPrivateBusinessFile({
          businessId: activeBusiness.business_id,
          folder: 'expenses',
          entityId: detail.purchase.id,
          file: newCostFile,
        });
      }
      const { error: cErr } = await supabase.rpc('save_purchase_additional_cost', {
        p_business_id: activeBusiness.business_id,
        p_purchase_id: detail.purchase.id,
        p_label: newCostLabel.trim(),
        p_amount: Number(newCostAmount || 0),
        p_cost_id: editingCostId,
        p_receipt_storage_path: receiptPath,
        p_notes: newCostNotes.trim() || null,
      });
      if (cErr) throw cErr;
      setNewCostLabel('');
      setNewCostAmount('');
      setNewCostNotes('');
      setNewCostFile(null);
      setEditingCostId(null);
      setFeedback('Gasto adicional guardado. Costos mínimos de los productos recalculados automáticamente.');
      await openDetail(detail.purchase.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el gasto adicional.');
    } finally {
      setSavingCost(false);
    }
  };

  const handleDeleteDetailAdditionalCost = async (costId: string) => {
    if (!activeBusiness || !detail || !isOnline || !canWrite) return;
    setError(null);
    const { error: dErr } = await supabase.rpc('delete_purchase_additional_cost', {
      p_business_id: activeBusiness.business_id,
      p_purchase_id: detail.purchase.id,
      p_cost_id: costId,
    });
    if (dErr) {
      setError(dErr.message);
      return;
    }
    setFeedback('Gasto adicional eliminado y costos recalculados.');
    await openDetail(detail.purchase.id);
  };

  const handleUploadDetailAttachment = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeBusiness || !detail || !isOnline || !canWrite) return;
    setUploadingAtt(true);
    setError(null);
    try {
      for (const file of Array.from(files)) {
        const storagePath = await uploadPrivateBusinessFile({
          businessId: activeBusiness.business_id,
          folder: 'receipts',
          entityId: detail.purchase.id,
          file,
        });
        const { error: aErr } = await supabase.rpc('add_purchase_attachment', {
          p_business_id: activeBusiness.business_id,
          p_purchase_id: detail.purchase.id,
          p_storage_path: storagePath,
          p_label: newAttLabel.trim() || file.name,
        });
        if (aErr) throw aErr;
      }
      setNewAttLabel('');
      setFeedback('Boleta(s) adjuntada(s) correctamente.');
      await openDetail(detail.purchase.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo adjuntar la boleta.');
    } finally {
      setUploadingAtt(false);
    }
  };

  const handleDeleteDetailAttachment = async (attachmentId: string) => {
    if (!activeBusiness || !detail || !isOnline || !canWrite) return;
    const { error: dErr } = await supabase.rpc('delete_purchase_attachment', {
      p_business_id: activeBusiness.business_id,
      p_purchase_id: detail.purchase.id,
      p_attachment_id: attachmentId,
    });
    if (dErr) {
      setError(dErr.message);
      return;
    }
    await openDetail(detail.purchase.id);
  };

  const handleOpenSignedFile = async (storagePath: string) => {
    const url = await createSignedFileUrl(storagePath, 300);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handlePaySupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !detail || !isOnline || !canPaySupplier) return;
    setError(null);
    const acc = cashAccounts.find((c) => c.id === payCashAccountId);
    const { error: payErr } = await supabase.rpc('record_supplier_payment', {
      p_business_id: activeBusiness.business_id,
      p_purchase_id: detail.purchase.id,
      p_cash_account_id: payCashAccountId,
      p_amount: Number(payAmount),
      p_payment_method: acc?.account_type ?? 'cash',
      p_reference_code: payRef.trim() || null,
      p_idempotency_key: createIdempotencyKey('spay'),
    });
    if (payErr) {
      setError(payErr.message);
      return;
    }
    setFeedback('Pago a proveedor registrado en caja.');
    await openDetail(detail.purchase.id);
    void loadPurchases();
  };

  const handleDispatchShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !detail || !isOnline || !canDispatch) return;
    setError(null);
    const items = Object.entries(shipQtys)
      .map(([purchase_item_id, q]) => ({ purchase_item_id, quantity_dispatched: Number(q) }))
      .filter((x) => x.quantity_dispatched > 0);
    if (items.length === 0) {
      setError('Ingresa al menos una cantidad a despachar.');
      return;
    }
    const { data: shipId, error: sErr } = await supabase.rpc('create_and_dispatch_shipment', {
      p_business_id: activeBusiness.business_id,
      p_purchase_id: detail.purchase.id,
      p_warehouse_id: shipWarehouseId,
      p_items: items,
      p_idempotency_key: createIdempotencyKey('ship'),
    });
    if (sErr) {
      setError(sErr.message);
      return;
    }
    setLastDispatchedShipmentId((shipId as string) ?? null);
    setFeedback('Envío despachado correctamente.');
    setShipOpen(false);
    await openDetail(detail.purchase.id);
    void loadPurchases();
  };

  const handleCreateSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canWrite || !supName.trim()) return;
    const { error: sErr } = await supabase.rpc('upsert_supplier', {
      p_business_id: activeBusiness.business_id,
      p_name: supName.trim(),
      p_contact_name: supContact.trim() || null,
      p_phone: supPhone.trim() || null,
    });
    if (sErr) {
      setError(sErr.message);
      return;
    }
    setSupName('');
    setSupContact('');
    setSupPhone('');
    setFeedback('Proveedor guardado.');
    void loadLookups();
  };

  const landedPreview = calculatePurchaseLandedCosts(
    purLines.map((l) => ({
      quantity: Number(l.quantity_ordered || 0),
      unitCost: Number(l.unit_cost || 0),
    })),
    purExtraCosts.map((c) => ({
      label: c.label,
      amount: Number(c.amount || 0),
    }))
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Proveedores y Compras</h1>
          <p className="text-sm text-slate-500">
            Registra lotes de compra con fecha, gastos adicionales (envío, taxi, comida) y boletas adjuntas.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={tab === 'purchases' ? 'primary' : 'outline'} onClick={() => setTab('purchases')}>
            Compras
          </Button>
          <Button size="sm" variant={tab === 'suppliers' ? 'primary' : 'outline'} onClick={() => setTab('suppliers')}>
            Proveedores ({suppliers.length})
          </Button>
          {canWrite && tab === 'purchases' ? (
            <Button
              size="sm"
              disabled={!isOnline}
              onClick={() => {
                setPurSupplierId(suppliers.find((s) => s.is_active)?.id ?? '');
                setPurTerms('cash');
                setPurDate(new Date().toISOString().slice(0, 10));
                setPurBatchLabel('');
                setPurNotes('');
                setPurLines([{ product: null, quantity_ordered: '1', unit_cost: '0' }]);
                setPurExtraCosts([]);
                setPurAttachments([]);
                setInlineSupOpen(false);
                setNewPurchaseOpen(true);
              }}
            >
              <Plus className="h-4 w-4" />
              Nueva compra
            </Button>
          ) : null}
        </div>
      </div>

      {feedback ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          <span>{feedback}</span>
          {lastDispatchedShipmentId ? (
            <Link
              to={`/recepciones?shipmentId=${lastDispatchedShipmentId}`}
              className="font-semibold underline"
            >
              Ir a contar / recibir ahora →
            </Link>
          ) : null}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void loadPurchases()} /> : null}

      {tab === 'purchases' ? (
        <>
          <Card>
            <CardContent className="flex flex-col gap-3 pt-4 md:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
                <Input
                  className="pl-9"
                  placeholder="Buscar por número de compra o proveedor..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
              </div>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(0);
                }}
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm"
              >
                <option value="">Todos los estados</option>
                <option value="draft">Borrador</option>
                <option value="sent">Enviada</option>
                <option value="partially_received">Parcialmente recibida</option>
                <option value="received">Recibida</option>
                <option value="cancelled">Cancelada</option>
              </select>
            </CardContent>
          </Card>

          {loading ? (
            <LoadingState message="Cargando compras..." />
          ) : purchases.length === 0 ? (
            <EmptyState
              title="Sin compras registradas"
              description="Registra una compra a proveedor para despachar y recibir inventario."
            />
          ) : (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Compras ({totalCount})</CardTitle>
                  <CardDescription>Total y saldo pagado en PEN</CardDescription>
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
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 text-xs text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Número</th>
                      <th className="py-2 pr-3">Proveedor</th>
                      <th className="py-2 pr-3">Fecha</th>
                      <th className="py-2 pr-3">Estado</th>
                      <th className="py-2 pr-3">Pago</th>
                      <th className="py-2 pr-3 text-right">Total</th>
                      <th className="py-2 pr-3 text-right">Pagado</th>
                      <th className="py-2 text-right">Detalle</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {purchases.map((pu) => (
                      <tr key={pu.id}>
                        <td className="py-2.5 pr-3 font-mono text-xs font-semibold">{pu.purchase_number}</td>
                        <td className="py-2.5 pr-3">{pu.supplier_name}</td>
                        <td className="py-2.5 pr-3 text-xs text-slate-500">{formatLimaDateTime(pu.purchased_at)}</td>
                        <td className="py-2.5 pr-3">
                          <Badge variant={pu.status === 'received' ? 'success' : pu.status === 'cancelled' ? 'danger' : 'info'}>
                            {pu.status}
                          </Badge>
                        </td>
                        <td className="py-2.5 pr-3">
                          <Badge variant={pu.payment_status === 'paid' ? 'success' : pu.payment_status === 'partial' ? 'warning' : 'default'}>
                            {pu.payment_terms === 'credit' ? 'Crédito' : 'Contado'} · {pu.payment_status}
                          </Badge>
                        </td>
                        <td className="py-2.5 pr-3 text-right font-medium">{formatPEN(pu.total_amount)}</td>
                        <td className="py-2.5 pr-3 text-right text-slate-600">{formatPEN(pu.paid_total)}</td>
                        <td className="py-2.5 text-right">
                          <Button size="sm" variant="outline" onClick={() => void openDetail(pu.id)}>
                            Ver / Gestionar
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
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Proveedores</CardTitle>
            </CardHeader>
            <CardContent>
              {suppliers.length === 0 ? (
                <EmptyState title="Sin proveedores" description="Agrega un proveedor para registrar compras." />
              ) : (
                <ul className="space-y-2">
                  {suppliers.map((s) => (
                    <li key={s.id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm">
                      <div>
                        <p className="font-medium text-slate-900">{s.name}</p>
                        <p className="text-xs text-slate-500">
                          {[s.contact_name, s.phone].filter(Boolean).join(' · ') || 'Sin contacto'}
                        </p>
                      </div>
                      <Badge variant={s.is_active ? 'success' : 'default'}>{s.is_active ? 'Activo' : 'Inactivo'}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {canWrite ? (
            <Card>
              <CardHeader>
                <CardTitle>Nuevo proveedor</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleCreateSupplier} className="space-y-3">
                  <Input placeholder="Razón social / nombre *" value={supName} onChange={(e) => setSupName(e.target.value)} />
                  <Input placeholder="Contacto" value={supContact} onChange={(e) => setSupContact(e.target.value)} />
                  <Input placeholder="Teléfono" value={supPhone} onChange={(e) => setSupPhone(e.target.value)} />
                  <Button type="submit" className="w-full" disabled={!isOnline || !supName.trim()}>
                    Guardar proveedor
                  </Button>
                </form>
              </CardContent>
            </Card>
          ) : null}
        </div>
      )}

      {/* Modal Nueva Compra (con proveedor inline y ProductPicker) */}
      {newPurchaseOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleCreatePurchase} className="max-h-[92vh] w-full max-w-3xl space-y-4 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-lg font-semibold text-slate-900">Nueva compra a proveedor</h2>
              <button type="button" onClick={() => setNewPurchaseOpen(false)} className="rounded p-1 text-slate-500">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-700">Proveedor *</label>
                  <button
                    type="button"
                    onClick={() => setInlineSupOpen((v) => !v)}
                    className="text-xs font-semibold text-slate-900 underline"
                  >
                    {inlineSupOpen ? 'Cancelar' : '+ Nuevo proveedor'}
                  </button>
                </div>
                <select
                  value={purSupplierId}
                  onChange={(e) => setPurSupplierId(e.target.value)}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="">Selecciona un proveedor...</option>
                  {suppliers.filter((s) => s.is_active).map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Condición de pago</label>
                <select
                  value={purTerms}
                  onChange={(e) => setPurTerms(e.target.value as 'cash' | 'credit')}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="cash">Contado</option>
                  <option value="credit">Crédito (genera CxP)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Fecha de compra *</label>
                <Input type="date" value={purDate} onChange={(e) => setPurDate(e.target.value)} />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Etiqueta de lote (opcional)</label>
                <Input
                  placeholder="Ej. Lote Lima Centro / Viaje 15 Dic"
                  value={purBatchLabel}
                  onChange={(e) => setPurBatchLabel(e.target.value)}
                />
              </div>
            </div>

            {inlineSupOpen ? (
              <div className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
                <Input
                  className="h-9"
                  placeholder="Nombre del proveedor *"
                  value={inlineSupName}
                  onChange={(e) => setInlineSupName(e.target.value)}
                />
                <Input
                  className="h-9"
                  placeholder="Teléfono (opcional)"
                  value={inlineSupPhone}
                  onChange={(e) => setInlineSupPhone(e.target.value)}
                />
                <Button type="button" size="sm" disabled={!isOnline || !inlineSupName.trim()} onClick={() => void handleInlineCreateSupplier()}>
                  Guardar y usar
                </Button>
              </div>
            ) : null}

            {/* Barra de líneas */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-800">
                  Líneas de compra (busca, escanea o crea productos nuevos sin salir)
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setPurLines((prev) => [...prev, { product: null, quantity_ordered: '1', unit_cost: '0' }])
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                  Agregar línea
                </Button>
              </div>

              {purLines.map((line, idx) => (
                <div key={idx} className="grid gap-2 rounded-lg border border-slate-200 p-2 sm:grid-cols-12">
                  <div className="sm:col-span-6">
                    <ProductPicker
                      selected={line.product}
                      priceMode="cost"
                      context="purchase"
                      initialReferenceCost={Number(line.unit_cost) > 0 ? Number(line.unit_cost) : undefined}
                      onSelect={(prod) =>
                        setPurLines((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? {
                                  ...row,
                                  product: prod,
                                  unit_cost:
                                    prod.reference_cost > 0
                                      ? String(prod.reference_cost)
                                      : row.unit_cost,
                                }
                              : row
                          )
                        )
                      }
                    />
                  </div>
                  <Input
                    type="number"
                    step="0.001"
                    min="0.001"
                    placeholder="Cant."
                    value={line.quantity_ordered}
                    onChange={(e) =>
                      setPurLines((prev) => prev.map((row, i) => (i === idx ? { ...row, quantity_ordered: e.target.value } : row)))
                    }
                    className="h-9 sm:col-span-2"
                  />
                  <Input
                    type="number"
                    step="0.0001"
                    min="0"
                    placeholder="Costo u."
                    value={line.unit_cost}
                    onChange={(e) =>
                      setPurLines((prev) => prev.map((row, i) => (i === idx ? { ...row, unit_cost: e.target.value } : row)))
                    }
                    className="h-9 sm:col-span-3"
                  />
                  <button
                    type="button"
                    onClick={() => setPurLines((prev) => prev.filter((_, i) => i !== idx))}
                    className="flex items-center justify-center text-slate-400 hover:text-rose-600 sm:col-span-1"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                  {landedPreview.lines[idx] && landedPreview.additionalCostsTotal > 0 ? (
                    <p className="text-[11px] text-slate-500 sm:col-span-12">
                      Costo real con gastos (mínimo):{' '}
                      <strong className="text-slate-800">{formatPEN(landedPreview.lines[idx].landedUnitCost)}</strong>{' '}
                      <span className="text-slate-400">
                        (+{formatPEN(landedPreview.lines[idx].allocatedExtraUnitCost)} de gastos por unidad)
                      </span>
                    </p>
                  ) : null}
                </div>
              ))}
            </div>

            {/* Gastos adicionales del lote (editables también después) */}
            <div className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-slate-800">
                    Gastos adicionales del lote (movilidad, envío, taxi, comida, etc.)
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Se suman al costo mínimo de los productos. También podrás agregar o editar gastos después.
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setPurExtraCosts((prev) => [...prev, { label: '', amount: '', notes: '', file: null }])
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                  Agregar gasto
                </Button>
              </div>

              {purExtraCosts.map((ec, idx) => (
                <div key={idx} className="grid gap-2 rounded-lg bg-slate-50 p-2 sm:grid-cols-12">
                  <Input
                    className="h-8 text-xs sm:col-span-4"
                    placeholder="Etiqueta (Ej. Taxi, Envío, Comida)"
                    value={ec.label}
                    onChange={(e) =>
                      setPurExtraCosts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item))
                      )
                    }
                  />
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    className="h-8 text-xs sm:col-span-3"
                    placeholder="Monto PEN"
                    value={ec.amount}
                    onChange={(e) =>
                      setPurExtraCosts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, amount: e.target.value } : item))
                      )
                    }
                  />
                  <label className="flex h-8 cursor-pointer items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2 text-[11px] text-slate-700 hover:bg-slate-100 sm:col-span-4">
                    <Camera className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{ec.file ? ec.file.name : 'Foto opcional'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0] ?? null;
                        setPurExtraCosts((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, file: f } : item))
                        );
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => setPurExtraCosts((prev) => prev.filter((_, i) => i !== idx))}
                    className="flex items-center justify-center text-slate-400 hover:text-rose-600 sm:col-span-1"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>

            {/* Boletas / comprobantes adjuntos (una o varias) */}
            <div className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-800">
                  Boletas / facturas adjuntas ({purAttachments.length})
                </p>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
                  <Paperclip className="h-3.5 w-3.5" />
                  Adjuntar foto(s) de boleta
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      const files = Array.from(e.target.files ?? []);
                      if (files.length > 0) {
                        setPurAttachments((prev) => [
                          ...prev,
                          ...files.map((file) => ({ label: file.name, file })),
                        ]);
                      }
                    }}
                  />
                </label>
              </div>
              {purAttachments.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {purAttachments.map((att, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700"
                    >
                      <Receipt className="h-3.5 w-3.5 text-slate-500" />
                      <span className="max-w-[180px] truncate">{att.label}</span>
                      <button
                        type="button"
                        onClick={() => setPurAttachments((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-rose-600"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="grid gap-2 rounded-xl bg-slate-50 px-4 py-3 text-xs sm:grid-cols-3">
              <div>
                <p className="text-slate-500">Productos (proveedor)</p>
                <p className="text-sm font-semibold text-slate-900">{formatPEN(landedPreview.itemsSubtotal)}</p>
              </div>
              <div>
                <p className="text-slate-500">Gastos adicionales</p>
                <p className="text-sm font-semibold text-slate-900">{formatPEN(landedPreview.additionalCostsTotal)}</p>
              </div>
              <div>
                <p className="text-slate-500">Total real del lote</p>
                <p className="text-sm font-bold text-slate-950">{formatPEN(landedPreview.landedTotal)}</p>
              </div>
            </div>

            <Input placeholder="Notas (opcional)" value={purNotes} onChange={(e) => setPurNotes(e.target.value)} />

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setNewPurchaseOpen(false)}>Cancelar</Button>
              <Button type="submit" disabled={!isOnline || creatingPurchase}>
                {creatingPurchase ? 'Guardando lote...' : 'Crear compra'}
              </Button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Modal Detalle de Compra (Pagos y Despacho) */}
      {detail ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-3xl space-y-5 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  {detail.purchase.purchase_number} · {detail.purchase.supplier_name}
                  {detail.purchase.batch_label ? (
                    <span className="ml-2 text-sm font-normal text-slate-500">({detail.purchase.batch_label})</span>
                  ) : null}
                </h2>
                <p className="text-xs text-slate-500">
                  Fecha: {formatLimaDateTime(detail.purchase.purchased_at)} · Productos: {formatPEN(detail.purchase.total_amount)} · Gastos extra: {formatPEN(detail.purchase.additional_costs_total ?? 0)} · <strong>Total lote: {formatPEN(detail.purchase.landed_total ?? detail.purchase.total_amount)}</strong>
                </p>
                <p className="text-xs text-slate-500">
                  Pagado a proveedor: {formatPEN(detail.paid_total)} · Saldo proveedor: {formatPEN(Math.max(0, Number(detail.purchase.total_amount) - Number(detail.paid_total)))}
                </p>
              </div>
              <button type="button" onClick={() => setDetail(null)} className="rounded p-1 text-slate-500">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="overflow-x-auto">
              <h3 className="mb-2 text-xs font-semibold uppercase text-slate-500">Líneas y costo mínimo aterrizado</h3>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-1.5 pr-3">Producto</th>
                    <th className="py-1.5 pr-3 text-right">Ordenado</th>
                    <th className="py-1.5 pr-3 text-right">Despachado</th>
                    <th className="py-1.5 pr-3 text-right">Aceptado</th>
                    <th className="py-1.5 pr-3 text-right">Costo compra</th>
                    <th className="py-1.5 pr-3 text-right">+ Gastos u.</th>
                    <th className="py-1.5 pr-3 text-right">Mínimo real</th>
                    <th className="py-1.5 text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {detail.items.map((it) => (
                    <tr key={it.id}>
                      <td className="py-2 pr-3 font-medium">{it.name} <span className="font-mono text-slate-400">{it.sku}</span></td>
                      <td className="py-2 pr-3 text-right">{Number(it.quantity_ordered)}</td>
                      <td className="py-2 pr-3 text-right">{Number(it.quantity_dispatched)}</td>
                      <td className="py-2 pr-3 text-right font-semibold text-emerald-700">{Number(it.quantity_accepted)}</td>
                      <td className="py-2 pr-3 text-right">{formatPEN(it.unit_cost)}</td>
                      <td className="py-2 pr-3 text-right text-slate-500">+{formatPEN(it.allocated_extra_unit_cost ?? 0)}</td>
                      <td className="py-2 pr-3 text-right font-semibold text-slate-900">{formatPEN(it.landed_unit_cost ?? it.unit_cost)}</td>
                      <td className="py-2 text-right font-medium">{formatPEN(it.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Gastos adicionales editables del lote */}
            <div className="space-y-3 rounded-xl border border-slate-200 p-4">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-slate-900">
                  Gastos adicionales ({detail.additional_costs?.length ?? 0}) · {formatPEN(detail.purchase.additional_costs_total ?? 0)}
                </p>
                <span className="text-[11px] text-slate-500">Editables en cualquier momento (recalculan mínimo)</span>
              </div>

              {(detail.additional_costs ?? []).length > 0 ? (
                <ul className="space-y-1.5 text-xs">
                  {detail.additional_costs.map((ac) => (
                    <li key={ac.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
                      <div>
                        <span className="font-semibold text-slate-900">{ac.label}</span>
                        {ac.notes ? <span className="ml-1.5 text-slate-500">· {ac.notes}</span> : null}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">{formatPEN(ac.amount)}</span>
                        {ac.receipt_storage_path ? (
                          <button
                            type="button"
                            onClick={() => void handleOpenSignedFile(ac.receipt_storage_path!)}
                            className="inline-flex items-center gap-1 text-slate-600 underline hover:text-slate-900"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Foto
                          </button>
                        ) : null}
                        {canWrite ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCostId(ac.id);
                                setNewCostLabel(ac.label);
                                setNewCostAmount(String(ac.amount));
                                setNewCostNotes(ac.notes ?? '');
                                setNewCostFile(null);
                              }}
                              className="text-slate-600 underline hover:text-slate-900"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteDetailAdditionalCost(ac.id)}
                              className="text-rose-500 hover:text-rose-700"
                              aria-label="Eliminar gasto"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-slate-500">Sin gastos adicionales registrados aún.</p>
              )}

              {canWrite ? (
                <form onSubmit={handleSaveDetailAdditionalCost} className="grid gap-2 border-t border-slate-100 pt-3 sm:grid-cols-12">
                  <Input
                    className="h-8 text-xs sm:col-span-4"
                    placeholder="Etiqueta (Taxi, Envío, Comida...)"
                    value={newCostLabel}
                    onChange={(e) => setNewCostLabel(e.target.value)}
                  />
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    className="h-8 text-xs sm:col-span-2"
                    placeholder="Monto"
                    value={newCostAmount}
                    onChange={(e) => setNewCostAmount(e.target.value)}
                  />
                  <label className="flex h-8 cursor-pointer items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2 text-[11px] text-slate-700 hover:bg-slate-50 sm:col-span-3">
                    <Camera className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{newCostFile ? newCostFile.name : 'Foto opcional'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => setNewCostFile(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  <div className="flex gap-1 sm:col-span-3">
                    <Button type="submit" size="sm" className="h-8 flex-1 text-xs" disabled={!isOnline || savingCost || !newCostLabel.trim()}>
                      {editingCostId ? 'Actualizar' : '+ Agregar'}
                    </Button>
                    {editingCostId ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 px-2 text-xs"
                        onClick={() => {
                          setEditingCostId(null);
                          setNewCostLabel('');
                          setNewCostAmount('');
                          setNewCostNotes('');
                          setNewCostFile(null);
                        }}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    ) : null}
                  </div>
                </form>
              ) : null}
            </div>

            {/* Boletas / comprobantes adjuntos */}
            <div className="space-y-2 rounded-xl border border-slate-200 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-900">
                  Boletas / comprobantes adjuntos ({detail.attachments?.length ?? 0})
                </p>
                {canWrite ? (
                  <div className="flex items-center gap-2">
                    <Input
                      className="h-8 w-40 text-xs"
                      placeholder="Etiqueta (opcional)"
                      value={newAttLabel}
                      onChange={(e) => setNewAttLabel(e.target.value)}
                    />
                    <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
                      <Paperclip className="h-3.5 w-3.5" />
                      {uploadingAtt ? 'Subiendo...' : 'Subir boleta(s)'}
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        disabled={!isOnline || uploadingAtt}
                        className="hidden"
                        onChange={(e) => void handleUploadDetailAttachment(e.target.files)}
                      />
                    </label>
                  </div>
                ) : null}
              </div>
              {(detail.attachments ?? []).length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {detail.attachments.map((att) => (
                    <div
                      key={att.id}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => void handleOpenSignedFile(att.storage_path)}
                        className="inline-flex items-center gap-1 font-medium text-slate-800 underline hover:text-slate-950"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {att.label || 'Boleta adjunta'}
                      </button>
                      {canWrite ? (
                        <button
                          type="button"
                          onClick={() => void handleDeleteDetailAttachment(att.id)}
                          className="text-slate-400 hover:text-rose-600"
                          aria-label="Eliminar boleta"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">Sin boletas adjuntas todavía.</p>
              )}
            </div>

            {canDispatch && !['received', 'cancelled'].includes(detail.purchase.status) ? (
              <div className="rounded-xl border border-slate-200 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Truck className="h-4 w-4" />
                    Envíos / Preparación ({detail.shipments.length})
                  </span>
                  <div className="flex items-center gap-2">
                    {detail.shipments.some((s) => ['dispatched', 'partially_received'].includes(s.status)) ? (
                      <Link
                        to={`/recepciones?shipmentId=${detail.shipments.find((s) => ['dispatched', 'partially_received'].includes(s.status))?.id}`}
                        className="text-xs font-semibold text-slate-900 underline"
                      >
                        Ir a recibir ahora →
                      </Link>
                    ) : null}
                    <Button size="sm" variant="outline" onClick={() => setShipOpen((v) => !v)}>
                      <Send className="h-3.5 w-3.5" />
                      {shipOpen ? 'Ocultar' : 'Registrar despacho'}
                    </Button>
                  </div>
                </div>
                {shipOpen ? (
                  <form onSubmit={handleDispatchShipment} className="mt-3 space-y-3 border-t border-slate-100 pt-3">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">Almacén destino</label>
                      <select
                        value={shipWarehouseId}
                        onChange={(e) => setShipWarehouseId(e.target.value)}
                        className="h-9 w-full rounded border border-slate-300 bg-white px-2 text-xs"
                      >
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>{w.name}</option>
                        ))}
                      </select>
                    </div>
                    {detail.items.map((it) => {
                      const rem = Math.max(0, Number(it.quantity_ordered) - Number(it.quantity_dispatched));
                      if (rem <= 0) return null;
                      return (
                        <div key={it.id} className="flex items-center justify-between gap-3 text-xs">
                          <span>{it.name} (pendiente: {rem})</span>
                          <Input
                            type="number"
                            step="0.001"
                            min="0"
                            max={rem}
                            className="h-8 w-28"
                            value={shipQtys[it.id] ?? '0'}
                            onChange={(e) => setShipQtys((prev) => ({ ...prev, [it.id]: e.target.value }))}
                          />
                        </div>
                      );
                    })}
                    <Button type="submit" size="sm" disabled={!isOnline}>Confirmar despacho</Button>
                  </form>
                ) : null}
              </div>
            ) : null}

            {canPaySupplier && detail.purchase.status !== 'cancelled' && Number(detail.paid_total) < Number(detail.purchase.total_amount) ? (
              <form onSubmit={handlePaySupplier} className="space-y-3 rounded-xl border border-slate-200 p-4">
                <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <CreditCard className="h-4 w-4" />
                  Registrar pago a proveedor
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <select
                    value={payCashAccountId}
                    onChange={(e) => setPayCashAccountId(e.target.value)}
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
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    placeholder="Monto PEN"
                    className="h-9"
                  />
                  <Input
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value)}
                    placeholder="Referencia / operación"
                    className="h-9"
                  />
                </div>
                <Button type="submit" size="sm" disabled={!isOnline || !payCashAccountId}>
                  Registrar pago
                </Button>
              </form>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
