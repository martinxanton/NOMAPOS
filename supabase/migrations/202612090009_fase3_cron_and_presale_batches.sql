-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO (NOMA) - MIGRACIÓN 0009 (FASE 3)
-- Consulta de lotes recibidos asignables a preventas y job programado 48h
-- ============================================================================

create or replace function public.list_allocatable_receipt_items(p_business_id uuid)
returns table (
  receipt_item_id uuid,
  receipt_number text,
  purchase_number text,
  product_id uuid,
  sku text,
  product_name text,
  warehouse_id uuid,
  warehouse_name text,
  quantity_accepted numeric,
  quantity_allocated numeric,
  remaining_allocatable numeric,
  warehouse_available numeric,
  closed_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with perm_check as (
    select 1 where public.has_any_business_permission(p_business_id, array['orders.read','purchases.read','receipts.write'])
  ),
  calc as (
    select
      ri.id as receipt_item_id,
      r.receipt_number,
      pu.purchase_number,
      pi.product_id,
      p.sku,
      p.name as product_name,
      sh.warehouse_id,
      w.name as warehouse_name,
      ri.quantity_accepted,
      coalesce((select sum(pa.quantity) from public.presale_allocations pa
                where pa.business_id = ri.business_id and pa.receipt_item_id = ri.id), 0) as quantity_allocated,
      coalesce((select ib.physical_qty - ib.reserved_qty from public.inventory_balances ib
                where ib.business_id = ri.business_id and ib.warehouse_id = sh.warehouse_id and ib.product_id = pi.product_id), 0) as warehouse_available,
      r.closed_at
    from perm_check
    join public.receipt_items ri on ri.business_id = p_business_id
    join public.receipts r on r.id = ri.receipt_id and r.business_id = ri.business_id
    join public.shipments sh on sh.id = r.shipment_id and sh.business_id = r.business_id
    join public.purchases pu on pu.id = sh.purchase_id and pu.business_id = sh.business_id
    join public.warehouses w on w.id = sh.warehouse_id and w.business_id = sh.business_id
    join public.shipment_items si on si.id = ri.shipment_item_id and si.business_id = ri.business_id
    join public.purchase_items pi on pi.id = si.purchase_item_id and pi.business_id = si.business_id
    join public.products p on p.id = pi.product_id and p.business_id = pi.business_id
    where r.status = 'accepted_closed'
      and ri.quantity_accepted > 0
  )
  select
    c.receipt_item_id,
    c.receipt_number,
    c.purchase_number,
    c.product_id,
    c.sku,
    c.product_name,
    c.warehouse_id,
    c.warehouse_name,
    c.quantity_accepted,
    c.quantity_allocated,
    greatest(0, c.quantity_accepted - c.quantity_allocated) as remaining_allocatable,
    c.warehouse_available,
    c.closed_at
  from calc c
  where (c.quantity_accepted - c.quantity_allocated) > 0
    and c.warehouse_available > 0
  order by c.closed_at desc;
$$;

revoke all on function public.list_allocatable_receipt_items(uuid) from public, anon;
grant execute on function public.list_allocatable_receipt_items(uuid) to authenticated;

-- Programar job idempotente de expiración cada 5 minutos si pg_cron está disponible
do $$
begin
  create extension if not exists pg_cron with schema extensions;
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if not exists (select 1 from cron.job where jobname = 'noma_expire_reservations_48h') then
      perform cron.schedule(
        'noma_expire_reservations_48h',
        '*/5 * * * *',
        'select public.expire_overdue_reservations(null);'
      );
    end if;
  end if;
exception when others then
  -- Si pg_cron no permite creación en este plan/entorno, no bloquear migración
  raise notice 'pg_cron omitido: %', sqlerrm;
end $$;
