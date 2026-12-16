import { useEffect, useState } from 'react';
import { Plus, ScanLine, Search } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { formatPEN } from '@/lib/format';
import { useAuth } from '@/contexts/AuthContext';
import { BarcodeScannerModal } from '@/components/BarcodeScannerModal';
import { ProductFormModal, type ProductCodeInput, type SavedProductSummary } from '@/components/ProductFormModal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

export interface PickedProduct {
  id: string;
  sku: string;
  name: string;
  sale_price: number;
  reference_cost: number;
  min_sale_price?: number;
  available_qty?: number;
}

export function ProductPicker({
  selected,
  placeholder = 'Buscar producto por nombre, SKU o código...',
  priceMode = 'sale',
  context = 'catalog',
  initialReferenceCost,
  onSelect,
}: {
  selected: PickedProduct | null;
  placeholder?: string;
  priceMode?: 'sale' | 'cost';
  context?: 'catalog' | 'purchase';
  initialReferenceCost?: number;
  onSelect: (product: PickedProduct) => void;
}) {
  const { activeBusiness, hasPermission, isOnline } = useAuth();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PickedProduct[]>([]);
  const [openDropdown, setOpenDropdown] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [initialCode, setInitialCode] = useState<ProductCodeInput | undefined>(undefined);
  const [initialName, setInitialName] = useState('');

  const canCreateProduct = hasPermission('products.write');

  useEffect(() => {
    if (!openDropdown || !activeBusiness) return;
    const timer = setTimeout(async () => {
      const { data } = await supabase.rpc('search_products_paginated', {
        p_business_id: activeBusiness.business_id,
        p_query: query.trim(),
        p_category_id: null,
        p_include_archived: false,
        p_limit: 12,
        p_offset: 0,
      });
      setResults(
        ((data ?? []) as { id: string; sku: string; name: string; sale_price: number; reference_cost: number; min_sale_price?: number; available_qty: number }[]).map(
          (r) => ({
            id: r.id,
            sku: r.sku,
            name: r.name,
            sale_price: Number(r.sale_price),
            reference_cost: Number(r.reference_cost),
            min_sale_price: r.min_sale_price !== undefined ? Number(r.min_sale_price) : Number(r.reference_cost),
            available_qty: Number(r.available_qty),
          })
        )
      );
    }, 220);
    return () => clearTimeout(timer);
  }, [activeBusiness, openDropdown, query]);

  const handleScan = async (code: string) => {
    setScannerOpen(false);
    if (!activeBusiness) return;
    const { data } = await supabase.rpc('scan_product_lookup', {
      p_business_id: activeBusiness.business_id,
      p_code: code,
    });
    const hit = (data ?? [])[0] as
      | { product_id: string; sku: string; name: string; sale_price: number; reference_cost: number; available_qty: number }
      | undefined;

    if (hit) {
      onSelect({
        id: hit.product_id,
        sku: hit.sku,
        name: hit.name,
        sale_price: Number(hit.sale_price),
        reference_cost: Number(hit.reference_cost),
        min_sale_price: Number(hit.reference_cost),
        available_qty: Number(hit.available_qty),
      });
      setOpenDropdown(false);
      setQuery('');
    } else if (canCreateProduct) {
      setInitialName('');
      setInitialCode({ code_type: 'barcode', code_value: code });
      setCreateOpen(true);
    }
  };

  const handleCreated = (prod: SavedProductSummary) => {
    setCreateOpen(false);
    setOpenDropdown(false);
    setQuery('');
    onSelect({
      id: prod.id,
      sku: prod.sku,
      name: prod.name,
      sale_price: Number(prod.sale_price),
      reference_cost: Number(prod.reference_cost),
      min_sale_price: Number(prod.reference_cost),
      available_qty: 0,
    });
  };

  return (
    <div className="relative">
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-slate-400" />
          <Input
            className="h-9 pl-8 text-xs"
            placeholder={selected ? `${selected.sku} · ${selected.name}` : placeholder}
            value={openDropdown ? query : selected ? `${selected.sku} · ${selected.name}` : query}
            onFocus={() => {
              setOpenDropdown(true);
              if (selected) setQuery('');
            }}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpenDropdown(true);
            }}
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          title="Escanear código"
          className="h-9 px-2"
          onClick={() => setScannerOpen(true)}
        >
          <ScanLine className="h-3.5 w-3.5" />
        </Button>
        {canCreateProduct ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            title="Crear producto nuevo"
            disabled={!isOnline}
            className="h-9 px-2"
            onClick={() => {
              setInitialCode(undefined);
              setInitialName(query.trim());
              setCreateOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>

      {openDropdown ? (
        <div className="absolute z-40 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
          {results.length === 0 ? (
            <div className="p-2 text-center text-xs text-slate-500">
              <p>Sin coincidencias para "{query}"</p>
              {canCreateProduct ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="mt-2 w-full"
                  disabled={!isOnline}
                  onClick={() => {
                    setInitialCode(undefined);
                    setInitialName(query.trim());
                    setCreateOpen(true);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Crear "{query.trim() || 'nuevo producto'}"
                </Button>
              ) : null}
            </div>
          ) : (
            results.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  onSelect(r);
                  setOpenDropdown(false);
                  setQuery('');
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs hover:bg-slate-100"
              >
                <div className="min-w-0 pr-2">
                  <p className="truncate font-medium text-slate-900">{r.name}</p>
                  <p className="font-mono text-[11px] text-slate-500">
                    {r.sku} {r.available_qty !== undefined ? `· Disp: ${r.available_qty}` : ''}
                  </p>
                </div>
                <span className="shrink-0 font-semibold text-slate-700">
                  {formatPEN(priceMode === 'cost' ? r.reference_cost : r.sale_price)}
                </span>
              </button>
            ))
          )}
          <div className="border-t border-slate-100 pt-1">
            <button
              type="button"
              onClick={() => setOpenDropdown(false)}
              className="w-full py-1 text-center text-[11px] text-slate-400 hover:text-slate-600"
            >
              Cerrar lista
            </button>
          </div>
        </div>
      ) : null}

      <BarcodeScannerModal
        open={scannerOpen}
        title="Escanear producto"
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => void handleScan(code)}
      />

      <ProductFormModal
        open={createOpen}
        initialName={initialName}
        initialCode={initialCode}
        initialReferenceCost={initialReferenceCost}
        context={context}
        onClose={() => setCreateOpen(false)}
        onSaved={handleCreated}
      />
    </div>
  );
}
