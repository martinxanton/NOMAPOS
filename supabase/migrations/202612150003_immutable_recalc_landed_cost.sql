-- Recalcular inventory_balances.average_cost sin mutar stock_movements (libro inmutable)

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
  end loop;

  -- Recalcular average_cost en inventory_balances respetando inmutabilidad de stock_movements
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
             when coalesce(sum(ri.quantity_accepted), 0) > 0 then
               round(
                 sum(
                   ri.quantity_accepted
                   * case when pi.landed_unit_cost > 0 then pi.landed_unit_cost else pi.unit_cost end
                 ) / sum(ri.quantity_accepted),
                 4
               )
             else 0
           end
      into v_new_avg
      from public.receipt_items ri
      join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
      join public.shipment_items si on si.id = ri.shipment_item_id and si.business_id = ri.business_id
      join public.shipments sh on sh.id = si.shipment_id and sh.business_id = si.business_id
      join public.purchase_items pi on pi.id = si.purchase_item_id and pi.business_id = si.business_id
     where ri.business_id = p_business_id
       and sh.warehouse_id = v_affected_wh_prod.warehouse_id
       and pi.product_id = v_affected_wh_prod.product_id
       and r.status = 'accepted_closed'
       and ri.quantity_accepted > 0;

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
