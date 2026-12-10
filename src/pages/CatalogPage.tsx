import { useCallback, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  AlertTriangle,
  Archive,
  Barcode,
  FolderPlus,
  ImagePlus,
  Package,
  Plus,
  RotateCcw,
  ScanLine,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { formatPEN } from '@/lib/format';
import { createSignedFileUrl, uploadPrivateBusinessFile } from '@/lib/image';
import { useAuth } from '@/contexts/AuthContext';
import { BarcodeScannerModal } from '@/components/BarcodeScannerModal';
import { Badge } from '@/components/ui/Badge';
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

interface ProductListRow {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  brand: string | null;
  model: string | null;
  category_id: string | null;
  category_name: string | null;
  unit_name: string;
  sale_price: number;
  reference_cost: number;
  is_active: boolean;
  physical_qty: number;
  reserved_qty: number;
  available_qty: number;
  primary_image_path: string | null;
  keywords: string[];
  codes_count: number;
  total_count: number;
}

interface ProductCodeInput {
  code_type: 'qr' | 'ean' | 'upc' | 'barcode' | 'other';
  code_value: string;
}

interface DuplicateSuggestion {
  product_id: string;
  sku: string;
  name: string;
  brand: string | null;
  model: string | null;
  sale_price: number;
  is_active: boolean;
  score: number;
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

const productFormSchema = z.object({
  name: z.string().trim().min(2, 'Nombre obligatorio (mín. 2 caracteres)'),
  sku: z.string().trim().optional(),
  category_id: z.string().optional(),
  brand: z.string().trim().optional(),
  model: z.string().trim().optional(),
  unit_name: z.string().trim().min(1, 'Unidad obligatoria'),
  sale_price: z.coerce.number().min(0, 'Precio no puede ser negativo'),
  reference_cost: z.coerce.number().min(0, 'Costo de referencia no puede ser negativo'),
  description: z.string().trim().optional(),
  keywordsText: z.string().optional(),
});

type ProductFormValues = z.infer<typeof productFormSchema>;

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

  // Modales
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanResult, setScanResult] = useState<{
    code: string;
    hit: ScanLookupResult | null;
    hitImageUrl: string | null;
  } | null>(null);
  const [attachTargetProductId, setAttachTargetProductId] = useState('');

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductListRow | null>(null);
  const [codes, setCodes] = useState<ProductCodeInput[]>([]);
  const [newCodeType, setNewCodeType] = useState<ProductCodeInput['code_type']>('barcode');
  const [newCodeValue, setNewCodeValue] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateSuggestion[]>([]);
  const [saving, setSaving] = useState(false);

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

      // Firmar miniaturas en lote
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

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors },
  } = useForm<ProductFormValues>({
    resolver: zodResolver(productFormSchema),
    defaultValues: {
      name: '',
      sku: '',
      category_id: '',
      brand: '',
      model: '',
      unit_name: 'unidad',
      sale_price: 0,
      reference_cost: 0,
      description: '',
      keywordsText: '',
    },
  });

  const watchedName = watch('name');
  const watchedBrand = watch('brand');
  const watchedModel = watch('model');
  const watchedKeywords = watch('keywordsText');

  // Sugerir posibles duplicados al crear producto
  useEffect(() => {
    if (!editorOpen || editingProduct || !activeBusiness || !watchedName || watchedName.trim().length < 2) {
      setDuplicates([]);
      return;
    }
    const timer = setTimeout(async () => {
      const kws = (watchedKeywords ?? '')
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
      const { data } = await supabase.rpc('suggest_duplicate_products', {
        p_business_id: activeBusiness.business_id,
        p_name: watchedName.trim(),
        p_brand: watchedBrand?.trim() || null,
        p_model: watchedModel?.trim() || null,
        p_keywords: kws,
      });
      setDuplicates((data ?? []) as DuplicateSuggestion[]);
    }, 350);
    return () => clearTimeout(timer);
  }, [activeBusiness, editingProduct, editorOpen, watchedBrand, watchedKeywords, watchedModel, watchedName]);

  if (!canRead) return <ForbiddenState />;

  const openCreateModal = (initialCode?: ProductCodeInput) => {
    setEditingProduct(null);
    reset({
      name: '',
      sku: '',
      category_id: categories.find((c) => c.is_active)?.id ?? '',
      brand: '',
      model: '',
      unit_name: 'unidad',
      sale_price: 0,
      reference_cost: 0,
      description: '',
      keywordsText: '',
    });
    setCodes(initialCode ? [initialCode] : []);
    setNewCodeValue('');
    setImageFile(null);
    setDuplicates([]);
    setEditorOpen(true);
  };

  const openEditModal = async (prod: ProductListRow) => {
    if (!activeBusiness) return;
    setEditingProduct(prod);
    reset({
      name: prod.name,
      sku: prod.sku,
      category_id: prod.category_id ?? '',
      brand: prod.brand ?? '',
      model: prod.model ?? '',
      unit_name: prod.unit_name,
      sale_price: Number(prod.sale_price),
      reference_cost: Number(prod.reference_cost),
      description: prod.description ?? '',
      keywordsText: (prod.keywords ?? []).join(', '),
    });
    const { data: codeRows } = await supabase
      .from('product_codes')
      .select('code_type, code_value')
      .eq('business_id', activeBusiness.business_id)
      .eq('product_id', prod.id);
    setCodes((codeRows ?? []) as ProductCodeInput[]);
    setNewCodeValue('');
    setImageFile(null);
    setDuplicates([]);
    setEditorOpen(true);
  };

  const handleAddCodeToForm = () => {
    const clean = newCodeValue.trim();
    if (!clean) return;
    if (codes.some((c) => c.code_value.toLowerCase() === clean.toLowerCase())) return;
    setCodes((prev) => [...prev, { code_type: newCodeType, code_value: clean }]);
    setNewCodeValue('');
  };

  const onSaveProduct = async (values: ProductFormValues) => {
    if (!activeBusiness || !isOnline || !canWrite) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const keywords = (values.keywordsText ?? '')
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);

      const { data: prodId, error: saveErr } = await supabase.rpc('save_product', {
        p_business_id: activeBusiness.business_id,
        p_product_id: editingProduct?.id ?? null,
        p_name: values.name,
        p_description: values.description || null,
        p_brand: values.brand || null,
        p_model: values.model || null,
        p_category_id: values.category_id || null,
        p_unit_name: values.unit_name,
        p_sale_price: values.sale_price,
        p_reference_cost: values.reference_cost,
        p_sku: values.sku || null,
        p_keywords: keywords,
        p_codes: codes,
      });
      if (saveErr) throw saveErr;

      if (imageFile && prodId) {
        const storagePath = await uploadPrivateBusinessFile({
          businessId: activeBusiness.business_id,
          folder: 'products',
          entityId: prodId as string,
          file: imageFile,
        });
        await supabase
          .from('product_images')
          .update({ is_primary: false })
          .eq('business_id', activeBusiness.business_id)
          .eq('product_id', prodId);
        const { error: imgErr } = await supabase.from('product_images').insert({
          business_id: activeBusiness.business_id,
          product_id: prodId,
          storage_path: storagePath,
          alt_text: values.name,
          is_primary: true,
        });
        if (imgErr) throw imgErr;
      }

      setEditorOpen(false);
      setFeedback(editingProduct ? 'Producto actualizado correctamente.' : 'Producto creado en catálogo.');
      void loadProducts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el producto.');
    } finally {
      setSaving(false);
    }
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
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {feedback}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void loadProducts()} /> : null}

      {/* Filtros y búsqueda servidor-side */}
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
                        {canWrite ? (
                          <div className="inline-flex gap-1">
                            <Button size="sm" variant="ghost" onClick={() => void openEditModal(p)}>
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
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {/* Modal Escáner ZXing */}
      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => void handleScanDetected(code)}
      />

      {/* Modal Resultado de Escaneo */}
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
                  <Button variant="outline" onClick={() => setScanResult(null)}>
                    Cerrar
                  </Button>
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

      {/* Modal Crear / Editar Producto */}
      {editorOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-lg font-semibold text-slate-900">
                {editingProduct ? `Editar ${editingProduct.sku}` : 'Nuevo producto'}
              </h2>
              <button type="button" onClick={() => setEditorOpen(false)} className="rounded p-1 text-slate-500 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>

            {duplicates.length > 0 ? (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <p className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-4 w-4" />
                  Posibles duplicados encontrados en el catálogo:
                </p>
                <ul className="mt-1.5 space-y-1">
                  {duplicates.map((d) => (
                    <li key={d.product_id}>
                      <span className="font-mono">{d.sku}</span> · {d.name} ({formatPEN(d.sale_price)})
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <form onSubmit={handleSubmit(onSaveProduct)} className="mt-4 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Nombre *</label>
                  <Input {...register('name')} placeholder="Ej. Audífonos Bluetooth Pro" />
                  {errors.name ? <p className="mt-1 text-xs text-rose-600">{errors.name.message}</p> : null}
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    SKU {editingProduct ? '(bloqueado)' : '(opcional, autogenerado si vacío)'}
                  </label>
                  <Input {...register('sku')} disabled={Boolean(editingProduct)} placeholder="SKU-00001" />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Categoría</label>
                  <select
                    {...register('category_id')}
                    className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  >
                    <option value="">Sin categoría</option>
                    {categories.filter((c) => c.is_active).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Unidad</label>
                  <Input {...register('unit_name')} placeholder="unidad" />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Marca</label>
                  <Input {...register('brand')} />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Modelo</label>
                  <Input {...register('model')} />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Precio de venta (PEN) *</label>
                  <Input type="number" step="0.01" min="0" {...register('sale_price')} />
                  {errors.sale_price ? <p className="mt-1 text-xs text-rose-600">{errors.sale_price.message}</p> : null}
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Costo de referencia (PEN)</label>
                  <Input type="number" step="0.01" min="0" {...register('reference_cost')} />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Palabras clave (separadas por coma)
                </label>
                <Input {...register('keywordsText')} placeholder="juguete, niños, regalo, usb" />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Descripción</label>
                <textarea
                  {...register('description')}
                  rows={2}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              {/* Códigos externos */}
              <div className="space-y-2 rounded-xl border border-slate-200 p-3">
                <p className="text-xs font-semibold text-slate-800">Códigos de barras / QR externos</p>
                <div className="flex flex-wrap gap-2">
                  <select
                    value={newCodeType}
                    onChange={(e) => setNewCodeType(e.target.value as ProductCodeInput['code_type'])}
                    className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                  >
                    <option value="barcode">Código barras</option>
                    <option value="ean">EAN</option>
                    <option value="upc">UPC</option>
                    <option value="qr">QR</option>
                    <option value="other">Otro</option>
                  </select>
                  <Input
                    className="h-9 flex-1"
                    placeholder="Escanea o escribe el código"
                    value={newCodeValue}
                    onChange={(e) => setNewCodeValue(e.target.value)}
                  />
                  <Button type="button" size="sm" variant="outline" onClick={handleAddCodeToForm}>
                    Agregar código
                  </Button>
                </div>
                {codes.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {codes.map((c, idx) => (
                      <span
                        key={`${c.code_type}-${c.code_value}-${idx}`}
                        className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs"
                      >
                        <span className="uppercase text-slate-500">{c.code_type}:</span>
                        <span className="font-mono font-medium">{c.code_value}</span>
                        <button
                          type="button"
                          onClick={() => setCodes((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              {/* Imagen privada comprimida WebP */}
              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                  <ImagePlus className="h-4 w-4" />
                  Imagen principal (comprimida automáticamente a WebP en Storage privado)
                </label>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => setImageFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
                <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={saving || !isOnline}>
                  {saving ? 'Guardando...' : 'Guardar producto'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Modal Categorías */}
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
              <Input
                placeholder="Nueva categoría"
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
              />
              <Input
                placeholder="Descripción (opcional)"
                value={newCatDesc}
                onChange={(e) => setNewCatDesc(e.target.value)}
              />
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
