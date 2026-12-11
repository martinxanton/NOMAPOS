import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CreditCard, FileSpreadsheet, Plus, Search, Send, Trash2, Truck, Upload, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { normalizeCompareText, parsePurchaseCsv } from '@/lib/csv';
import { createIdempotencyKey, formatLimaDateTime, formatPEN } from '@/lib/format';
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

interface CsvPreviewItem {
  rowNumber: number;
  name: string;
  quantity: number;
  unitCost: number;
  salePrice: string;
  matchedProduct: PickedProduct | null;
}

interface PurchaseDetailPayload {
  purchase: {
    id: string;
    purchase_number: string;
    supplier_name: string;
    status: string;
    payment_terms: string;
    payment_status: string;
    total_amount: number;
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
    line_total: number;
    quantity_dispatched: number;
    quantity_accepted: number;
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
  const [purNotes, setPurNotes] = useState('');
  const [purLines, setPurLines] = useState<PurchaseLineDraft[]>([{ product: null, quantity_ordered: '1', unit_cost: '0' }]);

  // Proveedor inline dentro de Nueva Compra
  const [inlineSupOpen, setInlineSupOpen] = useState(false);
  const [inlineSupName, setInlineSupName] = useState('');
  const [inlineSupPhone, setInlineSupPhone] = useState('');

  // Importación CSV dentro de Nueva Compra
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvPreview, setCsvPreview] = useState<CsvPreviewItem[]>([]);
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const [csvImporting, setCsvImporting] = useState(false);

