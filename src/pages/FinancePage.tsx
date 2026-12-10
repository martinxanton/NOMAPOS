import { useCallback, useEffect, useState } from 'react';
import { Banknote, Calculator, Landmark, Receipt, Wallet } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { createIdempotencyKey, formatLimaDateTime, formatPEN } from '@/lib/format';
import { uploadPrivateBusinessFile } from '@/lib/image';
import { useAuth } from '@/contexts/AuthContext';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface FinancialOverview {
  sensitive_included: boolean;
  cash_total: number;
  cash_accounts: { id: string; name: string; account_type: string; balance: number }[];
  inventory_value: number;
  accounts_receivable: number;
  accounts_payable: number;
  unearned_deposits: number;
  sales_gross?: number;
  sales_refunds?: number;
  sales_net?: number;
  cogs?: number;
  gross_profit?: number;
  operating_expenses?: number;
  operating_result?: number;
  capital_contributed?: number;
  capital_returned?: number;
  capital_pending?: number;
  personal_withdrawals?: number;
}

interface CashMovementRow {
  id: string;
  direction: 'in' | 'out';
  movement_type: string;
  amount: number;
  description: string | null;
  created_at: string;
  cash_account: { name: string } | null;
  actor: { display_name: string | null; dni: string | null } | null;
}

interface CashClosingRow {
  id: string;
  period_start: string;
  period_end: string;
  expected_amount: number;
  counted_amount: number;
  difference_amount: number;
  notes: string | null;
  closed_at: string;
  cash_account: { name: string } | null;
}

const PAGE_SIZE = 20;

