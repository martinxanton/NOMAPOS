-- ============================================================
-- Historial automático de precio de venta y costo por producto
-- ============================================================

create table if not exists public.product_price_history (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  product_id uuid not null,
  source text not null check (source in ('catalog_create', 'catalog_update', 'purchase_receipt')),
  sale_price numeric(14,2) not null check (sale_price >= 0),
  cost_value numeric(14,4) not null check (cost_value >= 0),
  previous_sale_price numeric(14,2),
  previous_cost_value numeric(14,4),
  reference_id uuid,
  notes text,
  actor_id uuid references public.profiles(id),
  recorded_at timestamptz not null default now(),
  foreign key (product_id, business_id)
    references public.products(id, business_id)
    on delete cascade
);

create index if not exists idx_product_price_history_lookup
  on public.product_price_history (business_id, product_id, recorded_at desc);

alter table public.product_price_history enable row level security;

drop policy if exists "product_price_history_select" on public.product_price_history;
create policy "product_price_history_select"
  on public.product_price_history
  for select
  to authenticated
  using (public.has_business_permission(business_id, 'products.read'));

-- Trigger 1: registrar creación o cambios de precio/costo en catálogo
create or replace function public.log_product_catalog_price_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.product_price_history (
      business_id,
      product_id,
      source,
      sale_price,
      cost_value,
      previous_sale_price,
      previous_cost_value,
      notes,
      actor_id,
      recorded_at
    ) values (
      new.business_id,
      new.id,
      'catalog_create',
      new.sale_price,
      new.reference_cost,
      null,
      null,
      'Registro inicial en catálogo',
      coalesce(new.created_by, auth.uid()),
      coalesce(new.created_at, now())
    );
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if (new.sale_price is distinct from old.sale_price)
       or (new.reference_cost is distinct from old.reference_cost) then
      insert into public.product_price_history (
        business_id,
        product_id,
        source,
        sale_price,
        cost_value,
        previous_sale_price,
        previous_cost_value,
        notes,
        actor_id,
        recorded_at
      ) values (
        new.business_id,
        new.id,
        'catalog_update',
        new.sale_price,
        new.reference_cost,
        old.sale_price,
        old.reference_cost,
        case
          when new.sale_price is distinct from old.sale_price
           and new.reference_cost is distinct from old.reference_cost
            then 'Actualización de precio de venta y costo de referencia'
          when new.sale_price is distinct from old.sale_price
            then 'Actualización de precio de venta'
          else 'Actualización de costo de referencia'
        end,
        coalesce(new.updated_by, auth.uid()),
        now()
      );
    end if;
    return new;
  end if;

  return new;
end;
$$;

revoke all on function public.log_product_catalog_price_change() from public, anon, authenticated;

drop trigger if exists trg_products_price_history on public.products;
create trigger trg_products_price_history
  after insert or update of sale_price, reference_cost on public.products
  for each row
  execute function public.log_product_catalog_price_change();

-- Trigger 2: registrar costo real cada vez que ingresa mercadería por recepción de compra
create or replace function public.log_purchase_receipt_cost_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sale_price numeric(14,2);
  v_prev_cost numeric(14,4);
begin
  if new.movement_type <> 'purchase_receipt' or new.unit_cost is null then
    return new;
  end if;

  select p.sale_price
    into v_sale_price
    from public.products p
   where p.id = new.product_id
     and p.business_id = new.business_id;

  select h.cost_value
    into v_prev_cost
    from public.product_price_history h
   where h.business_id = new.business_id
     and h.product_id = new.product_id
   order by h.recorded_at desc
   limit 1;

  insert into public.product_price_history (
    business_id,
    product_id,
    source,
    sale_price,
    cost_value,
    previous_sale_price,
    previous_cost_value,
    reference_id,
    notes,
    actor_id,
    recorded_at
  ) values (
    new.business_id,
    new.product_id,
    'purchase_receipt',
    coalesce(v_sale_price, 0),
    new.unit_cost,
    coalesce(v_sale_price, 0),
    v_prev_cost,
    new.reference_id,
    coalesce(new.reason, 'Ingreso por recepción de compra'),
    coalesce(new.actor_id, auth.uid()),
    coalesce(new.created_at, now())
  );

  return new;
end;
$$;

revoke all on function public.log_purchase_receipt_cost_change() from public, anon, authenticated;

drop trigger if exists trg_stock_movements_cost_history on public.stock_movements;
create trigger trg_stock_movements_cost_history
  after insert on public.stock_movements
  for each row
  execute function public.log_purchase_receipt_cost_change();

-- Backfill inicial para productos existentes sin historial todavía
insert into public.product_price_history (
  business_id,
  product_id,
  source,
  sale_price,
  cost_value,
  notes,
  actor_id,
  recorded_at
)
select
  p.business_id,
  p.id,
  'catalog_create',
  p.sale_price,
  p.reference_cost,
  'Registro inicial en catálogo',
  p.created_by,
  p.created_at
from public.products p
where not exists (
  select 1
  from public.product_price_history h
  where h.business_id = p.business_id
    and h.product_id = p.id
);

-- RPC para consultar historial cronológico de un producto
create or replace function public.get_product_price_history(
  p_business_id uuid,
  p_product_id uuid,
  p_limit integer default 60
)
returns table (
  id uuid,
  source text,
  sale_price numeric,
  cost_value numeric,
  previous_sale_price numeric,
  previous_cost_value numeric,
  margin_amount numeric,
  margin_pct numeric,
  notes text,
  recorded_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 60), 200));
begin
  if not public.has_business_permission(p_business_id, 'products.read') then
    raise exception 'Sin permiso para consultar historial de precios' using errcode = '42501';
  end if;

  return query
  with latest as (
    select
      h.id,
      h.source,
      h.sale_price,
      h.cost_value,
      h.previous_sale_price,
      h.previous_cost_value,
      h.notes,
      h.recorded_at
    from public.product_price_history h
    where h.business_id = p_business_id
      and h.product_id = p_product_id
    order by h.recorded_at desc
    limit v_limit
  )
  select
    l.id,
    l.source,
    l.sale_price,
    l.cost_value,
    l.previous_sale_price,
    l.previous_cost_value,
    round((l.sale_price - l.cost_value)::numeric, 2) as margin_amount,
    case
      when l.sale_price > 0 then round((((l.sale_price - l.cost_value) / l.sale_price) * 100)::numeric, 2)
      else 0::numeric
    end as margin_pct,
    l.notes,
    l.recorded_at
  from latest l
  order by l.recorded_at asc;
end;
$$;

revoke all on function public.get_product_price_history(uuid, uuid, integer) from public, anon;
grant execute on function public.get_product_price_history(uuid, uuid, integer) to authenticated;