  // Detalle de compra
  const [detail, setDetail] = useState<PurchaseDetailPayload | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payCashAccountId, setPayCashAccountId] = useState('');
  const [payRef, setPayRef] = useState('');

  const [shipWarehouseId, setShipWarehouseId] = useState('');
  const [shipQtys, setShipQtys] = useState<Record<string, string>>({});
  const [shipOpen, setShipOpen] = useState(false);

  // Form proveedor en tab Proveedores
  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supContact, setSupContact] = useState('');

  const canRead = hasAnyPermission(['purchases.read', 'purchases.write']);
  const canWrite = hasPermission('purchases.write');
  const canCreateProduct = hasPermission('products.write');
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

  const handleCsvFileSelected = async (file: File | null) => {
    if (!file || !activeBusiness) return;
    setCsvErrors([]);
    setCsvPreview([]);
    const text = await file.text();
    const parsed = parsePurchaseCsv(text);
    setCsvErrors(parsed.errors);
    if (parsed.rows.length === 0) return;

    // Buscar coincidencias existentes por nombre normalizado o SKU
    const { data: catalogRows } = await supabase
      .from('products')
      .select('id, sku, name, sale_price, reference_cost')
      .eq('business_id', activeBusiness.business_id)
      .eq('is_active', true)
      .limit(1000);

    const byName = new Map<string, PickedProduct>();
    const bySku = new Map<string, PickedProduct>();
    for (const p of (catalogRows ?? []) as PickedProduct[]) {
      byName.set(normalizeCompareText(p.name), {
        ...p,
        sale_price: Number(p.sale_price),
        reference_cost: Number(p.reference_cost),
      });
      bySku.set(normalizeCompareText(p.sku), {
        ...p,
        sale_price: Number(p.sale_price),
        reference_cost: Number(p.reference_cost),
      });
    }

    const preview: CsvPreviewItem[] = parsed.rows.map((r) => {
      const key = normalizeCompareText(r.name);
      const matched = byName.get(key) ?? bySku.get(key) ?? null;
      return {
        rowNumber: r.rowNumber,
        name: r.name,
        quantity: r.quantity,
        unitCost: r.unitCost,
        salePrice: r.salePrice !== undefined ? String(r.salePrice) : matched ? String(matched.sale_price) : '0',
        matchedProduct: matched,
      };
    });
    setCsvPreview(preview);
  };

  const handleApplyCsvToPurchase = async () => {
    if (!activeBusiness || !isOnline || csvPreview.length === 0) return;
    const hasNew = csvPreview.some((item) => !item.matchedProduct);
    if (hasNew && !canCreateProduct) {
      setCsvErrors(['Tu rol no tiene permiso products.write para crear automáticamente los productos nuevos del CSV.']);
      return;
    }

    setCsvImporting(true);
    setError(null);
    try {
      const nextLines: PurchaseLineDraft[] = [];
      for (const row of csvPreview) {
        let picked = row.matchedProduct;
        if (!picked) {
          const { data: newProdId, error: saveErr } = await supabase.rpc('save_product', {
            p_business_id: activeBusiness.business_id,
            p_name: row.name,
            p_sale_price: Number(row.salePrice || 0),
            p_reference_cost: row.unitCost,
          });
          if (saveErr) throw new Error(`Fila ${row.rowNumber} (${row.name}): ${saveErr.message}`);
          const { data: created } = await supabase
            .from('products')
            .select('id, sku, name, sale_price, reference_cost')
            .eq('business_id', activeBusiness.business_id)
            .eq('id', newProdId)
            .single();
          picked = {
            id: (created?.id ?? newProdId) as string,
            sku: created?.sku ?? '',
            name: created?.name ?? row.name,
            sale_price: Number(created?.sale_price ?? row.salePrice ?? 0),
            reference_cost: Number(created?.reference_cost ?? row.unitCost),
          };
        }
        nextLines.push({
          product: picked,
          quantity_ordered: String(row.quantity),
          unit_cost: String(row.unitCost),
        });
      }

      setPurLines((prev) => {
        const existingValid = prev.filter((l) => l.product !== null);
        return [...existingValid, ...nextLines];
      });
      setCsvPreview([]);
      setCsvErrors([]);
      setCsvOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error importando productos del CSV.');
    } finally {
      setCsvImporting(false);
    }
  };

  const handleCreatePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canWrite) return;
    setError(null);
    setFeedback(null);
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

      const { data: purId, error: cErr } = await supabase.rpc('create_purchase', {
        p_business_id: activeBusiness.business_id,
        p_supplier_id: purSupplierId,
        p_payment_terms: purTerms,
        p_notes: purNotes.trim() || null,
        p_items: validLines,
        p_idempotency_key: createIdempotencyKey('pur'),
      });
      if (cErr) throw cErr;
      setNewPurchaseOpen(false);
      setFeedback('Compra creada. Puedes registrar pago o despachar envío directamente desde su detalle.');
      await loadPurchases();
      if (purId) await openDetail(purId as string);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la compra.');
    }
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

  const calcPurchaseTotal = () =>
    purLines.reduce((acc, l) => acc + Number(l.quantity_ordered || 0) * Number(l.unit_cost || 0), 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Proveedores y Compras</h1>
          <p className="text-sm text-slate-500">
            Flujo continuo: crea proveedor/productos o importa CSV directo dentro de la compra.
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
                setPurNotes('');
                setPurLines([{ product: null, quantity_ordered: '1', unit_cost: '0' }]);
                setCsvOpen(false);
                setCsvPreview([]);
                setCsvErrors([]);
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

      {/* Modal Nueva Compra (con proveedor inline, ProductPicker e Importar CSV) */}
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

            {/* Barra de líneas + Importar CSV */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-800">
                  Líneas de compra (busca, escanea o crea productos nuevos sin salir)
                </p>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!purSupplierId}
                    title={!purSupplierId ? 'Primero elige un proveedor para habilitar CSV' : 'Importar varios productos por CSV'}
                    onClick={() => setCsvOpen((v) => !v)}
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    Importar CSV
                  </Button>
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
              </div>

              {!purSupplierId ? (
                <p className="text-[11px] text-amber-700">
                  Elige o crea un proveedor primero para habilitar la carga masiva por CSV.
                </p>
              ) : null}

              {/* Panel Importar CSV */}
              {csvOpen && purSupplierId ? (
                <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-slate-700">
                      <p className="font-semibold text-slate-900">Importar productos desde CSV</p>
                      <p>
                        La <strong>primera fila se ignora</strong> (cabecera). Mínimo 3 columnas: <code>nombre, unidades, costo</code> (4ta opcional: <code>precio_venta</code>).
                      </p>
                    </div>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50">
                      <Upload className="h-3.5 w-3.5" />
                      Elegir archivo .csv
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        className="hidden"
                        onChange={(e) => void handleCsvFileSelected(e.target.files?.[0] ?? null)}
                      />
                    </label>
                  </div>

                  {csvErrors.length > 0 ? (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700">
                      {csvErrors.map((err, i) => (
                        <p key={i}>{err}</p>
                      ))}
                    </div>
                  ) : null}

                  {csvPreview.length > 0 ? (
                    <div className="space-y-2">
                      <div className="max-h-52 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                            <tr>
                              <th className="p-2">Producto</th>
                              <th className="p-2">Estado</th>
                              <th className="p-2 text-right">Unid.</th>
                              <th className="p-2 text-right">Costo</th>
                              <th className="p-2 text-right">Precio venta (si nuevo)</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {csvPreview.map((row, idx) => (
                              <tr key={`${row.rowNumber}-${idx}`}>
                                <td className="p-2 font-medium text-slate-900">{row.name}</td>
                                <td className="p-2">
                                  {row.matchedProduct ? (
                                    <Badge variant="success">Existente ({row.matchedProduct.sku})</Badge>
                                  ) : (
                                    <Badge variant="info">Se creará nuevo</Badge>
                                  )}
                                </td>
                                <td className="p-2 text-right">{row.quantity}</td>
                                <td className="p-2 text-right">{formatPEN(row.unitCost)}</td>
                                <td className="p-2 text-right">
                                  {row.matchedProduct ? (
                                    <span className="text-slate-500">{formatPEN(row.matchedProduct.sale_price)}</span>
                                  ) : (
                                    <Input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      className="ml-auto h-7 w-24 text-right text-xs"
                                      value={row.salePrice}
                                      onChange={(e) =>
                                        setCsvPreview((prev) =>
                                          prev.map((item, i) => (i === idx ? { ...item, salePrice: e.target.value } : item))
                                        )
                                      }
                                    />
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="flex justify-end gap-2">
                        <Button type="button" size="sm" variant="outline" onClick={() => { setCsvPreview([]); setCsvErrors([]); }}>
                          Limpiar
                        </Button>
                        <Button type="button" size="sm" disabled={csvImporting || !isOnline} onClick={() => void handleApplyCsvToPurchase()}>
                          {csvImporting ? 'Procesando CSV...' : `Añadir ${csvPreview.length} productos a la compra`}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {purLines.map((line, idx) => (
                <div key={idx} className="grid gap-2 rounded-lg border border-slate-200 p-2 sm:grid-cols-12">
                  <div className="sm:col-span-6">
                    <ProductPicker
                      selected={line.product}
                      priceMode="cost"
                      onSelect={(prod) =>
                        setPurLines((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, product: prod, unit_cost: String(prod.reference_cost ?? row.unit_cost) }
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
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-2.5 text-sm">
              <span>Total estimado de compra:</span>
              <strong>{formatPEN(calcPurchaseTotal())}</strong>
            </div>

            <Input placeholder="Notas (opcional)" value={purNotes} onChange={(e) => setPurNotes(e.target.value)} />

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setNewPurchaseOpen(false)}>Cancelar</Button>
              <Button type="submit" disabled={!isOnline}>Crear compra</Button>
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
                </h2>
                <p className="text-xs text-slate-500">
                  Total: {formatPEN(detail.purchase.total_amount)} · Pagado: {formatPEN(detail.paid_total)} · Saldo: {formatPEN(Math.max(0, Number(detail.purchase.total_amount) - Number(detail.paid_total)))}
                </p>
              </div>
              <button type="button" onClick={() => setDetail(null)} className="rounded p-1 text-slate-500">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase text-slate-500">Líneas</h3>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-1.5 pr-3">Producto</th>
                    <th className="py-1.5 pr-3 text-right">Ordenado</th>
                    <th className="py-1.5 pr-3 text-right">Despachado</th>
                    <th className="py-1.5 pr-3 text-right">Aceptado</th>
                    <th className="py-1.5 pr-3 text-right">Costo u.</th>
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
                      <td className="py-2 text-right font-medium">{formatPEN(it.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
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
