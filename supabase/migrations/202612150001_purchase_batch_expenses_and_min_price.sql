-- ============================================================================
-- MIGRACIÓN: Compras por lote con fecha, gastos adicionales editables con foto,
-- boletas adjuntas, costo aterrizado en recepción y precio mínimo negociable
-- en pedidos/ventas.
-- ============================================================================

-- 1. Columnas nuevas en purchases, purchase_items, order_items, sale_items
alter table public.purchases
  add column if not exists batch_label text,
  add column if not exists additional_costs_total numeric(14,2) not null default 0 check (additional_costs_total >= 0);

alter table public.purchase_items
  add column if not exists allocated_extra_unit_cost numeric(14,4) not null default 0 check (allocated_extra_unit_cost >= 0),
  add column if not exists landed_unit_cost numeric(14,4) not null default 0 check (landed_unit_cost >= 0);

update public.purchase_items
   set landed_unit_cost = unit_cost
 where landed_unit_cost = 0 and unit_cost > 0;

alter table public.order_items
  add column if not exists list_price numeric(14,2),
  add column if not exists min_price_snapshot numeric(14,4),
  add column if not exists price_override_reason text;

update public.order_items
   set list_price = unit_price
 where list_price is null;

alter table public.sale_items
  add column if not exists list_price numeric(14,2),
  add column if not exists min_price_snapshot numeric(14,4);

update public.sale_items
   set list_price = unit_price
 where list_price is null;

-- 2. Tabla de gastos adicionales de una compra (editables antes o después)
create table if not exists public.purchase_additional_costs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  purchase_id uuid not null,
  label text not null check (length(trim(label)) > 0),
  amount numeric(14,2) not null check (amount >= 0),
  receipt_storage_path text,
  notes text,
  incurred_at timestamptz not null default now(),
  created_by uuid references public.profiles(id),
  updated_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (purchase_id, business_id)
    references public.purchases(id, business_id)
    on delete cascade
);

create index if not exists idx_purchase_additional_costs_lookup
  on public.purchase_additional_costs (business_id, purchase_id, created_at);

alter table public.purchase_additional_costs enable row level security;

drop policy if exists "purchase_additional_costs_select" on public.purchase_additional_costs;
create policy "purchase_additional_costs_select"
  on public.purchase_additional_costs
  for select
  to authenticated
  using (public.has_any_business_permission(business_id, array['purchases.read','purchases.write','receipts.write']));

-- 3. Tabla de boletas / facturas adjuntas a una compra (una o varias)
create table if not exists public.purchase_attachments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  purchase_id uuid not null,
  label text,
  storage_path text not null,
  uploaded_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  foreign key (purchase_id, business_id)
    references public.purchases(id, business_id)
    on delete cascade
);

create index if not exists idx_purchase_attachments_lookup
  on public.purchase_attachments (business_id, purchase_id, created_at);

alter table public.purchase_attachments enable row level security;

drop policy if exists "purchase_attachments_select" on public.purchase_attachments;
create policy "purchase_attachments_select"
  on public.purchase_attachments
  for select
  to authenticated
  using (public.has_any_business_permission(business_id, array['purchases.read','purchases.write','receipts.write']));

