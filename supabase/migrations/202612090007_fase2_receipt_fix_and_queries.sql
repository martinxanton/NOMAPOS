-- get_inventory_reconciliation
CREATE OR REPLACE FUNCTION public.get_inventory_reconciliation(p_business_id uuid, p_warehouse_id uuid, p_product_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case when not public.has_business_permission(p_business_id, 'inventory.read') then null else
    jsonb_build_object(
      'balance_physical', coalesce((select physical_qty from public.inventory_balances
         where business_id = p_business_id and warehouse_id = p_warehouse_id and product_id = p_product_id), 0),
      'balance_reserved', coalesce((select reserved_qty from public.inventory_balances
         where business_id = p_business_id and warehouse_id = p_warehouse_id and product_id = p_product_id), 0),
      'movements_physical', coalesce((select sum(quantity_delta) from public.stock_movements
         where business_id = p_business_id and warehouse_id = p_warehouse_id and product_id = p_product_id), 0),
      'movements_reserved', coalesce((select sum(reserved_delta) from public.stock_movements
         where business_id = p_business_id and warehouse_id = p_warehouse_id and product_id = p_product_id), 0)
    )
  end;
$function$
;

-- get_purchase_detail
CREATE OR REPLACE FUNCTION public.get_purchase_detail(p_business_id uuid, p_purchase_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case
    when not public.has_any_business_permission(p_business_id, array['purchases.read','purchases.write','receipts.write']) then null
    else (
      select jsonb_build_object(
        'purchase', to_jsonb(pu) || jsonb_build_object('supplier_name', s.name),
        'paid_total', coalesce((select sum(sp.amount) from public.supplier_payments sp
                                 where sp.business_id = pu.business_id and sp.purchase_id = pu.id), 0),
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', pi.id, 'product_id', pi.product_id, 'sku', p.sku, 'name', p.name,
            'quantity_ordered', pi.quantity_ordered, 'unit_cost', pi.unit_cost, 'line_total', pi.line_total,
            'quantity_dispatched', coalesce((
              select sum(si.quantity_dispatched) from public.shipment_items si
              join public.shipments sh on sh.id = si.shipment_id and sh.business_id = si.business_id
              where si.purchase_item_id = pi.id and sh.status <> 'cancelled'), 0),
            'quantity_accepted', coalesce((
              select sum(ri.quantity_accepted) from public.receipt_items ri
              join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
              join public.shipment_items si on si.id = ri.shipment_item_id and si.business_id = ri.business_id
              where si.purchase_item_id = pi.id and r.status = 'accepted_closed'), 0)
          ) order by p.name)
          from public.purchase_items pi
          join public.products p on p.id = pi.product_id and p.business_id = pi.business_id
          where pi.business_id = pu.business_id and pi.purchase_id = pu.id
        ), '[]'::jsonb),
        'shipments', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', sh.id, 'status', sh.status, 'warehouse_name', w.name,
            'dispatched_at', sh.dispatched_at, 'notes', sh.notes
          ) order by sh.created_at)
          from public.shipments sh
          join public.warehouses w on w.id = sh.warehouse_id and w.business_id = sh.business_id
          where sh.business_id = pu.business_id and sh.purchase_id = pu.id
        ), '[]'::jsonb),
        'receipts', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', r.id, 'receipt_number', r.receipt_number, 'status', r.status,
            'received_at', r.received_at, 'closed_at', r.closed_at
          ) order by r.received_at)
          from public.receipts r
          join public.shipments sh on sh.id = r.shipment_id and sh.business_id = r.business_id
          where r.business_id = pu.business_id and sh.purchase_id = pu.id
        ), '[]'::jsonb),
        'payments', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', sp.id, 'amount', sp.amount, 'payment_method', sp.payment_method,
            'reference_code', sp.reference_code, 'paid_at', sp.paid_at
          ) order by sp.paid_at)
          from public.supplier_payments sp
          where sp.business_id = pu.business_id and sp.purchase_id = pu.id
        ), '[]'::jsonb)
      )
      from public.purchases pu
      join public.suppliers s on s.id = pu.supplier_id and s.business_id = pu.business_id
      where pu.id = p_purchase_id and pu.business_id = p_business_id
    )
  end;
