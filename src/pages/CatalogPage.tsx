import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Archive,
  Barcode,
  FolderPlus,
  Package,
  Plus,
  RotateCcw,
  ScanLine,
  Search,
  TrendingUp,
  X,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { formatPEN } from '@/lib/format';
import { createSignedFileUrl } from '@/lib/image';
import { useAuth } from '@/contexts/AuthContext';
import { BarcodeScannerModal } from '@/components/BarcodeScannerModal';
import {
  ProductFormModal,
  type EditableProductData,
  type ProductCodeInput,
  type SavedProductSummary,
} from '@/components/ProductFormModal';
import type { PriceHistoryTarget } from '@/components/ProductPriceHistoryModal';
import { Badge } from '@/components/ui/Badge';

const ProductPriceHistoryModal = lazy(() => import('@/components/ProductPriceHistoryModal'));
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface CategoryRow {
  id: string;
  name: string;
  description: string | null;
  is_active: boolean;
}

interface ProductListRow extends EditableProductData {
  category_name: string | null;
  is_active: boolean;
  physical_qty: number;
  reserved_qty: number;
  available_qty: number;
  primary_image_path: string | null;
  keywords: string[];
  codes_count: number;
  total_count: number;
}

interface ScanLookupResult {
  product_id: string;
  sku: string;
  name: string;
  brand: string | null;
  model: string | null;
  category_name: string | null;
  sale_price: number;
  reference_cost: number;
  is_active: boolean;
  matched_by: string;
  physical_qty: number;
  reserved_qty: number;
  available_qty: number;
  primary_image_path: string | null;
}

const PAGE_SIZE = 15;

