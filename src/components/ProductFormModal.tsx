import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle, ImagePlus, Trash2, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { formatPEN } from '@/lib/format';
import { uploadPrivateBusinessFile } from '@/lib/image';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

export interface ProductCodeInput {
  code_type: 'qr' | 'ean' | 'upc' | 'barcode' | 'other';
  code_value: string;
}

export interface EditableProductData {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  brand: string | null;
  model: string | null;
  category_id: string | null;
  unit_name: string;
  sale_price: number;
  reference_cost: number;
  keywords?: string[];
}

export interface SavedProductSummary {
  id: string;
  sku: string;
  name: string;
  sale_price: number;
  reference_cost: number;
}

interface CategoryOption {
  id: string;
  name: string;
  is_active: boolean;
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

export function ProductFormModal({
  open,
  editingProduct = null,
  initialName = '',
  initialCode,
  initialReferenceCost,
  context = 'catalog',
  onClose,
  onSaved,
}: {
  open: boolean;
  editingProduct?: EditableProductData | null;
  initialName?: string;
  initialCode?: ProductCodeInput;
  initialReferenceCost?: number;
  context?: 'catalog' | 'purchase';
  onClose: () => void;
  onSaved: (product: SavedProductSummary) => void;
}) {
  const { activeBusiness, hasPermission, isOnline } = useAuth();
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [codes, setCodes] = useState<ProductCodeInput[]>([]);
  const [newCodeType, setNewCodeType] = useState<ProductCodeInput['code_type']>('barcode');
  const [newCodeValue, setNewCodeValue] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateSuggestion[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const canWrite = hasPermission('products.write');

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

  useEffect(() => {
    if (!open || !activeBusiness) return;
    let cancelled = false;
    setFormError(null);
    setImageFile(null);
    setNewCodeValue('');
    setDuplicates([]);

    supabase
      .from('categories')
      .select('id, name, is_active')
      .eq('business_id', activeBusiness.business_id)
      .eq('is_active', true)
      .order('name')
      .then(({ data }) => {
        if (cancelled) return;
        const cats = (data ?? []) as CategoryOption[];
        setCategories(cats);

        if (editingProduct) {
          reset({
            name: editingProduct.name,
            sku: editingProduct.sku,
            category_id: editingProduct.category_id ?? '',
            brand: editingProduct.brand ?? '',
            model: editingProduct.model ?? '',
            unit_name: editingProduct.unit_name,
            sale_price: Number(editingProduct.sale_price),
            reference_cost: Number(editingProduct.reference_cost),
            description: editingProduct.description ?? '',
            keywordsText: (editingProduct.keywords ?? []).join(', '),
          });
        } else {
          reset({
            name: initialName,
            sku: '',
            category_id: cats[0]?.id ?? '',
            brand: '',
            model: '',
            unit_name: 'unidad',
            sale_price: 0,
            reference_cost: initialReferenceCost ?? 0,
            description: '',
            keywordsText: '',
          });
        }
      });

    if (editingProduct) {
      supabase
        .from('product_codes')
        .select('code_type, code_value')
        .eq('business_id', activeBusiness.business_id)
        .eq('product_id', editingProduct.id)
        .then(({ data }) => {
          if (!cancelled) setCodes((data ?? []) as ProductCodeInput[]);
        });
    } else {
      setCodes(initialCode ? [initialCode] : []);
    }

    return () => {
      cancelled = true;
    };
  }, [activeBusiness, editingProduct, initialCode, initialName, initialReferenceCost, open, reset]);

  const watchedName = watch('name');
  const watchedBrand = watch('brand');
  const watchedModel = watch('model');
  const watchedKeywords = watch('keywordsText');

  useEffect(() => {
    if (!open || editingProduct || !activeBusiness || !watchedName || watchedName.trim().length < 2) {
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
  }, [activeBusiness, editingProduct, open, watchedBrand, watchedKeywords, watchedModel, watchedName]);

  if (!open) return null;

  const handleAddCodeToForm = () => {
    const clean = newCodeValue.trim();
    if (!clean) return;
    if (codes.some((c) => c.code_value.toLowerCase() === clean.toLowerCase())) return;
    setCodes((prev) => [...prev, { code_type: newCodeType, code_value: clean }]);
    setNewCodeValue('');
  };

  const onSave = async (values: ProductFormValues) => {
    if (!activeBusiness || !isOnline || !canWrite) return;
    setSaving(true);
    setFormError(null);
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

      const { data: savedRow } = await supabase
        .from('products')
        .select('id, sku, name, sale_price, reference_cost')
        .eq('business_id', activeBusiness.business_id)
        .eq('id', prodId)
        .single();

      onSaved(
        (savedRow as SavedProductSummary) ?? {
          id: prodId as string,
          sku: values.sku || '',
          name: values.name,
          sale_price: values.sale_price,
          reference_cost: values.reference_cost,
        }
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'No se pudo guardar el producto.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h2 className="text-lg font-semibold text-slate-900">
            {editingProduct ? `Editar ${editingProduct.sku}` : 'Nuevo producto'}
          </h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100">
            <X className="h-5 w-5" />
          </button>
        </div>

        {formError ? (
          <div role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
            {formError}
          </div>
        ) : null}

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

        <form onSubmit={handleSubmit(onSave)} className="mt-4 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Nombre *</label>
              <Input {...register('name')} placeholder="Ej. Audífonos Bluetooth Pro" />
              {errors.name ? <p className="mt-1 text-xs text-rose-600">{errors.name.message}</p> : null}
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                SKU {editingProduct ? '(bloqueado)' : '(autogenerado si vacío)'}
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
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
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
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {context === 'purchase' ? 'Precio de venta (PEN · opcional por ahora)' : 'Precio de venta (PEN) *'}
              </label>
              <Input type="number" step="0.01" min="0" {...register('sale_price')} />
              {context === 'purchase' ? (
                <p className="mt-1 text-[11px] text-slate-500">
                  Puedes dejarlo en 0 y definirlo al recibir la mercadería.
                </p>
              ) : null}
              {errors.sale_price ? <p className="mt-1 text-xs text-rose-600">{errors.sale_price.message}</p> : null}
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {context === 'purchase' ? 'Costo unitario de compra (PEN)' : 'Costo de referencia (PEN)'}
              </label>
              <Input type="number" step="0.01" min="0" {...register('reference_cost')} />
              {context === 'purchase' ? (
                <p className="mt-1 text-[11px] text-slate-500">
                  Se copiará automáticamente a la línea de compra.
                </p>
              ) : null}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Palabras clave (separadas por coma)</label>
            <Input {...register('keywordsText')} placeholder="juguete, niños, regalo, usb" />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Descripción</label>
            <textarea {...register('description')} rows={2} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>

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
                Agregar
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

          <div className="space-y-1.5">
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <ImagePlus className="h-4 w-4" />
              Imagen principal (WebP en Storage privado)
            </label>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => setImageFile(e.target.files?.[0] ?? null)}
              className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
            <Button type="submit" disabled={saving || !isOnline || !canWrite}>
              {saving ? 'Guardando...' : 'Guardar producto'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