$function$
;

-- get_shipment_receipt_context
CREATE OR REPLACE FUNCTION public.get_shipment_receipt_context(p_business_id uuid, p_shipment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case
    when not public.has_any_business_permission(p_business_id, array['receipts.write','purchases.read']) then null
    else jsonb_build_object(
      'open_receipt', (
        select to_jsonb(r) from public.receipts r
        where r.business_id = p_business_id and r.shipment_id = p_shipment_id
          and r.status <> 'accepted_closed'
        order by r.received_at desc limit 1
      ),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'shipment_item_id', si.id,
          'product_id', p.id, 'sku', p.sku, 'name', p.name,
          'quantity_ordered', pi.quantity_ordered,
          'quantity_dispatched', si.quantity_dispatched,
          'quantity_previously_accepted', coalesce((
            select sum(ri.quantity_accepted) from public.receipt_items ri
            join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
            where ri.shipment_item_id = si.id and r.status = 'accepted_closed'), 0),
          'draft', (
            select to_jsonb(ri) from public.receipt_items ri
            join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
            where ri.shipment_item_id = si.id and r.status <> 'accepted_closed'
            order by r.received_at desc limit 1
          )
        ) order by p.name)
        from public.shipment_items si
        join public.purchase_items pi on pi.id = si.purchase_item_id and pi.business_id = si.business_id
        join public.products p on p.id = pi.product_id and p.business_id = pi.business_id
        where si.business_id = p_business_id and si.shipment_id = p_shipment_id
      ), '[]'::jsonb)
    )
  end;
$function$
;

