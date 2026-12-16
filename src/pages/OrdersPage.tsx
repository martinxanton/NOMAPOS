import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, CheckCircle2, Clock, CreditCard, Plus, Search, Trash2, X, XCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { createIdempotencyKey, formatLimaDateTime, formatPEN } from '@/lib/format';
import { validateNegotiatedSalePrice } from '@/lib/landedCost';
import { useAuth } from '@/contexts/AuthContext';
import { ProductPicker, type PickedProduct } from '@/components/ProductPicker';
import { QuickSaleModal } from '@/components/QuickSaleModal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface OrderListRow {
  id: string;
  order_number: string;
  customer_name: string;
  customer_phone: string;
  sourcing_mode: 'stock' | 'presale' | 'on_order';
  status: string;
  payment_status: string;
  fulfillment_type: 'pickup' | 'delivery';
  delivery_fee: number;
  total: number;
  net_paid: number;
  balance_due: number;
  deposit_required: number;
  deposit_confirmed_at: string | null;
  reservation_expires_at: string | null;
  requested_delivery_at: string | null;
  created_at: string;
  total_count: number;
}

interface OrderDetailPayload {
  order: {
    id: string;
    order_number: string;
    sourcing_mode: string;
    status: string;
    payment_status: string;
    fulfillment_type: string;
    customer_name_snapshot: string;
    customer_phone_snapshot: string;
    delivery_point_name_snapshot: string | null;
    delivery_address_snapshot: string | null;
    delivery_reference_snapshot: string | null;
    delivery_fee: number;
    subtotal: number;
    total: number;
    deposit_required: number;
    deposit_confirmed_at: string | null;
    reservation_started_at: string | null;
    reservation_expires_at: string | null;
    requested_delivery_at: string | null;
    notes: string | null;
    cancellation_reason: string | null;
  };
  paid_gross: number;
  refunded_total: number;
  items: {
    id: string;
    sku_snapshot: string;
    product_name_snapshot: string;
    warehouse_name: string;
    quantity: number;
    reserved_qty: number;
    presale_allocated_qty: number;
    unit_price: number;
    list_price?: number | null;
    min_price_snapshot?: number | null;
    price_override_reason?: string | null;
    line_total: number;
    line_status: string;
  }[];
  payments: {
    id: string;
    amount: number;
    payment_method: string;
    reference_code: string | null;
    received_at: string;
    cash_account_name: string;
  }[];
  reschedules: {
    id: string;
    requested_by: string;
    previous_delivery_at: string | null;
    new_delivery_at: string;
    reason: string;
    created_at: string;
  }[];
}

interface CustomerOption {
  id: string;
  full_name: string;
  phone: string;
}

interface AddressOption {
  id: string;
  label: string | null;
  address: string;
  reference: string | null;
}

interface DeliveryPointOption {
  id: string;
  name: string;
  address: string;
}

interface CashAccountOption {
  id: string;
  name: string;
  account_type: string;
}

const PAGE_SIZE = 15;

