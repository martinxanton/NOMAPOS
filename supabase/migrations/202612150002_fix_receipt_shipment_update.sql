-- Corrección en save_or_confirm_receipt: shipments no tiene columna received_at
-- y conservar la verificación de discrepancias resueltas (supplier_credit, accepted_shortage, returned_to_supplier).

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
    where pi.business_id = p_business_id
      and pi.purchase_id = v_purchase.id
      and coalesce((
        select sum(ri.quantity_accepted) from public.receipt_items ri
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

  perform public.write_audit_log(
    p_business_id, 'receipt.closed', 'receipt', v_receipt_id,
    null, jsonb_build_object('shipment_id', v_ship.id, 'has_differences', v_has_diff), null
  );

  return v_receipt_id;
end;
$$;

revoke all on function public.save_or_confirm_receipt(uuid, uuid, uuid, boolean, text, jsonb, text) from public, anon;
grant execute on function public.save_or_confirm_receipt(uuid, uuid, uuid, boolean, text, jsonb, text) to authenticated;