-- list_purchases_paginated
CREATE OR REPLACE FUNCTION public.list_purchases_paginated(p_business_id uuid, p_query text DEFAULT ''::text, p_status text DEFAULT NULL::text, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, purchase_number text, supplier_name text, status text, payment_terms text, payment_status text, total_amount numeric, paid_total numeric, purchased_at timestamp with time zone, total_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with perm_check as (
    select 1 where public.has_any_business_permission(p_business_id, array['purchases.read','purchases.write','receipts.write'])
  ),
  q as (select public.normalize_search_text(coalesce(p_query, '')) as term)
  select
    pu.id, pu.purchase_number, s.name as supplier_name, pu.status, pu.payment_terms,
    pu.payment_status, pu.total_amount,
    coalesce((select sum(sp.amount) from public.supplier_payments sp
              where sp.business_id = pu.business_id and sp.purchase_id = pu.id), 0) as paid_total,
    pu.purchased_at,
    count(*) over() as total_count
  from perm_check
  cross join q
  join public.purchases pu on pu.business_id = p_business_id
  join public.suppliers s on s.id = pu.supplier_id and s.business_id = pu.business_id
  where (p_status is null or pu.status = p_status)
    and (q.term = '' or public.normalize_search_text(pu.purchase_number || ' ' || s.name) ilike '%' || q.term || '%')
  order by pu.purchased_at desc
  limit greatest(1, least(p_limit, 100))
  offset greatest(0, p_offset);
$function$
;

-- list_receivable_shipments
CREATE OR REPLACE FUNCTION public.list_receivable_shipments(p_business_id uuid)
 RETURNS TABLE(shipment_id uuid, purchase_id uuid, purchase_number text, supplier_name text, warehouse_name text, shipment_status text, dispatched_at timestamp with time zone, open_receipt_id uuid, open_receipt_status text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select
    sh.id, pu.id, pu.purchase_number, s.name, w.name, sh.status, sh.dispatched_at,
    r.id, r.status
  from public.shipments sh
  join public.purchases pu on pu.id = sh.purchase_id and pu.business_id = sh.business_id
  join public.suppliers s on s.id = pu.supplier_id and s.business_id = pu.business_id
  join public.warehouses w on w.id = sh.warehouse_id and w.business_id = sh.business_id
  left join lateral (
    select rr.id, rr.status from public.receipts rr
    where rr.business_id = sh.business_id and rr.shipment_id = sh.id
      and rr.status <> 'accepted_closed'
    order by rr.received_at desc limit 1
  ) r on true
  where sh.business_id = p_business_id
    and sh.status in ('dispatched','partially_received')
    and public.has_any_business_permission(p_business_id, array['receipts.write','purchases.read'])
  order by sh.dispatched_at asc nulls last;
$function$
;

-- prevent_closed_receipt_mutation
CREATE OR REPLACE FUNCTION public.prevent_closed_receipt_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_status text;
begin
  select status into v_status
  from public.receipts
  where id = coalesce(old.receipt_id, new.receipt_id);
  if v_status = 'accepted_closed' then
    raise exception 'No se pueden modificar líneas de una recepción ya cerrada/aceptada';
  end if;
  return coalesce(new, old);
end;
$function$
;

-- save_or_confirm_receipt
CREATE OR REPLACE FUNCTION public.save_or_confirm_receipt(p_business_id uuid, p_receipt_id uuid DEFAULT NULL::uuid, p_shipment_id uuid DEFAULT NULL::uuid, p_confirm boolean DEFAULT false, p_notes text DEFAULT NULL::text, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_receipt_id uuid;
  v_receipt public.receipts%rowtype;
  v_ship public.shipments%rowtype;
  v_purchase public.purchases%rowtype;
  v_item jsonb;
  v_row record;
  v_si public.shipment_items%rowtype;
  v_rec_qty numeric(14,3);
  v_acc_qty numeric(14,3);
  v_prior_acc numeric(14,3);
  v_expected numeric(14,3);
  v_disc_type text;
  v_disc_res text;
  v_disc_note text;
  v_ev_path text;
  v_has_diff boolean := false;
  v_has_unresolved_diff boolean := false;
  v_bal public.inventory_balances%rowtype;
  v_new_avg numeric(14,4);
  v_rec_num text;
  v_all_purchase_received boolean;
  v_all_ship_received boolean;
  v_has_presale boolean;
begin
  if not public.has_business_permission(p_business_id, 'receipts.write') then
    raise exception 'No tienes permiso para gestionar recepciones';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'La recepción debe incluir al menos una línea contada';
  end if;

  -- Idempotencia: reintento de un cierre ya confirmado
  select id into v_receipt_id
  from public.receipts
  where business_id = p_business_id
    and idempotency_key = p_idempotency_key
    and status = 'accepted_closed';
  if v_receipt_id is not null then
    return v_receipt_id;
  end if;

  if p_receipt_id is not null then
    select * into v_receipt
    from public.receipts
    where id = p_receipt_id and business_id = p_business_id
    for update;
    if not found then
      raise exception 'Recepción no encontrada';
    end if;
    if v_receipt.status = 'accepted_closed' then
      return v_receipt.id;
    end if;
    p_shipment_id := v_receipt.shipment_id;
  end if;

  select * into v_ship
  from public.shipments
  where id = p_shipment_id and business_id = p_business_id
  for update;
  if not found then
    raise exception 'Envío no encontrado';
  end if;
  if v_ship.status not in ('dispatched','partially_received') then
    raise exception 'El envío no admite recepciones en estado %', v_ship.status;
  end if;

  select * into v_purchase
  from public.purchases
  where id = v_ship.purchase_id and business_id = p_business_id
  for update;

  if p_receipt_id is null then
    -- Reutilizar borrador abierto del mismo envío si existe (evita duplicados por doble clic)
    select id into v_receipt_id
    from public.receipts
    where business_id = p_business_id
      and shipment_id = v_ship.id
      and status in ('draft','counting','with_differences','partial')
    order by received_at desc
    limit 1;

    if v_receipt_id is null then
      v_rec_num := public.next_business_sequence(p_business_id, 'receipt_number', 'REC', 5);
      insert into public.receipts(
        business_id, receipt_number, shipment_id, received_by, status, notes, idempotency_key
      ) values (
        p_business_id, v_rec_num, v_ship.id, auth.uid(), 'counting', p_notes, p_idempotency_key
      )
      returning id into v_receipt_id;
    end if;
  else
    v_receipt_id := p_receipt_id;
  end if;

  update public.receipts
     set notes = coalesce(p_notes, notes),
         idempotency_key = p_idempotency_key
   where id = v_receipt_id and business_id = p_business_id;

  delete from public.receipt_items
   where receipt_id = v_receipt_id and business_id = p_business_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_si
    from public.shipment_items
    where id = (v_item->>'shipment_item_id')::uuid
      and shipment_id = v_ship.id
      and business_id = p_business_id;
    if not found then
      raise exception 'Línea de envío inválida en recepción';
    end if;

    v_rec_qty := round(coalesce((v_item->>'quantity_received')::numeric, 0), 3);
    v_acc_qty := round(coalesce((v_item->>'quantity_accepted')::numeric, 0), 3);
    v_disc_type := nullif(trim(coalesce(v_item->>'discrepancy_type', '')), '');
    v_disc_res := coalesce(nullif(trim(coalesce(v_item->>'discrepancy_resolution', '')), ''), 'none');
    v_disc_note := nullif(trim(coalesce(v_item->>'discrepancy_note', '')), '');
    v_ev_path := nullif(trim(coalesce(v_item->>'evidence_storage_path', '')), '');

    if v_rec_qty < 0 or v_acc_qty < 0 or v_acc_qty > v_rec_qty then
      raise exception 'Cantidades inválidas: aceptada (%) no puede superar recibida (%)', v_acc_qty, v_rec_qty;
    end if;

    -- Aceptado acumulado en recepciones cerradas previas de esta línea
    select coalesce(sum(ri.quantity_accepted), 0) into v_prior_acc
    from public.receipt_items ri
    join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
    where ri.business_id = p_business_id
      and ri.shipment_item_id = v_si.id
      and r.status = 'accepted_closed';

    v_expected := greatest(v_si.quantity_dispatched - v_prior_acc, 0);

    if v_prior_acc + v_acc_qty > v_si.quantity_dispatched and v_disc_res <> 'extra_accepted' then
      raise exception 'La cantidad aceptada acumulada supera lo despachado; clasifique el sobrante como "extra_accepted"';
    end if;

    if v_rec_qty <> v_expected or v_acc_qty < v_rec_qty then
      v_has_diff := true;
      if v_disc_type is null or v_disc_res in ('none', 'pending') then
        v_has_unresolved_diff := true;
      end if;
    end if;

    insert into public.receipt_items(
      business_id, receipt_id, shipment_item_id, quantity_received, quantity_accepted,
      discrepancy_type, discrepancy_resolution, discrepancy_note, evidence_storage_path,
      resolved_by, resolved_at
    ) values (
      p_business_id, v_receipt_id, v_si.id, v_rec_qty, v_acc_qty,
      v_disc_type, v_disc_res, v_disc_note, v_ev_path,
      case when v_disc_res not in ('none','pending') then auth.uid() else null end,
      case when v_disc_res not in ('none','pending') then now() else null end
    );
  end loop;

  if not p_confirm then
    update public.receipts
       set status = case when v_has_diff then 'with_differences' else 'counting' end
     where id = v_receipt_id and business_id = p_business_id;
    return v_receipt_id;
  end if;

  if v_has_diff then
    if v_has_unresolved_diff then
      raise exception 'No se puede cerrar la recepción con diferencias sin clasificación ni resolución';
    end if;
    if not public.has_business_permission(p_business_id, 'receipts.discrepancies') then
      raise exception 'No tienes permiso para resolver discrepancias y cerrar la recepción';
    end if;
  end if;

  -- Ingresar SOLO cantidades aceptadas, en orden determinístico por producto (evita deadlocks)
  for v_row in
    select ri.id as receipt_item_id, pi.product_id, pi.unit_cost, ri.quantity_accepted
    from public.receipt_items ri
    join public.shipment_items si on si.id = ri.shipment_item_id and si.business_id = ri.business_id
    join public.purchase_items pi on pi.id = si.purchase_item_id and pi.business_id = si.business_id
    where ri.receipt_id = v_receipt_id and ri.business_id = p_business_id
      and ri.quantity_accepted > 0
    order by pi.product_id asc
  loop
    insert into public.inventory_balances(business_id, warehouse_id, product_id)
    values (p_business_id, v_ship.warehouse_id, v_row.product_id)
    on conflict (warehouse_id, product_id) do nothing;

    select * into v_bal
    from public.inventory_balances
    where business_id = p_business_id
      and warehouse_id = v_ship.warehouse_id
      and product_id = v_row.product_id
    for update;

    -- Promedio ponderado móvil: (valor previo + costo aceptado) / (unidades previas + aceptadas)
    v_new_avg := case
      when (v_bal.physical_qty + v_row.quantity_accepted) > 0 then
        round(
          ((v_bal.physical_qty * v_bal.average_cost) + (v_row.quantity_accepted * v_row.unit_cost))
          / (v_bal.physical_qty + v_row.quantity_accepted),
          4
        )
      else round(v_row.unit_cost, 4)
    end;

    insert into public.stock_movements(
      business_id, warehouse_id, product_id, movement_type, quantity_delta, reserved_delta,
      unit_cost, reference_type, reference_id, idempotency_key, reason, actor_id
    ) values (
      p_business_id, v_ship.warehouse_id, v_row.product_id,
      'purchase_receipt', v_row.quantity_accepted, 0,
      round(v_row.unit_cost, 4),
      'receipt_item', v_row.receipt_item_id,
      'rcpt:' || v_row.receipt_item_id::text,
      'Recepción aceptada de compra ' || v_purchase.purchase_number,
      auth.uid()
    );

    update public.inventory_balances
       set physical_qty = physical_qty + v_row.quantity_accepted,
           average_cost = v_new_avg,
           updated_at = now()
     where business_id = p_business_id
       and warehouse_id = v_ship.warehouse_id
       and product_id = v_row.product_id;

    select exists (
      select 1
      from public.order_items oi
      join public.orders o on o.id = oi.order_id and o.business_id = oi.business_id
      where oi.business_id = p_business_id
        and oi.product_id = v_row.product_id
        and oi.sourcing_type = 'presale'
        and o.deposit_confirmed_at is not null
        and o.status not in ('delivered','cancelled','expired')
        and oi.presale_allocated_qty < oi.quantity
    ) into v_has_presale;

    if v_has_presale then
      insert into public.notifications(
        business_id, notification_type, title, body, entity_type, entity_id, severity, dedupe_key
      ) values (
        p_business_id, 'presale_stock_arrived',
        'Mercadería recibida para preventas pendientes',
        'Revisa la cola FIFO para asignar unidades recibidas.',
        'receipt', v_receipt_id, 'warning',
        'presale_arrived:' || v_receipt_id::text || ':' || v_row.product_id::text
      )
      on conflict (business_id, dedupe_key) do nothing;
    end if;
  end loop;

  update public.receipts
     set status = 'accepted_closed',
         closed_by = auth.uid(),
         closed_at = now()
   where id = v_receipt_id and business_id = p_business_id;

  -- Estado del envío: completo si cada línea está aceptada o su faltante quedó resuelto
  select not exists (
    select 1
    from public.shipment_items si
    where si.shipment_id = v_ship.id
      and si.business_id = p_business_id
      and coalesce((
        select sum(ri.quantity_accepted)
        from public.receipt_items ri
        join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
        where ri.shipment_item_id = si.id and r.status = 'accepted_closed'
      ), 0) < si.quantity_dispatched
      and not exists (
        select 1
        from public.receipt_items ri
        join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
        where ri.shipment_item_id = si.id
          and r.status = 'accepted_closed'
          and ri.discrepancy_resolution in ('accepted_shortage','returned_to_supplier','supplier_credit')
      )
  ) into v_all_ship_received;

  update public.shipments
     set status = case when v_all_ship_received then 'received' else 'partially_received' end
   where id = v_ship.id and business_id = p_business_id;

  select not exists (
    select 1
    from public.purchase_items pi
    where pi.purchase_id = v_purchase.id
      and pi.business_id = p_business_id
      and coalesce((
        select sum(ri.quantity_accepted)
        from public.receipt_items ri
        join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
        join public.shipment_items si on si.id = ri.shipment_item_id and si.business_id = ri.business_id
        where si.purchase_item_id = pi.id and r.status = 'accepted_closed'
      ), 0) < pi.quantity_ordered
      and not exists (
        select 1
        from public.receipt_items ri
        join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
        join public.shipment_items si on si.id = ri.shipment_item_id and si.business_id = ri.business_id
        where si.purchase_item_id = pi.id
          and r.status = 'accepted_closed'
          and ri.discrepancy_resolution in ('accepted_shortage','returned_to_supplier','supplier_credit')
      )
  ) into v_all_purchase_received;

  update public.purchases
     set status = case when v_all_purchase_received then 'received' else 'partially_received' end
   where id = v_purchase.id and business_id = p_business_id;

  if v_has_diff then
    insert into public.notifications(
      business_id, notification_type, title, body, entity_type, entity_id, severity, dedupe_key
    ) values (
      p_business_id, 'receipt_differences',
      'Recepción cerrada con diferencias',
      'Compra ' || v_purchase.purchase_number || ': revisar diferencias resueltas.',
      'receipt', v_receipt_id, 'info',
      'receipt_diff:' || v_receipt_id::text
    )
    on conflict (business_id, dedupe_key) do nothing;
  end if;

  perform public.write_audit_log(
    p_business_id, 'receipt.confirmed', 'receipt', v_receipt_id,
    null, jsonb_build_object('shipment_id', v_ship.id, 'purchase_id', v_purchase.id, 'has_differences', v_has_diff), null
  );

  return v_receipt_id;
end;
$function$
;

-- search_inventory_paginated
CREATE OR REPLACE FUNCTION public.search_inventory_paginated(p_business_id uuid, p_query text DEFAULT ''::text, p_warehouse_id uuid DEFAULT NULL::uuid, p_only_low boolean DEFAULT false, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(warehouse_id uuid, warehouse_name text, product_id uuid, sku text, name text, category_name text, physical_qty numeric, reserved_qty numeric, available_qty numeric, presale_committed_qty numeric, minimum_qty numeric, average_cost numeric, stock_value numeric, availability_status text, total_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with perm_check as (
    select 1 where public.has_business_permission(p_business_id, 'inventory.read')
  ),
  q as (select public.normalize_search_text(coalesce(p_query, '')) as term),
  base as (
    select
      ib.warehouse_id, w.name as warehouse_name, ib.product_id, p.sku, p.name,
      c.name as category_name, ib.physical_qty, ib.reserved_qty,
      (ib.physical_qty - ib.reserved_qty) as available_qty,
      coalesce((
        select sum(oi.quantity - oi.presale_allocated_qty)
        from public.order_items oi
        join public.orders o on o.id = oi.order_id and o.business_id = oi.business_id
        where oi.business_id = ib.business_id and oi.warehouse_id = ib.warehouse_id
          and oi.product_id = ib.product_id and oi.sourcing_type = 'presale'
          and o.status not in ('delivered','cancelled','expired')
      ), 0) as presale_committed_qty,
      ib.minimum_qty, ib.average_cost,
      round(ib.physical_qty * ib.average_cost, 2) as stock_value,
      case
        when (ib.physical_qty - ib.reserved_qty) <= 0 then 'out_of_stock'
        when (ib.physical_qty - ib.reserved_qty) <= ib.minimum_qty then 'low_stock'
        else 'available'
      end as availability_status
    from perm_check
    cross join q
    join public.inventory_balances ib on ib.business_id = p_business_id
    join public.products p on p.id = ib.product_id and p.business_id = ib.business_id
    join public.warehouses w on w.id = ib.warehouse_id and w.business_id = ib.business_id
    left join public.categories c on c.id = p.category_id and c.business_id = p.business_id
    where (p_warehouse_id is null or ib.warehouse_id = p_warehouse_id)
      and (q.term = '' or p.search_normalized ilike '%' || q.term || '%')
  )
  select b.*, count(*) over() as total_count
  from base b
  where (not p_only_low or b.availability_status <> 'available')
  order by b.availability_status desc, b.name asc
  limit greatest(1, least(p_limit, 100))
  offset greatest(0, p_offset);
$function$
;

drop trigger if exists trg_receipt_items_closed_immutable on public.receipt_items;
create trigger trg_receipt_items_closed_immutable before update or delete on public.receipt_items for each row execute function public.prevent_closed_receipt_mutation();