-- 4. Helper interno: recalcula prorrateo de gastos adicionales y actualiza costo aterrizado
create or replace function public.recalculate_purchase_landed_costs(
  p_business_id uuid,
  p_purchase_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_extra_total numeric(14,2) := 0;
  v_items_subtotal numeric(14,2) := 0;
  v_total_qty numeric(14,3) := 0;
  v_pi record;
  v_alloc_unit numeric(14,4);
  v_landed_unit numeric(14,4);
  v_affected_wh_prod record;
  v_new_avg numeric(14,4);
begin
  select coalesce(sum(amount), 0)
    into v_extra_total
    from public.purchase_additional_costs
   where business_id = p_business_id
     and purchase_id = p_purchase_id;

  select coalesce(sum(line_total), 0), coalesce(sum(quantity_ordered), 0)
    into v_items_subtotal, v_total_qty
    from public.purchase_items
   where business_id = p_business_id
     and purchase_id = p_purchase_id;

  update public.purchases
     set additional_costs_total = round(v_extra_total, 2),
         updated_at = now()
   where id = p_purchase_id
     and business_id = p_business_id;

  for v_pi in
    select id, product_id, quantity_ordered, unit_cost, line_total
      from public.purchase_items
     where business_id = p_business_id
       and purchase_id = p_purchase_id
  loop
    if v_extra_total = 0 or v_pi.quantity_ordered <= 0 then
      v_alloc_unit := 0;
    elsif v_items_subtotal > 0 then
      v_alloc_unit := round((v_extra_total * (v_pi.line_total / v_items_subtotal)) / v_pi.quantity_ordered, 4);
    elsif v_total_qty > 0 then
      v_alloc_unit := round(v_extra_total / v_total_qty, 4);
    else
      v_alloc_unit := 0;
    end if;

    v_landed_unit := round(v_pi.unit_cost + v_alloc_unit, 4);

    update public.purchase_items
       set allocated_extra_unit_cost = v_alloc_unit,
           landed_unit_cost = v_landed_unit
     where id = v_pi.id
       and business_id = p_business_id;

    -- Si esta línea ya tuvo recepciones cerradas, actualizar unit_cost de esos movimientos
    update public.stock_movements sm
       set unit_cost = v_landed_unit
      from public.receipt_items ri
      join public.shipment_items si
        on si.id = ri.shipment_item_id
       and si.business_id = ri.business_id
     where sm.business_id = p_business_id
       and sm.movement_type = 'purchase_receipt'
       and sm.reference_type = 'receipt_item'
       and sm.reference_id = ri.id
       and si.purchase_item_id = v_pi.id;
  end loop;

  -- Recalcular average_cost en inventory_balances para productos/almacenes ya recibidos de esta compra
  for v_affected_wh_prod in
    select distinct sh.warehouse_id, pi.product_id
      from public.shipments sh
      join public.shipment_items si on si.shipment_id = sh.id and si.business_id = sh.business_id
      join public.purchase_items pi on pi.id = si.purchase_item_id and pi.business_id = si.business_id
      join public.receipt_items ri on ri.shipment_item_id = si.id and ri.business_id = si.business_id
      join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
     where sh.business_id = p_business_id
       and sh.purchase_id = p_purchase_id
       and r.status = 'accepted_closed'
       and ri.quantity_accepted > 0
  loop
    select case
             when coalesce(sum(sm.quantity_delta), 0) > 0 then
               round(sum(sm.quantity_delta * coalesce(sm.unit_cost, 0)) / sum(sm.quantity_delta), 4)
             else 0
           end
      into v_new_avg
      from public.stock_movements sm
     where sm.business_id = p_business_id
       and sm.warehouse_id = v_affected_wh_prod.warehouse_id
       and sm.product_id = v_affected_wh_prod.product_id
       and sm.movement_type = 'purchase_receipt'
       and sm.quantity_delta > 0;

    if v_new_avg > 0 then
      update public.inventory_balances
         set average_cost = v_new_avg,
             updated_at = now()
       where business_id = p_business_id
         and warehouse_id = v_affected_wh_prod.warehouse_id
         and product_id = v_affected_wh_prod.product_id;
    end if;
  end loop;
end;
$$;

revoke all on function public.recalculate_purchase_landed_costs(uuid, uuid) from public, anon, authenticated;

-- 5. Actualizar create_purchase con fecha, lote, gastos adicionales y boletas adjuntas
--    (compatibilidad total: nuevos parámetros tienen DEFAULT)
drop function if exists public.create_purchase(uuid, uuid, text, text, jsonb, text);

create or replace function public.create_purchase(
  p_business_id uuid,
  p_supplier_id uuid,
  p_payment_terms text default 'cash',
  p_notes text default null,
  p_items jsonb default '[]'::jsonb,
  p_idempotency_key text default null,
  p_purchased_at timestamptz default null,
  p_batch_label text default null,
  p_additional_costs jsonb default '[]'::jsonb,
  p_attachments jsonb default '[]'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_num text;
  v_item jsonb;
  v_cost_row jsonb;
  v_att_row jsonb;
  v_qty numeric(14,3);
  v_cost numeric(14,4);
  v_line_total numeric(14,2);
  v_total numeric(14,2) := 0;
  v_product_id uuid;
  v_extra_label text;
  v_extra_amount numeric(14,2);
  v_att_path text;
begin
  if not public.has_business_permission(p_business_id, 'purchases.write') then
    raise exception 'No tienes permiso para crear compras';
  end if;
  if p_payment_terms not in ('cash','credit') then
    raise exception 'Condición de pago inválida';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'La compra debe incluir al menos una línea';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_id
  from public.purchases
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_id is not null then
    return v_id;
  end if;

  v_num := public.next_business_sequence(p_business_id, 'purchase_number', 'COM', 5);

  insert into public.purchases(
    business_id, purchase_number, supplier_id, status, payment_terms, payment_status,
    purchased_at, batch_label, subtotal, discount_total, total_amount, notes, created_by, idempotency_key
  ) values (
    p_business_id, v_num, p_supplier_id, 'draft', p_payment_terms, 'unpaid',
    coalesce(p_purchased_at, now()),
    nullif(trim(coalesce(p_batch_label, '')), ''),
    0, 0, 0,
    nullif(trim(coalesce(p_notes, '')), ''),
    auth.uid(),
    p_idempotency_key
  )
  returning id into v_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_product_id := (v_item->>'product_id')::uuid;
    v_qty := round((v_item->>'quantity_ordered')::numeric, 3);
    v_cost := round((v_item->>'unit_cost')::numeric, 4);

    if v_qty is null or v_qty <= 0 then
      raise exception 'Cantidad ordenada inválida en línea de compra';
    end if;
    if v_cost is null or v_cost < 0 then
      raise exception 'Costo unitario inválido en línea de compra';
    end if;

    v_line_total := round(v_qty * v_cost, 2);
    v_total := v_total + v_line_total;

    insert into public.purchase_items(
      business_id, purchase_id, product_id, quantity_ordered, unit_cost, line_total, landed_unit_cost
    ) values (
      p_business_id, v_id, v_product_id, v_qty, v_cost, v_line_total, v_cost
    );
  end loop;

  update public.purchases
     set subtotal = v_total,
         total_amount = v_total
   where id = v_id and business_id = p_business_id;

  -- Gastos adicionales iniciales (si se enviaron)
  if p_additional_costs is not null and jsonb_typeof(p_additional_costs) = 'array' then
    for v_cost_row in select * from jsonb_array_elements(p_additional_costs) loop
      v_extra_label := trim(coalesce(v_cost_row->>'label', ''));
      v_extra_amount := round(coalesce((v_cost_row->>'amount')::numeric, 0), 2);
      if v_extra_label = '' then
        raise exception 'Cada gasto adicional debe tener una etiqueta';
      end if;
      if v_extra_amount < 0 then
        raise exception 'El monto de un gasto adicional no puede ser negativo';
      end if;
      insert into public.purchase_additional_costs(
        business_id, purchase_id, label, amount, receipt_storage_path, notes, incurred_at, created_by, updated_by
      ) values (
        p_business_id, v_id, v_extra_label, v_extra_amount,
        nullif(trim(coalesce(v_cost_row->>'receipt_storage_path', '')), ''),
        nullif(trim(coalesce(v_cost_row->>'notes', '')), ''),
        coalesce((v_cost_row->>'incurred_at')::timestamptz, coalesce(p_purchased_at, now())),
        auth.uid(), auth.uid()
      );
    end loop;
  end if;

  -- Boletas/comprobantes adjuntos iniciales (si se enviaron)
  if p_attachments is not null and jsonb_typeof(p_attachments) = 'array' then
    for v_att_row in select * from jsonb_array_elements(p_attachments) loop
      v_att_path := trim(coalesce(v_att_row->>'storage_path', ''));
      if v_att_path <> '' then
        insert into public.purchase_attachments(
          business_id, purchase_id, label, storage_path, uploaded_by
        ) values (
          p_business_id, v_id,
          nullif(trim(coalesce(v_att_row->>'label', '')), ''),
          v_att_path,
          auth.uid()
        );
      end if;
    end loop;
  end if;

  perform public.recalculate_purchase_landed_costs(p_business_id, v_id);

  perform public.write_audit_log(
    p_business_id, 'purchase.created', 'purchase', v_id,
    null, jsonb_build_object('purchase_number', v_num, 'total_amount', v_total, 'payment_terms', p_payment_terms), null
  );

  return v_id;
end;
$$;

revoke all on function public.create_purchase(uuid, uuid, text, text, jsonb, text, timestamptz, text, jsonb, jsonb) from public, anon;
grant execute on function public.create_purchase(uuid, uuid, text, text, jsonb, text, timestamptz, text, jsonb, jsonb) to authenticated;

-- 6. RPCs para editar gastos adicionales, boletas y metadatos luego de creada la compra
create or replace function public.save_purchase_additional_cost(
  p_business_id uuid,
  p_purchase_id uuid,
  p_label text,
  p_amount numeric,
  p_cost_id uuid default null,
  p_receipt_storage_path text default null,
  p_notes text default null,
  p_incurred_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_clean_label text := trim(coalesce(p_label, ''));
  v_clean_amount numeric(14,2) := round(coalesce(p_amount, -1), 2);
begin
  if not public.has_business_permission(p_business_id, 'purchases.write') then
    raise exception 'No tienes permiso para editar gastos adicionales de compras';
  end if;
  if v_clean_label = '' then
    raise exception 'La etiqueta del gasto adicional es obligatoria';
  end if;
  if v_clean_amount < 0 then
    raise exception 'El monto del gasto adicional no puede ser negativo';
  end if;

  if not exists (
    select 1 from public.purchases where id = p_purchase_id and business_id = p_business_id
  ) then
    raise exception 'Compra no encontrada';
  end if;

  if p_cost_id is null then
    insert into public.purchase_additional_costs(
      business_id, purchase_id, label, amount, receipt_storage_path, notes, incurred_at, created_by, updated_by
    ) values (
      p_business_id, p_purchase_id, v_clean_label, v_clean_amount,
      nullif(trim(coalesce(p_receipt_storage_path, '')), ''),
      nullif(trim(coalesce(p_notes, '')), ''),
      coalesce(p_incurred_at, now()),
      auth.uid(), auth.uid()
    ) returning id into v_id;
  else
    update public.purchase_additional_costs
       set label = v_clean_label,
           amount = v_clean_amount,
           receipt_storage_path = coalesce(nullif(trim(coalesce(p_receipt_storage_path, '')), ''), receipt_storage_path),
           notes = nullif(trim(coalesce(p_notes, '')), ''),
           incurred_at = coalesce(p_incurred_at, incurred_at),
           updated_by = auth.uid(),
           updated_at = now()
     where id = p_cost_id
       and purchase_id = p_purchase_id
       and business_id = p_business_id
     returning id into v_id;

    if v_id is null then
      raise exception 'Gasto adicional no encontrado';
    end if;
  end if;

  perform public.recalculate_purchase_landed_costs(p_business_id, p_purchase_id);
  return v_id;
end;
$$;

revoke all on function public.save_purchase_additional_cost(uuid, uuid, text, numeric, uuid, text, text, timestamptz) from public, anon;
grant execute on function public.save_purchase_additional_cost(uuid, uuid, text, numeric, uuid, text, text, timestamptz) to authenticated;

create or replace function public.delete_purchase_additional_cost(
  p_business_id uuid,
  p_purchase_id uuid,
  p_cost_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.has_business_permission(p_business_id, 'purchases.write') then
    raise exception 'No tienes permiso para eliminar gastos adicionales de compras';
  end if;

  delete from public.purchase_additional_costs
   where id = p_cost_id
     and purchase_id = p_purchase_id
     and business_id = p_business_id;

  perform public.recalculate_purchase_landed_costs(p_business_id, p_purchase_id);
end;
$$;

revoke all on function public.delete_purchase_additional_cost(uuid, uuid, uuid) from public, anon;
grant execute on function public.delete_purchase_additional_cost(uuid, uuid, uuid) to authenticated;

create or replace function public.add_purchase_attachment(
  p_business_id uuid,
  p_purchase_id uuid,
  p_storage_path text,
  p_label text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_path text := trim(coalesce(p_storage_path, ''));
begin
  if not public.has_business_permission(p_business_id, 'purchases.write') then
    raise exception 'No tienes permiso para adjuntar boletas a compras';
  end if;
  if v_path = '' then
    raise exception 'La ruta del archivo adjunto es obligatoria';
  end if;

  insert into public.purchase_attachments(business_id, purchase_id, label, storage_path, uploaded_by)
  values (p_business_id, p_purchase_id, nullif(trim(coalesce(p_label, '')), ''), v_path, auth.uid())
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.add_purchase_attachment(uuid, uuid, text, text) from public, anon;
grant execute on function public.add_purchase_attachment(uuid, uuid, text, text) to authenticated;

create or replace function public.delete_purchase_attachment(
  p_business_id uuid,
  p_purchase_id uuid,
  p_attachment_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.has_business_permission(p_business_id, 'purchases.write') then
    raise exception 'No tienes permiso para eliminar boletas adjuntas';
  end if;

  delete from public.purchase_attachments
   where id = p_attachment_id
     and purchase_id = p_purchase_id
     and business_id = p_business_id;
end;
$$;

revoke all on function public.delete_purchase_attachment(uuid, uuid, uuid) from public, anon;
grant execute on function public.delete_purchase_attachment(uuid, uuid, uuid) to authenticated;

create or replace function public.update_purchase_metadata(
  p_business_id uuid,
  p_purchase_id uuid,
  p_purchased_at timestamptz default null,
  p_batch_label text default null,
  p_notes text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.has_business_permission(p_business_id, 'purchases.write') then
    raise exception 'No tienes permiso para editar datos de la compra';
  end if;

  update public.purchases
     set purchased_at = coalesce(p_purchased_at, purchased_at),
         batch_label = nullif(trim(coalesce(p_batch_label, '')), ''),
         notes = nullif(trim(coalesce(p_notes, '')), ''),
         updated_at = now()
   where id = p_purchase_id
     and business_id = p_business_id;
end;
$$;

revoke all on function public.update_purchase_metadata(uuid, uuid, timestamptz, text, text) from public, anon;
grant execute on function public.update_purchase_metadata(uuid, uuid, timestamptz, text, text) to authenticated;

-- 7. Actualizar get_purchase_detail para incluir gastos adicionales, boletas y costo aterrizado
create or replace function public.get_purchase_detail(p_business_id uuid, p_purchase_id uuid)
returns jsonb
language sql
stable security definer
set search_path = public, pg_temp
as $$
  select case
    when not public.has_any_business_permission(p_business_id, array['purchases.read','purchases.write','receipts.write']) then null
    else (
      select jsonb_build_object(
        'purchase', to_jsonb(pu) || jsonb_build_object(
          'supplier_name', s.name,
          'landed_total', round((pu.total_amount + pu.additional_costs_total)::numeric, 2)
        ),
        'paid_total', coalesce((select sum(sp.amount) from public.supplier_payments sp
                                 where sp.business_id = pu.business_id and sp.purchase_id = pu.id), 0),
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', pi.id, 'product_id', pi.product_id, 'sku', p.sku, 'name', p.name,
            'quantity_ordered', pi.quantity_ordered,
            'unit_cost', pi.unit_cost,
            'allocated_extra_unit_cost', pi.allocated_extra_unit_cost,
            'landed_unit_cost', case when pi.landed_unit_cost > 0 then pi.landed_unit_cost else pi.unit_cost end,
            'line_total', pi.line_total,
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
        'additional_costs', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', ac.id, 'label', ac.label, 'amount', ac.amount,
            'receipt_storage_path', ac.receipt_storage_path,
            'notes', ac.notes, 'incurred_at', ac.incurred_at
          ) order by ac.created_at)
          from public.purchase_additional_costs ac
          where ac.business_id = pu.business_id and ac.purchase_id = pu.id
        ), '[]'::jsonb),
        'attachments', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', pa.id, 'label', pa.label, 'storage_path', pa.storage_path, 'created_at', pa.created_at
          ) order by pa.created_at)
          from public.purchase_attachments pa
          where pa.business_id = pu.business_id and pa.purchase_id = pu.id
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
$$;

revoke all on function public.get_purchase_detail(uuid, uuid) from public, anon;
grant execute on function public.get_purchase_detail(uuid, uuid) to authenticated;

-- 8. Actualizar save_or_confirm_receipt para ingresar stock usando el costo aterrizado (compra + gastos adicionales)
create or replace function public.save_or_confirm_receipt(
  p_business_id uuid,
  p_receipt_id uuid default null,
  p_shipment_id uuid default null,
  p_confirm boolean default false,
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

  -- Asegurar prorrateo actualizado antes de ingresar inventario
  perform public.recalculate_purchase_landed_costs(p_business_id, v_purchase.id);

  if p_receipt_id is null then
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

  -- Ingresar SOLO cantidades aceptadas usando costo aterrizado (compra + gastos adicionales prorrateados)
  for v_row in
    select
      ri.id as receipt_item_id,
      pi.product_id,
      case when pi.landed_unit_cost > 0 then pi.landed_unit_cost else pi.unit_cost end as effective_unit_cost,
      ri.quantity_accepted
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

    v_new_avg := case
      when (v_bal.physical_qty + v_row.quantity_accepted) > 0 then
        round(
          ((v_bal.physical_qty * v_bal.average_cost) + (v_row.quantity_accepted * v_row.effective_unit_cost))
          / (v_bal.physical_qty + v_row.quantity_accepted),
          4
        )
      else round(v_row.effective_unit_cost, 4)
    end;

    insert into public.stock_movements(
      business_id, warehouse_id, product_id, movement_type, quantity_delta, reserved_delta,
      unit_cost, reference_type, reference_id, idempotency_key, reason, actor_id
    ) values (
      p_business_id, v_ship.warehouse_id, v_row.product_id,
      'purchase_receipt', v_row.quantity_accepted, 0,
      round(v_row.effective_unit_cost, 4),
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
        p_business_id,
        'presale_stock_arrived',
        'Stock recibido para preventas pendientes',
        'La recepción de compra ' || v_purchase.purchase_number || ' ingresó unidades aplicables a pedidos en preventa.',
        'receipt',
        v_receipt_id,
        'info',
        'presale_arrived:' || v_receipt_id::text || ':' || v_row.product_id::text
      ) on conflict (business_id, dedupe_key) do nothing;
    end if;
  end loop;

  update public.receipts
     set status = 'accepted_closed',
         closed_by = auth.uid(),
         closed_at = now()
   where id = v_receipt_id and business_id = p_business_id;

  select not exists (
    select 1
    from public.shipment_items si
    where si.business_id = p_business_id
      and si.shipment_id = v_ship.id
      and coalesce((
        select sum(ri.quantity_accepted) from public.receipt_items ri
        join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
        where ri.shipment_item_id = si.id and r.status = 'accepted_closed'
      ), 0) < si.quantity_dispatched
  ) into v_all_ship_received;

  update public.shipments
     set status = case when v_all_ship_received then 'received' else 'partially_received' end,
         received_at = now()
   where id = v_ship.id and business_id = p_business_id;

  select not exists (
    select 1
    from public.purchase_items pi
    where pi.business_id = p_business_id
      and pi.purchase_id = v_purchase.id
      and coalesce((
        select sum(ri.quantity_accepted) from public.receipt_items ri
        join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
        join public.shipment_items si on si.id = ri.shipment_item_id and si.business_id = ri.business_id
        where si.purchase_item_id = pi.id and r.status = 'accepted_closed'
      ), 0) < pi.quantity_ordered
  ) into v_all_purchase_received;

  update public.purchases
     set status = case when v_all_purchase_received then 'received' else 'partially_received' end
   where id = v_purchase.id and business_id = p_business_id;

  perform public.write_audit_log(
    p_business_id, 'receipt.closed', 'receipt', v_receipt_id,
    null, jsonb_build_object('shipment_id', v_ship.id, 'has_differences', v_has_diff), null
  );

  return v_receipt_id;
end;
$$;

revoke all on function public.save_or_confirm_receipt(uuid, uuid, uuid, boolean, text, jsonb, text) from public, anon;
grant execute on function public.save_or_confirm_receipt(uuid, uuid, uuid, boolean, text, jsonb, text) to authenticated;

-- 9. Actualizar search_products_paginated para devolver también min_sale_price (costo aterrizado promedio)
drop function if exists public.search_products_paginated(uuid, text, uuid, boolean, integer, integer);

create or replace function public.search_products_paginated(
  p_business_id uuid,
  p_query text default '',
  p_category_id uuid default null,
  p_include_archived boolean default false,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table(
  id uuid,
  sku text,
  name text,
  description text,
  brand text,
  model text,
  category_id uuid,
  category_name text,
  unit_name text,
  sale_price numeric,
  reference_cost numeric,
  min_sale_price numeric,
  is_active boolean,
  physical_qty numeric,
  reserved_qty numeric,
  available_qty numeric,
  primary_image_path text,
  keywords text[],
  codes_count bigint,
  total_count bigint
)
language sql
stable security definer
set search_path = public, pg_temp
as $$
  with perm_check as (
    select 1
    where public.has_any_business_permission(
      p_business_id,
      array['products.read','products.write','inventory.read','orders.create','purchases.read']
    )
  ),
  q as (
    select public.normalize_search_text(coalesce(p_query, '')) as term
  ),
  filtered as (
    select p.*
    from perm_check
    cross join q
    join public.products p on p.business_id = p_business_id
    where (p_include_archived or p.is_active = true)
      and (p_category_id is null or p.category_id = p_category_id)
      and (
        q.term = ''
        or p.search_normalized ilike '%' || q.term || '%'
        or exists (
          select 1 from public.product_codes pc
          where pc.business_id = p.business_id
            and pc.product_id = p.id
            and pc.code_normalized ilike '%' || q.term || '%'
        )
        or exists (
          select 1 from public.product_keywords pk
          where pk.business_id = p.business_id
            and pk.product_id = p.id
            and pk.keyword_normalized ilike '%' || q.term || '%'
        )
      )
  )
  select
    f.id,
    f.sku,
    f.name,
    f.description,
    f.brand,
    f.model,
    f.category_id,
    c.name as category_name,
    f.unit_name,
    f.sale_price,
    f.reference_cost,
    round(coalesce(
      nullif((
        select case
                 when coalesce(sum(ib.physical_qty), 0) > 0 then
                   sum(ib.physical_qty * ib.average_cost) / sum(ib.physical_qty)
                 else max(ib.average_cost)
               end
          from public.inventory_balances ib
         where ib.business_id = f.business_id and ib.product_id = f.id
      ), 0),
      f.reference_cost,
      0
    )::numeric, 2) as min_sale_price,
    f.is_active,
    coalesce((select sum(ib.physical_qty) from public.inventory_balances ib where ib.business_id = f.business_id and ib.product_id = f.id), 0) as physical_qty,
    coalesce((select sum(ib.reserved_qty) from public.inventory_balances ib where ib.business_id = f.business_id and ib.product_id = f.id), 0) as reserved_qty,
    coalesce((select sum(ib.physical_qty - ib.reserved_qty) from public.inventory_balances ib where ib.business_id = f.business_id and ib.product_id = f.id), 0) as available_qty,
    (select pi.storage_path from public.product_images pi where pi.business_id = f.business_id and pi.product_id = f.id order by pi.is_primary desc, pi.sort_order asc limit 1) as primary_image_path,
    coalesce((select array_agg(pk.keyword order by pk.keyword) from public.product_keywords pk where pk.business_id = f.business_id and pk.product_id = f.id), array[]::text[]) as keywords,
    (select count(*) from public.product_codes pc where pc.business_id = f.business_id and pc.product_id = f.id) as codes_count,
    count(*) over() as total_count
  from filtered f
  left join public.categories c on c.id = f.category_id and c.business_id = f.business_id
  order by f.is_active desc, f.name asc
  limit greatest(1, least(p_limit, 100))
  offset greatest(0, p_offset);
$$;

revoke all on function public.search_products_paginated(uuid, text, uuid, boolean, integer, integer) from public, anon;
grant execute on function public.search_products_paginated(uuid, text, uuid, boolean, integer, integer) to authenticated;

-- 10. Actualizar create_order para validar precio mínimo (costo compra + gastos adicionales) y registrar precio negociado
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
  v_min_price numeric(14,4);
  v_override_reason text;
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

    -- Evaluar precio mínimo = costo real en almacén (compra + gastos adicionales) o costo referencia
    select coalesce(
      nullif((
        select ib.average_cost
          from public.inventory_balances ib
         where ib.business_id = p_business_id
           and ib.warehouse_id = v_wh_id
           and ib.product_id = v_prod.id
      ), 0),
      v_prod.reference_cost,
      0
    ) into v_min_price;

    v_price := round(coalesce((v_elem->>'unit_price')::numeric, v_prod.sale_price), 2);
    if v_price < 0 then
      raise exception 'El precio unitario no puede ser negativo';
    end if;

    -- Si el vendedor negocia un precio menor al de lista, nunca puede bajar del mínimo evaluado (compra + gastos)
    if v_min_price > 0 and v_price < round(v_min_price, 2) then
      raise exception 'El precio de venta (S/ %) no puede ser menor al mínimo permitido con gastos (S/ %) para %',
        v_price, round(v_min_price, 2), v_prod.name;
    end if;

    v_override_reason := nullif(trim(coalesce(v_elem->>'price_override_reason', '')), '');
    v_line_total := round(v_qty * v_price, 2);
    v_subtotal := v_subtotal + v_line_total;

    insert into public.order_items(
      business_id, order_id, warehouse_id, product_id,
      product_name_snapshot, sku_snapshot, quantity,
      list_price, unit_price, min_price_snapshot, price_override_reason,
      line_total, sourcing_type, line_status
    ) values (
      p_business_id, v_order_id, v_wh_id, v_prod.id,
      v_prod.name, v_prod.sku, v_qty,
      v_prod.sale_price, v_price, round(v_min_price, 4), v_override_reason,
      v_line_total, p_sourcing_mode, 'pending'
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

revoke all on function public.create_order(uuid, text, text, uuid, text, text, uuid, uuid, text, text, text, numeric, timestamptz, text, jsonb, text) from public, anon;
grant execute on function public.create_order(uuid, text, text, uuid, text, text, uuid, uuid, text, text, text, numeric, timestamptz, text, jsonb, text) to authenticated;

-- 11. Actualizar deliver_order para copiar list_price y min_price_snapshot a sale_items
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
      product_name_snapshot, sku_snapshot, quantity,
      list_price, unit_price, min_price_snapshot, unit_cost, line_total
    ) values (
      p_business_id, v_sale_id, v_item.id, v_item.product_id, v_item.warehouse_id,
      v_item.product_name_snapshot, v_item.sku_snapshot, v_item.quantity,
      coalesce(v_item.list_price, v_item.unit_price),
      v_item.unit_price,
      coalesce(v_item.min_price_snapshot, v_bal.average_cost),
      v_bal.average_cost,
      v_item.line_total
    );

    update public.stock_reservations
       set status = 'consumed',
           released_at = v_now,
           release_reason = 'order_delivered',
           released_by = auth.uid()
     where business_id = p_business_id
       and order_item_id = v_item.id
       and status = 'active';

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
    coalesce(nullif(trim(coalesce(p_delivery_note, '')), ''), 'Entrega confirmada · Venta ' || v_sale_number),
    auth.uid()
  );

  perform public.write_audit_log(
    p_business_id, 'order.delivered', 'sale', v_sale_id,
    null, jsonb_build_object('sale_number', v_sale_number, 'order_id', p_order_id, 'total', v_order.total), null
  );

  return v_sale_id;
end;
$$;

revoke all on function public.deliver_order(uuid, uuid, text, text) from public, anon;
grant execute on function public.deliver_order(uuid, uuid, text, text) to authenticated;