export function CatalogPage() {
  const { activeBusiness, hasAnyPermission, hasPermission, isOnline } = useAuth();
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [page, setPage] = useState(0);

  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [products, setProducts] = useState<ProductListRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [justCreated, setJustCreated] = useState<SavedProductSummary | null>(null);

  // Modales
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanResult, setScanResult] = useState<{
    code: string;
    hit: ScanLookupResult | null;
    hitImageUrl: string | null;
  } | null>(null);
  const [attachTargetProductId, setAttachTargetProductId] = useState('');

  const [editorOpen, setEditorOpen] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<PriceHistoryTarget | null>(null);
  const [editingProduct, setEditingProduct] = useState<ProductListRow | null>(null);
  const [initialCode, setInitialCode] = useState<ProductCodeInput | undefined>(undefined);

  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');

  const canRead = hasAnyPermission(['products.read', 'products.write']);
  const canWrite = hasPermission('products.write');
  const canManageTaxonomy = hasPermission('products.taxonomy.manage');

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(searchInput);
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadCategories = useCallback(async () => {
    if (!activeBusiness || !canRead) return;
    const { data, error: cErr } = await supabase
      .from('categories')
      .select('id, name, description, is_active')
      .eq('business_id', activeBusiness.business_id)
      .order('name', { ascending: true });
    if (!cErr) setCategories((data ?? []) as CategoryRow[]);
  }, [activeBusiness, canRead]);

  const loadProducts = useCallback(async () => {
    if (!activeBusiness || !canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { data, error: pErr } = await supabase.rpc('search_products_paginated', {
        p_business_id: activeBusiness.business_id,
        p_query: debouncedQuery,
        p_category_id: categoryFilter || null,
        p_include_archived: includeArchived,
        p_limit: PAGE_SIZE,
        p_offset: page * PAGE_SIZE,
      });
      if (pErr) throw pErr;
      const rows = (data ?? []) as ProductListRow[];
      setProducts(rows);
      setTotalCount(rows[0]?.total_count ? Number(rows[0].total_count) : 0);

      const paths = rows
        .map((r) => r.primary_image_path)
        .filter((p): p is string => Boolean(p));
      if (paths.length > 0) {
        const pairs = await Promise.all(
          paths.map(async (path) => [path, await createSignedFileUrl(path)] as const)
        );
        const map: Record<string, string> = {};
        for (const [k, v] of pairs) {
          if (v) map[k] = v;
        }
        setSignedUrls(map);
      } else {
        setSignedUrls({});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando catálogo.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, canRead, categoryFilter, debouncedQuery, includeArchived, page]);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  if (!canRead) return <ForbiddenState />;

  const openCreateModal = (code?: ProductCodeInput) => {
    setEditingProduct(null);
    setInitialCode(code);
    setEditorOpen(true);
  };

  const openEditModal = (prod: ProductListRow) => {
    setEditingProduct(prod);
    setInitialCode(undefined);
    setEditorOpen(true);
  };

  const handleToggleArchive = async (prod: ProductListRow) => {
    if (!activeBusiness || !isOnline || !canWrite) return;
    const msg = prod.is_active
      ? `¿Archivar "${prod.name}"? No se borrará su historial ni movimientos.`
      : `¿Reactivar "${prod.name}"?`;
    if (!window.confirm(msg)) return;
    const { error: archErr } = await supabase.rpc('archive_product', {
      p_business_id: activeBusiness.business_id,
      p_product_id: prod.id,
      p_is_active: !prod.is_active,
    });
    if (archErr) {
      setError(archErr.message);
      return;
    }
    setFeedback(prod.is_active ? 'Producto archivado.' : 'Producto reactivado.');
    void loadProducts();
  };

  const handleScanDetected = async (code: string) => {
    setScannerOpen(false);
    if (!activeBusiness) return;
    setError(null);
    const { data, error: scanErr } = await supabase.rpc('scan_product_lookup', {
      p_business_id: activeBusiness.business_id,
      p_code: code,
    });
    if (scanErr) {
      setError(scanErr.message);
      return;
    }
    const hit = ((data ?? []) as ScanLookupResult[])[0] ?? null;
    const hitImageUrl = hit?.primary_image_path
      ? await createSignedFileUrl(hit.primary_image_path)
      : null;
    setAttachTargetProductId(products[0]?.id ?? '');
    setScanResult({ code, hit, hitImageUrl });
  };

  const handleAttachUnknownCode = async () => {
    if (!activeBusiness || !scanResult || !attachTargetProductId || !isOnline) return;
    const { error: attErr } = await supabase.rpc('attach_product_code', {
      p_business_id: activeBusiness.business_id,
      p_product_id: attachTargetProductId,
      p_code_type: 'barcode',
      p_code_value: scanResult.code,
    });
    if (attErr) {
      setError(attErr.message);
      return;
    }
    setScanResult(null);
    setFeedback(`Código "${scanResult.code}" asociado al producto.`);
    void loadProducts();
  };

  const handleCreateCategory = async () => {
    if (!activeBusiness || !newCatName.trim() || !isOnline) return;
    const { error: cErr } = await supabase.rpc('upsert_category', {
      p_business_id: activeBusiness.business_id,
      p_name: newCatName.trim(),
      p_description: newCatDesc.trim() || null,
    });
    if (cErr) {
      setError(cErr.message);
      return;
    }
    setNewCatName('');
    setNewCatDesc('');
    setFeedback('Categoría creada.');
    void loadCategories();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Catálogo y Escáner</h1>
          <p className="text-sm text-slate-500">
            SKU autogenerado, códigos múltiples, búsqueda normalizada y sugerencia de duplicados.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setScannerOpen(true)}>
            <ScanLine className="h-4 w-4" />
            Escanear código
          </Button>
          {canManageTaxonomy ? (
            <Button variant="outline" onClick={() => setCatModalOpen(true)}>
              <FolderPlus className="h-4 w-4" />
              Categorías
            </Button>
          ) : null}
          {canWrite ? (
            <Button disabled={!isOnline} onClick={() => openCreateModal()}>
              <Plus className="h-4 w-4" />
              Nuevo producto
            </Button>
          ) : null}
        </div>
      </div>

      {feedback ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          <span>{feedback}</span>
          {justCreated ? (
            <div className="flex gap-2">
              <Link to="/compras" className="font-semibold underline">
                Ir a Compras →
              </Link>
              <Link to="/inventario" className="font-semibold underline">
                Ajustar stock →
              </Link>
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void loadProducts()} /> : null}

      <Card>
        <CardContent className="flex flex-col gap-3 pt-4 md:flex-row md:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
            <Input
              aria-label="Buscar producto"
              className="pl-9"
              placeholder="Buscar por nombre, SKU, código, marca, modelo o keyword..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
          <select
            aria-label="Filtrar por categoría"
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              setPage(0);
            }}
            className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm"
          >
            <option value="">Todas las categorías</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => {
                setIncludeArchived(e.target.checked);
                setPage(0);
              }}
              className="h-4 w-4 accent-slate-900"
            />
            Mostrar archivados
          </label>
        </CardContent>
      </Card>

      {loading ? (
        <LoadingState message="Buscando productos..." />
      ) : products.length === 0 ? (
        <EmptyState
          title="Sin productos que coincidan"
          description="Crea tu primer producto o cambia los filtros de búsqueda."
          action={
            canWrite ? (
              <Button disabled={!isOnline} onClick={() => openCreateModal()}>
                <Plus className="h-4 w-4" />
                Crear producto
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Productos ({totalCount})</CardTitle>
              <CardDescription>Página {page + 1} · Stock global y precio en PEN</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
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
                  <th className="py-2 pr-3">Producto</th>
                  <th className="py-2 pr-3">SKU</th>
                  <th className="py-2 pr-3">Categoría</th>
                  <th className="py-2 pr-3 text-right">Precio</th>
                  <th className="py-2 pr-3 text-right">Físico / Disp.</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {products.map((p) => {
                  const thumb = p.primary_image_path ? signedUrls[p.primary_image_path] : null;
                  return (
                    <tr key={p.id} className={!p.is_active ? 'opacity-60' : undefined}>
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center gap-3">
                          {thumb ? (
                            <img
                              src={thumb}
                              alt={p.name}
                              className="h-10 w-10 rounded-lg border border-slate-200 object-cover"
                            />
                          ) : (
                            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-400">
                              <Package className="h-5 w-5" />
                            </div>
                          )}
                          <div>
                            <p className="font-medium text-slate-900">{p.name}</p>
                            <p className="text-xs text-slate-500">
                              {[p.brand, p.model].filter(Boolean).join(' · ') || `${p.codes_count} cód. externos`}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-700">{p.sku}</td>
                      <td className="py-2.5 pr-3 text-xs text-slate-600">{p.category_name ?? '—'}</td>
                      <td className="py-2.5 pr-3 text-right font-medium text-slate-900">
                        {formatPEN(p.sale_price)}
                      </td>
                      <td className="py-2.5 pr-3 text-right text-xs">
                        <span className="font-semibold text-slate-900">{Number(p.physical_qty)}</span>
                        {' / '}
                        <span className={Number(p.available_qty) <= 0 ? 'font-semibold text-rose-600' : 'text-emerald-700'}>
                          {Number(p.available_qty)}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3">
                        <Badge variant={p.is_active ? 'success' : 'default'}>
                          {p.is_active ? 'Activo' : 'Archivado'}
                        </Badge>
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            title="Ver historial de costo y venta"
                            onClick={() =>
                              setHistoryTarget({
                                id: p.id,
                                sku: p.sku,
                                name: p.name,
                                sale_price: Number(p.sale_price),
                                reference_cost: Number(p.reference_cost),
                              })
                            }
                          >
                            <TrendingUp className="h-4 w-4" />
                            <span className="hidden sm:inline">Historial</span>
                          </Button>
                          {canWrite ? (
                            <>
                              <Button size="sm" variant="ghost" onClick={() => openEditModal(p)}>
                                Editar
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={!isOnline}
                                onClick={() => void handleToggleArchive(p)}
                                aria-label={p.is_active ? 'Archivar' : 'Reactivar'}
                              >
                                {p.is_active ? <Archive className="h-4 w-4" /> : <RotateCcw className="h-4 w-4" />}
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => void handleScanDetected(code)}
      />

      {scanResult ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">
                Resultado de código: <span className="font-mono">{scanResult.code}</span>
              </h2>
              <button type="button" onClick={() => setScanResult(null)} className="rounded p-1 text-slate-500 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>

            {scanResult.hit ? (
              <div className="mt-4 space-y-3">
                <div className="flex items-center gap-3">
                  {scanResult.hitImageUrl ? (
                    <img src={scanResult.hitImageUrl} alt={scanResult.hit.name} className="h-16 w-16 rounded-xl object-cover" />
                  ) : (
                    <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-slate-100 text-slate-400">
                      <Package className="h-7 w-7" />
                    </div>
                  )}
                  <div>
                    <p className="font-semibold text-slate-900">{scanResult.hit.name}</p>
                    <p className="text-xs text-slate-500">
                      SKU: {scanResult.hit.sku} · {scanResult.hit.category_name ?? 'Sin categoría'}
                    </p>
                    <p className="mt-1 text-sm font-bold text-slate-900">{formatPEN(scanResult.hit.sale_price)}</p>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-center text-xs">
                  <div>
                    <p className="text-slate-500">Físico</p>
                    <p className="font-bold text-slate-900">{Number(scanResult.hit.physical_qty)}</p>
                  </div>
                  <div>
                    <p className="text-slate-500">Reservado</p>
                    <p className="font-bold text-slate-900">{Number(scanResult.hit.reserved_qty)}</p>
                  </div>
                  <div>
                    <p className="text-slate-500">Disponible</p>
                    <p className="font-bold text-emerald-700">{Number(scanResult.hit.available_qty)}</p>
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <Button variant="outline" onClick={() => setScanResult(null)}>Cerrar</Button>
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                <p className="text-sm text-slate-600">
                  No se encontró ningún producto con el código <strong className="font-mono">{scanResult.code}</strong>.
                </p>
                {canWrite ? (
                  <>
                    <Button
                      className="w-full"
                      disabled={!isOnline}
                      onClick={() => {
                        const code = scanResult.code;
                        setScanResult(null);
                        openCreateModal({ code_type: 'barcode', code_value: code });
                      }}
                    >
                      <Plus className="h-4 w-4" />
                      Crear nuevo producto con este código
                    </Button>
                    {products.length > 0 ? (
                      <div className="space-y-2 border-t border-slate-100 pt-3">
                        <p className="text-xs font-medium text-slate-700">O asociar a un producto existente:</p>
                        <select
                          value={attachTargetProductId}
                          onChange={(e) => setAttachTargetProductId(e.target.value)}
                          className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                        >
                          {products.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.sku} · {p.name}
                            </option>
                          ))}
                        </select>
                        <Button
                          variant="outline"
                          className="w-full"
                          disabled={!isOnline || !attachTargetProductId}
                          onClick={() => void handleAttachUnknownCode()}
                        >
                          <Barcode className="h-4 w-4" />
                          Asociar código al producto seleccionado
                        </Button>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            )}
          </div>
        </div>
      ) : null}

      <ProductFormModal
        open={editorOpen}
        editingProduct={editingProduct}
        initialCode={initialCode}
        onClose={() => setEditorOpen(false)}
        onSaved={(saved) => {
          setEditorOpen(false);
          setJustCreated(editingProduct ? null : saved);
          setFeedback(
            editingProduct
              ? `Producto ${saved.sku} actualizado.`
              : `Producto ${saved.sku} (${saved.name}) creado en catálogo.`
          );
          void loadProducts();
        }}
      />

      {historyTarget ? (
        <Suspense fallback={null}>
          <ProductPriceHistoryModal
            product={historyTarget}
            onClose={() => setHistoryTarget(null)}
          />
        </Suspense>
      ) : null}

      {catModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">Categorías del catálogo</h2>
              <button type="button" onClick={() => setCatModalOpen(false)} className="rounded p-1 text-slate-500 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 max-h-56 space-y-2 overflow-y-auto">
              {categories.map((c) => (
                <div key={c.id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <span>{c.name}</span>
                  <Badge variant={c.is_active ? 'success' : 'default'}>
                    {c.is_active ? 'Activa' : 'Inactiva'}
                  </Badge>
                </div>
              ))}
            </div>
            <div className="mt-4 space-y-2 border-t border-slate-100 pt-3">
              <Input placeholder="Nueva categoría" value={newCatName} onChange={(e) => setNewCatName(e.target.value)} />
              <Input placeholder="Descripción (opcional)" value={newCatDesc} onChange={(e) => setNewCatDesc(e.target.value)} />
              <Button className="w-full" disabled={!isOnline || !newCatName.trim()} onClick={() => void handleCreateCategory()}>
                Crear categoría
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
