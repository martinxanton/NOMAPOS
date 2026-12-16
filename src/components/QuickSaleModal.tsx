import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Minus,
  Pencil,
  Plus,
  ScanLine,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { createIdempotencyKey, formatPEN } from '@/lib/format';
import { validateNegotiatedSalePrice } from '@/lib/landedCost';
import { useAuth } from '@/contexts/AuthContext';
import { BarcodeScannerModal } from '@/components/BarcodeScannerModal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

interface CatalogProductCard {
  id: string;
  sku: string;
  name: string;
  sale_price: number;
  reference_cost: number;
  min_sale_price: number;
  available_qty: number;
}

interface CartItem {
  product: CatalogProductCard;
  quantity: number;
  unit_price: string;
  editingPrice: boolean;
  price_override_reason: string;
}

interface CashAccountOption {
  id: string;
  name: string;
  account_type: string;
}

interface CustomerOption {
  id: string;
  full_name: string;
  phone: string;
}

export function QuickSaleModal({
  open,
  onClose,
  onCompleted,
}: {
  open: boolean;
  onClose: () => void;
  onCompleted: (saleId: string) => void;
}) {
  const { activeBusiness, hasPermission, isOnline } = useAuth();
  const [searchInput, setSearchInput] = useState('');
  const [products, setProducts] = useState<CatalogProductCard[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [cashAccounts, setCashAccounts] = useState<CashAccountOption[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [walkInName, setWalkInName] = useState('Cliente mostrador');
  const [walkInPhone, setWalkInPhone] = useState('000000000');
  const [cashAccountId, setCashAccountId] = useState('');
  const [paymentRef, setPaymentRef] = useState('');

  const [scannerOpen, setScannerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canCompleteDirect =
    hasPermission('orders.create') &&
    hasPermission('orders.payment.record') &&
    hasPermission('orders.prepare') &&
    hasPermission('orders.deliver');

  const loadProducts = useCallback(
    async (query: string) => {
      if (!activeBusiness) return;
      setLoadingProducts(true);
      try {
        const { data } = await supabase.rpc('search_products_paginated', {
          p_business_id: activeBusiness.business_id,
          p_query: query.trim(),
          p_category_id: null,
          p_include_archived: false,
          p_limit: 30,
          p_offset: 0,
        });
        const mapped = (
          (data ?? []) as {
            id: string;
            sku: string;
            name: string;
            sale_price: number;
            reference_cost: number;
            min_sale_price?: number;
            available_qty: number;
          }[]
        ).map((r) => ({
          id: r.id,
          sku: r.sku,
          name: r.name,
          sale_price: Number(r.sale_price),
          reference_cost: Number(r.reference_cost),
          min_sale_price:
            r.min_sale_price !== undefined ? Number(r.min_sale_price) : Number(r.reference_cost),
          available_qty: Number(r.available_qty),
        }));
        // Mostrar primero los productos con stock disponible
        mapped.sort((a, b) => Number(b.available_qty > 0) - Number(a.available_qty > 0));
        setProducts(mapped);
      } finally {
        setLoadingProducts(false);
      }
    },
    [activeBusiness]
  );

  useEffect(() => {
    if (!open || !activeBusiness) return;
    setError(null);
    setCart([]);
    setSearchInput('');
    setSelectedCustomerId('');
    setWalkInName('Cliente mostrador');
    setWalkInPhone('000000000');
    setPaymentRef('');

    const bizId = activeBusiness.business_id;
    Promise.all([
      supabase
        .from('cash_accounts')
        .select('id, name, account_type')
        .eq('business_id', bizId)
        .eq('is_active', true)
        .order('name'),
      supabase
        .from('customers')
        .select('id, full_name, phone')
        .eq('business_id', bizId)
        .eq('is_active', true)
        .order('full_name')
        .limit(80),
    ]).then(([caRes, custRes]) => {
      const caList = (caRes.data ?? []) as CashAccountOption[];
      setCashAccounts(caList);
      setCashAccountId(caList[0]?.id ?? '');
      setCustomers((custRes.data ?? []) as CustomerOption[]);
    });
  }, [activeBusiness, open]);

  useEffect(() => {
    if (!open || !activeBusiness) return;
    const t = setTimeout(() => {
      void loadProducts(searchInput);
    }, 200);
    return () => clearTimeout(t);
  }, [activeBusiness, loadProducts, open, searchInput]);

  const cartMap = useMemo(() => new Map(cart.map((c) => [c.product.id, c])), [cart]);

  const addToCart = (prod: CatalogProductCard) => {
    setError(null);
    if (prod.available_qty <= 0) {
      setError(`${prod.name} no tiene stock disponible.`);
      return;
    }
    setCart((prev) => {
      const existing = prev.find((c) => c.product.id === prod.id);
      if (existing) {
        if (existing.quantity + 1 > prod.available_qty) {
          setError(`Solo hay ${prod.available_qty} unidad(es) disponible(s) de ${prod.name}.`);
          return prev;
        }
        return prev.map((c) =>
          c.product.id === prod.id ? { ...c, quantity: c.quantity + 1 } : c
        );
      }
      return [
        ...prev,
        {
          product: prod,
          quantity: 1,
          unit_price: String(prod.sale_price),
          editingPrice: false,
          price_override_reason: '',
        },
      ];
    });
  };

  const updateCartQty = (productId: string, delta: number) => {
    setError(null);
    setCart((prev) =>
      prev
        .map((c) => {
          if (c.product.id !== productId) return c;
          const nextQty = c.quantity + delta;
          if (nextQty > c.product.available_qty) {
            setError(`Máximo disponible de ${c.product.name}: ${c.product.available_qty}.`);
            return c;
          }
          return { ...c, quantity: nextQty };
        })
        .filter((c) => c.quantity > 0)
    );
  };

  const handleScanCode = async (code: string) => {
    setScannerOpen(false);
    if (!activeBusiness) return;
    const { data } = await supabase.rpc('scan_product_lookup', {
      p_business_id: activeBusiness.business_id,
      p_code: code,
    });
    const hit = (data ?? [])[0] as
      | {
          product_id: string;
          sku: string;
          name: string;
          sale_price: number;
          reference_cost: number;
          available_qty: number;
        }
      | undefined;
    if (!hit) {
      setError(`No se encontró ningún producto con el código "${code}".`);
      return;
    }
    // Consultar también min_sale_price desde search_products_paginated por SKU
    const { data: searchData } = await supabase.rpc('search_products_paginated', {
      p_business_id: activeBusiness.business_id,
      p_query: hit.sku,
      p_limit: 5,
      p_offset: 0,
    });
    const exact = ((searchData ?? []) as { id: string; min_sale_price?: number }[]).find(
      (r) => r.id === hit.product_id
    );
    addToCart({
      id: hit.product_id,
      sku: hit.sku,
      name: hit.name,
      sale_price: Number(hit.sale_price),
      reference_cost: Number(hit.reference_cost),
      min_sale_price:
        exact?.min_sale_price !== undefined ? Number(exact.min_sale_price) : Number(hit.reference_cost),
      available_qty: Number(hit.available_qty),
    });
  };

  const totalAmount = useMemo(
    () => cart.reduce((acc, c) => acc + c.quantity * Number(c.unit_price || 0), 0),
    [cart]
  );

  const hasInvalidPrice = useMemo(
    () =>
      cart.some((c) => {
        const check = validateNegotiatedSalePrice(
          Number(c.unit_price || 0),
          c.product.sale_price,
          c.product.min_sale_price
        );
        return !check.valid;
      }),
    [cart]
  );

  const handleCompleteQuickSale = async () => {
    if (!activeBusiness || !isOnline || cart.length === 0 || !canCompleteDirect) return;
    setError(null);
    if (!cashAccountId) {
      setError('Selecciona la cuenta donde ingresa el pago.');
      return;
    }
    for (const item of cart) {
      const check = validateNegotiatedSalePrice(
        Number(item.unit_price || 0),
        item.product.sale_price,
        item.product.min_sale_price
      );
      if (!check.valid) {
        setError(`${item.product.name}: ${check.reason}`);
        return;
      }
    }

    setSubmitting(true);
    try {
      const bizId = activeBusiness.business_id;
      const itemsPayload = cart.map((c) => ({
        product_id: c.product.id,
        quantity: c.quantity,
        unit_price: Number(c.unit_price || 0),
        price_override_reason: c.price_override_reason.trim() || null,
        sourcing_type: 'stock',
      }));

      // 1. Crear pedido de stock inmediato
      const { data: orderId, error: ordErr } = await supabase.rpc('create_order', {
        p_business_id: bizId,
        p_sourcing_mode: 'stock',
        p_fulfillment_type: 'pickup',
        p_customer_id: selectedCustomerId || null,
        p_customer_name: selectedCustomerId ? '' : walkInName.trim() || 'Cliente mostrador',
        p_customer_phone: selectedCustomerId ? '' : walkInPhone.trim() || '000000000',
        p_delivery_fee: 0,
        p_notes: 'Venta rápida en mostrador',
        p_items: itemsPayload,
        p_idempotency_key: createIdempotencyKey('qs_ord'),
      });
      if (ordErr) throw ordErr;

      // 2. Registrar pago total en caja (confirma anticipo y reserva stock)
      const acc = cashAccounts.find((a) => a.id === cashAccountId);
      if (totalAmount > 0) {
        const { error: payErr } = await supabase.rpc('record_order_payment', {
          p_business_id: bizId,
          p_order_id: orderId,
          p_cash_account_id: cashAccountId,
          p_amount: Number(totalAmount.toFixed(2)),
          p_payment_method: acc?.account_type ?? 'cash',
          p_idempotency_key: createIdempotencyKey('qs_pay'),
          p_reference_code: paymentRef.trim() || null,
        });
        if (payErr) throw payErr;
      }

      // 3. Preparar y marcar listo
      const { error: prepErr } = await supabase.rpc('advance_order_status', {
        p_business_id: bizId,
        p_order_id: orderId,
        p_target_status: 'preparing',
      });
      if (prepErr) throw prepErr;

      const { error: readyErr } = await supabase.rpc('advance_order_status', {
        p_business_id: bizId,
        p_order_id: orderId,
        p_target_status: 'ready',
      });
      if (readyErr) throw readyErr;

      // 4. Entregar y generar venta definitiva
      const { data: saleId, error: delErr } = await supabase.rpc('deliver_order', {
        p_business_id: bizId,
        p_order_id: orderId,
        p_idempotency_key: createIdempotencyKey('qs_del'),
        p_delivery_note: 'Venta rápida completada',
      });
      if (delErr) throw delErr;

      onCompleted(saleId as string);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo completar la venta.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:h-[88vh] sm:rounded-2xl">
        {/* Cabecera */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-bold text-slate-900 sm:text-lg">Venta rápida</h2>
            <p className="text-xs text-slate-500">
              Toca un producto para agregarlo con su precio de lista. Cambiar el precio es opcional.
            </p>
          </div>
          <button
            type="button"
            aria-label="Cerrar"
            onClick={onClose}
            className="rounded-xl p-2 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error ? (
          <div role="alert" className="mx-5 mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
            {error}
          </div>
        ) : null}

        {/* Cuerpo dividido: Productos (izq) + Carrito y cobro (der) */}
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-slate-200 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* Panel productos */}
          <div className="flex min-h-0 flex-col p-4 lg:col-span-7">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                <Input
                  className="h-10 pl-9"
                  placeholder="Buscar producto por nombre, SKU o código..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                title="Escanear código de barras"
                onClick={() => setScannerOpen(true)}
              >
                <ScanLine className="h-4 w-4" />
                <span className="hidden sm:inline">Escanear</span>
              </Button>
            </div>

            <div className="mt-3 flex-1 overflow-y-auto pr-1">
              {loadingProducts ? (
                <p className="py-8 text-center text-xs text-slate-500">Cargando productos...</p>
              ) : products.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  No hay productos que coincidan con "{searchInput}".
                </p>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {products.map((p) => {
                    const inCart = cartMap.get(p.id);
                    const hasStock = p.available_qty > 0;
                    return (
                      <div
                        key={p.id}
                        className={`flex flex-col justify-between rounded-xl border p-3 transition-all ${
                          inCart
                            ? 'border-slate-900 bg-slate-50/80 shadow-sm'
                            : hasStock
                              ? 'border-slate-200 bg-white hover:border-slate-300'
                              : 'border-slate-200/70 bg-slate-50/60 opacity-65'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-900">{p.name}</p>
                            <p className="font-mono text-[11px] text-slate-500">{p.sku}</p>
                          </div>
                          <Badge variant={hasStock ? 'success' : 'danger'}>
                            {hasStock ? `Stock: ${p.available_qty}` : 'Sin stock'}
                          </Badge>
                        </div>

                        <div className="mt-3 flex items-center justify-between gap-2">
                          <p className="text-base font-bold text-slate-950">
                            {formatPEN(p.sale_price)}
                          </p>
                          {inCart ? (
                            <div className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-1 py-0.5">
                              <button
                                type="button"
                                aria-label="Restar"
                                onClick={() => updateCartQty(p.id, -1)}
                                className="rounded p-1 text-slate-700 hover:bg-slate-100"
                              >
                                <Minus className="h-3.5 w-3.5" />
                              </button>
                              <span className="min-w-[20px] text-center text-xs font-bold text-slate-900">
                                {inCart.quantity}
                              </span>
                              <button
                                type="button"
                                aria-label="Sumar"
                                onClick={() => updateCartQty(p.id, 1)}
                                className="rounded p-1 text-slate-700 hover:bg-slate-100"
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              disabled={!hasStock}
                              onClick={() => addToCart(p)}
                            >
                              <Plus className="h-3.5 w-3.5" />
                              Agregar
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Panel carrito y cobro */}
          <div className="flex min-h-0 flex-col bg-slate-50/70 p-4 lg:col-span-5">
            <div className="flex items-center justify-between">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <ShoppingCart className="h-4 w-4" />
                Resumen de venta ({cart.reduce((s, c) => s + c.quantity, 0)})
              </p>
              {cart.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setCart([])}
                  className="text-xs text-slate-500 underline hover:text-rose-600"
                >
                  Vaciar
                </button>
              ) : null}
            </div>

            {/* Lista del carrito */}
            <div className="mt-2.5 flex-1 space-y-2 overflow-y-auto pr-1">
              {cart.length === 0 ? (
                <div className="flex h-full min-h-[120px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white/60 p-4 text-center text-xs text-slate-500">
                  Selecciona productos de la lista para armar la venta al instante.
                </div>
              ) : (
                cart.map((item) => {
                  const priceNum = Number(item.unit_price || 0);
                  const check = validateNegotiatedSalePrice(
                    priceNum,
                    item.product.sale_price,
                    item.product.min_sale_price
                  );
                  return (
                    <div
                      key={item.product.id}
                      className={`rounded-xl border bg-white p-3 ${
                        !check.valid ? 'border-rose-300 bg-rose-50/40' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-slate-900">
                            {item.product.name}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {item.quantity} × {formatPEN(priceNum)}
                            {check.isBelowListPrice ? (
                              <span className="ml-1.5 font-medium text-amber-700">
                                (antes {formatPEN(item.product.sale_price)})
                              </span>
                            ) : null}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-slate-900">
                            {formatPEN(item.quantity * priceNum)}
                          </span>
                          <button
                            type="button"
                            aria-label="Quitar"
                            onClick={() =>
                              setCart((prev) => prev.filter((c) => c.product.id !== item.product.id))
                            }
                            className="text-slate-400 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Botón opcional para cambiar precio */}
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => updateCartQty(item.product.id, -1)}
                            className="rounded border border-slate-200 px-1.5 py-0.5 text-xs hover:bg-slate-100"
                          >
                            -
                          </button>
                          <span className="px-1.5 text-xs font-semibold">{item.quantity}</span>
                          <button
                            type="button"
                            onClick={() => updateCartQty(item.product.id, 1)}
                            className="rounded border border-slate-200 px-1.5 py-0.5 text-xs hover:bg-slate-100"
                          >
                            +
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((c) =>
                                c.product.id === item.product.id
                                  ? { ...c, editingPrice: !c.editingPrice }
                                  : c
                              )
                            )
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 underline hover:text-slate-900"
                        >
                          <Pencil className="h-3 w-3" />
                          {item.editingPrice ? 'Ocultar precio' : 'Cambiar precio (opcional)'}
                        </button>
                      </div>

                      {item.editingPrice ? (
                        <div className="mt-2 space-y-1.5 border-t border-slate-100 pt-2">
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span>Lista: {formatPEN(item.product.sale_price)}</span>
                            <span>
                              Mínimo (c/ gastos):{' '}
                              <strong className="text-slate-800">
                                {formatPEN(item.product.min_sale_price)}
                              </strong>
                            </span>
                          </div>
                          <div className="flex gap-1.5">
                            <Input
                              type="number"
                              step="0.01"
                              min={item.product.min_sale_price > 0 ? item.product.min_sale_price : 0}
                              className="h-8 w-28 text-xs"
                              value={item.unit_price}
                              onChange={(e) =>
                                setCart((prev) =>
                                  prev.map((c) =>
                                    c.product.id === item.product.id
                                      ? { ...c, unit_price: e.target.value }
                                      : c
                                  )
                                )
                              }
                            />
                            <Input
                              className="h-8 flex-1 text-xs"
                              placeholder="Motivo opcional"
                              value={item.price_override_reason}
                              onChange={(e) =>
                                setCart((prev) =>
                                  prev.map((c) =>
                                    c.product.id === item.product.id
                                      ? { ...c, price_override_reason: e.target.value }
                                      : c
                                  )
                                )
                              }
                            />
                            {check.isBelowListPrice ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-8 px-2 text-[11px]"
                                onClick={() =>
                                  setCart((prev) =>
                                    prev.map((c) =>
                                      c.product.id === item.product.id
                                        ? {
                                            ...c,
                                            unit_price: String(c.product.sale_price),
                                            price_override_reason: '',
                                          }
                                        : c
                                    )
                                  )
                                }
                              >
                                Lista
                              </Button>
                            ) : null}
                          </div>
                          {!check.valid ? (
                            <p className="text-[11px] font-medium text-rose-600">{check.reason}</p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>

            {/* Cobro rápido */}
            <div className="mt-3 space-y-2.5 border-t border-slate-200 pt-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">
                    Cliente (opcional)
                  </label>
                  <select
                    value={selectedCustomerId}
                    onChange={(e) => setSelectedCustomerId(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs"
                  >
                    <option value="">Cliente mostrador</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.full_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">
                    Cuenta de cobro *
                  </label>
                  <select
                    value={cashAccountId}
                    onChange={(e) => setCashAccountId(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs"
                  >
                    {cashAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {!selectedCustomerId ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    className="h-8 text-xs"
                    placeholder="Nombre cliente"
                    value={walkInName}
                    onChange={(e) => setWalkInName(e.target.value)}
                  />
                  <Input
                    className="h-8 text-xs"
                    placeholder="Referencia pago (opcional)"
                    value={paymentRef}
                    onChange={(e) => setPaymentRef(e.target.value)}
                  />
                </div>
              ) : (
                <Input
                  className="h-8 text-xs"
                  placeholder="Referencia de pago / Yape / operación (opcional)"
                  value={paymentRef}
                  onChange={(e) => setPaymentRef(e.target.value)}
                />
              )}

              <div className="flex items-center justify-between rounded-xl bg-slate-900 px-4 py-3 text-white">
                <span className="text-xs font-medium text-slate-300">Total a cobrar</span>
                <span className="text-xl font-bold">{formatPEN(totalAmount)}</span>
              </div>

              <Button
                type="button"
                className="w-full justify-center py-2.5 text-sm"
                disabled={
                  !isOnline ||
                  submitting ||
                  cart.length === 0 ||
                  hasInvalidPrice ||
                  !cashAccountId ||
                  !canCompleteDirect
                }
                onClick={() => void handleCompleteQuickSale()}
              >
                <CheckCircle2 className="h-4 w-4" />
                {submitting ? 'Registrando venta...' : `Cobrar y completar venta (${formatPEN(totalAmount)})`}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <BarcodeScannerModal
        open={scannerOpen}
        title="Escanear producto para vender"
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => void handleScanCode(code)}
      />
    </div>
  );
}
