-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO (NOMA) - MIGRACIÓN 0006 (FASE 2)
-- Sincronizada con proyecto remoto Noma: Catálogo, escáner, duplicados,
-- inventario/kardex, proveedores, compras, envíos y pagos a proveedor.
-- ============================================================================

alter table public.purchases
  add column if not exists idempotency_key text;
create unique index if not exists uq_purchases_idempotency
  on public.purchases(business_id, idempotency_key)
  where idempotency_key is not null;

alter table public.shipments
  add column if not exists idempotency_key text;
create unique index if not exists uq_shipments_idempotency
  on public.shipments(business_id, idempotency_key)
  where idempotency_key is not null;

-- Funciones Fase 2 sincronizadas desde remoto (ver 0007 para recepciones y consultas)

-- adjust_inventory
CREATE OR REPLACE FUNCTION public.adjust_inventory(p_business_id uuid, p_warehouse_id uuid, p_product_id uuid, p_quantity_delta numeric, p_reason text, p_idempotency_key text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_balance public.inventory_balances%rowtype;
  v_id uuid;
  v_new_physical numeric(14,3);
begin
  if not public.has_business_permission(p_business_id, 'inventory.adjust') then
    raise exception 'No tienes permiso para ajustar inventario';
  end if;
  if p_quantity_delta is null or p_quantity_delta = 0 then
    raise exception 'El ajuste no puede ser cero';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'El motivo del ajuste es obligatorio';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_id
  from public.stock_movements
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_id is not null then
    return v_id;
  end if;

  insert into public.inventory_balances(business_id, warehouse_id, product_id)
  values (p_business_id, p_warehouse_id, p_product_id)
  on conflict (warehouse_id, product_id) do nothing;

  select * into v_balance
  from public.inventory_balances
  where business_id = p_business_id
    and warehouse_id = p_warehouse_id
    and product_id = p_product_id
  for update;

  v_new_physical := v_balance.physical_qty + p_quantity_delta;
  if v_new_physical < 0 then
    raise exception 'El ajuste produciría inventario físico negativo';
  end if;
  if v_new_physical < v_balance.reserved_qty then
    raise exception 'No se puede reducir el stock físico (%) por debajo del stock reservado (%)', v_new_physical, v_balance.reserved_qty;
  end if;

  insert into public.stock_movements(
    business_id, warehouse_id, product_id, movement_type, quantity_delta, reserved_delta,
    unit_cost, reference_type, reference_id, idempotency_key, reason, actor_id
  ) values (
    p_business_id, p_warehouse_id, p_product_id, 'adjustment', p_quantity_delta, 0,
    v_balance.average_cost, 'manual_adjustment', null, p_idempotency_key, trim(p_reason), auth.uid()
  )
  returning id into v_id;

  update public.inventory_balances
     set physical_qty = v_new_physical,
         updated_at = now()
   where business_id = p_business_id
     and warehouse_id = p_warehouse_id
     and product_id = p_product_id;

  perform public.write_audit_log(
    p_business_id, 'inventory.adjusted', 'product', p_product_id,
    jsonb_build_object('warehouse_id', p_warehouse_id, 'physical_qty', v_balance.physical_qty),
    jsonb_build_object('warehouse_id', p_warehouse_id, 'physical_qty', v_new_physical, 'delta', p_quantity_delta, 'reason', trim(p_reason)),
    null
  );

  if (v_new_physical - v_balance.reserved_qty) <= v_balance.minimum_qty then
    insert into public.notifications(
      business_id, notification_type, title, body, entity_type, entity_id, severity, dedupe_key
    ) values (
      p_business_id,
      case when (v_new_physical - v_balance.reserved_qty) <= 0 then 'out_of_stock' else 'low_stock' end,
      case when (v_new_physical - v_balance.reserved_qty) <= 0 then 'Producto sin stock disponible' else 'Producto en stock mínimo' end,
      'Disponible actual: ' || (v_new_physical - v_balance.reserved_qty)::text,
      'product', p_product_id,
      case when (v_new_physical - v_balance.reserved_qty) <= 0 then 'critical' else 'warning' end,
      'stock:' || p_warehouse_id::text || ':' || p_product_id::text || ':' || to_char(now(), 'YYYYMMDDHH24MI')
    )
    on conflict (business_id, dedupe_key) do nothing;
  end if;

  return v_id;
end;
$function$
;

-- archive_product
CREATE OR REPLACE FUNCTION public.archive_product(p_business_id uuid, p_product_id uuid, p_is_active boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if not public.has_business_permission(p_business_id, 'products.write') then
    raise exception 'No tienes permiso para archivar o reactivar productos';
  end if;

  update public.products
     set is_active = p_is_active,
         archived_at = case when p_is_active then null else now() end,
         updated_by = auth.uid()
   where id = p_product_id and business_id = p_business_id;

  if not found then
    raise exception 'Producto no encontrado';
  end if;

  perform public.write_audit_log(
    p_business_id,
    case when p_is_active then 'product.reactivated' else 'product.archived' end,
    'product', p_product_id, null, jsonb_build_object('is_active', p_is_active), null
  );
end;
$function$
;

-- attach_product_code
CREATE OR REPLACE FUNCTION public.attach_product_code(p_business_id uuid, p_product_id uuid, p_code_type text, p_code_value text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_norm text;
  v_id uuid;
begin
  if not public.has_any_business_permission(p_business_id, array['products.write','products.taxonomy.manage']) then
    raise exception 'No tienes permiso para registrar códigos de producto';
  end if;

  v_norm := public.normalize_search_text(p_code_value);
  if v_norm = '' then
    raise exception 'El código no puede estar vacío';
  end if;

  if exists (
    select 1 from public.product_codes
    where business_id = p_business_id and code_normalized = v_norm
  ) then
    raise exception 'Este código ya pertenece a un producto en el catálogo';
  end if;

  insert into public.product_codes(
    business_id, product_id, code_type, code_value, code_normalized, created_by
  ) values (
    p_business_id, p_product_id, p_code_type, trim(p_code_value), v_norm, auth.uid()
  )
  returning id into v_id;

  perform public.write_audit_log(
    p_business_id, 'product_code.attached', 'product', p_product_id,
    null, jsonb_build_object('code_type', p_code_type, 'code_value', trim(p_code_value)), null
  );

  return v_id;
end;
$function$
;

-- cancel_purchase
CREATE OR REPLACE FUNCTION public.cancel_purchase(p_business_id uuid, p_purchase_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_p public.purchases%rowtype;
begin
  if not public.has_business_permission(p_business_id, 'purchases.write') then
    raise exception 'No tienes permiso para cancelar compras';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'El motivo de cancelación es obligatorio';
  end if;

  select * into v_p
  from public.purchases
  where id = p_purchase_id and business_id = p_business_id
  for update;

  if not found then
    raise exception 'Compra no encontrada';
  end if;
  if v_p.status in ('partially_received','received') then
    raise exception 'No se puede cancelar una compra que ya tiene recepciones aceptadas';
  end if;
  if v_p.status = 'cancelled' then
    return;
  end if;

  update public.purchases
     set status = 'cancelled'
   where id = p_purchase_id and business_id = p_business_id;

  update public.shipments
     set status = 'cancelled'
   where purchase_id = p_purchase_id and business_id = p_business_id and status in ('preparing','dispatched');

  perform public.write_audit_log(
    p_business_id, 'purchase.cancelled', 'purchase', p_purchase_id,
    jsonb_build_object('status', v_p.status),
    jsonb_build_object('status', 'cancelled', 'reason', trim(p_reason)), null
  );
end;
$function$
;

-- create_and_dispatch_shipment
CREATE OR REPLACE FUNCTION public.create_and_dispatch_shipment(p_business_id uuid, p_purchase_id uuid, p_warehouse_id uuid, p_notes text DEFAULT NULL::text, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_p public.purchases%rowtype;
  v_ship_id uuid;
  v_item jsonb;
  v_pi public.purchase_items%rowtype;
  v_qty numeric(14,3);
  v_already_dispatched numeric(14,3);
begin
  if not public.has_business_permission(p_business_id, 'shipments.write') then
    raise exception 'No tienes permiso para registrar envíos';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'El envío debe contener al menos una línea';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_ship_id
  from public.shipments
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_ship_id is not null then
    return v_ship_id;
  end if;

  select * into v_p
  from public.purchases
  where id = p_purchase_id and business_id = p_business_id
  for update;

  if not found then
    raise exception 'Compra no encontrada';
  end if;
  if v_p.status in ('received','cancelled') then
    raise exception 'No se pueden despachar envíos en una compra recibida o cancelada';
  end if;

  insert into public.shipments(
    business_id, purchase_id, warehouse_id, status, prepared_by, dispatched_at, notes, idempotency_key
  ) values (
    p_business_id, p_purchase_id, p_warehouse_id, 'dispatched', auth.uid(), now(), p_notes, p_idempotency_key
  )
  returning id into v_ship_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_pi
    from public.purchase_items
    where id = (v_item->>'purchase_item_id')::uuid
      and purchase_id = p_purchase_id
      and business_id = p_business_id;

    if not found then
      raise exception 'Línea de compra inválida en el envío';
    end if;

    v_qty := round((v_item->>'quantity_dispatched')::numeric, 3);
    if v_qty is null or v_qty <= 0 then
      raise exception 'Cantidad despachada inválida';
    end if;

    select coalesce(sum(si.quantity_dispatched), 0) into v_already_dispatched
    from public.shipment_items si
    join public.shipments s on s.id = si.shipment_id and s.business_id = si.business_id
    where si.business_id = p_business_id
      and si.purchase_item_id = v_pi.id
      and s.status <> 'cancelled';

    if v_already_dispatched + v_qty > v_pi.quantity_ordered then
      raise exception 'La cantidad despachada acumulada supera lo ordenado en la compra';
    end if;

    insert into public.shipment_items(
      business_id, shipment_id, purchase_item_id, quantity_dispatched
    ) values (
      p_business_id, v_ship_id, v_pi.id, v_qty
    );
  end loop;

  if v_p.status = 'draft' then
    update public.purchases
       set status = 'sent'
     where id = p_purchase_id and business_id = p_business_id;
  end if;

  perform public.write_audit_log(
    p_business_id, 'shipment.dispatched', 'shipment', v_ship_id,
    null, jsonb_build_object('purchase_id', p_purchase_id, 'warehouse_id', p_warehouse_id), null
  );

  return v_ship_id;
end;
$function$
;

-- create_purchase
CREATE OR REPLACE FUNCTION public.create_purchase(p_business_id uuid, p_supplier_id uuid, p_payment_terms text DEFAULT 'cash'::text, p_notes text DEFAULT NULL::text, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_num text;
  v_item jsonb;
  v_qty numeric(14,3);
  v_cost numeric(14,4);
  v_line_total numeric(14,2);
  v_total numeric(14,2) := 0;
  v_product_id uuid;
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
    subtotal, discount_total, total_amount, notes, created_by, idempotency_key
  ) values (
    p_business_id, v_num, p_supplier_id, 'draft', p_payment_terms, 'unpaid',
    0, 0, 0, nullif(trim(coalesce(p_notes, '')), ''), auth.uid(), p_idempotency_key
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
      business_id, purchase_id, product_id, quantity_ordered, unit_cost, line_total
    ) values (
      p_business_id, v_id, v_product_id, v_qty, v_cost, v_line_total
    );
  end loop;

  update public.purchases
     set subtotal = v_total,
         total_amount = v_total
   where id = v_id and business_id = p_business_id;

  perform public.write_audit_log(
    p_business_id, 'purchase.created', 'purchase', v_id,
    null, jsonb_build_object('purchase_number', v_num, 'total_amount', v_total, 'payment_terms', p_payment_terms), null
  );

  return v_id;
end;
$function$
;

-- record_supplier_payment
CREATE OR REPLACE FUNCTION public.record_supplier_payment(p_business_id uuid, p_purchase_id uuid, p_cash_account_id uuid, p_amount numeric, p_payment_method text, p_reference_code text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_p public.purchases%rowtype;
  v_paid numeric(14,2);
  v_pay_id uuid;
  v_cm_id uuid;
begin
  if not public.has_business_permission(p_business_id, 'supplier_payments.write') then
    raise exception 'No tienes permiso para registrar pagos a proveedor';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'El monto del pago debe ser mayor a cero';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_pay_id
  from public.supplier_payments
  where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if v_pay_id is not null then
    return v_pay_id;
  end if;

  select * into v_p
  from public.purchases
  where id = p_purchase_id and business_id = p_business_id
  for update;

  if not found then
    raise exception 'Compra no encontrada';
  end if;
  if v_p.status = 'cancelled' then
    raise exception 'No se puede pagar una compra cancelada';
  end if;

  select coalesce(sum(amount), 0) into v_paid
  from public.supplier_payments
  where business_id = p_business_id and purchase_id = p_purchase_id;

  if v_paid + round(p_amount, 2) > v_p.total_amount then
    raise exception 'El pago supera el saldo pendiente de la compra';
  end if;

  insert into public.cash_movements(
    business_id, cash_account_id, direction, movement_type, amount,
    reference_type, reference_id, idempotency_key, description, actor_id
  ) values (
    p_business_id, p_cash_account_id, 'out', 'supplier_payment', round(p_amount, 2),
    'purchase', p_purchase_id, 'supp_pay:' || p_idempotency_key,
    'Pago a proveedor compra ' || v_p.purchase_number, auth.uid()
  )
  returning id into v_cm_id;

  insert into public.supplier_payments(
    business_id, purchase_id, cash_account_id, cash_movement_id,
    amount, payment_method, reference_code, notes, paid_by, idempotency_key
  ) values (
    p_business_id, p_purchase_id, p_cash_account_id, v_cm_id,
    round(p_amount, 2), trim(p_payment_method), p_reference_code, p_notes, auth.uid(), p_idempotency_key
  )
  returning id into v_pay_id;

  v_paid := v_paid + round(p_amount, 2);

  update public.purchases
     set payment_status = case when v_paid >= total_amount then 'paid' else 'partial' end
   where id = p_purchase_id and business_id = p_business_id;

  perform public.write_audit_log(
    p_business_id, 'supplier_payment.recorded', 'purchase', p_purchase_id,
    null, jsonb_build_object('amount', round(p_amount, 2), 'paid_total', v_paid), null
  );

  return v_pay_id;
end;
$function$
;

-- save_product
CREATE OR REPLACE FUNCTION public.save_product(p_business_id uuid, p_product_id uuid DEFAULT NULL::uuid, p_name text DEFAULT ''::text, p_description text DEFAULT NULL::text, p_brand text DEFAULT NULL::text, p_model text DEFAULT NULL::text, p_category_id uuid DEFAULT NULL::uuid, p_unit_name text DEFAULT 'unidad'::text, p_sale_price numeric DEFAULT 0, p_reference_cost numeric DEFAULT 0, p_sku text DEFAULT NULL::text, p_keywords text[] DEFAULT ARRAY[]::text[], p_codes jsonb DEFAULT '[]'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_sku text;
  v_kw text;
  v_kw_norm text;
  v_code jsonb;
  v_code_val text;
  v_code_norm text;
  v_code_type text;
  v_default_wh uuid;
begin
  if not public.has_business_permission(p_business_id, 'products.write') then
    raise exception 'No tienes permiso para crear o editar productos';
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'El nombre del producto es obligatorio';
  end if;
  if p_sale_price is null or p_sale_price < 0 then
    raise exception 'El precio de venta no puede ser negativo';
  end if;
  if p_reference_cost is null or p_reference_cost < 0 then
    raise exception 'El costo de referencia no puede ser negativo';
  end if;

  if p_product_id is null then
    v_sku := nullif(upper(trim(coalesce(p_sku, ''))), '');
    if v_sku is null then
      v_sku := public.next_business_sequence(p_business_id, 'product_sku', 'SKU', 5);
    end if;

    insert into public.products(
      business_id, category_id, sku, name, description, brand, model,
      unit_name, sale_price, reference_cost, created_by, updated_by
    ) values (
      p_business_id, p_category_id, v_sku, trim(p_name),
      nullif(trim(coalesce(p_description, '')), ''),
      nullif(trim(coalesce(p_brand, '')), ''),
      nullif(trim(coalesce(p_model, '')), ''),
      coalesce(nullif(trim(p_unit_name), ''), 'unidad'),
      round(p_sale_price, 2),
      round(p_reference_cost, 4),
      auth.uid(),
      auth.uid()
    )
    returning id into v_id;

    -- Crear saldo inicial 0 en el almacén principal (o todos los almacenes activos)
    select id into v_default_wh
    from public.warehouses
    where business_id = p_business_id and is_active = true
    order by is_default desc, created_at asc
    limit 1;

    if v_default_wh is not null then
      insert into public.inventory_balances(business_id, warehouse_id, product_id, average_cost)
      values (p_business_id, v_default_wh, v_id, round(p_reference_cost, 4))
      on conflict (warehouse_id, product_id) do nothing;
    end if;
  else
    update public.products
       set category_id = p_category_id,
           name = trim(p_name),
           description = nullif(trim(coalesce(p_description, '')), ''),
           brand = nullif(trim(coalesce(p_brand, '')), ''),
           model = nullif(trim(coalesce(p_model, '')), ''),
           unit_name = coalesce(nullif(trim(p_unit_name), ''), 'unidad'),
           sale_price = round(p_sale_price, 2),
           reference_cost = round(p_reference_cost, 4),
           updated_by = auth.uid()
     where id = p_product_id and business_id = p_business_id
    returning id into v_id;

    if v_id is null then
      raise exception 'Producto no encontrado';
    end if;
  end if;

  -- Sincronizar palabras clave
  delete from public.product_keywords
  where business_id = p_business_id and product_id = v_id;

  if p_keywords is not null then
    foreach v_kw in array p_keywords loop
      v_kw_norm := public.normalize_search_text(v_kw);
      if v_kw_norm <> '' then
        insert into public.product_keywords(business_id, product_id, keyword, keyword_normalized)
        values (p_business_id, v_id, trim(v_kw), v_kw_norm)
        on conflict (product_id, keyword_normalized) do nothing;
      end if;
    end loop;
  end if;

  -- Sincronizar códigos externos si se enviaron explícitamente
  if p_codes is not null and jsonb_typeof(p_codes) = 'array' then
    delete from public.product_codes
    where business_id = p_business_id and product_id = v_id;

    for v_code in select * from jsonb_array_elements(p_codes) loop
      v_code_val := trim(coalesce(v_code->>'code_value', ''));
      v_code_type := coalesce(nullif(trim(v_code->>'code_type'), ''), 'barcode');
      v_code_norm := public.normalize_search_text(v_code_val);
      if v_code_norm <> '' then
        if exists (
          select 1 from public.product_codes
          where business_id = p_business_id
            and code_normalized = v_code_norm
            and product_id <> v_id
        ) then
          raise exception 'El código % ya está asignado a otro producto del negocio', v_code_val;
        end if;
        insert into public.product_codes(
          business_id, product_id, code_type, code_value, code_normalized, created_by
        ) values (
          p_business_id, v_id, v_code_type, v_code_val, v_code_norm, auth.uid()
        )
        on conflict (business_id, code_normalized) do nothing;
      end if;
    end loop;
  end if;

  perform public.write_audit_log(
    p_business_id,
    case when p_product_id is null then 'product.created' else 'product.updated' end,
    'product', v_id, null,
    jsonb_build_object('name', trim(p_name), 'sale_price', round(p_sale_price, 2)), null
  );

  return v_id;
end;
$function$
;

-- scan_product_lookup
CREATE OR REPLACE FUNCTION public.scan_product_lookup(p_business_id uuid, p_code text)
 RETURNS TABLE(product_id uuid, sku text, name text, brand text, model text, category_name text, sale_price numeric, reference_cost numeric, is_active boolean, matched_by text, physical_qty numeric, reserved_qty numeric, available_qty numeric, primary_image_path text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with perm_check as (
    select 1
    where public.has_any_business_permission(
      p_business_id,
      array['products.read','products.write','inventory.read','orders.create','purchases.read','receipts.write']
    )
  ),
  norm as (
    select public.normalize_search_text(p_code) as q
  ),
  matched as (
    select p.id, 'external_code'::text as matched_by
    from public.product_codes pc
    join public.products p on p.id = pc.product_id and p.business_id = pc.business_id
    cross join norm
    where pc.business_id = p_business_id
      and pc.code_normalized = norm.q
    union all
    select p.id, 'sku'::text as matched_by
    from public.products p
    cross join norm
    where p.business_id = p_business_id
      and public.normalize_search_text(p.sku) = norm.q
    limit 1
  )
  select
    p.id as product_id,
    p.sku,
    p.name,
    p.brand,
    p.model,
    c.name as category_name,
    p.sale_price,
    p.reference_cost,
    p.is_active,
    m.matched_by,
    coalesce((select sum(ib.physical_qty) from public.inventory_balances ib where ib.business_id = p.business_id and ib.product_id = p.id), 0) as physical_qty,
    coalesce((select sum(ib.reserved_qty) from public.inventory_balances ib where ib.business_id = p.business_id and ib.product_id = p.id), 0) as reserved_qty,
    coalesce((select sum(ib.physical_qty - ib.reserved_qty) from public.inventory_balances ib where ib.business_id = p.business_id and ib.product_id = p.id), 0) as available_qty,
    (select pi.storage_path from public.product_images pi where pi.business_id = p.business_id and pi.product_id = p.id order by pi.is_primary desc, pi.sort_order asc limit 1) as primary_image_path
  from perm_check
  join matched m on true
  join public.products p on p.id = m.id
  left join public.categories c on c.id = p.category_id and c.business_id = p.business_id;
$function$
;

-- search_products_paginated
CREATE OR REPLACE FUNCTION public.search_products_paginated(p_business_id uuid, p_query text DEFAULT ''::text, p_category_id uuid DEFAULT NULL::uuid, p_include_archived boolean DEFAULT false, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, sku text, name text, description text, brand text, model text, category_id uuid, category_name text, unit_name text, sale_price numeric, reference_cost numeric, is_active boolean, physical_qty numeric, reserved_qty numeric, available_qty numeric, primary_image_path text, keywords text[], codes_count bigint, total_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$
;

-- set_inventory_minimum
CREATE OR REPLACE FUNCTION public.set_inventory_minimum(p_business_id uuid, p_warehouse_id uuid, p_product_id uuid, p_minimum_qty numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if not public.has_any_business_permission(p_business_id, array['inventory.adjust','settings.manage']) then
    raise exception 'No tienes permiso para configurar stock mínimo';
  end if;
  if p_minimum_qty is null or p_minimum_qty < 0 then
    raise exception 'El stock mínimo no puede ser negativo';
  end if;

  insert into public.inventory_balances(business_id, warehouse_id, product_id, minimum_qty)
  values (p_business_id, p_warehouse_id, p_product_id, p_minimum_qty)
  on conflict (warehouse_id, product_id) do update
    set minimum_qty = excluded.minimum_qty,
        updated_at = now();

  perform public.write_audit_log(
    p_business_id, 'inventory.minimum_updated', 'inventory_balance', p_product_id,
    null, jsonb_build_object('warehouse_id', p_warehouse_id, 'minimum_qty', p_minimum_qty), null
  );
end;
$function$
;

-- suggest_duplicate_products
CREATE OR REPLACE FUNCTION public.suggest_duplicate_products(p_business_id uuid, p_name text, p_brand text DEFAULT NULL::text, p_model text DEFAULT NULL::text, p_keywords text[] DEFAULT ARRAY[]::text[])
 RETURNS TABLE(product_id uuid, sku text, name text, brand text, model text, sale_price numeric, is_active boolean, score real)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with perm_check as (
    select 1
    where public.has_any_business_permission(p_business_id, array['products.read','products.write'])
  ),
  input as (
    select public.normalize_search_text(
      coalesce(p_name, '') || ' ' || coalesce(p_brand, '') || ' ' || coalesce(p_model, '')
    ) as q_full,
    public.normalize_search_text(p_name) as q_name
  )
  select
    p.id as product_id,
    p.sku,
    p.name,
    p.brand,
    p.model,
    p.sale_price,
    p.is_active,
    greatest(
      public.similarity(p.search_normalized, input.q_full),
      public.similarity(public.normalize_search_text(p.name), input.q_name),
      case
        when exists (
          select 1 from public.product_keywords pk
          where pk.business_id = p.business_id
            and pk.product_id = p.id
            and pk.keyword_normalized = any(
              select public.normalize_search_text(x) from unnest(coalesce(p_keywords, array[]::text[])) x
            )
        ) then 0.55::real
        else 0::real
      end
    ) as score
  from perm_check
  cross join input
  join public.products p on p.business_id = p_business_id
  where input.q_name <> ''
    and (
      p.search_normalized % input.q_full
      or public.normalize_search_text(p.name) ilike '%' || input.q_name || '%'
      or exists (
        select 1 from public.product_keywords pk
        where pk.business_id = p.business_id
          and pk.product_id = p.id
          and pk.keyword_normalized = any(
            select public.normalize_search_text(x) from unnest(coalesce(p_keywords, array[]::text[])) x
          )
      )
    )
  order by score desc, p.name asc
  limit 5;
$function$
;

-- transfer_inventory
CREATE OR REPLACE FUNCTION public.transfer_inventory(p_business_id uuid, p_from_warehouse_id uuid, p_to_warehouse_id uuid, p_product_id uuid, p_quantity numeric, p_reason text, p_idempotency_key text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_first_wh uuid;
  v_second_wh uuid;
  v_from public.inventory_balances%rowtype;
  v_to public.inventory_balances%rowtype;
  v_out_id uuid;
  v_new_to_avg numeric(14,4);
begin
  if not public.has_business_permission(p_business_id, 'inventory.transfer') then
    raise exception 'No tienes permiso para transferir entre almacenes';
  end if;
  if p_from_warehouse_id = p_to_warehouse_id then
    raise exception 'El almacén de origen y destino deben ser distintos';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'La cantidad a transferir debe ser mayor a cero';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'El motivo de la transferencia es obligatorio';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;

  select id into v_out_id
  from public.stock_movements
  where business_id = p_business_id and idempotency_key = p_idempotency_key || ':out';
  if v_out_id is not null then
    return v_out_id;
  end if;

  insert into public.inventory_balances(business_id, warehouse_id, product_id)
  values (p_business_id, p_from_warehouse_id, p_product_id),
         (p_business_id, p_to_warehouse_id, p_product_id)
  on conflict (warehouse_id, product_id) do nothing;

  -- Bloqueo en orden determinístico para evitar deadlocks
  v_first_wh := least(p_from_warehouse_id, p_to_warehouse_id);
  v_second_wh := greatest(p_from_warehouse_id, p_to_warehouse_id);

  perform 1 from public.inventory_balances
  where business_id = p_business_id and warehouse_id = v_first_wh and product_id = p_product_id
  for update;

  perform 1 from public.inventory_balances
  where business_id = p_business_id and warehouse_id = v_second_wh and product_id = p_product_id
  for update;

  select * into v_from from public.inventory_balances
  where business_id = p_business_id and warehouse_id = p_from_warehouse_id and product_id = p_product_id;

  select * into v_to from public.inventory_balances
  where business_id = p_business_id and warehouse_id = p_to_warehouse_id and product_id = p_product_id;

  if (v_from.physical_qty - v_from.reserved_qty) < p_quantity then
    raise exception 'Disponible insuficiente en almacén origen para transferir';
  end if;

  v_new_to_avg := case
    when (v_to.physical_qty + p_quantity) > 0 then
      round(((v_to.physical_qty * v_to.average_cost) + (p_quantity * v_from.average_cost)) / (v_to.physical_qty + p_quantity), 4)
    else v_from.average_cost
  end;

  insert into public.stock_movements(
    business_id, warehouse_id, product_id, movement_type, quantity_delta, reserved_delta,
    unit_cost, reference_type, reference_id, idempotency_key, reason, actor_id
  ) values (
    p_business_id, p_from_warehouse_id, p_product_id, 'transfer_out', -p_quantity, 0,
    v_from.average_cost, 'warehouse_transfer', p_to_warehouse_id, p_idempotency_key || ':out', trim(p_reason), auth.uid()
  )
  returning id into v_out_id;

  insert into public.stock_movements(
    business_id, warehouse_id, product_id, movement_type, quantity_delta, reserved_delta,
    unit_cost, reference_type, reference_id, idempotency_key, reason, actor_id
  ) values (
    p_business_id, p_to_warehouse_id, p_product_id, 'transfer_in', p_quantity, 0,
    v_from.average_cost, 'warehouse_transfer', v_out_id, p_idempotency_key || ':in', trim(p_reason), auth.uid()
  );

  update public.inventory_balances
     set physical_qty = physical_qty - p_quantity, updated_at = now()
   where business_id = p_business_id and warehouse_id = p_from_warehouse_id and product_id = p_product_id;

  update public.inventory_balances
     set physical_qty = physical_qty + p_quantity,
         average_cost = v_new_to_avg,
         updated_at = now()
   where business_id = p_business_id and warehouse_id = p_to_warehouse_id and product_id = p_product_id;

  perform public.write_audit_log(
    p_business_id, 'inventory.transferred', 'product', p_product_id,
    null,
    jsonb_build_object(
      'from_warehouse_id', p_from_warehouse_id,
      'to_warehouse_id', p_to_warehouse_id,
      'quantity', p_quantity,
      'reason', trim(p_reason)
    ),
    null
  );

  return v_out_id;
end;
$function$
;

-- upsert_category
CREATE OR REPLACE FUNCTION public.upsert_category(p_business_id uuid, p_category_id uuid DEFAULT NULL::uuid, p_name text DEFAULT ''::text, p_description text DEFAULT NULL::text, p_parent_id uuid DEFAULT NULL::uuid, p_is_active boolean DEFAULT true)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
begin
  if not public.has_business_permission(p_business_id, 'products.taxonomy.manage') then
    raise exception 'No tienes permiso para gestionar categorías';
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'El nombre de la categoría es obligatorio';
  end if;

  if p_category_id is null then
    insert into public.categories(business_id, parent_id, name, description, is_active)
    values (p_business_id, p_parent_id, trim(p_name), nullif(trim(coalesce(p_description,'')), ''), p_is_active)
    returning id into v_id;
  else
    update public.categories
       set parent_id = p_parent_id,
           name = trim(p_name),
           description = nullif(trim(coalesce(p_description,'')), ''),
           is_active = p_is_active
     where id = p_category_id and business_id = p_business_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Categoría no encontrada';
    end if;
  end if;

  perform public.write_audit_log(
    p_business_id, 'category.upserted', 'category', v_id,
    null, jsonb_build_object('name', trim(p_name), 'is_active', p_is_active), null
  );

  return v_id;
end;
$function$
;

-- upsert_supplier
CREATE OR REPLACE FUNCTION public.upsert_supplier(p_business_id uuid, p_supplier_id uuid DEFAULT NULL::uuid, p_name text DEFAULT ''::text, p_contact_name text DEFAULT NULL::text, p_phone text DEFAULT NULL::text, p_email text DEFAULT NULL::text, p_address text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_is_active boolean DEFAULT true)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
begin
  if not public.has_business_permission(p_business_id, 'purchases.write') then
    raise exception 'No tienes permiso para gestionar proveedores';
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'El nombre del proveedor es obligatorio';
  end if;

  if p_supplier_id is null then
    insert into public.suppliers(
      business_id, name, contact_name, phone, email, address, notes, is_active
    ) values (
      p_business_id, trim(p_name), p_contact_name, p_phone, p_email, p_address, p_notes, p_is_active
    )
    returning id into v_id;
  else
    update public.suppliers
       set name = trim(p_name),
           contact_name = p_contact_name,
           phone = p_phone,
           email = p_email,
           address = p_address,
           notes = p_notes,
           is_active = p_is_active
     where id = p_supplier_id and business_id = p_business_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Proveedor no encontrado';
    end if;
  end if;

  perform public.write_audit_log(
    p_business_id, 'supplier.upserted', 'supplier', v_id,
    null, jsonb_build_object('name', trim(p_name), 'is_active', p_is_active), null
  );

  return v_id;
end;
$function$
;
