-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO (NOMA) - MIGRACIÓN 0011 (FASE 5)
-- Caja, gastos operativos, retiros, aportes/devoluciones de capital,
-- cierres de caja y reportes financieros/operativos agregados en SQL.
-- ============================================================================

-- ---------- A. OPERACIONES DE CAJA, GASTOS, RETIROS Y CAPITAL ----------

create or replace function public.record_expense(
  p_business_id uuid,
  p_cash_account_id uuid,
  p_category text,
  p_description text,
  p_amount numeric,
  p_idempotency_key text,
  p_incurred_at timestamptz default null,
  p_receipt_storage_path text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_amt numeric(14,2);
  v_exp_id uuid;
  v_cm_id uuid;
begin
  if not public.has_business_permission(p_business_id, 'expenses.write') then
    raise exception 'No tienes permiso para registrar gastos operativos';
  end if;
  v_amt := round(coalesce(p_amount, 0), 2);
  if v_amt <= 0 then
    raise exception 'El monto del gasto debe ser mayor a cero';
  end if;
  if nullif(trim(coalesce(p_category, '')), '') is null or nullif(trim(coalesce(p_description, '')), '') is null then
    raise exception 'Categoría y descripción del gasto son obligatorias';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_exp_id
  from public.expenses
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_exp_id is not null then
    return v_exp_id;
  end if;

  insert into public.cash_movements(
    business_id, cash_account_id, direction, movement_type, amount,
    reference_type, idempotency_key, description, actor_id, created_at
  ) values (
    p_business_id, p_cash_account_id, 'out', 'expense', v_amt,
    'expense', 'exp:' || p_idempotency_key,
    'Gasto [' || trim(p_category) || ']: ' || trim(p_description),
    auth.uid(), coalesce(p_incurred_at, now())
  ) returning id into v_cm_id;

  insert into public.expenses(
    business_id, category, description, amount, incurred_at,
    cash_account_id, cash_movement_id, receipt_storage_path, created_by, idempotency_key
  ) values (
    p_business_id, trim(p_category), trim(p_description), v_amt, coalesce(p_incurred_at, now()),
    p_cash_account_id, v_cm_id, nullif(trim(coalesce(p_receipt_storage_path, '')), ''),
    auth.uid(), p_idempotency_key
  ) returning id into v_exp_id;

  perform public.write_audit_log(
    p_business_id, 'expense.recorded', 'expense', v_exp_id, null,
    jsonb_build_object('category', trim(p_category), 'amount', v_amt), null
  );

  return v_exp_id;
end;
$$;

create or replace function public.record_withdrawal(
  p_business_id uuid,
  p_cash_account_id uuid,
  p_amount numeric,
  p_reason text,
  p_idempotency_key text,
  p_owner_user_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_amt numeric(14,2);
  v_id uuid;
  v_cm_id uuid;
  v_owner uuid := coalesce(p_owner_user_id, auth.uid());
begin
  if not public.has_any_business_permission(p_business_id, array['expenses.write','capital.manage']) then
    raise exception 'No tienes permiso para registrar retiros personales';
  end if;
  v_amt := round(coalesce(p_amount, 0), 2);
  if v_amt <= 0 then
    raise exception 'El monto del retiro debe ser mayor a cero';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'El motivo del retiro personal es obligatorio';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_id
  from public.withdrawals
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_id is not null then
    return v_id;
  end if;

  insert into public.cash_movements(
    business_id, cash_account_id, direction, movement_type, amount,
    reference_type, idempotency_key, description, actor_id
  ) values (
    p_business_id, p_cash_account_id, 'out', 'withdrawal', v_amt,
    'withdrawal', 'wdr:' || p_idempotency_key,
    'Retiro personal: ' || trim(p_reason), auth.uid()
  ) returning id into v_cm_id;

  insert into public.withdrawals(
    business_id, owner_user_id, amount, cash_account_id, cash_movement_id,
    reason, actor_id, idempotency_key
  ) values (
    p_business_id, v_owner, v_amt, p_cash_account_id, v_cm_id,
    trim(p_reason), auth.uid(), p_idempotency_key
  ) returning id into v_id;

  perform public.write_audit_log(
    p_business_id, 'withdrawal.recorded', 'withdrawal', v_id, null,
    jsonb_build_object('owner_user_id', v_owner, 'amount', v_amt, 'reason', trim(p_reason)), null
  );

  return v_id;
end;
$$;

create or replace function public.record_capital_contribution(
  p_business_id uuid,
  p_cash_account_id uuid,
  p_amount numeric,
  p_idempotency_key text,
  p_notes text default null,
  p_owner_user_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_amt numeric(14,2);
  v_id uuid;
  v_cm_id uuid;
  v_owner uuid := coalesce(p_owner_user_id, auth.uid());
begin
  if not public.has_business_permission(p_business_id, 'capital.manage') then
    raise exception 'Solo el Propietario puede registrar aportes de capital';
  end if;
  v_amt := round(coalesce(p_amount, 0), 2);
  if v_amt <= 0 then
    raise exception 'El monto del aporte de capital debe ser mayor a cero';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_id
  from public.capital_contributions
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_id is not null then
    return v_id;
  end if;

  insert into public.cash_movements(
    business_id, cash_account_id, direction, movement_type, amount,
    reference_type, idempotency_key, description, actor_id
  ) values (
    p_business_id, p_cash_account_id, 'in', 'capital_contribution', v_amt,
    'capital_contribution', 'cap_in:' || p_idempotency_key,
    coalesce('Aporte de capital: ' || nullif(trim(coalesce(p_notes, '')), ''), 'Aporte de capital'),
    auth.uid()
  ) returning id into v_cm_id;

  insert into public.capital_contributions(
    business_id, owner_user_id, amount, cash_account_id, cash_movement_id,
    notes, actor_id, idempotency_key
  ) values (
    p_business_id, v_owner, v_amt, p_cash_account_id, v_cm_id,
    nullif(trim(coalesce(p_notes, '')), ''), auth.uid(), p_idempotency_key
  ) returning id into v_id;

  perform public.write_audit_log(
    p_business_id, 'capital_contribution.recorded', 'capital_contribution', v_id, null,
    jsonb_build_object('owner_user_id', v_owner, 'amount', v_amt), null
  );

  return v_id;
end;
$$;

create or replace function public.record_capital_return(
  p_business_id uuid,
  p_cash_account_id uuid,
  p_amount numeric,
  p_idempotency_key text,
  p_notes text default null,
  p_owner_user_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_amt numeric(14,2);
  v_id uuid;
  v_cm_id uuid;
  v_owner uuid := coalesce(p_owner_user_id, auth.uid());
  v_contributed numeric(14,2);
  v_returned numeric(14,2);
begin
  if not public.has_business_permission(p_business_id, 'capital.manage') then
    raise exception 'Solo el Propietario puede registrar devoluciones de capital';
  end if;
  v_amt := round(coalesce(p_amount, 0), 2);
  if v_amt <= 0 then
    raise exception 'El monto de devolución de capital debe ser mayor a cero';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_id
  from public.capital_returns
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_id is not null then
    return v_id;
  end if;

  select coalesce(sum(amount), 0) into v_contributed
  from public.capital_contributions where business_id = p_business_id;
  select coalesce(sum(amount), 0) into v_returned
  from public.capital_returns where business_id = p_business_id;

  if v_amt > (v_contributed - v_returned) then
    raise exception 'La devolución (%) supera el capital pendiente (%)', v_amt, (v_contributed - v_returned);
  end if;

  insert into public.cash_movements(
    business_id, cash_account_id, direction, movement_type, amount,
    reference_type, idempotency_key, description, actor_id
  ) values (
    p_business_id, p_cash_account_id, 'out', 'capital_return', v_amt,
    'capital_return', 'cap_out:' || p_idempotency_key,
    coalesce('Devolución de capital: ' || nullif(trim(coalesce(p_notes, '')), ''), 'Devolución de capital'),
    auth.uid()
  ) returning id into v_cm_id;

  insert into public.capital_returns(
    business_id, owner_user_id, amount, cash_account_id, cash_movement_id,
    notes, actor_id, idempotency_key
  ) values (
    p_business_id, v_owner, v_amt, p_cash_account_id, v_cm_id,
    nullif(trim(coalesce(p_notes, '')), ''), auth.uid(), p_idempotency_key
  ) returning id into v_id;

  perform public.write_audit_log(
    p_business_id, 'capital_return.recorded', 'capital_return', v_id, null,
    jsonb_build_object('owner_user_id', v_owner, 'amount', v_amt), null
  );

  return v_id;
end;
$$;

-- ---------- B. CIERRE DE CAJA ----------

create or replace function public.close_cash_register(
  p_business_id uuid,
  p_cash_account_id uuid,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_counted_amount numeric,
  p_idempotency_key text,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_existing public.cash_closings%rowtype;
  v_opening numeric(14,2);
  v_period_in numeric(14,2);
  v_period_out numeric(14,2);
  v_expected numeric(14,2);
  v_counted numeric(14,2);
  v_closing public.cash_closings%rowtype;
begin
  if not public.has_business_permission(p_business_id, 'cash.close') then
    raise exception 'No tienes permiso para realizar cierres de caja';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end <= p_period_start then
    raise exception 'El rango de fechas del cierre es inválido';
  end if;
  if p_counted_amount is null or p_counted_amount < 0 then
    raise exception 'El saldo contado no puede ser negativo';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select * into v_existing
  from public.cash_closings
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if found then
    return to_jsonb(v_existing);
  end if;

  perform 1 from public.cash_accounts
  where id = p_cash_account_id and business_id = p_business_id
  for update;
  if not found then
    raise exception 'Cuenta de caja no encontrada';
  end if;

  if exists (
    select 1 from public.cash_closings
    where business_id = p_business_id
      and cash_account_id = p_cash_account_id
      and period_start < p_period_end
      and period_end > p_period_start
  ) then
    raise exception 'Ya existe un cierre de caja que se solapa con ese periodo para esta cuenta';
  end if;

  -- Saldo inicial antes de period_start
  select coalesce(sum(case when direction = 'in' then amount else -amount end), 0)
    into v_opening
  from public.cash_movements
  where business_id = p_business_id
    and cash_account_id = p_cash_account_id
    and created_at < p_period_start;

  -- Entradas y salidas dentro del periodo
  select
    coalesce(sum(case when direction = 'in' then amount else 0 end), 0),
    coalesce(sum(case when direction = 'out' then amount else 0 end), 0)
  into v_period_in, v_period_out
  from public.cash_movements
  where business_id = p_business_id
    and cash_account_id = p_cash_account_id
    and created_at >= p_period_start
    and created_at <= p_period_end;

  v_expected := round(v_opening + v_period_in - v_period_out, 2);
  v_counted := round(p_counted_amount, 2);

  insert into public.cash_closings(
    business_id, cash_account_id, period_start, period_end,
    expected_amount, counted_amount, notes, closed_by, idempotency_key
  ) values (
    p_business_id, p_cash_account_id, p_period_start, p_period_end,
    v_expected, v_counted, nullif(trim(coalesce(p_notes, '')), ''), auth.uid(), p_idempotency_key
  ) returning * into v_closing;

  perform public.write_audit_log(
    p_business_id, 'cash_closing.recorded', 'cash_closing', v_closing.id, null,
    jsonb_build_object(
      'cash_account_id', p_cash_account_id,
      'expected_amount', v_expected,
      'counted_amount', v_counted,
      'difference_amount', v_closing.difference_amount
    ),
    null
  );

  return to_jsonb(v_closing);
end;
$$;

-- ---------- C. RESUMEN FINANCIERO Y REPORTES AGREGADOS ----------

create or replace function public.get_financial_overview(
  p_business_id uuid,
  p_from timestamptz default null,
  p_to timestamptz default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_can_cash boolean;
  v_can_sensitive boolean;
  v_cash_accounts jsonb;
  v_cash_total numeric(14,2);
  v_inventory_value numeric(14,2);
  v_ar_total numeric(14,2);
  v_ap_total numeric(14,2);
  v_unearned_deposits numeric(14,2);
  v_sales_gross numeric(14,2);
  v_sales_refunds numeric(14,2);
  v_sales_net numeric(14,2);
  v_cogs numeric(14,2);
  v_gross_profit numeric(14,2);
  v_expenses_total numeric(14,2);
  v_operating_result numeric(14,2);
  v_cap_in numeric(14,2);
  v_cap_out numeric(14,2);
  v_withdrawals numeric(14,2);
begin
  v_can_cash := public.has_any_business_permission(p_business_id, array['cash.read','cash.close','reports.sensitive.view','capital.manage']);
  v_can_sensitive := public.has_any_business_permission(p_business_id, array['reports.sensitive.view','capital.manage']);

  if not v_can_cash then
    raise exception 'No tienes permiso para consultar finanzas o caja';
  end if;

  -- Saldos de caja por cuenta (histórico acumulado)
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', ca.id,
      'name', ca.name,
      'account_type', ca.account_type,
      'balance', coalesce((
        select sum(case when cm.direction = 'in' then cm.amount else -cm.amount end)
        from public.cash_movements cm
        where cm.business_id = ca.business_id and cm.cash_account_id = ca.id
      ), 0)
    ) order by ca.name), '[]'::jsonb),
    coalesce((
      select sum(case when cm.direction = 'in' then cm.amount else -cm.amount end)
      from public.cash_movements cm
      where cm.business_id = p_business_id
    ), 0)
  into v_cash_accounts, v_cash_total
  from public.cash_accounts ca
  where ca.business_id = p_business_id and ca.is_active = true;

  -- Inventario valorizado = SUM(physical_qty * average_cost)
  select coalesce(round(sum(physical_qty * average_cost), 2), 0)
    into v_inventory_value
  from public.inventory_balances
  where business_id = p_business_id;

  -- Cuentas por cobrar (ventas entregadas con saldo pendiente)
  select coalesce(sum(greatest(0, s.total - (
    coalesce((select sum(op.amount) from public.order_payments op where op.business_id = s.business_id and op.order_id = s.order_id), 0)
    - coalesce((select sum(cr.amount) from public.customer_refunds cr where cr.business_id = s.business_id and cr.order_id = s.order_id and cr.status = 'refunded'), 0)
  ))), 0)
    into v_ar_total
  from public.sales s
  where s.business_id = p_business_id;

  -- Anticipos de pedidos activos aún NO entregados (no son venta)
  select coalesce(sum(greatest(0,
    coalesce((select sum(op.amount) from public.order_payments op where op.business_id = o.business_id and op.order_id = o.id), 0)
    - coalesce((select sum(cr.amount) from public.customer_refunds cr where cr.business_id = o.business_id and cr.order_id = o.id and cr.status = 'refunded'), 0)
  )), 0)
    into v_unearned_deposits
  from public.orders o
  where o.business_id = p_business_id
    and o.status in ('pending_deposit','reserved','preparing','ready');

  -- Cuentas por pagar = compras activas - pagos a proveedor
  select coalesce(sum(greatest(0, pu.total_amount - coalesce((
    select sum(sp.amount) from public.supplier_payments sp
    where sp.business_id = pu.business_id and sp.purchase_id = pu.id
  ), 0))), 0)
    into v_ap_total
  from public.purchases pu
  where pu.business_id = p_business_id
    and pu.status <> 'cancelled';

  if not v_can_sensitive then
    return jsonb_build_object(
      'sensitive_included', false,
      'cash_total', v_cash_total,
      'cash_accounts', v_cash_accounts,
      'inventory_value', v_inventory_value,
      'accounts_receivable', v_ar_total,
      'accounts_payable', v_ap_total,
      'unearned_deposits', v_unearned_deposits
    );
  end if;

  -- Ventas reconocidas en el periodo (solo entregas confirmadas)
  select coalesce(sum(s.total), 0) into v_sales_gross
  from public.sales s
  where s.business_id = p_business_id
    and (p_from is null or s.sold_at >= p_from)
    and (p_to is null or s.sold_at <= p_to);

  -- Reembolsos asociados a ventas en el periodo
  select coalesce(sum(cr.amount), 0) into v_sales_refunds
  from public.customer_refunds cr
  where cr.business_id = p_business_id
    and cr.sale_id is not null
    and cr.status = 'refunded'
    and (p_from is null or cr.refunded_at >= p_from)
    and (p_to is null or cr.refunded_at <= p_to);

  v_sales_net := v_sales_gross - v_sales_refunds;

  -- Costo de ventas (COGS) de ventas entregadas menos devoluciones vendibles reingresadas
  select coalesce(round(sum(si.quantity * si.unit_cost), 2), 0) into v_cogs
  from public.sale_items si
  join public.sales s on s.id = si.sale_id and s.business_id = si.business_id
  where si.business_id = p_business_id
    and (p_from is null or s.sold_at >= p_from)
    and (p_to is null or s.sold_at <= p_to);

  v_gross_profit := v_sales_net - v_cogs;

  -- Gastos operativos (separados de compras de inventario, devolución de capital y retiros)
  select coalesce(sum(e.amount), 0) into v_expenses_total
  from public.expenses e
  where e.business_id = p_business_id
    and (p_from is null or e.incurred_at >= p_from)
    and (p_to is null or e.incurred_at <= p_to);

  v_operating_result := v_gross_profit - v_expenses_total;

  -- Capital y retiros acumulados (separados de ventas y gastos)
  select coalesce(sum(amount), 0) into v_cap_in
  from public.capital_contributions where business_id = p_business_id;
  select coalesce(sum(amount), 0) into v_cap_out
  from public.capital_returns where business_id = p_business_id;
  select coalesce(sum(amount), 0) into v_withdrawals
  from public.withdrawals
  where business_id = p_business_id
    and (p_from is null or withdrawn_at >= p_from)
    and (p_to is null or withdrawn_at <= p_to);

  return jsonb_build_object(
    'sensitive_included', true,
    'cash_total', v_cash_total,
    'cash_accounts', v_cash_accounts,
    'inventory_value', v_inventory_value,
    'accounts_receivable', v_ar_total,
    'accounts_payable', v_ap_total,
    'unearned_deposits', v_unearned_deposits,
    'sales_gross', v_sales_gross,
    'sales_refunds', v_sales_refunds,
    'sales_net', v_sales_net,
    'cogs', v_cogs,
    'gross_profit', v_gross_profit,
    'operating_expenses', v_expenses_total,
    'operating_result', v_operating_result,
    'capital_contributed', v_cap_in,
    'capital_returned', v_cap_out,
    'capital_pending', v_cap_in - v_cap_out,
    'personal_withdrawals', v_withdrawals
  );
end;
$$;

create or replace function public.get_sales_and_products_report(
  p_business_id uuid,
  p_from timestamptz default null,
  p_to timestamptz default null
)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when not public.has_business_permission(p_business_id, 'reports.sensitive.view') then null
    else jsonb_build_object(
      'daily_sales', coalesce((
        select jsonb_agg(jsonb_build_object(
          'day', d.day_lima,
          'sales_total', d.sales_total,
          'cogs_total', d.cogs_total,
          'gross_margin', d.sales_total - d.cogs_total,
          'orders_count', d.orders_count
        ) order by d.day_lima asc)
        from (
          select
            to_char(s.sold_at at time zone 'America/Lima', 'YYYY-MM-DD') as day_lima,
            sum(s.total) as sales_total,
            coalesce(sum((select round(sum(si.quantity * si.unit_cost), 2) from public.sale_items si where si.sale_id = s.id and si.business_id = s.business_id)), 0) as cogs_total,
            count(*) as orders_count
          from public.sales s
          where s.business_id = p_business_id
            and (p_from is null or s.sold_at >= p_from)
            and (p_to is null or s.sold_at <= p_to)
          group by 1
        ) d
      ), '[]'::jsonb),
      'top_products', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id', t.product_id,
          'sku', t.sku_snapshot,
          'name', t.product_name_snapshot,
          'units_sold', t.units_sold,
          'revenue', t.revenue,
          'cogs', t.cogs,
          'gross_profit', t.revenue - t.cogs
        ) order by t.revenue desc)
        from (
          select
            si.product_id,
            max(si.sku_snapshot) as sku_snapshot,
            max(si.product_name_snapshot) as product_name_snapshot,
            sum(si.quantity) as units_sold,
            sum(si.line_total) as revenue,
            round(sum(si.quantity * si.unit_cost), 2) as cogs
          from public.sale_items si
          join public.sales s on s.id = si.sale_id and s.business_id = si.business_id
          where si.business_id = p_business_id
            and (p_from is null or s.sold_at >= p_from)
            and (p_to is null or s.sold_at <= p_to)
          group by si.product_id
          order by sum(si.line_total) desc
          limit 15
        ) t
      ), '[]'::jsonb),
      'payment_methods', coalesce((
        select jsonb_agg(jsonb_build_object(
          'method', pm.payment_method,
          'total', pm.total
        ) order by pm.total desc)
        from (
          select op.payment_method, sum(op.amount) as total
          from public.order_payments op
          where op.business_id = p_business_id
            and (p_from is null or op.received_at >= p_from)
            and (p_to is null or op.received_at <= p_to)
          group by op.payment_method
        ) pm
      ), '[]'::jsonb),
      'slow_moving_products', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id', p.id,
          'sku', p.sku,
          'name', p.name,
          'physical_qty', coalesce((select sum(ib.physical_qty) from public.inventory_balances ib where ib.business_id = p.business_id and ib.product_id = p.id), 0)
        ) order by p.name)
        from public.products p
        where p.business_id = p_business_id
          and p.is_active = true
          and not exists (
            select 1 from public.sale_items si
            join public.sales s on s.id = si.sale_id and s.business_id = si.business_id
            where si.business_id = p.business_id
              and si.product_id = p.id
              and (p_from is null or s.sold_at >= p_from)
              and (p_to is null or s.sold_at <= p_to)
          )
        limit 20
      ), '[]'::jsonb)
    )
  end;
$$;

-- Revocar anon/public y otorgar execute solo a authenticated
do $$
declare
  fn text;
  fns text[] := array[
    'public.record_expense(uuid,uuid,text,text,numeric,text,timestamptz,text)',
    'public.record_withdrawal(uuid,uuid,numeric,text,text,uuid)',
    'public.record_capital_contribution(uuid,uuid,numeric,text,text,uuid)',
    'public.record_capital_return(uuid,uuid,numeric,text,text,uuid)',
    'public.close_cash_register(uuid,uuid,timestamptz,timestamptz,numeric,text,text)',
    'public.get_financial_overview(uuid,timestamptz,timestamptz)',
    'public.get_sales_and_products_report(uuid,timestamptz,timestamptz)'
  ];
begin
  foreach fn in array fns loop
    execute format('revoke all on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated', fn);
  end loop;
end $$;
