-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO (NOMA) - MIGRACIÓN 0010 (FASE 4)
-- Entrega atómica (crea venta + salida de inventario), devoluciones con
-- inspección de disposición y reembolsos financieros separados.
-- ============================================================================

-- ---------- A. CONFIRMAR ENTREGA COMPLETA Y CREAR VENTA ATÓMICAMENTE ----------

create or replace function public.deliver_order(
  p_business_id uuid,
  p_order_id uuid,
  p_idempotency_key text,
  p_delivery_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_sale_id uuid;
  v_sale_number text;
  v_item record;
  v_bal public.inventory_balances%rowtype;
  v_incomplete_count bigint;
  v_now timestamptz := now();
begin
  if not public.has_business_permission(p_business_id, 'orders.deliver') then
    raise exception 'No tienes permiso para confirmar entregas y registrar ventas';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  -- Idempotencia por clave o por venta ya existente para este pedido
  select id into v_sale_id
  from public.sales
  where business_id = p_business_id
    and (idempotency_key = p_idempotency_key or order_id = p_order_id)
  limit 1;
  if v_sale_id is not null then
    return v_sale_id;
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id and business_id = p_business_id
  for update;

  if not found then
    raise exception 'Pedido no encontrado';
  end if;
  if v_order.status = 'delivered' then
    select id into v_sale_id from public.sales where business_id = p_business_id and order_id = p_order_id;
    return v_sale_id;
  end if;
  if v_order.status <> 'ready' then
    raise exception 'Solo un pedido en estado Listo para entregar puede confirmarse (estado actual: %)', v_order.status;
  end if;
  if v_order.reservation_expires_at is not null and v_order.reservation_expires_at <= v_now then
    raise exception 'No se puede entregar un pedido cuya reserva de 48h ya venció';
  end if;

  -- V1 no permite entrega parcial: todas las líneas deben estar completas y reservadas
  select count(*) into v_incomplete_count
  from public.order_items
  where business_id = p_business_id
    and order_id = p_order_id
    and reserved_qty < quantity;

  if v_incomplete_count > 0 then
    raise exception 'Entrega rechazada: existen % líneas sin reserva completa (V1 no permite entrega parcial)', v_incomplete_count;
  end if;

  v_sale_number := public.next_business_sequence(p_business_id, 'sale_number', 'VTA', 5);

  insert into public.sales(
    business_id, sale_number, order_id, sold_at,
    subtotal, delivery_fee, discount_total, total,
    created_by, idempotency_key
  ) values (
    p_business_id, v_sale_number, p_order_id, v_now,
    v_order.subtotal, v_order.delivery_fee, 0, v_order.total,
    auth.uid(), p_idempotency_key
  ) returning id into v_sale_id;

  -- Procesar líneas en orden determinístico por product_id para evitar deadlocks
  for v_item in
    select *
    from public.order_items
    where business_id = p_business_id and order_id = p_order_id
    order by product_id asc, id asc
    for update
  loop
    select * into v_bal
    from public.inventory_balances
    where business_id = p_business_id
      and warehouse_id = v_item.warehouse_id
      and product_id = v_item.product_id
    for update;

    if not found or v_bal.physical_qty < v_item.quantity or v_bal.reserved_qty < v_item.quantity then
      raise exception 'Stock físico o reservado insuficiente para entregar producto %', v_item.sku_snapshot;
    end if;

    insert into public.sale_items(
      business_id, sale_id, order_item_id, product_id, warehouse_id,
      product_name_snapshot, sku_snapshot, quantity, unit_price, unit_cost, line_total
    ) values (
      p_business_id, v_sale_id, v_item.id, v_item.product_id, v_item.warehouse_id,
      v_item.product_name_snapshot, v_item.sku_snapshot, v_item.quantity,
      v_item.unit_price, v_bal.average_cost, v_item.line_total
    );

    -- Consumir reservas activas de esta línea
    update public.stock_reservations
       set status = 'consumed',
           released_at = v_now,
           release_reason = 'order_delivered',
           released_by = auth.uid()
     where business_id = p_business_id
       and order_item_id = v_item.id
       and status = 'active';

    -- Movimiento inmutable de salida de inventario por venta (descarga físico y reservado)
    insert into public.stock_movements(
      business_id, warehouse_id, product_id, movement_type,
      quantity_delta, reserved_delta, unit_cost,
      reference_type, reference_id, idempotency_key, reason, actor_id
    ) values (
      p_business_id, v_item.warehouse_id, v_item.product_id, 'sale',
      -v_item.quantity, -v_item.quantity, v_bal.average_cost,
      'sale', v_sale_id, 'sale_out:' || v_item.id::text,
      'Venta ' || v_sale_number || ' (pedido ' || v_order.order_number || ')',
      auth.uid()
    );

    update public.inventory_balances
       set physical_qty = physical_qty - v_item.quantity,
           reserved_qty = reserved_qty - v_item.quantity,
           updated_at = v_now
     where business_id = p_business_id
       and warehouse_id = v_item.warehouse_id
       and product_id = v_item.product_id;

    update public.order_items
       set unit_cost_snapshot = v_bal.average_cost,
           reserved_qty = 0,
           line_status = 'delivered'
     where id = v_item.id and business_id = p_business_id;
  end loop;

  update public.orders
     set status = 'delivered',
         delivered_at = v_now,
         completed_by = auth.uid()
   where id = p_order_id and business_id = p_business_id;

  insert into public.order_status_history(business_id, order_id, old_status, new_status, note, actor_id)
  values (
    p_business_id, p_order_id, 'ready', 'delivered',
    coalesce(nullif(trim(coalesce(p_delivery_note, '')), ''), 'Entrega confirmada -> Venta ' || v_sale_number),
    auth.uid()
  );

  perform public.write_audit_log(
    p_business_id, 'order.delivered', 'sale', v_sale_id,
    jsonb_build_object('order_id', p_order_id, 'old_status', 'ready'),
    jsonb_build_object('sale_number', v_sale_number, 'order_number', v_order.order_number, 'total', v_order.total),
    null
  );

  return v_sale_id;
end;
$$;

-- ---------- B. DEVOLUCIÓN CON INSPECCIÓN Y DISPOSICIÓN DE INVENTARIO ----------

create or replace function public.create_sales_return(
  p_business_id uuid,
  p_sale_id uuid,
  p_sale_item_id uuid,
  p_quantity numeric,
  p_inventory_disposition text,
  p_reason text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sale public.sales%rowtype;
  v_si public.sale_items%rowtype;
  v_return_id uuid;
  v_return_number text;
  v_qty numeric(14,3);
  v_prev_returned numeric(14,3);
  v_bal public.inventory_balances%rowtype;
  v_new_avg numeric(14,4);
begin
  if not public.has_business_permission(p_business_id, 'returns.create') then
    raise exception 'No tienes permiso para registrar devoluciones';
  end if;
  if p_inventory_disposition not in ('sellable','unsellable','no_restock') then
    raise exception 'Disposición de inventario inválida (sellable, unsellable o no_restock)';
  end if;
  v_qty := round(coalesce(p_quantity, 0), 3);
  if v_qty <= 0 then
    raise exception 'La cantidad a devolver debe ser mayor a cero';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'El motivo de la devolución es obligatorio';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_return_id
  from public.sales_returns
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_return_id is not null then
    return v_return_id;
  end if;

  select * into v_sale
  from public.sales
  where id = p_sale_id and business_id = p_business_id
  for update;
  if not found then
    raise exception 'Venta no encontrada';
  end if;

  select * into v_si
  from public.sale_items
  where id = p_sale_item_id and sale_id = p_sale_id and business_id = p_business_id
  for update;
  if not found then
    raise exception 'Línea de venta no encontrada';
  end if;

  select coalesce(sum(quantity), 0) into v_prev_returned
  from public.sales_returns
  where business_id = p_business_id and sale_item_id = p_sale_item_id;

  if v_prev_returned + v_qty > v_si.quantity then
    raise exception 'La devolución acumulada (%) supera la cantidad vendida (%)', (v_prev_returned + v_qty), v_si.quantity;
  end if;

  v_return_number := public.next_business_sequence(p_business_id, 'return_number', 'DEV', 5);

  insert into public.sales_returns(
    business_id, return_number, sale_id, sale_item_id, warehouse_id,
    quantity, reason, inventory_disposition, inspection_status,
    processed_by, idempotency_key
  ) values (
    p_business_id, v_return_number, p_sale_id, p_sale_item_id, v_si.warehouse_id,
    v_qty, trim(p_reason), p_inventory_disposition, 'inspected',
    auth.uid(), p_idempotency_key
  ) returning id into v_return_id;

  -- Solo disposición vendible reingresa stock físico
  if p_inventory_disposition = 'sellable' then
    insert into public.inventory_balances(business_id, warehouse_id, product_id)
    values (p_business_id, v_si.warehouse_id, v_si.product_id)
    on conflict (warehouse_id, product_id) do nothing;

    select * into v_bal
    from public.inventory_balances
    where business_id = p_business_id
      and warehouse_id = v_si.warehouse_id
      and product_id = v_si.product_id
    for update;

    v_new_avg := case
      when (v_bal.physical_qty + v_qty) > 0 then
        round(((v_bal.physical_qty * v_bal.average_cost) + (v_qty * v_si.unit_cost)) / (v_bal.physical_qty + v_qty), 4)
      else v_si.unit_cost
    end;

    insert into public.stock_movements(
      business_id, warehouse_id, product_id, movement_type,
      quantity_delta, reserved_delta, unit_cost,
      reference_type, reference_id, idempotency_key, reason, actor_id
    ) values (
      p_business_id, v_si.warehouse_id, v_si.product_id, 'return_sellable',
      v_qty, 0, v_si.unit_cost,
      'sales_return', v_return_id, 'ret_sell:' || v_return_id::text,
      'Devolución vendible ' || v_return_number || ': ' || trim(p_reason), auth.uid()
    );

    update public.inventory_balances
       set physical_qty = physical_qty + v_qty,
           average_cost = v_new_avg,
           updated_at = now()
     where business_id = p_business_id
       and warehouse_id = v_si.warehouse_id
       and product_id = v_si.product_id;
  elsif p_inventory_disposition = 'unsellable' then
    -- Traza inmutable sin sumar stock físico
    insert into public.stock_movements(
      business_id, warehouse_id, product_id, movement_type,
      quantity_delta, reserved_delta, unit_cost,
      reference_type, reference_id, idempotency_key, reason, actor_id
    ) values (
      p_business_id, v_si.warehouse_id, v_si.product_id, 'return_unsellable',
      0, 0, v_si.unit_cost,
      'sales_return', v_return_id, 'ret_unsell:' || v_return_id::text,
      'Devolución no vendible ' || v_return_number || ': ' || trim(p_reason), auth.uid()
    );
  end if;

  perform public.write_audit_log(
    p_business_id, 'sales_return.created', 'sales_return', v_return_id, null,
    jsonb_build_object(
      'return_number', v_return_number,
      'sale_id', p_sale_id,
      'quantity', v_qty,
      'disposition', p_inventory_disposition,
      'reason', trim(p_reason)
    ),
    null
  );

  return v_return_id;
end;
$$;

-- ---------- C. REEMBOLSO FINANCIERO SEPARADO ----------

create or replace function public.record_customer_refund(
  p_business_id uuid,
  p_order_id uuid,
  p_cash_account_id uuid,
  p_amount numeric,
  p_payment_method text,
  p_reason text,
  p_idempotency_key text,
  p_sale_id uuid default null,
  p_sales_return_id uuid default null,
  p_reference_code text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_refund_id uuid;
  v_cm_id uuid;
  v_amt numeric(14,2);
  v_paid_gross numeric(14,2);
  v_prev_refunded numeric(14,2);
  v_net_paid numeric(14,2);
  v_new_refunded numeric(14,2);
begin
  if not public.has_business_permission(p_business_id, 'refunds.authorize') then
    raise exception 'No tienes permiso para autorizar reembolsos financieros';
  end if;
  v_amt := round(coalesce(p_amount, 0), 2);
  if v_amt <= 0 then
    raise exception 'El monto del reembolso debe ser mayor a cero';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'El motivo del reembolso es obligatorio';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_refund_id
  from public.customer_refunds
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_refund_id is not null then
    return v_refund_id;
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id and business_id = p_business_id
  for update;
  if not found then
    raise exception 'Pedido no encontrado';
  end if;

  if p_sale_id is not null and not exists (
    select 1 from public.sales where id = p_sale_id and order_id = p_order_id and business_id = p_business_id
  ) then
    raise exception 'Venta no corresponde al pedido indicado';
  end if;

  if p_sales_return_id is not null and not exists (
    select 1 from public.sales_returns where id = p_sales_return_id and business_id = p_business_id
  ) then
    raise exception 'Devolución no encontrada';
  end if;

  select coalesce(sum(amount), 0) into v_paid_gross
  from public.order_payments
  where business_id = p_business_id and order_id = p_order_id;

  select coalesce(sum(amount), 0) into v_prev_refunded
  from public.customer_refunds
  where business_id = p_business_id and order_id = p_order_id and status = 'refunded';

  v_net_paid := v_paid_gross - v_prev_refunded;
  if v_amt > v_net_paid then
    raise exception 'El reembolso (%) supera el saldo neto pagado disponible (%)', v_amt, v_net_paid;
  end if;

  insert into public.cash_movements(
    business_id, cash_account_id, direction, movement_type, amount,
    reference_type, reference_id, idempotency_key, description, actor_id
  ) values (
    p_business_id, p_cash_account_id, 'out', 'customer_refund', v_amt,
    case when p_sales_return_id is not null then 'sales_return' else 'order' end,
    coalesce(p_sales_return_id, p_order_id),
    'cust_ref:' || p_idempotency_key,
    'Reembolso cliente pedido ' || v_order.order_number || ': ' || trim(p_reason),
    auth.uid()
  ) returning id into v_cm_id;

  insert into public.customer_refunds(
    business_id, order_id, sale_id, sales_return_id, cash_account_id, cash_movement_id,
    amount, payment_method, reference_code, reason, status, authorized_by, idempotency_key
  ) values (
    p_business_id, p_order_id, p_sale_id, p_sales_return_id, p_cash_account_id, v_cm_id,
    v_amt, trim(p_payment_method), nullif(trim(coalesce(p_reference_code, '')), ''),
    trim(p_reason), 'refunded', auth.uid(), p_idempotency_key
  ) returning id into v_refund_id;

  v_new_refunded := v_prev_refunded + v_amt;

  update public.orders
     set payment_status = case
       when v_new_refunded >= v_paid_gross then 'refunded'
       else 'partially_refunded'
     end
   where id = p_order_id and business_id = p_business_id;

  perform public.write_audit_log(
    p_business_id, 'customer_refund.recorded', 'customer_refund', v_refund_id, null,
    jsonb_build_object(
      'order_id', p_order_id,
      'sale_id', p_sale_id,
      'sales_return_id', p_sales_return_id,
      'amount', v_amt,
      'reason', trim(p_reason)
    ),
    null
  );

  return v_refund_id;
end;
$$;

-- ---------- D. CONSULTAS PAGINADAS DE VENTAS Y SALDOS POR RESOLVER ----------

create or replace function public.list_sales_paginated(
  p_business_id uuid,
  p_query text default '',
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  id uuid,
  sale_number text,
  order_id uuid,
  order_number text,
  customer_name text,
  fulfillment_type text,
  subtotal numeric,
  delivery_fee numeric,
  total numeric,
  paid_gross numeric,
  refunded_total numeric,
  returns_count bigint,
  sold_at timestamptz,
  total_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with perm_check as (
    select 1 where public.has_any_business_permission(p_business_id, array['sales.read','orders.read','reports.sensitive.view'])
  ),
  q as (select public.normalize_search_text(coalesce(p_query, '')) as term)
  select
    s.id,
    s.sale_number,
    s.order_id,
    o.order_number,
    o.customer_name_snapshot as customer_name,
    o.fulfillment_type,
    s.subtotal,
    s.delivery_fee,
    s.total,
    coalesce((select sum(op.amount) from public.order_payments op where op.business_id = s.business_id and op.order_id = s.order_id), 0) as paid_gross,
    coalesce((select sum(cr.amount) from public.customer_refunds cr where cr.business_id = s.business_id and cr.order_id = s.order_id and cr.status = 'refunded'), 0) as refunded_total,
    (select count(*) from public.sales_returns sr where sr.business_id = s.business_id and sr.sale_id = s.id) as returns_count,
    s.sold_at,
    count(*) over() as total_count
  from perm_check
  cross join q
  join public.sales s on s.business_id = p_business_id
  join public.orders o on o.id = s.order_id and o.business_id = s.business_id
  where q.term = ''
     or public.normalize_search_text(s.sale_number || ' ' || o.order_number || ' ' || o.customer_name_snapshot) ilike '%' || q.term || '%'
  order by s.sold_at desc
  limit greatest(1, least(p_limit, 100))
  offset greatest(0, p_offset);
$$;

create or replace function public.get_sale_detail(
  p_business_id uuid,
  p_sale_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when not public.has_any_business_permission(p_business_id, array['sales.read','orders.read','reports.sensitive.view']) then null
    else (
      select jsonb_build_object(
        'sale', to_jsonb(s),
        'order', to_jsonb(o),
        'paid_gross', coalesce((select sum(op.amount) from public.order_payments op where op.business_id = s.business_id and op.order_id = s.order_id), 0),
        'refunded_total', coalesce((select sum(cr.amount) from public.customer_refunds cr where cr.business_id = s.business_id and cr.order_id = s.order_id and cr.status = 'refunded'), 0),
        'items', coalesce((
          select jsonb_agg(
            to_jsonb(si) || jsonb_build_object(
              'returned_qty', coalesce((select sum(sr.quantity) from public.sales_returns sr where sr.business_id = si.business_id and sr.sale_item_id = si.id), 0)
            )
            order by si.product_name_snapshot
          )
          from public.sale_items si
          where si.business_id = s.business_id and si.sale_id = s.id
        ), '[]'::jsonb),
        'returns', coalesce((
          select jsonb_agg(to_jsonb(sr) || jsonb_build_object('product_name', si.product_name_snapshot, 'sku', si.sku_snapshot) order by sr.returned_at desc)
          from public.sales_returns sr
          join public.sale_items si on si.id = sr.sale_item_id and si.business_id = sr.business_id
          where sr.business_id = s.business_id and sr.sale_id = s.id
        ), '[]'::jsonb),
        'refunds', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', cr.id, 'amount', cr.amount, 'payment_method', cr.payment_method,
            'reference_code', cr.reference_code, 'reason', cr.reason,
            'sales_return_id', cr.sales_return_id, 'refunded_at', cr.refunded_at,
            'cash_account_name', ca.name
          ) order by cr.refunded_at desc)
          from public.customer_refunds cr
          left join public.cash_accounts ca on ca.id = cr.cash_account_id and ca.business_id = cr.business_id
          where cr.business_id = s.business_id and cr.order_id = s.order_id
        ), '[]'::jsonb)
      )
      from public.sales s
      join public.orders o on o.id = s.order_id and o.business_id = s.business_id
      where s.id = p_sale_id and s.business_id = p_business_id
    )
  end;
$$;

create or replace function public.list_orders_pending_refund_resolution(p_business_id uuid)
returns table (
  order_id uuid,
  order_number text,
  customer_name text,
  status text,
  paid_gross numeric,
  refunded_total numeric,
  net_paid_to_resolve numeric,
  cancelled_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with perm_check as (
    select 1 where public.has_any_business_permission(p_business_id, array['refunds.authorize','orders.read','cash.read'])
  ),
  calc as (
    select
      o.id as order_id,
      o.order_number,
      o.customer_name_snapshot as customer_name,
      o.status,
      coalesce((select sum(op.amount) from public.order_payments op where op.business_id = o.business_id and op.order_id = o.id), 0) as paid_gross,
      coalesce((select sum(cr.amount) from public.customer_refunds cr where cr.business_id = o.business_id and cr.order_id = o.id and cr.status = 'refunded'), 0) as refunded_total,
      o.cancelled_at
    from perm_check
    join public.orders o on o.business_id = p_business_id
    where o.status in ('cancelled','expired')
  )
  select
    c.order_id,
    c.order_number,
    c.customer_name,
    c.status,
    c.paid_gross,
    c.refunded_total,
    (c.paid_gross - c.refunded_total) as net_paid_to_resolve,
    c.cancelled_at
  from calc c
  where (c.paid_gross - c.refunded_total) > 0
  order by c.cancelled_at desc nulls last;
$$;

-- Revocar anon/public y otorgar execute solo a authenticated
do $$
declare
  fn text;
  fns text[] := array[
    'public.deliver_order(uuid,uuid,text,text)',
    'public.create_sales_return(uuid,uuid,uuid,numeric,text,text,text)',
    'public.record_customer_refund(uuid,uuid,uuid,numeric,text,text,text,uuid,uuid,text)',
    'public.list_sales_paginated(uuid,text,integer,integer)',
    'public.get_sale_detail(uuid,uuid)',
    'public.list_orders_pending_refund_resolution(uuid)'
  ];
begin
  foreach fn in array fns loop
    execute format('revoke all on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated', fn);
  end loop;
end $$;