export function OrdersPage() {
  const { activeBusiness, hasAnyPermission, hasPermission, isOnline } = useAuth();
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sourcingFilter, setSourcingFilter] = useState('');
  const [page, setPage] = useState(0);

  const [orders, setOrders] = useState<OrderListRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Lookups
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [customerAddresses, setCustomerAddresses] = useState<AddressOption[]>([]);
  const [deliveryPoints, setDeliveryPoints] = useState<DeliveryPointOption[]>([]);
  const [cashAccounts, setCashAccounts] = useState<CashAccountOption[]>([]);

  // Modal nuevo pedido
  const [newOpen, setNewOpen] = useState(false);
  const [sourcingMode, setSourcingMode] = useState<'stock' | 'presale'>('stock');
  const [fulfillmentType, setFulfillmentType] = useState<'pickup' | 'delivery'>('pickup');
  const [customerMode, setCustomerMode] = useState<'existing' | 'occasional'>('existing');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [selectedAddressId, setSelectedAddressId] = useState('');
  const [occName, setOccName] = useState('');
  const [occPhone, setOccPhone] = useState('');
  const [selectedPointId, setSelectedPointId] = useState('');
  const [delAddress, setDelAddress] = useState('');
  const [delRef, setDelRef] = useState('');
  const [delInst, setDelInst] = useState('');
  const [delFee, setDelFee] = useState('0');
  const [reqDeliveryAt, setReqDeliveryAt] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [lines, setLines] = useState<{ product: PickedProduct | null; quantity: string; unit_price: string; price_override_reason: string }[]>([]);
  const [creating, setCreating] = useState(false);
  const [quickSaleOpen, setQuickSaleOpen] = useState(false);

  // Cliente y dirección inline
  const [inlineCustOpen, setInlineCustOpen] = useState(false);
  const [inlineCustName, setInlineCustName] = useState('');
  const [inlineCustPhone, setInlineCustPhone] = useState('');
  const [saveAddressToCustomer, setSaveAddressToCustomer] = useState(true);

  // Continuidad directa tras entregar o cancelar
  const [lastCreatedSaleId, setLastCreatedSaleId] = useState<string | null>(null);
  const [lastCancelledRefundDue, setLastCancelledRefundDue] = useState<number>(0);

  // Detalle de pedido
  const [detail, setDetail] = useState<OrderDetailPayload | null>(null);
  const [payAmount, setPayAmount] = useState('5');
  const [payAccountId, setPayAccountId] = useState('');
  const [payRef, setPayRef] = useState('');

  const [reschOpen, setReschOpen] = useState(false);
  const [reschDate, setReschDate] = useState('');
  const [reschBy, setReschBy] = useState('');
  const [reschReason, setReschReason] = useState('');

  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const canRead = hasAnyPermission(['orders.read', 'sales.read']);
  const canCreate = hasPermission('orders.create');
  const canWriteCustomer = hasPermission('customers.write');
  const canRecordPayment = hasPermission('orders.payment.record');
  const canPrepare = hasPermission('orders.prepare');
  const canDeliver = hasPermission('orders.deliver');
  const canQuickSale = canCreate && canRecordPayment && canPrepare && canDeliver;
  const canRescheduleCancel = hasPermission('orders.reschedule_cancel');
  const canRefund = hasPermission('refunds.authorize');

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
    const [cRes, dpRes, caRes] = await Promise.all([
      supabase.from('customers').select('id, full_name, phone').eq('business_id', bizId).eq('is_active', true).order('full_name').limit(100),
      supabase.from('delivery_points').select('id, name, address').eq('business_id', bizId).eq('is_active', true).order('name'),
      canRecordPayment
        ? supabase.from('cash_accounts').select('id, name, account_type').eq('business_id', bizId).eq('is_active', true).order('name')
        : Promise.resolve({ data: [], error: null }),
    ]);
    setCustomers((cRes.data ?? []) as CustomerOption[]);
    setDeliveryPoints((dpRes.data ?? []) as DeliveryPointOption[]);
    setCashAccounts((caRes.data ?? []) as CashAccountOption[]);
  }, [activeBusiness, canRead, canRecordPayment]);

  useEffect(() => {
    if (!activeBusiness || !selectedCustomerId) {
      setCustomerAddresses([]);
      setSelectedAddressId('');
      return;
    }
    supabase
      .from('customer_addresses')
      .select('id, label, address, reference')
      .eq('business_id', activeBusiness.business_id)
      .eq('customer_id', selectedCustomerId)
      .eq('is_active', true)
      .order('is_default', { ascending: false })
      .then(({ data }) => {
        const list = (data ?? []) as AddressOption[];
        setCustomerAddresses(list);
        setSelectedAddressId(list[0]?.id ?? '');
      });
  }, [activeBusiness, selectedCustomerId]);

  const loadOrders = useCallback(async () => {
    if (!activeBusiness || !canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { data, error: oErr } = await supabase.rpc('list_orders_paginated', {
        p_business_id: activeBusiness.business_id,
        p_query: debouncedQuery,
        p_status: statusFilter || null,
        p_sourcing_mode: sourcingFilter || null,
        p_limit: PAGE_SIZE,
        p_offset: page * PAGE_SIZE,
      });
      if (oErr) throw oErr;
      const list = (data ?? []) as OrderListRow[];
      setOrders(list);
      setTotalCount(list[0]?.total_count ? Number(list[0].total_count) : 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando pedidos.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, canRead, debouncedQuery, page, sourcingFilter, statusFilter]);

  useEffect(() => {
    void loadLookups();
  }, [loadLookups]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  if (!canRead) return <ForbiddenState />;

  const openDetail = async (orderId: string) => {
    if (!activeBusiness) return;
    const { data, error: dErr } = await supabase.rpc('get_order_detail', {
      p_business_id: activeBusiness.business_id,
      p_order_id: orderId,
    });
    if (dErr) {
      setError(dErr.message);
      return;
    }
    const payload = data as OrderDetailPayload;
    setDetail(payload);
    const netPaid = Number(payload.paid_gross) - Number(payload.refunded_total);
    const due = Math.max(0, Number(payload.order.total) - netPaid);
    setPayAmount(String(due > 0 ? Math.min(due, 5) : 0));
    setPayAccountId(cashAccounts[0]?.id ?? '');
    setPayRef('');
    setReschOpen(false);
    setCancelOpen(false);
  };

  const handleInlineCreateCustomer = async () => {
    if (!activeBusiness || !isOnline || !canWriteCustomer || !inlineCustName.trim() || !inlineCustPhone.trim()) return;
    setError(null);
    const { data: newCustId, error: cErr } = await supabase.rpc('upsert_customer', {
      p_business_id: activeBusiness.business_id,
      p_full_name: inlineCustName.trim(),
      p_phone: inlineCustPhone.trim(),
    });
    if (cErr) {
      setError(cErr.message);
      return;
    }
    setInlineCustName('');
    setInlineCustPhone('');
    setInlineCustOpen(false);
    await loadLookups();
    if (newCustId) setSelectedCustomerId(newCustId as string);
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canCreate) return;
    setCreating(true);
    setError(null);
    setFeedback(null);
    try {
      const activeLines = lines.filter((l) => l.product && Number(l.quantity) > 0);
      if (activeLines.length === 0) throw new Error('Agrega al menos un producto al pedido.');

      for (const l of activeLines) {
        const minAllowed = Number(l.product!.min_sale_price ?? l.product!.reference_cost ?? 0);
        const check = validateNegotiatedSalePrice(
          Number(l.unit_price || 0),
          Number(l.product!.sale_price || 0),
          minAllowed
        );
        if (!check.valid) {
          throw new Error(`${l.product!.name}: ${check.reason}`);
        }
      }

      const validLines = activeLines.map((l) => ({
        product_id: l.product!.id,
        quantity: Number(l.quantity),
        unit_price: Number(l.unit_price || 0),
        price_override_reason: l.price_override_reason.trim() || null,
        sourcing_type: sourcingMode,
      }));

      let finalAddressId = fulfillmentType === 'delivery' && customerMode === 'existing' ? (selectedAddressId || null) : null;
      if (
        fulfillmentType === 'delivery' &&
        customerMode === 'existing' &&
        selectedCustomerId &&
        !selectedAddressId &&
        delAddress.trim() &&
        saveAddressToCustomer &&
        canWriteCustomer
      ) {
        const { data: newAddrId } = await supabase.rpc('upsert_customer_address', {
          p_business_id: activeBusiness.business_id,
          p_customer_id: selectedCustomerId,
          p_label: 'Entrega',
          p_address: delAddress.trim(),
          p_reference: delRef.trim() || null,
          p_is_default: customerAddresses.length === 0,
        });
        if (newAddrId) finalAddressId = newAddrId as string;
      }

      const { data: orderId, error: cErr } = await supabase.rpc('create_order', {
        p_business_id: activeBusiness.business_id,
        p_sourcing_mode: sourcingMode,
        p_fulfillment_type: fulfillmentType,
        p_customer_id: customerMode === 'existing' ? (selectedCustomerId || null) : null,
        p_customer_name: customerMode === 'occasional' ? occName.trim() : '',
        p_customer_phone: customerMode === 'occasional' ? occPhone.trim() : '',
        p_delivery_point_id: fulfillmentType === 'pickup' ? (selectedPointId || null) : null,
        p_customer_address_id: finalAddressId,
        p_delivery_address: fulfillmentType === 'delivery' ? (delAddress.trim() || null) : null,
        p_delivery_reference: fulfillmentType === 'delivery' ? (delRef.trim() || null) : null,
        p_delivery_instructions: delInst.trim() || null,
        p_delivery_fee: fulfillmentType === 'delivery' ? Number(delFee || 0) : 0,
        p_requested_delivery_at: reqDeliveryAt ? new Date(reqDeliveryAt).toISOString() : null,
        p_notes: orderNotes.trim() || null,
        p_items: validLines,
        p_idempotency_key: createIdempotencyKey('ord'),
      });
      if (cErr) throw cErr;

      setNewOpen(false);
      setFeedback('Pedido creado en estado Pendiente de anticipo (S/ 5.00 requerido).');
      await loadOrders();
      if (orderId) await openDetail(orderId as string);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear el pedido.');
    } finally {
      setCreating(false);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !detail || !isOnline || !canRecordPayment) return;
    setError(null);
    const acc = cashAccounts.find((c) => c.id === payAccountId);
    const { error: pErr } = await supabase.rpc('record_order_payment', {
      p_business_id: activeBusiness.business_id,
      p_order_id: detail.order.id,
      p_cash_account_id: payAccountId,
      p_amount: Number(payAmount),
      p_payment_method: acc?.account_type ?? 'cash',
      p_idempotency_key: createIdempotencyKey('ordpay'),
      p_reference_code: payRef.trim() || null,
    });
    if (pErr) {
      setError(pErr.message);
      return;
    }
    setFeedback('Pago registrado en caja y aplicado al pedido.');
    await openDetail(detail.order.id);
    void loadOrders();
  };

  const handleAdvanceStatus = async (target: 'preparing' | 'ready') => {
    if (!activeBusiness || !detail || !isOnline || !canPrepare) return;
    setError(null);
    const { error: aErr } = await supabase.rpc('advance_order_status', {
      p_business_id: activeBusiness.business_id,
      p_order_id: detail.order.id,
      p_target_status: target,
    });
    if (aErr) {
      setError(aErr.message);
      return;
    }
    setFeedback(target === 'preparing' ? 'Pedido pasado a Preparación.' : 'Pedido marcado Listo para entregar.');
    await openDetail(detail.order.id);
    void loadOrders();
  };

  const handleDeliverOrder = async () => {
    if (!activeBusiness || !detail || !isOnline || !canDeliver) return;
    if (
      !window.confirm(
        `¿Confirmar entrega completa de ${detail.order.order_number}? Se creará la venta definitiva y se descontará el inventario atómicamente.`
      )
    ) {
      return;
    }
    setError(null);
    const { data: saleId, error: dErr } = await supabase.rpc('deliver_order', {
      p_business_id: activeBusiness.business_id,
      p_order_id: detail.order.id,
      p_idempotency_key: createIdempotencyKey('deliv'),
    });
    if (dErr) {
      setError(dErr.message);
      return;
    }
    setLastCreatedSaleId((saleId as string) ?? null);
    setLastCancelledRefundDue(0);
    setFeedback('Entrega confirmada: venta generada e inventario descontado en una transacción.');
    await openDetail(detail.order.id);
    void loadOrders();
  };

  const handleReschedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !detail || !isOnline || !canRescheduleCancel) return;
    setError(null);
    const { error: rErr } = await supabase.rpc('reschedule_order', {
      p_business_id: activeBusiness.business_id,
      p_order_id: detail.order.id,
      p_new_delivery_at: new Date(reschDate).toISOString(),
      p_requested_by: reschBy.trim(),
      p_reason: reschReason.trim(),
    });
    if (rErr) {
      setError(rErr.message);
      return;
    }
    setFeedback('Reprogramación única registrada (el vencimiento de 48h no se reinició).');
    setReschOpen(false);
    await openDetail(detail.order.id);
    void loadOrders();
  };

  const handleCancelOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !detail || !isOnline || !canRescheduleCancel) return;
    if (!window.confirm('¿Confirmar cancelación del pedido? Se liberarán las reservas activas sin retención automática de anticipos.')) {
      return;
    }
    setError(null);
    const { data, error: cErr } = await supabase.rpc('cancel_order', {
      p_business_id: activeBusiness.business_id,
      p_order_id: detail.order.id,
      p_reason: cancelReason.trim(),
    });
    if (cErr) {
      setError(cErr.message);
      return;
    }
    const res = data as { paid_to_resolve: number };
    setLastCreatedSaleId(null);
    setLastCancelledRefundDue(Number(res.paid_to_resolve ?? 0));
    setFeedback(
      `Pedido cancelado y reservas liberadas. Saldo pagado por resolver/reembolsar: ${formatPEN(res.paid_to_resolve)}.`
    );
    setCancelOpen(false);
    await openDetail(detail.order.id);
    void loadOrders();
  };

  const handleRunExpiry = async () => {
    if (!activeBusiness || !isOnline || !canRescheduleCancel) return;
    const { data, error: eErr } = await supabase.rpc('expire_overdue_reservations', {
      p_business_id: activeBusiness.business_id,
    });
    if (eErr) {
      setError(eErr.message);
      return;
    }
    setFeedback(`Verificación de vencimientos 48h ejecutada: ${data} pedidos vencidos liberados.`);
    void loadOrders();
  };

  const calcNewTotal = () => {
    const sub = lines.reduce((acc, l) => acc + Number(l.quantity || 0) * Number(l.unit_price || 0), 0);
    const fee = fulfillmentType === 'delivery' ? Number(delFee || 0) : 0;
    return sub + fee;
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Pedidos, Pagos y Reservas</h1>
          <p className="text-sm text-slate-500">
            Anticipo S/ 5 por pedido · Reserva 48h desde stock físico · Sin mezcla stock/preventa.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canRescheduleCancel ? (
            <Button size="sm" variant="outline" disabled={!isOnline} onClick={() => void handleRunExpiry()}>
              <Clock className="h-4 w-4" />
              Procesar vencimientos 48h
            </Button>
          ) : null}
          {canQuickSale ? (
            <Button size="sm" variant="secondary" disabled={!isOnline} onClick={() => setQuickSaleOpen(true)}>
              Venta rápida
            </Button>
          ) : null}
          {canCreate ? (
            <Button
              size="sm"
              disabled={!isOnline}
              onClick={() => {
                setSourcingMode('stock');
                setFulfillmentType('pickup');
                setCustomerMode(customers.length > 0 ? 'existing' : 'occasional');
                setSelectedCustomerId(customers[0]?.id ?? '');
                setSelectedPointId(deliveryPoints[0]?.id ?? '');
                setOccName('');
                setOccPhone('');
                setDelAddress('');
                setDelRef('');
                setDelInst('');
                setDelFee('0');
                setReqDeliveryAt('');
                setOrderNotes('');
                setLines([{ product: null, quantity: '1', unit_price: '0', price_override_reason: '' }]);
                setInlineCustOpen(false);
                setNewOpen(true);
              }}
            >
              <Plus className="h-4 w-4" />
              Nuevo pedido
            </Button>
          ) : null}
        </div>
      </div>

      {feedback ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          <span>{feedback}</span>
          <div className="flex gap-3">
            {lastCreatedSaleId ? (
              <Link to={`/ventas?saleId=${lastCreatedSaleId}`} className="font-semibold underline">
                Ver venta generada →
              </Link>
            ) : null}
            {lastCancelledRefundDue > 0 && canRefund ? (
              <Link to="/ventas?tab=cancellations" className="font-semibold underline">
                Registrar reembolso ahora →
              </Link>
            ) : null}
          </div>
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void loadOrders()} /> : null}

      <Card>
        <CardContent className="flex flex-col gap-3 pt-4 md:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
            <Input
              className="pl-9"
              placeholder="Buscar por número de pedido, cliente o teléfono..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
          <select
            value={sourcingFilter}
            onChange={(e) => {
              setSourcingFilter(e.target.value);
              setPage(0);
            }}
            className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm"
          >
            <option value="">Stock y Preventas</option>
            <option value="stock">Solo Stock</option>
            <option value="presale">Solo Preventa</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(0);
            }}
            className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm"
          >
            <option value="">Todos los estados</option>
            <option value="pending_deposit">Pendiente de anticipo</option>
            <option value="reserved">Reservado</option>
            <option value="preparing">Preparando</option>
            <option value="ready">Listo para entregar</option>
            <option value="delivered">Entregado</option>
            <option value="cancelled">Cancelado</option>
            <option value="expired">Vencido</option>
          </select>
        </CardContent>
      </Card>

      {loading ? (
        <LoadingState message="Cargando pedidos..." />
      ) : orders.length === 0 ? (
        <EmptyState
          title="Sin pedidos registrados"
          description="Crea tu primer pedido de stock o preventa."
        />
      ) : (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Pedidos ({totalCount})</CardTitle>
              <CardDescription>Estado operativo independiente del estado de pago</CardDescription>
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
                  <th className="py-2 pr-3">Pedido</th>
                  <th className="py-2 pr-3">Cliente</th>
                  <th className="py-2 pr-3">Tipo</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2 pr-3">Pago</th>
                  <th className="py-2 pr-3 text-right">Total / Saldo</th>
                  <th className="py-2 pr-3">Vence 48h</th>
                  <th className="py-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td className="py-2.5 pr-3 font-mono text-xs font-semibold">{o.order_number}</td>
                    <td className="py-2.5 pr-3">
                      <p className="font-medium text-slate-900">{o.customer_name}</p>
                      <p className="text-xs text-slate-500">{o.customer_phone}</p>
                    </td>
                    <td className="py-2.5 pr-3">
                      <Badge variant={o.sourcing_mode === 'presale' ? 'info' : 'default'}>
                        {o.sourcing_mode === 'presale' ? 'Preventa' : 'Stock'} · {o.fulfillment_type === 'delivery' ? 'Delivery' : 'Recogida'}
                      </Badge>
                    </td>
                    <td className="py-2.5 pr-3">
                      <Badge
                        variant={
                          o.status === 'delivered' || o.status === 'ready'
                            ? 'success'
                            : o.status === 'cancelled' || o.status === 'expired'
                              ? 'danger'
                              : 'warning'
                        }
                      >
                        {o.status}
                      </Badge>
                    </td>
                    <td className="py-2.5 pr-3">
                      <Badge variant={o.payment_status === 'paid' ? 'success' : o.payment_status === 'partial' ? 'warning' : 'default'}>
                        {o.payment_status}
                      </Badge>
                    </td>
                    <td className="py-2.5 pr-3 text-right text-xs">
                      <p className="font-semibold text-slate-900">{formatPEN(o.total)}</p>
                      <p className="text-slate-500">Saldo: {formatPEN(o.balance_due)}</p>
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-slate-600">
                      {o.reservation_expires_at
                        ? formatLimaDateTime(o.reservation_expires_at)
                        : o.sourcing_mode === 'presale' && o.deposit_confirmed_at
                          ? 'Al asignar stock'
                          : '—'}
                    </td>
                    <td className="py-2.5 text-right">
                      <Button size="sm" variant="outline" onClick={() => void openDetail(o.id)}>
                        Gestionar
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {/* Modal Nuevo Pedido */}
      {newOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleCreateOrder} className="max-h-[92vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-lg font-semibold text-slate-900">Nuevo pedido</h2>
              <button type="button" onClick={() => setNewOpen(false)} className="rounded p-1 text-slate-500">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Tipo de pedido (no mezclables)</label>
                <select
                  value={sourcingMode}
                  onChange={(e) => setSourcingMode(e.target.value as 'stock' | 'presale')}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="stock">Stock disponible</option>
                  <option value="presale">Preventa (cola FIFO)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Modalidad de entrega</label>
                <select
                  value={fulfillmentType}
                  onChange={(e) => setFulfillmentType(e.target.value as 'pickup' | 'delivery')}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="pickup">Recogida en punto del negocio</option>
                  <option value="delivery">Delivery a domicilio</option>
                </select>
              </div>
            </div>

            {/* Cliente existente u ocasional */}
            <div className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
                <div className="flex gap-3">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      checked={customerMode === 'existing'}
                      onChange={() => setCustomerMode('existing')}
                    />
                    Cliente registrado
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      checked={customerMode === 'occasional'}
                      onChange={() => setCustomerMode('occasional')}
                    />
                    Cliente ocasional
                  </label>
                </div>
                {customerMode === 'existing' && canWriteCustomer ? (
                  <button
                    type="button"
                    onClick={() => setInlineCustOpen((v) => !v)}
                    className="font-semibold text-slate-900 underline"
                  >
                    {inlineCustOpen ? 'Cancelar' : '+ Nuevo cliente'}
                  </button>
                ) : null}
              </div>
              {inlineCustOpen && customerMode === 'existing' ? (
                <div className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 sm:grid-cols-3">
                  <Input
                    className="h-9"
                    placeholder="Nombre cliente *"
                    value={inlineCustName}
                    onChange={(e) => setInlineCustName(e.target.value)}
                  />
                  <Input
                    className="h-9"
                    placeholder="Teléfono *"
                    value={inlineCustPhone}
                    onChange={(e) => setInlineCustPhone(e.target.value)}
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={!isOnline || !inlineCustName.trim() || !inlineCustPhone.trim()}
                    onClick={() => void handleInlineCreateCustomer()}
                  >
                    Guardar y usar
                  </Button>
                </div>
              ) : null}
              {customerMode === 'existing' ? (
                <select
                  value={selectedCustomerId}
                  onChange={(e) => setSelectedCustomerId(e.target.value)}
                  className="h-9 w-full rounded border border-slate-300 bg-white px-2 text-sm"
                >
                  <option value="">Selecciona cliente...</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>{c.full_name} ({c.phone})</option>
                  ))}
                </select>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input placeholder="Nombre cliente *" value={occName} onChange={(e) => setOccName(e.target.value)} />
                  <Input placeholder="Teléfono *" value={occPhone} onChange={(e) => setOccPhone(e.target.value)} />
                </div>
              )}
            </div>

            {/* Recogida o Delivery */}
            {fulfillmentType === 'pickup' ? (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Punto de recogida</label>
                <select
                  value={selectedPointId}
                  onChange={(e) => setSelectedPointId(e.target.value)}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="">Sin punto específico</option>
                  {deliveryPoints.map((dp) => (
                    <option key={dp.id} value={dp.id}>{dp.name} — {dp.address}</option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="space-y-2 rounded-xl border border-slate-200 p-3">
                {customerMode === 'existing' && customerAddresses.length > 0 ? (
                  <select
                    value={selectedAddressId}
                    onChange={(e) => setSelectedAddressId(e.target.value)}
                    className="h-9 w-full rounded border border-slate-300 bg-white px-2 text-xs"
                  >
                    <option value="">Escribir dirección manual...</option>
                    {customerAddresses.map((a) => (
                      <option key={a.id} value={a.id}>{a.label}: {a.address}</option>
                    ))}
                  </select>
                ) : null}
                <div className="grid gap-2 sm:grid-cols-3">
                  <Input
                    className="sm:col-span-2"
                    placeholder="Dirección de entrega (obligatoria si no eligió guardada)"
                    value={delAddress}
                    onChange={(e) => setDelAddress(e.target.value)}
                  />
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="Tarifa delivery PEN"
                    value={delFee}
                    onChange={(e) => setDelFee(e.target.value)}
                  />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input placeholder="Referencia" value={delRef} onChange={(e) => setDelRef(e.target.value)} />
                  <Input placeholder="Instrucciones de entrega" value={delInst} onChange={(e) => setDelInst(e.target.value)} />
                </div>
                {customerMode === 'existing' && selectedCustomerId && !selectedAddressId && delAddress.trim() && canWriteCustomer ? (
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={saveAddressToCustomer}
                      onChange={(e) => setSaveAddressToCustomer(e.target.checked)}
                    />
                    Guardar esta dirección también en la ficha del cliente
                  </label>
                ) : null}
              </div>
            )}

            {/* Líneas */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-slate-800">Productos del pedido</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setLines((prev) => [...prev, { product: null, quantity: '1', unit_price: '0', price_override_reason: '' }])
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                  Agregar línea
                </Button>
              </div>
              {lines.map((line, idx) => {
                const minAllowed = Number(line.product?.min_sale_price ?? line.product?.reference_cost ?? 0);
                const listPrice = Number(line.product?.sale_price ?? 0);
                const priceCheck = line.product
                  ? validateNegotiatedSalePrice(Number(line.unit_price || 0), listPrice, minAllowed)
                  : null;
                return (
                  <div key={idx} className="grid gap-2 rounded-lg border border-slate-200 p-2 sm:grid-cols-12">
                    <div className="sm:col-span-6">
                      <ProductPicker
                        selected={line.product}
                        priceMode="sale"
                        onSelect={(prod) =>
                          setLines((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? { ...row, product: prod, unit_price: String(prod.sale_price ?? row.unit_price) }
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
                      value={line.quantity}
                      onChange={(e) =>
                        setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row)))
                      }
                      className="h-9 sm:col-span-2"
                    />
                    <Input
                      type="number"
                      step="0.01"
                      min={minAllowed > 0 ? minAllowed : 0}
                      value={line.unit_price}
                      onChange={(e) =>
                        setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, unit_price: e.target.value } : row)))
                      }
                      className={`h-9 sm:col-span-3 ${priceCheck && !priceCheck.valid ? 'border-rose-400 bg-rose-50' : ''}`}
                    />
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="flex items-center justify-center text-slate-400 hover:text-rose-600 sm:col-span-1"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                    {line.product ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] sm:col-span-12">
                        <span className="text-slate-500">
                          Lista: <strong>{formatPEN(listPrice)}</strong> · Mínimo (compra + gastos):{' '}
                          <strong className="text-slate-800">{formatPEN(minAllowed)}</strong>
                        </span>
                        {priceCheck && !priceCheck.valid ? (
                          <span className="font-medium text-rose-600">{priceCheck.reason}</span>
                        ) : priceCheck?.isBelowListPrice ? (
                          <div className="flex flex-1 items-center justify-end gap-2">
                            <Badge variant="warning">Precio negociado (≥ mínimo)</Badge>
                            <Input
                              className="h-7 max-w-[200px] text-[11px]"
                              placeholder="Motivo opcional (ej. cliente frecuente)"
                              value={line.price_override_reason}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, price_override_reason: e.target.value } : row
                                  )
                                )
                              }
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Fecha/hora solicitada (opcional)</label>
                <Input type="datetime-local" value={reqDeliveryAt} onChange={(e) => setReqDeliveryAt(e.target.value)} />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Notas</label>
                <Input value={orderNotes} onChange={(e) => setOrderNotes(e.target.value)} />
              </div>
            </div>

            <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 text-sm">
              <span>Total pedido (sin descuentos V1): <strong>{formatPEN(calcNewTotal())}</strong></span>
              <span className="text-xs text-slate-600">Anticipo mínimo: <strong>S/ 5.00</strong></span>
            </div>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setNewOpen(false)}>Cancelar</Button>
              <Button type="submit" disabled={creating || !isOnline}>
                {creating ? 'Creando...' : 'Crear pedido'}
              </Button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Modal Detalle de Pedido */}
      {detail ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[92vh] w-full max-w-3xl space-y-5 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  {detail.order.order_number} · {detail.order.customer_name_snapshot}
                </h2>
                <p className="text-xs text-slate-500">
                  Tel: {detail.order.customer_phone_snapshot} · {detail.order.sourcing_mode === 'presale' ? 'Preventa' : 'Stock'} · {detail.order.fulfillment_type}
                </p>
              </div>
              <button type="button" onClick={() => setDetail(null)} className="rounded p-1 text-slate-500">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid gap-3 rounded-xl bg-slate-50 p-3 text-xs sm:grid-cols-4">
              <div>
                <p className="text-slate-500">Estado pedido</p>
                <p className="font-semibold text-slate-900">{detail.order.status}</p>
              </div>
              <div>
                <p className="text-slate-500">Total / Delivery</p>
                <p className="font-semibold text-slate-900">
                  {formatPEN(detail.order.total)} ({formatPEN(detail.order.delivery_fee)})
                </p>
              </div>
              <div>
                <p className="text-slate-500">Pagado neto / Saldo</p>
                <p className="font-semibold text-emerald-700">
                  {formatPEN(Number(detail.paid_gross) - Number(detail.refunded_total))} / {formatPEN(Math.max(0, Number(detail.order.total) - (Number(detail.paid_gross) - Number(detail.refunded_total))))}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Vencimiento 48h</p>
                <p className="font-semibold text-slate-900">
                  {detail.order.reservation_expires_at ? formatLimaDateTime(detail.order.reservation_expires_at) : 'Aún no iniciado'}
                </p>
              </div>
            </div>

            {/* Líneas */}
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-1.5 pr-3">Producto</th>
                  <th className="py-1.5 pr-3 text-right">Cant.</th>
                  <th className="py-1.5 pr-3 text-right">Reservado</th>
                  <th className="py-1.5 pr-3 text-right">Precio u.</th>
                  <th className="py-1.5 text-right">Subtotal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {detail.items.map((it) => (
                  <tr key={it.id}>
                    <td className="py-2 pr-3 font-medium">
                      {it.product_name_snapshot} <span className="font-mono text-slate-400">{it.sku_snapshot}</span>
                    </td>
                    <td className="py-2 pr-3 text-right">{Number(it.quantity)}</td>
                    <td className="py-2 pr-3 text-right font-semibold text-emerald-700">{Number(it.reserved_qty)}</td>
                    <td className="py-2 pr-3 text-right">
                      <span>{formatPEN(it.unit_price)}</span>
                      {it.list_price && Number(it.unit_price) < Number(it.list_price) ? (
                        <p className="text-[10px] text-amber-700">
                          Lista {formatPEN(it.list_price)}
                          {it.min_price_snapshot ? ` · Mín ${formatPEN(it.min_price_snapshot)}` : ''}
                          {it.price_override_reason ? ` · ${it.price_override_reason}` : ''}
                        </p>
                      ) : null}
                    </td>
                    <td className="py-2 text-right font-medium">{formatPEN(it.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Registrar pago */}
            {canRecordPayment &&
            !['cancelled', 'expired'].includes(detail.order.status) &&
            Number(detail.paid_gross) - Number(detail.refunded_total) < Number(detail.order.total) ? (
              <form onSubmit={handleRecordPayment} className="space-y-3 rounded-xl border border-slate-200 p-4">
                <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <CreditCard className="h-4 w-4" />
                  Registrar pago (parcial o total)
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <select
                    value={payAccountId}
                    onChange={(e) => setPayAccountId(e.target.value)}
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
                    placeholder="Código operación / ref"
                    className="h-9"
                  />
                </div>
                <Button type="submit" size="sm" disabled={!isOnline || !payAccountId}>
                  Registrar pago
                </Button>
              </form>
            ) : null}

            {/* Acciones de flujo: Preparar, Listo, Reprogramar, Cancelar */}
            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
              {canPrepare && detail.order.status === 'reserved' ? (
                <Button size="sm" variant="secondary" disabled={!isOnline} onClick={() => void handleAdvanceStatus('preparing')}>
                  Iniciar preparación
                </Button>
              ) : null}
              {canPrepare && ['reserved', 'preparing'].includes(detail.order.status) ? (
                <Button size="sm" disabled={!isOnline} onClick={() => void handleAdvanceStatus('ready')}>
                  <CheckCircle2 className="h-4 w-4" />
                  Marcar Listo para entregar
                </Button>
              ) : null}
              {canDeliver && detail.order.status === 'ready' ? (
                <Button size="sm" disabled={!isOnline} onClick={() => void handleDeliverOrder()}>
                  <CheckCircle2 className="h-4 w-4" />
                  Confirmar entrega (crear venta)
                </Button>
              ) : null}
              {canRescheduleCancel &&
              detail.order.deposit_confirmed_at &&
              detail.reschedules.length === 0 &&
              ['reserved', 'preparing', 'ready'].includes(detail.order.status) ? (
                <Button size="sm" variant="outline" onClick={() => setReschOpen((v) => !v)}>
                  <CalendarClock className="h-4 w-4" />
                  Reprogramar (1 vez)
                </Button>
              ) : null}
              {canRescheduleCancel && !['delivered', 'cancelled', 'expired'].includes(detail.order.status) ? (
                <Button size="sm" variant="danger" onClick={() => setCancelOpen((v) => !v)}>
                  <XCircle className="h-4 w-4" />
                  Cancelar pedido
                </Button>
              ) : null}
            </div>

            {reschOpen ? (
              <form onSubmit={handleReschedule} className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/40 p-4">
                <p className="text-xs font-semibold text-amber-900">
                  Reprogramación única (NO reinicia ni extiende el vencimiento de 48h)
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input type="datetime-local" required value={reschDate} onChange={(e) => setReschDate(e.target.value)} />
                  <Input placeholder="Solicitado por *" required value={reschBy} onChange={(e) => setReschBy(e.target.value)} />
                </div>
                <Input placeholder="Motivo obligatorio *" required value={reschReason} onChange={(e) => setReschReason(e.target.value)} />
                <Button type="submit" size="sm" disabled={!isOnline}>Guardar reprogramación</Button>
              </form>
            ) : null}

            {cancelOpen ? (
              <form onSubmit={handleCancelOrder} className="space-y-2 rounded-xl border border-rose-200 bg-rose-50/40 p-4">
                <p className="text-xs font-semibold text-rose-900">
                  Cancelar pedido liberará todas las reservas sin retención automática de pagos.
                </p>
                <Input placeholder="Motivo de cancelación *" required value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                <Button type="submit" size="sm" variant="danger" disabled={!isOnline}>Confirmar cancelación</Button>
              </form>
            ) : null}
          </div>
        </div>
      ) : null}
      <QuickSaleModal
        open={quickSaleOpen}
        onClose={() => setQuickSaleOpen(false)}
        onCompleted={(saleId) => {
          setQuickSaleOpen(false);
          setLastCreatedSaleId(saleId);
          setFeedback('Venta rápida registrada y cobrada correctamente.');
          void loadOrders();
        }}
      />
    </div>
  );
}
