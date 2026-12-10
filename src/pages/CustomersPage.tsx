import { useCallback, useEffect, useState } from 'react';
import { MapPin, Plus, Search, Store, UserPlus, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { formatLimaDateTime, formatPEN } from '@/lib/format';
import { useAuth } from '@/contexts/AuthContext';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface CustomerRow {
  id: string;
  full_name: string;
  phone: string;
  email: string | null;
  notes: string | null;
  is_active: boolean;
  addresses_count: number;
  orders_total: number;
  orders_delivered: number;
  orders_cancelled: number;
  total_count: number;
}

interface AddressRow {
  id: string;
  label: string | null;
  address: string;
  reference: string | null;
  district: string | null;
  city: string | null;
  is_default: boolean;
  is_active: boolean;
}

interface CustomerOrderRow {
  id: string;
  order_number: string;
  status: string;
  payment_status: string;
  total: number;
  created_at: string;
}

interface DeliveryPointRow {
  id: string;
  name: string;
  address: string;
  reference: string | null;
  opening_hours: string | null;
  instructions: string | null;
  is_active: boolean;
}

const PAGE_SIZE = 15;

export function CustomersPage() {
  const { activeBusiness, hasAnyPermission, hasPermission, isOnline } = useAuth();
  const [tab, setTab] = useState<'customers' | 'points'>('customers');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(0);

  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [points, setPoints] = useState<DeliveryPointRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Nuevo cliente
  const [custModalOpen, setCustModalOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<CustomerRow | null>(null);
  const [cName, setCName] = useState('');
  const [cPhone, setCPhone] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cNotes, setCNotes] = useState('');

  // Ficha de cliente (direcciones + historial)
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRow | null>(null);
  const [addresses, setAddresses] = useState<AddressRow[]>([]);
  const [custOrders, setCustOrders] = useState<CustomerOrderRow[]>([]);
  const [addrLabel, setAddrLabel] = useState('Casa');
  const [addrLine, setAddrLine] = useState('');
  const [addrRef, setAddrRef] = useState('');
  const [addrDistrict, setAddrDistrict] = useState('');
  const [addrDefault, setAddrDefault] = useState(true);

  // Nuevo punto de entrega
  const [dpName, setDpName] = useState('');
  const [dpAddress, setDpAddress] = useState('');
  const [dpRef, setDpRef] = useState('');
  const [dpHours, setDpHours] = useState('');
  const [dpInst, setDpInst] = useState('');

  const canRead = hasAnyPermission(['customers.read', 'customers.write', 'orders.create']);
  const canWrite = hasPermission('customers.write');
  const canManagePoints = hasPermission('settings.manage');

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(searchInput);
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadData = useCallback(async () => {
    if (!activeBusiness || !canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [cRes, dpRes] = await Promise.all([
        supabase.rpc('search_customers_paginated', {
          p_business_id: activeBusiness.business_id,
          p_query: debouncedQuery,
          p_limit: PAGE_SIZE,
          p_offset: page * PAGE_SIZE,
        }),
        supabase
          .from('delivery_points')
          .select('id, name, address, reference, opening_hours, instructions, is_active')
          .eq('business_id', activeBusiness.business_id)
          .order('name'),
      ]);
      if (cRes.error) throw cRes.error;
      if (dpRes.error) throw dpRes.error;
      const list = (cRes.data ?? []) as CustomerRow[];
      setCustomers(list);
      setTotalCount(list[0]?.total_count ? Number(list[0].total_count) : 0);
      setPoints((dpRes.data ?? []) as DeliveryPointRow[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando clientes.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, canRead, debouncedQuery, page]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!canRead) return <ForbiddenState />;

  const openCustomerSheet = async (cust: CustomerRow) => {
    if (!activeBusiness) return;
    setSelectedCustomer(cust);
    const [aRes, oRes] = await Promise.all([
      supabase
        .from('customer_addresses')
        .select('id, label, address, reference, district, city, is_default, is_active')
        .eq('business_id', activeBusiness.business_id)
        .eq('customer_id', cust.id)
        .order('is_default', { ascending: false }),
      supabase
        .from('orders')
        .select('id, order_number, status, payment_status, total, created_at')
        .eq('business_id', activeBusiness.business_id)
        .eq('customer_id', cust.id)
        .order('created_at', { ascending: false })
        .limit(20),
    ]);
    setAddresses((aRes.data ?? []) as AddressRow[]);
    setCustOrders((oRes.data ?? []) as CustomerOrderRow[]);
  };

  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canWrite) return;
    setError(null);
    const { error: uErr } = await supabase.rpc('upsert_customer', {
      p_business_id: activeBusiness.business_id,
      p_customer_id: editingCustomer?.id ?? null,
      p_full_name: cName.trim(),
      p_phone: cPhone.trim(),
      p_email: cEmail.trim() || null,
      p_notes: cNotes.trim() || null,
    });
    if (uErr) {
      setError(uErr.message);
      return;
    }
    setCustModalOpen(false);
    setFeedback(editingCustomer ? 'Cliente actualizado.' : 'Cliente registrado.');
    void loadData();
  };

  const handleAddAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !selectedCustomer || !isOnline || !canWrite || !addrLine.trim()) return;
    const { error: aErr } = await supabase.rpc('upsert_customer_address', {
      p_business_id: activeBusiness.business_id,
      p_customer_id: selectedCustomer.id,
      p_label: addrLabel,
      p_address: addrLine.trim(),
      p_reference: addrRef.trim() || null,
      p_district: addrDistrict.trim() || null,
      p_is_default: addrDefault,
    });
    if (aErr) {
      setError(aErr.message);
      return;
    }
    setAddrLine('');
    setAddrRef('');
    setAddrDistrict('');
    setFeedback('Dirección guardada.');
    await openCustomerSheet(selectedCustomer);
    void loadData();
  };

  const handleCreatePoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canManagePoints || !dpName.trim() || !dpAddress.trim()) return;
    const { error: pErr } = await supabase.rpc('upsert_delivery_point', {
      p_business_id: activeBusiness.business_id,
      p_name: dpName.trim(),
      p_address: dpAddress.trim(),
      p_reference: dpRef.trim() || null,
      p_opening_hours: dpHours.trim() || null,
      p_instructions: dpInst.trim() || null,
    });
    if (pErr) {
      setError(pErr.message);
      return;
    }
    setDpName('');
    setDpAddress('');
    setDpRef('');
    setDpHours('');
    setDpInst('');
    setFeedback('Punto de recogida registrado.');
    void loadData();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Clientes y Puntos de Entrega</h1>
          <p className="text-sm text-slate-500">
            Direcciones etiquetadas de clientes separadas de los puntos de recogida del negocio.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={tab === 'customers' ? 'primary' : 'outline'} onClick={() => setTab('customers')}>
            Clientes ({totalCount})
          </Button>
          <Button size="sm" variant={tab === 'points' ? 'primary' : 'outline'} onClick={() => setTab('points')}>
            <Store className="h-4 w-4" />
            Puntos de recogida ({points.length})
          </Button>
          {canWrite && tab === 'customers' ? (
            <Button
              size="sm"
              disabled={!isOnline}
              onClick={() => {
                setEditingCustomer(null);
                setCName('');
                setCPhone('');
                setCEmail('');
                setCNotes('');
                setCustModalOpen(true);
              }}
            >
              <UserPlus className="h-4 w-4" />
              Nuevo cliente
            </Button>
          ) : null}
        </div>
      </div>

      {feedback ? (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {feedback}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void loadData()} /> : null}

      {tab === 'customers' ? (
        <>
          <Card>
            <CardContent className="pt-4">
              <div className="relative">
                <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
                <Input
                  className="pl-9"
                  placeholder="Buscar cliente por nombre o teléfono..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
              </div>
            </CardContent>
          </Card>

          {loading ? (
            <LoadingState message="Cargando clientes..." />
          ) : customers.length === 0 ? (
            <EmptyState
              title="Sin clientes registrados"
              description="Registra clientes frecuentes o crea pedidos con cliente ocasional."
            />
          ) : (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Directorio ({totalCount})</CardTitle>
                  <CardDescription>Historial de pedidos y direcciones</CardDescription>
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
                      <th className="py-2 pr-3">Cliente</th>
                      <th className="py-2 pr-3">Teléfono</th>
                      <th className="py-2 pr-3 text-center">Direcciones</th>
                      <th className="py-2 pr-3 text-center">Pedidos (Entr. / Canc.)</th>
                      <th className="py-2 text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {customers.map((c) => (
                      <tr key={c.id}>
                        <td className="py-2.5 pr-3 font-medium text-slate-900">{c.full_name}</td>
                        <td className="py-2.5 pr-3 font-mono text-xs text-slate-600">{c.phone}</td>
                        <td className="py-2.5 pr-3 text-center text-xs">{Number(c.addresses_count)}</td>
                        <td className="py-2.5 pr-3 text-center text-xs">
                          <span className="font-semibold">{Number(c.orders_total)}</span>
                          {' ('}
                          <span className="text-emerald-700">{Number(c.orders_delivered)}</span>
                          {' / '}
                          <span className="text-rose-600">{Number(c.orders_cancelled)}</span>
                          {')'}
                        </td>
                        <td className="py-2.5 text-right">
                          <div className="inline-flex gap-1">
                            <Button size="sm" variant="outline" onClick={() => void openCustomerSheet(c)}>
                              Ficha
                            </Button>
                            {canWrite ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setEditingCustomer(c);
                                  setCName(c.full_name);
                                  setCPhone(c.phone);
                                  setCEmail(c.email ?? '');
                                  setCNotes(c.notes ?? '');
                                  setCustModalOpen(true);
                                }}
                              >
                                Editar
                              </Button>
                            ) : null}
                          </div>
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
              <CardTitle>Puntos de recogida del negocio</CardTitle>
              <CardDescription>Utilizados en pedidos con modalidad Recogida (pickup)</CardDescription>
            </CardHeader>
            <CardContent>
              {points.length === 0 ? (
                <EmptyState title="Sin puntos de recogida" description="Configura al menos una tienda o punto de entrega." />
              ) : (
                <ul className="space-y-2.5">
                  {points.map((pt) => (
                    <li key={pt.id} className="rounded-lg border border-slate-200 p-3 text-sm">
                      <div className="flex items-center justify-between">
                        <p className="font-semibold text-slate-900">{pt.name}</p>
                        <Badge variant={pt.is_active ? 'success' : 'default'}>{pt.is_active ? 'Activo' : 'Inactivo'}</Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600">{pt.address}</p>
                      {pt.opening_hours ? <p className="text-xs text-slate-500">Horario: {pt.opening_hours}</p> : null}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {canManagePoints ? (
            <Card>
              <CardHeader>
                <CardTitle>Nuevo punto de recogida</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleCreatePoint} className="space-y-3">
                  <Input placeholder="Nombre (Ej. Tienda Miraflores) *" value={dpName} onChange={(e) => setDpName(e.target.value)} />
                  <Input placeholder="Dirección *" value={dpAddress} onChange={(e) => setDpAddress(e.target.value)} />
                  <Input placeholder="Referencia" value={dpRef} onChange={(e) => setDpRef(e.target.value)} />
                  <Input placeholder="Horario de atención" value={dpHours} onChange={(e) => setDpHours(e.target.value)} />
                  <Input placeholder="Instrucciones de recogida" value={dpInst} onChange={(e) => setDpInst(e.target.value)} />
                  <Button type="submit" className="w-full" disabled={!isOnline || !dpName.trim() || !dpAddress.trim()}>
                    <Plus className="h-4 w-4" />
                    Guardar punto
                  </Button>
                </form>
              </CardContent>
            </Card>
          ) : null}
        </div>
      )}

      {/* Modal Nuevo/Editar Cliente */}
      {custModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleSaveCustomer} className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">
                {editingCustomer ? 'Editar cliente' : 'Nuevo cliente'}
              </h2>
              <button type="button" onClick={() => setCustModalOpen(false)} className="rounded p-1 text-slate-500">
                <X className="h-4 w-4" />
              </button>
            </div>
            <Input placeholder="Nombre completo *" value={cName} onChange={(e) => setCName(e.target.value)} required />
            <Input placeholder="Teléfono *" value={cPhone} onChange={(e) => setCPhone(e.target.value)} required />
            <Input placeholder="Correo (opcional)" type="email" value={cEmail} onChange={(e) => setCEmail(e.target.value)} />
            <Input placeholder="Notas" value={cNotes} onChange={(e) => setCNotes(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setCustModalOpen(false)}>Cancelar</Button>
              <Button type="submit" disabled={!isOnline}>Guardar</Button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Modal Ficha de Cliente */}
      {selectedCustomer ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-2xl space-y-5 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">{selectedCustomer.full_name}</h2>
                <p className="text-xs text-slate-500">Tel: {selectedCustomer.phone}</p>
              </div>
              <button type="button" onClick={() => setSelectedCustomer(null)} className="rounded p-1 text-slate-500">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
                <MapPin className="h-4 w-4" />
                Direcciones guardadas ({addresses.length})
              </h3>
              {addresses.length === 0 ? (
                <p className="text-xs text-slate-500">Sin direcciones registradas.</p>
              ) : (
                <ul className="space-y-2">
                  {addresses.map((a) => (
                    <li key={a.id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs">
                      <div>
                        <span className="font-semibold text-slate-900">{a.label ?? 'Dirección'}:</span> {a.address}
                        {a.district ? ` (${a.district})` : ''}
                        {a.reference ? ` · Ref: ${a.reference}` : ''}
                      </div>
                      {a.is_default ? <Badge variant="info">Principal</Badge> : null}
                    </li>
                  ))}
                </ul>
              )}

              {canWrite ? (
                <form onSubmit={handleAddAddress} className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2">
                  <select
                    value={addrLabel}
                    onChange={(e) => setAddrLabel(e.target.value)}
                    className="h-9 rounded border border-slate-300 bg-white px-2 text-xs"
                  >
                    <option value="Casa">Casa</option>
                    <option value="Trabajo">Trabajo</option>
                    <option value="Otra">Otra</option>
                  </select>
                  <Input className="h-9" placeholder="Distrito" value={addrDistrict} onChange={(e) => setAddrDistrict(e.target.value)} />
                  <Input className="h-9 sm:col-span-2" placeholder="Dirección exacta *" value={addrLine} onChange={(e) => setAddrLine(e.target.value)} />
                  <Input className="h-9" placeholder="Referencia" value={addrRef} onChange={(e) => setAddrRef(e.target.value)} />
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input type="checkbox" checked={addrDefault} onChange={(e) => setAddrDefault(e.target.checked)} />
                    Marcar principal
                  </label>
                  <Button type="submit" size="sm" className="sm:col-span-2" disabled={!isOnline || !addrLine.trim()}>
                    Añadir dirección
                  </Button>
                </form>
              ) : null}
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-800">Últimos pedidos ({custOrders.length})</h3>
              {custOrders.length === 0 ? (
                <p className="text-xs text-slate-500">Sin pedidos aún.</p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-1.5 pr-3">Pedido</th>
                      <th className="py-1.5 pr-3">Fecha</th>
                      <th className="py-1.5 pr-3">Estado</th>
                      <th className="py-1.5 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {custOrders.map((o) => (
                      <tr key={o.id}>
                        <td className="py-1.5 pr-3 font-mono font-semibold">{o.order_number}</td>
                        <td className="py-1.5 pr-3 text-slate-500">{formatLimaDateTime(o.created_at)}</td>
                        <td className="py-1.5 pr-3"><Badge variant="default">{o.status}</Badge></td>
                        <td className="py-1.5 text-right font-medium">{formatPEN(o.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
