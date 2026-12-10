-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO (NOMA) - MIGRACIÓN 0008 (FASE 3)
-- Clientes, direcciones, puntos de entrega, pedidos, pagos parciales,
-- reserva 48h desde stock físico, reprogramación única, cancelación,
-- vencimiento idempotente y preventas FIFO.
-- ============================================================================

-- Idempotency key en orders para evitar doble creación por reintento
alter table public.orders
  add column if not exists idempotency_key text;
create unique index if not exists uq_orders_idempotency
  on public.orders(business_id, idempotency_key)
  where idempotency_key is not null;

-- ---------- A. CLIENTES, DIRECCIONES Y PUNTOS DE ENTREGA ----------

create or replace function public.upsert_customer(
  p_business_id uuid,
  p_customer_id uuid default null,
  p_full_name text default '',
  p_phone text default '',
  p_email text default null,
  p_notes text default null,
  p_is_active boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if not public.has_business_permission(p_business_id, 'customers.write') then
    raise exception 'No tienes permiso para crear o editar clientes';
  end if;
  if nullif(trim(coalesce(p_full_name, '')), '') is null then
    raise exception 'El nombre del cliente es obligatorio';
  end if;
  if nullif(trim(coalesce(p_phone, '')), '') is null then
    raise exception 'El teléfono del cliente es obligatorio';
  end if;

  if p_customer_id is null then
    insert into public.customers(business_id, full_name, phone, email, notes, is_active)
    values (
      p_business_id, trim(p_full_name), trim(p_phone),
      nullif(trim(coalesce(p_email, '')), ''),
      nullif(trim(coalesce(p_notes, '')), ''),
      p_is_active
    ) returning id into v_id;
  else
    update public.customers
       set full_name = trim(p_full_name),
           phone = trim(p_phone),
           email = nullif(trim(coalesce(p_email, '')), ''),
           notes = nullif(trim(coalesce(p_notes, '')), ''),
           is_active = p_is_active
     where id = p_customer_id and business_id = p_business_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Cliente no encontrado';
    end if;
  end if;

  perform public.write_audit_log(
    p_business_id,
    case when p_customer_id is null then 'customer.created' else 'customer.updated' end,
    'customer', v_id, null,
    jsonb_build_object('full_name', trim(p_full_name), 'phone', trim(p_phone)), null
  );

  return v_id;
end;
$$;

create or replace function public.upsert_customer_address(
  p_business_id uuid,
  p_customer_id uuid,
  p_address_id uuid default null,
  p_label text default 'Casa',
  p_address text default '',
  p_reference text default null,
  p_district text default null,
  p_city text default null,
  p_is_default boolean default false,
  p_is_active boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if not public.has_business_permission(p_business_id, 'customers.write') then
    raise exception 'No tienes permiso para gestionar direcciones de clientes';
  end if;
  if nullif(trim(coalesce(p_address, '')), '') is null then
    raise exception 'La dirección es obligatoria';
  end if;
  if not exists (select 1 from public.customers where id = p_customer_id and business_id = p_business_id) then
    raise exception 'Cliente no encontrado';
  end if;

  if p_is_default then
    update public.customer_addresses
       set is_default = false
     where business_id = p_business_id and customer_id = p_customer_id;
  end if;

  if p_address_id is null then
    insert into public.customer_addresses(
      business_id, customer_id, label, address, reference, district, city, is_default, is_active
    ) values (
      p_business_id, p_customer_id, coalesce(nullif(trim(p_label), ''), 'Casa'),
      trim(p_address),
      nullif(trim(coalesce(p_reference, '')), ''),
      nullif(trim(coalesce(p_district, '')), ''),
      nullif(trim(coalesce(p_city, '')), ''),
      p_is_default, p_is_active
    ) returning id into v_id;
  else
    update public.customer_addresses
       set label = coalesce(nullif(trim(p_label), ''), 'Casa'),
           address = trim(p_address),
           reference = nullif(trim(coalesce(p_reference, '')), ''),
           district = nullif(trim(coalesce(p_district, '')), ''),
           city = nullif(trim(coalesce(p_city, '')), ''),
           is_default = p_is_default,
           is_active = p_is_active
     where id = p_address_id and customer_id = p_customer_id and business_id = p_business_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Dirección no encontrada';
    end if;
  end if;

  return v_id;
end;
$$;

create or replace function public.upsert_delivery_point(
  p_business_id uuid,
  p_point_id uuid default null,
  p_name text default '',
  p_address text default '',
  p_reference text default null,
  p_opening_hours text default null,
  p_instructions text default null,
  p_is_active boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if not public.has_business_permission(p_business_id, 'settings.manage') then
    raise exception 'No tienes permiso para gestionar puntos de entrega';
  end if;
  if nullif(trim(coalesce(p_name, '')), '') is null or nullif(trim(coalesce(p_address, '')), '') is null then
    raise exception 'Nombre y dirección del punto de entrega son obligatorios';
  end if;

  if p_point_id is null then
    insert into public.delivery_points(
      business_id, name, address, reference, opening_hours, instructions, is_active
    ) values (
      p_business_id, trim(p_name), trim(p_address),
      nullif(trim(coalesce(p_reference, '')), ''),
      nullif(trim(coalesce(p_opening_hours, '')), ''),
      nullif(trim(coalesce(p_instructions, '')), ''),
      p_is_active
    ) returning id into v_id;
  else
    update public.delivery_points
       set name = trim(p_name),
           address = trim(p_address),
           reference = nullif(trim(coalesce(p_reference, '')), ''),
           opening_hours = nullif(trim(coalesce(p_opening_hours, '')), ''),
           instructions = nullif(trim(coalesce(p_instructions, '')), ''),
           is_active = p_is_active
     where id = p_point_id and business_id = p_business_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Punto de entrega no encontrado';
    end if;
  end if;

  perform public.write_audit_log(
    p_business_id, 'delivery_point.upserted', 'delivery_point', v_id,
    null, jsonb_build_object('name', trim(p_name), 'is_active', p_is_active), null
  );

  return v_id;
end;
$$;

create or replace function public.search_customers_paginated(
  p_business_id uuid,
  p_query text default '',
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  id uuid,
  full_name text,
  phone text,
  email text,
  notes text,
  is_active boolean,
  addresses_count bigint,
  orders_total bigint,
  orders_delivered bigint,
  orders_cancelled bigint,
  total_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with perm_check as (
    select 1 where public.has_any_business_permission(p_business_id, array['customers.read','customers.write','orders.create'])
  ),
  q as (select public.normalize_search_text(coalesce(p_query, '')) as term)
  select
    c.id,
    c.full_name,
    c.phone,
    c.email,
    c.notes,
    c.is_active,
    (select count(*) from public.customer_addresses ca where ca.business_id = c.business_id and ca.customer_id = c.id and ca.is_active = true) as addresses_count,
    (select count(*) from public.orders o where o.business_id = c.business_id and o.customer_id = c.id) as orders_total,
    (select count(*) from public.orders o where o.business_id = c.business_id and o.customer_id = c.id and o.status = 'delivered') as orders_delivered,
    (select count(*) from public.orders o where o.business_id = c.business_id and o.customer_id = c.id and o.status = 'cancelled') as orders_cancelled,
    count(*) over() as total_count
  from perm_check
  cross join q
  join public.customers c on c.business_id = p_business_id
  where q.term = ''
     or public.normalize_search_text(c.full_name || ' ' || c.phone) ilike '%' || q.term || '%'
  order by c.is_active desc, c.full_name asc
  limit greatest(1, least(p_limit, 100))
  offset greatest(0, p_offset);
$$;

-- ---------- B. PEDIDOS, PAGOS PARCIALES Y RESERVA 48H ----------

create or replace function public.create_order(
  p_business_id uuid,
  p_sourcing_mode text default 'stock',
  p_fulfillment_type text default 'pickup',
  p_customer_id uuid default null,
  p_customer_name text default '',
  p_customer_phone text default '',
  p_delivery_point_id uuid default null,
  p_customer_address_id uuid default null,
  p_delivery_address text default null,
  p_delivery_reference text default null,
  p_delivery_instructions text default null,
  p_delivery_fee numeric default 0,
  p_requested_delivery_at timestamptz default null,
  p_notes text default null,
  p_items jsonb default '[]'::jsonb,
  p_idempotency_key text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order_id uuid;
  v_order_number text;
  v_deposit_req numeric(14,2);
  v_cust public.customers%rowtype;
  v_addr public.customer_addresses%rowtype;
  v_dp public.delivery_points%rowtype;
  v_cust_name text;
  v_cust_phone text;
  v_del_addr text;
  v_del_ref text;
  v_del_inst text;
  v_dp_name text;
  v_fee numeric(14,2);
  v_subtotal numeric(14,2) := 0;
  v_elem jsonb;
  v_prod public.products%rowtype;
  v_wh_id uuid;
  v_default_wh uuid;
  v_qty numeric(14,3);
  v_price numeric(14,2);
  v_line_total numeric(14,2);
  v_item_sourcing text;
begin
  if not public.has_business_permission(p_business_id, 'orders.create') then
    raise exception 'No tienes permiso para crear pedidos';
  end if;
  if p_sourcing_mode not in ('stock','presale','on_order') then
    raise exception 'Tipo de abastecimiento de pedido inválido';
  end if;
  if p_fulfillment_type not in ('pickup','delivery') then
    raise exception 'Modalidad de entrega inválida (pickup o delivery)';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'El pedido debe contener al menos una línea';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_order_id
  from public.orders
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_order_id is not null then
    return v_order_id;
  end if;

  -- Resolver snapshot de cliente (existente u ocasional)
  if p_customer_id is not null then
    select * into v_cust
    from public.customers
    where id = p_customer_id and business_id = p_business_id;
    if not found then
      raise exception 'Cliente no encontrado en esta empresa';
    end if;
    v_cust_name := coalesce(nullif(trim(p_customer_name), ''), v_cust.full_name);
    v_cust_phone := coalesce(nullif(trim(p_customer_phone), ''), v_cust.phone);
  else
    v_cust_name := trim(coalesce(p_customer_name, ''));
    v_cust_phone := trim(coalesce(p_customer_phone, ''));
  end if;

  if v_cust_name = '' or v_cust_phone = '' then
    raise exception 'Nombre y teléfono del cliente son obligatorios';
  end if;

  -- Resolver snapshot de entrega / recogida
  if p_fulfillment_type = 'delivery' then
    if p_customer_address_id is not null then
      select * into v_addr
      from public.customer_addresses
      where id = p_customer_address_id and business_id = p_business_id;
      if not found then
        raise exception 'Dirección de cliente no encontrada';
      end if;
      v_del_addr := coalesce(nullif(trim(coalesce(p_delivery_address, '')), ''), v_addr.address);
      v_del_ref := coalesce(nullif(trim(coalesce(p_delivery_reference, '')), ''), v_addr.reference);
    else
      v_del_addr := nullif(trim(coalesce(p_delivery_address, '')), '');
      v_del_ref := nullif(trim(coalesce(p_delivery_reference, '')), '');
    end if;
    if v_del_addr is null then
      raise exception 'La dirección de entrega es obligatoria para pedidos con delivery';
    end if;
    v_del_inst := nullif(trim(coalesce(p_delivery_instructions, '')), '');
    v_fee := round(coalesce(p_delivery_fee, 0), 2);
    if v_fee < 0 then
      raise exception 'La tarifa de delivery no puede ser negativa';
    end if;
    p_delivery_point_id := null;
  else
    v_fee := 0;
    p_customer_address_id := null;
    if p_delivery_point_id is not null then
      select * into v_dp
      from public.delivery_points
      where id = p_delivery_point_id and business_id = p_business_id and is_active = true;
      if not found then
        raise exception 'Punto de recogida no encontrado o inactivo';
      end if;
      v_dp_name := v_dp.name;
      v_del_addr := v_dp.address;
      v_del_ref := v_dp.reference;
      v_del_inst := coalesce(nullif(trim(coalesce(p_delivery_instructions, '')), ''), v_dp.instructions);
    else
      v_del_inst := nullif(trim(coalesce(p_delivery_instructions, '')), '');
    end if;
  end if;

  -- Anticipo configurado (S/ 5.00 por defecto en V1)
  select coalesce((setting_value::text)::numeric, 5.00) into v_deposit_req
  from public.business_settings
  where business_id = p_business_id and setting_key = 'deposit_amount';
  v_deposit_req := coalesce(v_deposit_req, 5.00);

  select id into v_default_wh
  from public.warehouses
  where business_id = p_business_id and is_active = true
  order by is_default desc, created_at asc
  limit 1;

  v_order_number := public.next_business_sequence(p_business_id, 'order_number', 'PED', 5);

  insert into public.orders(
    business_id, order_number, customer_id, sourcing_mode, status, payment_status,
    fulfillment_type, delivery_point_id, customer_address_id,
    customer_name_snapshot, customer_phone_snapshot,
    delivery_point_name_snapshot, delivery_address_snapshot, delivery_reference_snapshot,
    delivery_instructions_snapshot, delivery_fee, subtotal, discount_total, total,
    deposit_required, requested_delivery_at, notes, created_by, idempotency_key
  ) values (
    p_business_id, v_order_number, p_customer_id, p_sourcing_mode, 'pending_deposit', 'unpaid',
    p_fulfillment_type, p_delivery_point_id, p_customer_address_id,
    v_cust_name, v_cust_phone,
    v_dp_name, v_del_addr, v_del_ref,
    v_del_inst, v_fee, 0, 0, 0,
    v_deposit_req, p_requested_delivery_at, nullif(trim(coalesce(p_notes, '')), ''),
    auth.uid(), p_idempotency_key
  ) returning id into v_order_id;

  for v_elem in select * from jsonb_array_elements(p_items) loop
    v_item_sourcing := coalesce(nullif(trim(v_elem->>'sourcing_type'), ''), p_sourcing_mode);
    if v_item_sourcing <> p_sourcing_mode then
      raise exception 'No se pueden mezclar líneas de preventa y stock en un mismo pedido';
    end if;

    select * into v_prod
    from public.products
    where id = (v_elem->>'product_id')::uuid
      and business_id = p_business_id
      and is_active = true;
    if not found then
      raise exception 'Producto no encontrado o archivado';
    end if;

    v_wh_id := coalesce((v_elem->>'warehouse_id')::uuid, v_default_wh);
    if v_wh_id is null then
      raise exception 'No hay almacén activo disponible para el pedido';
    end if;

    v_qty := round((v_elem->>'quantity')::numeric, 3);
    if v_qty is null or v_qty <= 0 then
      raise exception 'Cantidad inválida en línea de pedido';
    end if;

    -- Precio congelado como snapshot desde catálogo (o override explícito >= 0)
    v_price := round(coalesce((v_elem->>'unit_price')::numeric, v_prod.sale_price), 2);
    if v_price < 0 then
      raise exception 'El precio unitario no puede ser negativo';
    end if;
    v_line_total := round(v_qty * v_price, 2);
    v_subtotal := v_subtotal + v_line_total;

    insert into public.order_items(
      business_id, order_id, warehouse_id, product_id,
      product_name_snapshot, sku_snapshot, quantity, unit_price, line_total,
      sourcing_type, line_status
    ) values (
      p_business_id, v_order_id, v_wh_id, v_prod.id,
      v_prod.name, v_prod.sku, v_qty, v_price, v_line_total,
      p_sourcing_mode, 'pending'
    );
  end loop;

  update public.orders
     set subtotal = v_subtotal,
         total = v_subtotal + v_fee,
         deposit_required = least(v_deposit_req, v_subtotal + v_fee)
   where id = v_order_id and business_id = p_business_id;

  insert into public.order_status_history(business_id, order_id, old_status, new_status, note, actor_id)
  values (p_business_id, v_order_id, null, 'pending_deposit', 'Pedido creado', auth.uid());

  perform public.write_audit_log(
    p_business_id, 'order.created', 'order', v_order_id, null,
    jsonb_build_object('order_number', v_order_number, 'sourcing_mode', p_sourcing_mode, 'total', v_subtotal + v_fee),
    null
  );

  return v_order_id;
end;
$$;

create or replace function public.record_order_payment(
  p_business_id uuid,
  p_order_id uuid,
  p_cash_account_id uuid,
  p_amount numeric,
  p_payment_method text,
  p_idempotency_key text,
  p_reference_code text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_payment_id uuid;
  v_cm_id uuid;
  v_paid_gross numeric(14,2);
  v_refunded numeric(14,2);
  v_net_paid numeric(14,2);
  v_new_net numeric(14,2);
  v_amt numeric(14,2);
  v_item record;
  v_bal public.inventory_balances%rowtype;
  v_need numeric(14,3);
  v_avail numeric(14,3);
  v_res_id uuid;
  v_any_physical_reserved boolean := false;
  v_now timestamptz := now();
  v_expires timestamptz;
begin
  if not public.has_business_permission(p_business_id, 'orders.payment.record') then
    raise exception 'No tienes permiso para registrar pagos de clientes';
  end if;
  v_amt := round(coalesce(p_amount, 0), 2);
  if v_amt <= 0 then
    raise exception 'El importe del pago debe ser mayor a cero';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_payment_id
  from public.order_payments
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_payment_id is not null then
    return v_payment_id;
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id and business_id = p_business_id
  for update;

  if not found then
    raise exception 'Pedido no encontrado';
  end if;
  if v_order.status in ('cancelled','expired') then
    raise exception 'No se puede registrar pago en un pedido cancelado o vencido';
  end if;

  select coalesce(sum(amount), 0) into v_paid_gross
  from public.order_payments
  where business_id = p_business_id and order_id = p_order_id;

  select coalesce(sum(amount), 0) into v_refunded
  from public.customer_refunds
  where business_id = p_business_id and order_id = p_order_id and status = 'refunded';

  v_net_paid := v_paid_gross - v_refunded;
  if v_net_paid + v_amt > v_order.total then
    raise exception 'El pago (%) supera el saldo pendiente del pedido (%)', v_amt, (v_order.total - v_net_paid);
  end if;

  insert into public.cash_movements(
    business_id, cash_account_id, direction, movement_type, amount,
    reference_type, reference_id, idempotency_key, description, actor_id
  ) values (
    p_business_id, p_cash_account_id, 'in', 'order_payment', v_amt,
    'order', p_order_id, 'ord_pay:' || p_idempotency_key,
    'Pago de pedido ' || v_order.order_number, auth.uid()
  ) returning id into v_cm_id;

  insert into public.order_payments(
    business_id, order_id, cash_account_id, cash_movement_id, amount,
    payment_method, reference_code, received_by, idempotency_key
  ) values (
    p_business_id, p_order_id, p_cash_account_id, v_cm_id, v_amt,
    trim(p_payment_method), nullif(trim(coalesce(p_reference_code, '')), ''),
    auth.uid(), p_idempotency_key
  ) returning id into v_payment_id;

  v_new_net := v_net_paid + v_amt;

  update public.orders
     set payment_status = case
       when v_new_net >= total then 'paid'
       when v_new_net > 0 then 'partial'
       else 'unpaid'
     end
   where id = p_order_id and business_id = p_business_id;

  -- Al alcanzar por primera vez el anticipo requerido (S/ 5 por pedido completo)
  if v_order.deposit_confirmed_at is null and v_new_net >= v_order.deposit_required then
    v_expires := v_now + interval '48 hours';

    -- Solo pedidos de stock reservan físicamente en este momento; preventa espera recepción FIFO
    if v_order.sourcing_mode = 'stock' then
      for v_item in
        select * from public.order_items
        where business_id = p_business_id and order_id = p_order_id
        order by product_id asc
      loop
        v_need := v_item.quantity - v_item.reserved_qty;
        if v_need > 0 then
          insert into public.inventory_balances(business_id, warehouse_id, product_id)
          values (p_business_id, v_item.warehouse_id, v_item.product_id)
          on conflict (warehouse_id, product_id) do nothing;

          select * into v_bal
          from public.inventory_balances
          where business_id = p_business_id
            and warehouse_id = v_item.warehouse_id
            and product_id = v_item.product_id
          for update;

          v_avail := v_bal.physical_qty - v_bal.reserved_qty;
          if v_avail >= v_need then
            insert into public.stock_reservations(
              business_id, order_item_id, warehouse_id, product_id, quantity, status,
              expires_at, created_by, idempotency_key
            ) values (
              p_business_id, v_item.id, v_item.warehouse_id, v_item.product_id, v_need, 'active',
              v_expires, auth.uid(), 'res_dep:' || v_item.id::text
            ) returning id into v_res_id;

            insert into public.stock_movements(
              business_id, warehouse_id, product_id, movement_type, quantity_delta, reserved_delta,
              reference_type, reference_id, idempotency_key, reason, actor_id
            ) values (
              p_business_id, v_item.warehouse_id, v_item.product_id, 'reservation', 0, v_need,
              'stock_reservation', v_res_id, 'mov_res_dep:' || v_res_id::text,
              'Reserva 48h pedido ' || v_order.order_number, auth.uid()
            );

            update public.inventory_balances
               set reserved_qty = reserved_qty + v_need, updated_at = now()
             where business_id = p_business_id
               and warehouse_id = v_item.warehouse_id
               and product_id = v_item.product_id;

            update public.order_items
               set reserved_qty = reserved_qty + v_need,
                   line_status = 'reserved'
             where id = v_item.id and business_id = p_business_id;

            v_any_physical_reserved := true;
          end if;
        end if;
      end loop;
    end if;

    -- El reloj de 48h inicia SOLO si ya hay stock físico reservado (Decisión #1)
    update public.orders
       set status = case when status = 'pending_deposit' then 'reserved' else status end,
           deposit_confirmed_at = v_now,
           reservation_started_at = case when v_any_physical_reserved then v_now else null end,
           reservation_expires_at = case when v_any_physical_reserved then v_expires else null end
     where id = p_order_id and business_id = p_business_id;

    insert into public.order_status_history(business_id, order_id, old_status, new_status, note, actor_id)
    values (
      p_business_id, p_order_id, v_order.status, 'reserved',
      case
        when v_order.sourcing_mode = 'presale' then 'Anticipo confirmado (preventa en cola FIFO; reloj 48h inicia al asignar stock)'
        when v_any_physical_reserved then 'Anticipo confirmado y reserva física de 48h activada'
        else 'Anticipo confirmado (sin stock físico disponible aún para reservar)'
      end,
      auth.uid()
    );
  end if;

  perform public.write_audit_log(
    p_business_id, 'order_payment.recorded', 'order', p_order_id, null,
    jsonb_build_object('payment_id', v_payment_id, 'amount', v_amt, 'net_paid', v_new_net), null
  );

  return v_payment_id;
end;
$$;

-- ---------- C. REPROGRAMACIÓN ÚNICA, PREPARACIÓN, CANCELACIÓN Y VENCIMIENTO 48H ----------

create or replace function public.reschedule_order(
  p_business_id uuid,
  p_order_id uuid,
  p_new_delivery_at timestamptz,
  p_requested_by text,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_id uuid;
begin
  if not public.has_business_permission(p_business_id, 'orders.reschedule_cancel') then
    raise exception 'No tienes permiso para reprogramar pedidos';
  end if;
  if p_new_delivery_at is null then
    raise exception 'La nueva fecha de entrega es obligatoria';
  end if;
  if nullif(trim(coalesce(p_requested_by, '')), '') is null then
    raise exception 'Debe indicar quién solicita la reprogramación';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'El motivo de reprogramación es obligatorio';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id and business_id = p_business_id
  for update;

  if not found then
    raise exception 'Pedido no encontrado';
  end if;
  -- Decisión #3: solo cuando ya tenemos anticipo confirmado y pedido activo no vencido
  if v_order.deposit_confirmed_at is null then
    raise exception 'Solo se puede reprogramar un pedido que ya tiene anticipo confirmado';
  end if;
  if v_order.status not in ('reserved','preparing','ready') then
    raise exception 'No se puede reprogramar un pedido en estado %', v_order.status;
  end if;
  if v_order.reservation_expires_at is not null and v_order.reservation_expires_at <= now() then
    raise exception 'No se puede reprogramar un pedido cuya reserva de 48h ya venció';
  end if;
  if exists (select 1 from public.order_reschedules where order_id = p_order_id) then
    raise exception 'Este pedido ya utilizó su única reprogramación permitida en V1';
  end if;

  insert into public.order_reschedules(
    business_id, order_id, requested_by, changed_by,
    previous_delivery_at, new_delivery_at, reason
  ) values (
    p_business_id, p_order_id, trim(p_requested_by), auth.uid(),
    v_order.requested_delivery_at, p_new_delivery_at, trim(p_reason)
  ) returning id into v_id;

  -- NUNCA altera reservation_started_at ni reservation_expires_at
  update public.orders
     set requested_delivery_at = p_new_delivery_at
   where id = p_order_id and business_id = p_business_id;

  perform public.write_audit_log(
    p_business_id, 'order.rescheduled', 'order', p_order_id,
    jsonb_build_object('requested_delivery_at', v_order.requested_delivery_at, 'reservation_expires_at', v_order.reservation_expires_at),
    jsonb_build_object('requested_delivery_at', p_new_delivery_at, 'reservation_expires_at', v_order.reservation_expires_at, 'reason', trim(p_reason)),
    null
  );

  insert into public.notifications(
    business_id, notification_type, title, body, entity_type, entity_id, severity, dedupe_key
  ) values (
    p_business_id, 'order_rescheduled',
    'Pedido reprogramado: ' || v_order.order_number,
    'Solicitado por ' || trim(p_requested_by) || '. Motivo: ' || trim(p_reason),
    'order', p_order_id, 'info', 'resched:' || v_id::text
  ) on conflict (business_id, dedupe_key) do nothing;

  return v_id;
end;
$$;

create or replace function public.advance_order_status(
  p_business_id uuid,
  p_order_id uuid,
  p_target_status text,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_incomplete_count bigint;
begin
  if not public.has_business_permission(p_business_id, 'orders.prepare') then
    raise exception 'No tienes permiso para preparar o marcar pedidos listos';
  end if;
  if p_target_status not in ('preparing','ready') then
    raise exception 'Transición de preparación inválida';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id and business_id = p_business_id
  for update;

  if not found then
    raise exception 'Pedido no encontrado';
  end if;
  if v_order.deposit_confirmed_at is null then
    raise exception 'El pedido debe tener anticipo confirmado';
  end if;
  if v_order.reservation_expires_at is not null and v_order.reservation_expires_at <= now() then
    raise exception 'La reserva del pedido ya venció';
  end if;

  if p_target_status = 'preparing' and v_order.status <> 'reserved' then
    raise exception 'Solo un pedido reservado puede pasar a preparación';
  end if;

  if p_target_status = 'ready' then
    if v_order.status not in ('reserved','preparing') then
      raise exception 'Solo un pedido reservado o en preparación puede marcarse listo';
    end if;
    -- Validar que TODAS las líneas estén completamente cubiertas con stock reservado (sin entrega parcial V1)
    select count(*) into v_incomplete_count
    from public.order_items
    where business_id = p_business_id
      and order_id = p_order_id
      and reserved_qty < quantity;

    if v_incomplete_count > 0 then
      raise exception 'No se puede marcar listo: existen % líneas sin stock físico reservado completo', v_incomplete_count;
    end if;

    update public.order_items
       set prepared_qty = quantity,
           line_status = 'ready'
     where business_id = p_business_id and order_id = p_order_id;
  end if;

  update public.orders
     set status = p_target_status
   where id = p_order_id and business_id = p_business_id;

  insert into public.order_status_history(business_id, order_id, old_status, new_status, note, actor_id)
  values (p_business_id, p_order_id, v_order.status, p_target_status, nullif(trim(coalesce(p_note, '')), ''), auth.uid());

  perform public.write_audit_log(
    p_business_id, 'order.status_changed', 'order', p_order_id,
    jsonb_build_object('status', v_order.status),
    jsonb_build_object('status', p_target_status), null
  );

  if p_target_status = 'ready' then
    insert into public.notifications(
      business_id, notification_type, title, body, entity_type, entity_id, severity, dedupe_key
    ) values (
      p_business_id, 'order_ready',
      'Pedido listo para entregar: ' || v_order.order_number,
      'Cliente: ' || v_order.customer_name_snapshot,
      'order', p_order_id, 'info', 'ord_ready:' || p_order_id::text
    ) on conflict (business_id, dedupe_key) do nothing;
  end if;
end;
$$;

create or replace function public.cancel_order(
  p_business_id uuid,
  p_order_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_res record;
  v_paid_gross numeric(14,2);
  v_refunded numeric(14,2);
  v_net_paid numeric(14,2);
begin
  if not public.has_business_permission(p_business_id, 'orders.reschedule_cancel') then
    raise exception 'No tienes permiso para cancelar pedidos';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'El motivo de cancelación es obligatorio';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id and business_id = p_business_id
  for update;

  if not found then
    raise exception 'Pedido no encontrado';
  end if;
  if v_order.status in ('delivered','cancelled','expired') then
    raise exception 'No se puede cancelar un pedido en estado %', v_order.status;
  end if;

  -- Liberar todas las reservas físicas activas en orden determinístico
  for v_res in
    select sr.*
    from public.stock_reservations sr
    join public.order_items oi on oi.id = sr.order_item_id and oi.business_id = sr.business_id
    where sr.business_id = p_business_id
      and oi.order_id = p_order_id
      and sr.status = 'active'
    order by sr.product_id asc
    for update of sr
  loop
    perform 1 from public.inventory_balances
    where business_id = p_business_id
      and warehouse_id = v_res.warehouse_id
      and product_id = v_res.product_id
    for update;

    update public.stock_reservations
       set status = 'released',
           released_at = now(),
           release_reason = 'order_cancelled',
           released_by = auth.uid()
     where id = v_res.id and business_id = p_business_id;

    insert into public.stock_movements(
      business_id, warehouse_id, product_id, movement_type, quantity_delta, reserved_delta,
      reference_type, reference_id, idempotency_key, reason, actor_id
    ) values (
      p_business_id, v_res.warehouse_id, v_res.product_id, 'reservation_release', 0, -v_res.quantity,
      'stock_reservation', v_res.id, 'rel_cancel:' || v_res.id::text,
      'Liberación por cancelación de pedido ' || v_order.order_number, auth.uid()
    ) on conflict (business_id, idempotency_key) do nothing;

    update public.inventory_balances
       set reserved_qty = greatest(0, reserved_qty - v_res.quantity),
           updated_at = now()
     where business_id = p_business_id
       and warehouse_id = v_res.warehouse_id
       and product_id = v_res.product_id;
  end loop;

  update public.order_items
     set reserved_qty = 0,
         line_status = 'cancelled'
   where business_id = p_business_id and order_id = p_order_id;

  update public.orders
     set status = 'cancelled',
         cancellation_reason = trim(p_reason),
         cancelled_by = auth.uid(),
         cancelled_at = now()
   where id = p_order_id and business_id = p_business_id;

  insert into public.order_status_history(business_id, order_id, old_status, new_status, note, actor_id)
  values (p_business_id, p_order_id, v_order.status, 'cancelled', trim(p_reason), auth.uid());

  -- Calcular saldo pagado por resolver (NUNCA retener automáticamente ni crear reembolso ficticio)
  select coalesce(sum(amount), 0) into v_paid_gross
  from public.order_payments where business_id = p_business_id and order_id = p_order_id;
  select coalesce(sum(amount), 0) into v_refunded
  from public.customer_refunds where business_id = p_business_id and order_id = p_order_id and status = 'refunded';
  v_net_paid := v_paid_gross - v_refunded;

  perform public.write_audit_log(
    p_business_id, 'order.cancelled', 'order', p_order_id,
    jsonb_build_object('status', v_order.status),
    jsonb_build_object('status', 'cancelled', 'reason', trim(p_reason), 'paid_to_resolve', v_net_paid),
    null
  );

  return jsonb_build_object(
    'order_id', p_order_id,
    'status', 'cancelled',
    'paid_to_resolve', v_net_paid
  );
end;
$$;

-- Job idempotente de expiración 48h (puede ejecutarse por pg_cron o manualmente por Propietario/Admin)
create or replace function public.expire_overdue_reservations(p_business_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order record;
  v_res record;
  v_expired_count integer := 0;
begin
  -- Si lo invoca un usuario autenticado con p_business_id, exigir permiso; si es cron/postgres (auth.uid() is null), procesar
  if auth.uid() is not null then
    if p_business_id is null or not public.has_any_business_permission(p_business_id, array['orders.reschedule_cancel','settings.manage']) then
      raise exception 'No tienes permiso para ejecutar vencimiento de reservas';
    end if;
  end if;

  for v_order in
    select *
    from public.orders
    where status = 'reserved'
      and reservation_expires_at is not null
      and reservation_expires_at <= now()
      and (p_business_id is null or business_id = p_business_id)
    for update skip locked
  loop
    for v_res in
      select sr.*
      from public.stock_reservations sr
      join public.order_items oi on oi.id = sr.order_item_id and oi.business_id = sr.business_id
      where sr.business_id = v_order.business_id
        and oi.order_id = v_order.id
        and sr.status = 'active'
      order by sr.product_id asc
      for update of sr
    loop
      perform 1 from public.inventory_balances
      where business_id = v_order.business_id
        and warehouse_id = v_res.warehouse_id
        and product_id = v_res.product_id
      for update;

      update public.stock_reservations
         set status = 'expired',
             released_at = now(),
             release_reason = 'reservation_expired_48h'
       where id = v_res.id and business_id = v_order.business_id;

      insert into public.stock_movements(
        business_id, warehouse_id, product_id, movement_type, quantity_delta, reserved_delta,
        reference_type, reference_id, idempotency_key, reason, actor_id
      ) values (
        v_order.business_id, v_res.warehouse_id, v_res.product_id, 'reservation_release', 0, -v_res.quantity,
        'stock_reservation', v_res.id, 'rel_exp:' || v_res.id::text,
        'Liberación automática por vencimiento 48h pedido ' || v_order.order_number, auth.uid()
      ) on conflict (business_id, idempotency_key) do nothing;

      update public.inventory_balances
         set reserved_qty = greatest(0, reserved_qty - v_res.quantity),
             updated_at = now()
       where business_id = v_order.business_id
         and warehouse_id = v_res.warehouse_id
         and product_id = v_res.product_id;
    end loop;

    update public.order_items
       set reserved_qty = 0,
           line_status = 'cancelled'
     where business_id = v_order.business_id and order_id = v_order.id;

    update public.orders
       set status = 'expired'
     where id = v_order.id and business_id = v_order.business_id;

    insert into public.order_status_history(business_id, order_id, old_status, new_status, note, actor_id)
    values (v_order.business_id, v_order.id, 'reserved', 'expired', 'Vencimiento automático de reserva 48h', auth.uid());

    perform public.write_audit_log(
      v_order.business_id, 'order.expired', 'order', v_order.id,
      jsonb_build_object('status', 'reserved'),
      jsonb_build_object('status', 'expired', 'reservation_expires_at', v_order.reservation_expires_at),
      null
    );

    insert into public.notifications(
      business_id, notification_type, title, body, entity_type, entity_id, severity, dedupe_key
    ) values (
      v_order.business_id, 'reservation_expired',
      'Reserva vencida (48h): ' || v_order.order_number,
      'Las unidades reservadas fueron liberadas automáticamente.',
      'order', v_order.id, 'warning', 'ord_exp:' || v_order.id::text
    ) on conflict (business_id, dedupe_key) do nothing;

    v_expired_count := v_expired_count + 1;
  end loop;

  return v_expired_count;
end;
$$;

-- ---------- D. PREVENTAS FIFO Y ASIGNACIÓN ----------

create or replace function public.list_presale_queue(
  p_business_id uuid,
  p_product_id uuid default null
)
returns table (
  order_item_id uuid,
  order_id uuid,
  order_number text,
  customer_name text,
  product_id uuid,
  sku text,
  product_name text,
  warehouse_id uuid,
  warehouse_name text,
  quantity numeric,
  presale_allocated_qty numeric,
  pending_qty numeric,
  available_in_warehouse numeric,
  deposit_confirmed_at timestamptz,
  order_created_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with perm_check as (
    select 1 where public.has_any_business_permission(p_business_id, array['orders.read','purchases.read','receipts.write'])
  )
  select
    oi.id as order_item_id,
    o.id as order_id,
    o.order_number,
    o.customer_name_snapshot as customer_name,
    oi.product_id,
    oi.sku_snapshot as sku,
    oi.product_name_snapshot as product_name,
    oi.warehouse_id,
    w.name as warehouse_name,
    oi.quantity,
    oi.presale_allocated_qty,
    (oi.quantity - oi.presale_allocated_qty) as pending_qty,
    coalesce((select ib.physical_qty - ib.reserved_qty from public.inventory_balances ib
              where ib.business_id = oi.business_id and ib.warehouse_id = oi.warehouse_id and ib.product_id = oi.product_id), 0) as available_in_warehouse,
    o.deposit_confirmed_at,
    o.created_at as order_created_at
  from perm_check
  join public.order_items oi on oi.business_id = p_business_id
  join public.orders o on o.id = oi.order_id and o.business_id = oi.business_id
  join public.warehouses w on w.id = oi.warehouse_id and w.business_id = oi.business_id
  where oi.sourcing_type = 'presale'
    and o.deposit_confirmed_at is not null
    and o.status in ('reserved','preparing')
    and oi.presale_allocated_qty < oi.quantity
    and (p_product_id is null or oi.product_id = p_product_id)
  order by o.deposit_confirmed_at asc, o.created_at asc, oi.created_at asc;
$$;

create or replace function public.allocate_presale_stock(
  p_business_id uuid,
  p_receipt_item_id uuid,
  p_mode text default 'fifo',
  p_target_order_item_id uuid default null,
  p_quantity numeric default null,
  p_override_reason text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ri record;
  v_already_alloc numeric(14,3);
  v_ri_remaining numeric(14,3);
  v_bal public.inventory_balances%rowtype;
  v_pool numeric(14,3);
  v_candidate record;
  v_give numeric(14,3);
  v_total_allocated numeric(14,3) := 0;
  v_alloc_count integer := 0;
  v_res_id uuid;
  v_now timestamptz := now();
  v_expires timestamptz := now() + interval '48 hours';
begin
  if p_mode not in ('fifo','manual_override') then
    raise exception 'Modo de asignación inválido (fifo o manual_override)';
  end if;
  if p_mode = 'fifo' and not public.has_any_business_permission(p_business_id, array['receipts.write','orders.prepare']) then
    raise exception 'No tienes permiso para asignar stock de preventas';
  end if;
  if p_mode = 'manual_override' then
    if not public.has_any_business_permission(p_business_id, array['orders.reschedule_cancel','receipts.discrepancies']) then
      raise exception 'No tienes permiso para ajuste manual de prioridad en preventas';
    end if;
    if nullif(trim(coalesce(p_override_reason, '')), '') is null then
      raise exception 'El motivo es obligatorio para el ajuste manual de prioridad';
    end if;
    if p_target_order_item_id is null then
      raise exception 'Debe indicar la línea de pedido destino para asignación manual';
    end if;
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  -- Idempotencia
  if exists (select 1 from public.presale_allocations where business_id = p_business_id and idempotency_key like p_idempotency_key || '%') then
    return jsonb_build_object('already_processed', true);
  end if;

  select
    ri.id as receipt_item_id,
    ri.quantity_accepted,
    r.status as receipt_status,
    sh.warehouse_id,
    pi.product_id
  into v_ri
  from public.receipt_items ri
  join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
  join public.shipments sh on sh.id = r.shipment_id and sh.business_id = r.business_id
  join public.shipment_items si on si.id = ri.shipment_item_id and si.business_id = ri.business_id
  join public.purchase_items pi on pi.id = si.purchase_item_id and pi.business_id = si.business_id
  where ri.id = p_receipt_item_id and ri.business_id = p_business_id
  for update of ri;

  if not found then
    raise exception 'Línea de recepción no encontrada';
  end if;
  if v_ri.receipt_status <> 'accepted_closed' then
    raise exception 'Solo se puede asignar preventas desde recepciones aceptadas y cerradas';
  end if;

  select coalesce(sum(quantity), 0) into v_already_alloc
  from public.presale_allocations
  where business_id = p_business_id and receipt_item_id = p_receipt_item_id;

  v_ri_remaining := greatest(0, v_ri.quantity_accepted - v_already_alloc);
  if v_ri_remaining <= 0 then
    raise exception 'Esta línea de recepción ya no tiene unidades aceptadas disponibles para asignar';
  end if;

  select * into v_bal
  from public.inventory_balances
  where business_id = p_business_id
    and warehouse_id = v_ri.warehouse_id
    and product_id = v_ri.product_id
  for update;

  v_pool := least(v_ri_remaining, greatest(0, coalesce(v_bal.physical_qty - v_bal.reserved_qty, 0)));
  if v_pool <= 0 then
    raise exception 'No hay stock disponible suficiente en el almacén para asignar';
  end if;

  for v_candidate in
    select
      oi.id as order_item_id,
      oi.order_id,
      oi.quantity,
      oi.presale_allocated_qty,
      o.order_number,
      o.reservation_started_at,
      o.reservation_expires_at
    from public.order_items oi
    join public.orders o on o.id = oi.order_id and o.business_id = oi.business_id
    where oi.business_id = p_business_id
      and oi.product_id = v_ri.product_id
      and oi.warehouse_id = v_ri.warehouse_id
      and oi.sourcing_type = 'presale'
      and o.deposit_confirmed_at is not null
      and o.status in ('reserved','preparing')
      and oi.presale_allocated_qty < oi.quantity
      and (p_mode = 'fifo' or oi.id = p_target_order_item_id)
    order by o.deposit_confirmed_at asc, o.created_at asc, oi.created_at asc
    for update of oi, o
  loop
    exit when v_pool <= 0;

    v_give := least(v_pool, v_candidate.quantity - v_candidate.presale_allocated_qty);
    if p_mode = 'manual_override' and p_quantity is not null then
      v_give := least(v_give, round(p_quantity, 3));
    end if;
    continue when v_give <= 0;

    insert into public.presale_allocations(
      business_id, receipt_item_id, order_item_id, product_id, warehouse_id,
      quantity, allocation_type, override_reason, allocated_by, idempotency_key
    ) values (
      p_business_id, p_receipt_item_id, v_candidate.order_item_id, v_ri.product_id, v_ri.warehouse_id,
      v_give, p_mode, nullif(trim(coalesce(p_override_reason, '')), ''), auth.uid(),
      p_idempotency_key || ':' || v_candidate.order_item_id::text
    );

    insert into public.stock_reservations(
      business_id, order_item_id, warehouse_id, product_id, quantity, status,
      expires_at, created_by, idempotency_key
    ) values (
      p_business_id, v_candidate.order_item_id, v_ri.warehouse_id, v_ri.product_id, v_give, 'active',
      coalesce(v_candidate.reservation_expires_at, v_expires), auth.uid(),
      'res_pre:' || p_idempotency_key || ':' || v_candidate.order_item_id::text
    ) returning id into v_res_id;

    insert into public.stock_movements(
      business_id, warehouse_id, product_id, movement_type, quantity_delta, reserved_delta,
      reference_type, reference_id, idempotency_key, reason, actor_id
    ) values (
      p_business_id, v_ri.warehouse_id, v_ri.product_id, 'presale_allocation', 0, v_give,
      'stock_reservation', v_res_id, 'mov_pre:' || v_res_id::text,
      'Asignación preventa (' || p_mode || ') pedido ' || v_candidate.order_number, auth.uid()
    );

    update public.inventory_balances
       set reserved_qty = reserved_qty + v_give, updated_at = now()
     where business_id = p_business_id
       and warehouse_id = v_ri.warehouse_id
       and product_id = v_ri.product_id;

    update public.order_items
       set presale_allocated_qty = presale_allocated_qty + v_give,
           reserved_qty = reserved_qty + v_give,
           line_status = case when (presale_allocated_qty + v_give) >= quantity then 'reserved' else 'allocated' end
     where id = v_candidate.order_item_id and business_id = p_business_id;

    -- Decisión #1: El reloj de 48h inicia recién al asignar stock físico
    if v_candidate.reservation_started_at is null then
      update public.orders
         set reservation_started_at = v_now,
             reservation_expires_at = v_expires
       where id = v_candidate.order_id and business_id = p_business_id;
    end if;

    perform public.write_audit_log(
      p_business_id, 'presale.allocated', 'order', v_candidate.order_id, null,
      jsonb_build_object(
        'receipt_item_id', p_receipt_item_id,
        'order_item_id', v_candidate.order_item_id,
        'quantity', v_give,
        'mode', p_mode,
        'override_reason', p_override_reason
      ),
      null
    );

    v_pool := v_pool - v_give;
    v_total_allocated := v_total_allocated + v_give;
    v_alloc_count := v_alloc_count + 1;
  end loop;

  return jsonb_build_object(
    'allocated_units', v_total_allocated,
    'allocated_lines', v_alloc_count
  );
end;
$$;

-- ---------- E. CONSULTAS PAGINADAS DE PEDIDOS ----------

create or replace function public.list_orders_paginated(
  p_business_id uuid,
  p_query text default '',
  p_status text default null,
  p_sourcing_mode text default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  id uuid,
  order_number text,
  customer_name text,
  customer_phone text,
  sourcing_mode text,
  status text,
  payment_status text,
  fulfillment_type text,
  delivery_fee numeric,
  total numeric,
  net_paid numeric,
  balance_due numeric,
  deposit_required numeric,
  deposit_confirmed_at timestamptz,
  reservation_expires_at timestamptz,
  requested_delivery_at timestamptz,
  created_at timestamptz,
  total_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with perm_check as (
    select 1 where public.has_any_business_permission(p_business_id, array['orders.read','sales.read','reports.sensitive.view'])
  ),
  q as (select public.normalize_search_text(coalesce(p_query, '')) as term),
  base as (
    select
      o.*,
      coalesce((select sum(op.amount) from public.order_payments op where op.business_id = o.business_id and op.order_id = o.id), 0)
      - coalesce((select sum(cr.amount) from public.customer_refunds cr where cr.business_id = o.business_id and cr.order_id = o.id and cr.status = 'refunded'), 0)
      as net_paid_calc
    from perm_check
    cross join q
    join public.orders o on o.business_id = p_business_id
    where (p_status is null or o.status = p_status)
      and (p_sourcing_mode is null or o.sourcing_mode = p_sourcing_mode)
      and (q.term = '' or public.normalize_search_text(o.order_number || ' ' || o.customer_name_snapshot || ' ' || o.customer_phone_snapshot) ilike '%' || q.term || '%')
  )
  select
    b.id,
    b.order_number,
    b.customer_name_snapshot as customer_name,
    b.customer_phone_snapshot as customer_phone,
    b.sourcing_mode,
    b.status,
    b.payment_status,
    b.fulfillment_type,
    b.delivery_fee,
    b.total,
    b.net_paid_calc as net_paid,
    greatest(0, b.total - b.net_paid_calc) as balance_due,
    b.deposit_required,
    b.deposit_confirmed_at,
    b.reservation_expires_at,
    b.requested_delivery_at,
    b.created_at,
    count(*) over() as total_count
  from base b
  order by b.created_at desc
  limit greatest(1, least(p_limit, 100))
  offset greatest(0, p_offset);
$$;

create or replace function public.get_order_detail(
  p_business_id uuid,
  p_order_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when not public.has_any_business_permission(p_business_id, array['orders.read','sales.read','reports.sensitive.view']) then null
    else (
      select jsonb_build_object(
        'order', to_jsonb(o),
        'paid_gross', coalesce((select sum(op.amount) from public.order_payments op where op.business_id = o.business_id and op.order_id = o.id), 0),
        'refunded_total', coalesce((select sum(cr.amount) from public.customer_refunds cr where cr.business_id = o.business_id and cr.order_id = o.id and cr.status = 'refunded'), 0),
        'items', coalesce((
          select jsonb_agg(to_jsonb(oi) || jsonb_build_object('warehouse_name', w.name) order by oi.created_at)
          from public.order_items oi
          join public.warehouses w on w.id = oi.warehouse_id and w.business_id = oi.business_id
          where oi.business_id = o.business_id and oi.order_id = o.id
        ), '[]'::jsonb),
        'payments', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', op.id, 'amount', op.amount, 'payment_method', op.payment_method,
            'reference_code', op.reference_code, 'received_at', op.received_at,
            'cash_account_name', ca.name
          ) order by op.received_at)
          from public.order_payments op
          join public.cash_accounts ca on ca.id = op.cash_account_id and ca.business_id = op.business_id
          where op.business_id = o.business_id and op.order_id = o.id
        ), '[]'::jsonb),
        'reschedules', coalesce((
          select jsonb_agg(to_jsonb(r) order by r.created_at)
          from public.order_reschedules r
          where r.business_id = o.business_id and r.order_id = o.id
        ), '[]'::jsonb),
        'history', coalesce((
          select jsonb_agg(to_jsonb(h) order by h.created_at desc)
          from public.order_status_history h
          where h.business_id = o.business_id and h.order_id = o.id
        ), '[]'::jsonb)
      )
      from public.orders o
      where o.id = p_order_id and o.business_id = p_business_id
    )
  end;
$$;

-- Revocar anon/public y otorgar execute solo a authenticated
do $$
declare
  fn text;
  fns text[] := array[
    'public.upsert_customer(uuid,uuid,text,text,text,text,boolean)',
    'public.upsert_customer_address(uuid,uuid,uuid,text,text,text,text,text,boolean,boolean)',
    'public.upsert_delivery_point(uuid,uuid,text,text,text,text,text,boolean)',
    'public.search_customers_paginated(uuid,text,integer,integer)',
    'public.create_order(uuid,text,text,uuid,text,text,uuid,uuid,text,text,text,numeric,timestamptz,text,jsonb,text)',
    'public.record_order_payment(uuid,uuid,uuid,numeric,text,text,text)',
    'public.reschedule_order(uuid,uuid,timestamptz,text,text)',
    'public.advance_order_status(uuid,uuid,text,text)',
    'public.cancel_order(uuid,uuid,text)',
    'public.expire_overdue_reservations(uuid)',
    'public.list_presale_queue(uuid,uuid)',
    'public.allocate_presale_stock(uuid,uuid,text,uuid,numeric,text,text)',
    'public.list_orders_paginated(uuid,text,text,text,integer,integer)',
    'public.get_order_detail(uuid,uuid)'
  ];
begin
  foreach fn in array fns loop
    execute format('revoke all on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated', fn);
  end loop;
end $$;