export function FinancePage() {
  const { activeBusiness, hasAnyPermission, hasPermission, isOnline } = useAuth();
  const [tab, setTab] = useState<'movements' | 'expenses' | 'capital' | 'closings'>('movements');
  const [overview, setOverview] = useState<FinancialOverview | null>(null);
  const [movements, setMovements] = useState<CashMovementRow[]>([]);
  const [closings, setClosings] = useState<CashClosingRow[]>([]);
  const [accountFilter, setAccountFilter] = useState('');
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Form gasto / retiro
  const [expAccountId, setExpAccountId] = useState('');
  const [expCategory, setExpCategory] = useState('Operativo');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expFile, setExpFile] = useState<File | null>(null);

  const [wdrAccountId, setWdrAccountId] = useState('');
  const [wdrAmount, setWdrAmount] = useState('');
  const [wdrReason, setWdrReason] = useState('');

  // Form capital
  const [capAccountId, setCapAccountId] = useState('');
  const [capType, setCapType] = useState<'contribution' | 'return'>('contribution');
  const [capAmount, setCapAmount] = useState('');
  const [capNotes, setCapNotes] = useState('');

  // Form cierre de caja
  const [closeAccountId, setCloseAccountId] = useState('');
  const [closeStart, setCloseStart] = useState('');
  const [closeEnd, setCloseEnd] = useState('');
  const [closeCounted, setCloseCounted] = useState('');
  const [closeNotes, setCloseNotes] = useState('');

  const canAccess = hasAnyPermission(['cash.read', 'cash.close', 'capital.manage', 'reports.sensitive.view', 'expenses.write']);
  const canExpenses = hasPermission('expenses.write');
  const canCapital = hasPermission('capital.manage');
  const canClose = hasPermission('cash.close');

  const loadData = useCallback(async () => {
    if (!activeBusiness || !canAccess) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const bizId = activeBusiness.business_id;
    try {
      const ovRes = await supabase.rpc('get_financial_overview', { p_business_id: bizId });
      if (ovRes.error) throw ovRes.error;
      const ov = ovRes.data as FinancialOverview;
      setOverview(ov);
      const firstAcc = ov.cash_accounts[0]?.id ?? '';
      if (firstAcc) {
        setExpAccountId((prev) => prev || firstAcc);
        setWdrAccountId((prev) => prev || firstAcc);
        setCapAccountId((prev) => prev || firstAcc);
        setCloseAccountId((prev) => prev || firstAcc);
      }

      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      let movQ = supabase
        .from('cash_movements')
        .select('id, direction, movement_type, amount, description, created_at, cash_account:cash_accounts(name), actor:profiles(display_name, dni)')
        .eq('business_id', bizId)
        .order('created_at', { ascending: false })
        .range(from, to);
      if (accountFilter) movQ = movQ.eq('cash_account_id', accountFilter);

      const [mRes, cRes] = await Promise.all([
        movQ,
        supabase
          .from('cash_closings')
          .select('id, period_start, period_end, expected_amount, counted_amount, difference_amount, notes, closed_at, cash_account:cash_accounts(name)')
          .eq('business_id', bizId)
          .order('closed_at', { ascending: false })
          .limit(20),
      ]);
      if (mRes.error) throw mRes.error;
      if (cRes.error) throw cRes.error;
      setMovements((mRes.data ?? []) as unknown as CashMovementRow[]);
      setClosings((cRes.data ?? []) as unknown as CashClosingRow[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando finanzas.');
    } finally {
      setLoading(false);
    }
  }, [accountFilter, activeBusiness, canAccess, page]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!canAccess) return <ForbiddenState />;
  if (loading && !overview) return <LoadingState message="Cargando caja y situación financiera..." />;
  if (error && !overview) return <ErrorState message={error} onRetry={() => void loadData()} />;

  const handleRecordExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canExpenses) return;
    setError(null);
    setFeedback(null);
    try {
      let receiptPath: string | null = null;
      if (expFile) {
        receiptPath = await uploadPrivateBusinessFile({
          businessId: activeBusiness.business_id,
          folder: 'expenses',
          entityId: crypto.randomUUID(),
          file: expFile,
        });
      }
      const { error: eErr } = await supabase.rpc('record_expense', {
        p_business_id: activeBusiness.business_id,
        p_cash_account_id: expAccountId,
        p_category: expCategory.trim(),
        p_description: expDesc.trim(),
        p_amount: Number(expAmount),
        p_idempotency_key: createIdempotencyKey('exp'),
        p_receipt_storage_path: receiptPath,
      });
      if (eErr) throw eErr;
      setExpDesc('');
      setExpAmount('');
      setExpFile(null);
      setFeedback('Gasto operativo registrado en caja (separado de compras de inventario).');
      void loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al registrar gasto.');
    }
  };

  const handleRecordWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canExpenses) return;
    setError(null);
    const { error: wErr } = await supabase.rpc('record_withdrawal', {
      p_business_id: activeBusiness.business_id,
      p_cash_account_id: wdrAccountId,
      p_amount: Number(wdrAmount),
      p_reason: wdrReason.trim(),
      p_idempotency_key: createIdempotencyKey('wdr'),
    });
    if (wErr) {
      setError(wErr.message);
      return;
    }
    setWdrAmount('');
    setWdrReason('');
    setFeedback('Retiro personal registrado (separado de gastos operativos y devolución de capital).');
    void loadData();
  };

  const handleRecordCapital = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canCapital) return;
    setError(null);
    const rpcName = capType === 'contribution' ? 'record_capital_contribution' : 'record_capital_return';
    const { error: cErr } = await supabase.rpc(rpcName, {
      p_business_id: activeBusiness.business_id,
      p_cash_account_id: capAccountId,
      p_amount: Number(capAmount),
      p_idempotency_key: createIdempotencyKey(capType === 'contribution' ? 'capin' : 'capout'),
      p_notes: capNotes.trim() || null,
    });
    if (cErr) {
      setError(cErr.message);
      return;
    }
    setCapAmount('');
    setCapNotes('');
    setFeedback(
      capType === 'contribution'
        ? 'Aporte de capital registrado (no afecta ventas ni ganancia).'
        : 'Devolución de capital registrada (reduce capital pendiente; no es gasto operativo).'
    );
    void loadData();
  };

  const handleCloseCash = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !isOnline || !canClose) return;
    if (!window.confirm('¿Confirmar cierre de caja para este periodo? El registro será inmutable.')) return;
    setError(null);
    const { error: clErr } = await supabase.rpc('close_cash_register', {
      p_business_id: activeBusiness.business_id,
      p_cash_account_id: closeAccountId,
      p_period_start: new Date(closeStart).toISOString(),
      p_period_end: new Date(closeEnd).toISOString(),
      p_counted_amount: Number(closeCounted),
      p_idempotency_key: createIdempotencyKey('close'),
      p_notes: closeNotes.trim() || null,
    });
    if (clErr) {
      setError(clErr.message);
      return;
    }
    setCloseCounted('');
    setCloseNotes('');
    setFeedback('Cierre de caja registrado con diferencia auditada.');
    void loadData();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Caja, Finanzas y Capital</h1>
          <p className="text-sm text-slate-500">
            El saldo de caja no equivale a ganancia. Capital, gastos, compras, anticipos y ventas se muestran separados.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={tab === 'movements' ? 'primary' : 'outline'} onClick={() => setTab('movements')}>
            <Wallet className="h-4 w-4" />
            Movimientos
          </Button>
          {canExpenses ? (
            <Button size="sm" variant={tab === 'expenses' ? 'primary' : 'outline'} onClick={() => setTab('expenses')}>
              <Receipt className="h-4 w-4" />
              Gastos y retiros
            </Button>
          ) : null}
          {canCapital ? (
            <Button size="sm" variant={tab === 'capital' ? 'primary' : 'outline'} onClick={() => setTab('capital')}>
              <Landmark className="h-4 w-4" />
              Capital
            </Button>
          ) : null}
          {canClose ? (
            <Button size="sm" variant={tab === 'closings' ? 'primary' : 'outline'} onClick={() => setTab('closings')}>
              <Calculator className="h-4 w-4" />
              Cierres de caja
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

      {/* Posición separada: Caja, Inventario, CxC, CxP, Anticipos */}
      {overview ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Card>
            <CardContent className="pt-4">
              <p className="text-xs text-slate-500">Saldo total en caja</p>
              <p className="mt-1 text-xl font-bold text-slate-900">{formatPEN(overview.cash_total)}</p>
              <p className="mt-0.5 text-[11px] text-slate-400">Liquidez (no es ganancia)</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <p className="text-xs text-slate-500">Inventario valorizado</p>
              <p className="mt-1 text-xl font-bold text-slate-900">{formatPEN(overview.inventory_value)}</p>
              <p className="mt-0.5 text-[11px] text-slate-400">Físico × costo promedio</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <p className="text-xs text-slate-500">Cuentas por cobrar (CxC)</p>
              <p className="mt-1 text-xl font-bold text-emerald-700">{formatPEN(overview.accounts_receivable)}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <p className="text-xs text-slate-500">Cuentas por pagar (CxP)</p>
              <p className="mt-1 text-xl font-bold text-rose-700">{formatPEN(overview.accounts_payable)}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <p className="text-xs text-slate-500">Anticipos no entregados</p>
              <p className="mt-1 text-xl font-bold text-amber-700">{formatPEN(overview.unearned_deposits)}</p>
              <p className="mt-0.5 text-[11px] text-slate-400">Aún no son venta</p>
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* Saldos por cuenta */}
      {overview ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {overview.cash_accounts.map((acc) => (
            <div key={acc.id} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
              <div>
                <p className="font-medium text-slate-900">{acc.name}</p>
                <p className="text-xs uppercase text-slate-400">{acc.account_type}</p>
              </div>
              <span className="font-semibold text-slate-900">{formatPEN(acc.balance)}</span>
            </div>
          ))}
        </div>
      ) : null}

      {tab === 'movements' ? (
        <Card>
          <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>Movimientos inmutables de caja</CardTitle>
              <CardDescription>Ordenados del más reciente al más antiguo</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={accountFilter}
                onChange={(e) => {
                  setAccountFilter(e.target.value);
                  setPage(0);
                }}
                className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              >
                <option value="">Todas las cuentas</option>
                {(overview?.cash_accounts ?? []).map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
              <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                Anterior
              </Button>
              <Button size="sm" variant="outline" disabled={movements.length < PAGE_SIZE} onClick={() => setPage((p) => p + 1)}>
                Siguiente
              </Button>
            </div>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {movements.length === 0 ? (
              <EmptyState title="Sin movimientos" description="Aún no hay entradas ni salidas en caja." />
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Fecha</th>
                    <th className="py-2 pr-3">Cuenta</th>
                    <th className="py-2 pr-3">Tipo</th>
                    <th className="py-2 pr-3">Descripción</th>
                    <th className="py-2 pr-3 text-right">Importe</th>
                    <th className="py-2">Actor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {movements.map((m) => (
                    <tr key={m.id}>
                      <td className="py-2 pr-3 whitespace-nowrap text-slate-600">{formatLimaDateTime(m.created_at)}</td>
                      <td className="py-2 pr-3 font-medium">{m.cash_account?.name ?? '—'}</td>
                      <td className="py-2 pr-3 font-mono">{m.movement_type}</td>
                      <td className="py-2 pr-3 text-slate-600">{m.description ?? '—'}</td>
                      <td className={`py-2 pr-3 text-right font-semibold ${m.direction === 'in' ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {m.direction === 'in' ? '+' : '-'}{formatPEN(m.amount)}
                      </td>
                      <td className="py-2 text-slate-500">{m.actor?.display_name || m.actor?.dni || 'Sistema'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      ) : null}

      {tab === 'expenses' && canExpenses ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Registrar gasto operativo</CardTitle>
              <CardDescription>Separado de compras de inventario, retiros y devolución de capital</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleRecordExpense} className="space-y-3">
                <select
                  value={expAccountId}
                  onChange={(e) => setExpAccountId(e.target.value)}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  {(overview?.cash_accounts ?? []).map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
                <Input placeholder="Categoría (Ej. Empaques, Movilidad, Publicidad) *" required value={expCategory} onChange={(e) => setExpCategory(e.target.value)} />
                <Input placeholder="Descripción *" required value={expDesc} onChange={(e) => setExpDesc(e.target.value)} />
                <Input type="number" step="0.01" min="0.01" placeholder="Monto PEN *" required value={expAmount} onChange={(e) => setExpAmount(e.target.value)} />
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => setExpFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-slate-600"
                />
                <Button type="submit" disabled={!isOnline}>Registrar gasto</Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Registrar retiro personal</CardTitle>
              <CardDescription>Categoría independiente de gastos operativos y devolución de capital</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleRecordWithdrawal} className="space-y-3">
                <select
                  value={wdrAccountId}
                  onChange={(e) => setWdrAccountId(e.target.value)}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  {(overview?.cash_accounts ?? []).map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
                <Input type="number" step="0.01" min="0.01" placeholder="Monto PEN *" required value={wdrAmount} onChange={(e) => setWdrAmount(e.target.value)} />
                <Input placeholder="Motivo del retiro *" required value={wdrReason} onChange={(e) => setWdrReason(e.target.value)} />
                <Button type="submit" variant="secondary" disabled={!isOnline}>Registrar retiro</Button>
              </form>
            </CardContent>
          </Card>
        </div>
      ) : null}

      {tab === 'capital' && canCapital ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Estado del capital del propietario</CardTitle>
              <CardDescription>Capital pendiente = aportes acumulados − devoluciones de capital</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between"><span>Aportes acumulados</span><strong>{formatPEN(overview?.capital_contributed ?? 0)}</strong></div>
              <div className="flex justify-between"><span>Devoluciones acumuladas</span><strong>{formatPEN(overview?.capital_returned ?? 0)}</strong></div>
              <div className="flex justify-between border-t border-slate-100 pt-2 text-base">
                <span>Capital pendiente</span>
                <strong className="text-slate-900">{formatPEN(overview?.capital_pending ?? 0)}</strong>
              </div>
              <div className="flex justify-between text-xs text-slate-500">
                <span>Retiros personales (separados)</span>
                <span>{formatPEN(overview?.personal_withdrawals ?? 0)}</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Registrar movimiento de capital</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleRecordCapital} className="space-y-3">
                <select
                  value={capType}
                  onChange={(e) => setCapType(e.target.value as 'contribution' | 'return')}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="contribution">Aporte de capital (entrada)</option>
                  <option value="return">Devolución de capital (salida)</option>
                </select>
                <select
                  value={capAccountId}
                  onChange={(e) => setCapAccountId(e.target.value)}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  {(overview?.cash_accounts ?? []).map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
                <Input type="number" step="0.01" min="0.01" placeholder="Monto PEN *" required value={capAmount} onChange={(e) => setCapAmount(e.target.value)} />
                <Input placeholder="Notas" value={capNotes} onChange={(e) => setCapNotes(e.target.value)} />
                <Button type="submit" disabled={!isOnline}>
                  <Banknote className="h-4 w-4" />
                  Guardar movimiento de capital
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>
      ) : null}

      {tab === 'closings' && canClose ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Nuevo cierre de caja</CardTitle>
              <CardDescription>Compara saldo esperado (calculado en servidor) vs. contado físico</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleCloseCash} className="space-y-3">
                <select
                  value={closeAccountId}
                  onChange={(e) => setCloseAccountId(e.target.value)}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  {(overview?.cash_accounts ?? []).map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs text-slate-600">Inicio periodo *</label>
                    <Input type="datetime-local" required value={closeStart} onChange={(e) => setCloseStart(e.target.value)} />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-slate-600">Fin periodo *</label>
                    <Input type="datetime-local" required value={closeEnd} onChange={(e) => setCloseEnd(e.target.value)} />
                  </div>
                </div>
                <Input type="number" step="0.01" min="0" placeholder="Saldo contado PEN *" required value={closeCounted} onChange={(e) => setCloseCounted(e.target.value)} />
                <Input placeholder="Notas / explicación de diferencia" value={closeNotes} onChange={(e) => setCloseNotes(e.target.value)} />
                <Button type="submit" disabled={!isOnline}>Registrar cierre</Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Historial de cierres</CardTitle>
            </CardHeader>
            <CardContent>
              {closings.length === 0 ? (
                <EmptyState title="Sin cierres" description="Aún no se han registrado cierres de caja." />
              ) : (
                <ul className="space-y-2.5">
                  {closings.map((cl) => (
                    <li key={cl.id} className="rounded-xl border border-slate-200 p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900">{cl.cash_account?.name}</span>
                        <Badge variant={Number(cl.difference_amount) === 0 ? 'success' : 'warning'}>
                          Dif: {formatPEN(cl.difference_amount)}
                        </Badge>
                      </div>
                      <p className="mt-1 text-slate-600">
                        Esperado: {formatPEN(cl.expected_amount)} · Contado: {formatPEN(cl.counted_amount)}
                      </p>
                      <p className="text-slate-400">
                        {formatLimaDateTime(cl.period_start)} → {formatLimaDateTime(cl.period_end)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
