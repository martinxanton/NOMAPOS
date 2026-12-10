-- BORRADOR HEREDADO. NO CERTIFICADO PARA PRODUCCION.
-- Revisar contra 05_estado_sql_y_seguridad.md y ejecutar pruebas antes de usar.

-- ============================================================================
-- SISTEMA DE GESTION DEL NEGOCIO - MIGRACION V2
-- PostgreSQL / Supabase | Moneda PEN | Zona horaria America/Lima
-- Aplicar DESPUES de supabase_schema_inicial_v1.sql en un proyecto NUEVO.
-- Esta migracion endurece relaciones/RLS y agrega funciones de arranque.
-- No ejecutar sobre datos reales sin backup y pruebas en staging.
-- ============================================================================

begin;

-- 1. Permisos iniciales
insert into public.permissions(code, description) values
 ('products.read','Consultar catalogo'), ('products.write','Crear y modificar catalogo'),
 ('inventory.read','Consultar inventario'), ('inventory.write','Registrar movimientos de inventario'),
 ('customers.read','Consultar clientes'), ('customers.write','Crear y modificar clientes'),
 ('orders.read','Consultar pedidos'), ('orders.write','Crear y gestionar pedidos'),
 ('purchases.read','Consultar compras'), ('purchases.write','Gestionar compras y recepciones'),
 ('finance.read','Consultar caja y finanzas'), ('finance.write','Registrar pagos y movimientos financieros'),
 ('reports.read','Consultar reportes'), ('settings.manage','Administrar configuracion del negocio'),
 ('team.manage','Administrar miembros y permisos'), ('notifications.read','Consultar notificaciones'),
 ('audit.read','Consultar auditoria')
on conflict (code) do nothing;

-- 2. Claves compuestas para impedir referencias entre negocios
alter table public.purchase_items
  add constraint purchase_items_id_business_uq unique (id, business_id);
alter table public.shipments
  add constraint shipments_id_business_uq unique (id, business_id);
alter table public.receipts
  add constraint receipts_id_business_uq unique (id, business_id);
alter table public.shipment_items
  add constraint shipment_items_id_business_uq unique (id, business_id);
alter table public.sale_items
  add constraint sale_items_id_business_uq unique (id, business_id);

alter table public.shipment_items
  drop constraint if exists shipment_items_shipment_id_fkey,
  drop constraint if exists shipment_items_purchase_item_id_fkey;
alter table public.shipment_items
  add constraint shipment_items_shipment_business_fk
    foreign key (shipment_id, business_id) references public.shipments(id, business_id),
  add constraint shipment_items_purchase_item_business_fk
    foreign key (purchase_item_id, business_id) references public.purchase_items(id, business_id);

alter table public.receipts
  drop constraint if exists receipts_shipment_id_fkey;
alter table public.receipts
  add constraint receipts_shipment_business_fk
    foreign key (shipment_id, business_id) references public.shipments(id, business_id);

alter table public.receipt_items
  add constraint receipt_items_receipt_business_fk
    foreign key (receipt_id, business_id) references public.receipts(id, business_id),
  add constraint receipt_items_shipment_item_business_fk
    foreign key (shipment_item_id, business_id) references public.shipment_items(id, business_id);

alter table public.sale_items
  drop constraint if exists sale_items_sale_id_fkey,
  drop constraint if exists sale_items_order_item_id_fkey;
alter table public.sale_items
  add constraint sale_items_sale_business_fk
    foreign key (sale_id, business_id) references public.sales(id, business_id),
  add constraint sale_items_order_item_business_fk
    foreign key (order_item_id, business_id) references public.order_items(id, business_id);

alter table public.sales
  add constraint sales_id_business_uq unique (id, business_id);

alter table public.sales_returns
  add constraint sales_returns_sale_business_fk
    foreign key (sale_id, business_id) references public.sales(id, business_id),
  add constraint sales_returns_sale_item_business_fk
    foreign key (sale_item_id, business_id) references public.sale_items(id, business_id);

alter table public.order_items
  add constraint order_items_id_business_uq unique (id, business_id);

alter table public.stock_reservations
  drop constraint if exists stock_reservations_order_item_fk;
alter table public.stock_reservations
  add constraint stock_reservations_order_item_business_fk
    foreign key (order_item_id, business_id) references public.order_items(id, business_id);

create unique index if not exists uq_order_reschedules_one_per_order
  on public.order_reschedules(order_id);

-- Campos para operación y consistencia
alter table public.orders
  add column if not exists deposit_confirmed_at timestamptz,
  add column if not exists reservation_started_at timestamptz,
  add column if not exists completed_by uuid references public.profiles(id);

alter table public.stock_reservations
  add column if not exists created_by uuid references public.profiles(id),
  add column if not exists idempotency_key text;
create unique index if not exists uq_stock_reservations_idempotency
  on public.stock_reservations(business_id, idempotency_key)
  where idempotency_key is not null;

-- 3. Helpers de autorización. SECURITY DEFINER con search_path fijo.
create or replace function public.is_business_member(p_business_id uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.memberships m
    where m.business_id = p_business_id
      and m.user_id = auth.uid()
      and m.status = 'active'
  );
$$;

create or replace function public.has_business_permission(p_business_id uuid, p_permission text)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id and mr.business_id = m.business_id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id
    where m.business_id = p_business_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and p.code = p_permission
  );
$$;

revoke all on function public.is_business_member(uuid) from public;
revoke all on function public.has_business_permission(uuid,text) from public;
grant execute on function public.is_business_member(uuid) to authenticated;
grant execute on function public.has_business_permission(uuid,text) to authenticated;

-- 4. RLS por tabla y permiso. Lectura para miembros; escritura según permiso.
-- Las tablas de autorización se protegen aparte.
do $$
declare
  t text;
  perm text;
  write_perm text;
  business_tables text[] := array[
    'categories','products','product_codes','product_keywords','product_images',
    'suppliers','warehouses','inventory_balances','stock_movements','stock_reservations',
    'customers','customer_addresses','delivery_points',
    'orders','order_items','order_status_history','order_reschedules',
    'cash_accounts','order_payments','cash_movements','capital_contributions',
    'capital_returns','expenses','withdrawals','cash_closings',
    'purchases','purchase_items','shipments','shipment_items','receipts','receipt_items',
    'sales','sale_items','sales_returns','business_settings','notifications','audit_logs'
  ];
begin
  foreach t in array business_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists member_select on public.%I', t);
    execute format('drop policy if exists permission_insert on public.%I', t);
    execute format('drop policy if exists permission_update on public.%I', t);
    execute format('drop policy if exists permission_delete on public.%I', t);

    perm := case
      when t in ('categories','products','product_codes','product_keywords','product_images') then 'products'
      when t in ('warehouses','inventory_balances','stock_movements','stock_reservations') then 'inventory'
      when t in ('customers','customer_addresses','delivery_points') then 'customers'
      when t in ('orders','order_items','order_status_history','order_reschedules') then 'orders'
      when t in ('suppliers','purchases','purchase_items','shipments','shipment_items','receipts','receipt_items') then 'purchases'
      when t in ('cash_accounts','order_payments','cash_movements','capital_contributions','capital_returns','expenses','withdrawals','cash_closings') then 'finance'
      when t = 'notifications' then 'notifications'
      when t = 'audit_logs' then 'audit'
      when t = 'business_settings' then 'settings'
      else 'products'
    end;
    write_perm := case when perm = 'notifications' then 'notifications.read'
                       when perm = 'audit' then 'audit.read'
                       when perm = 'settings' then 'settings.manage'
                       else perm || '.write' end;

    execute format(
      'create policy member_select on public.%I for select to authenticated using (public.is_business_member(business_id) and (public.has_business_permission(business_id, %L) or public.has_business_permission(business_id, %L)))',
      t, perm || '.read', write_perm
    );
    -- Auditoria y notificaciones no se modifican directamente desde el navegador.
    if t not in ('notifications','audit_logs') then
      execute format(
        'create policy permission_insert on public.%I for insert to authenticated with check (public.has_business_permission(business_id, %L))',
        t, write_perm
      );
      execute format(
        'create policy permission_update on public.%I for update to authenticated using (public.has_business_permission(business_id, %L)) with check (public.has_business_permission(business_id, %L))',
        t, write_perm, write_perm
      );
      execute format(
        'create policy permission_delete on public.%I for delete to authenticated using (public.has_business_permission(business_id, %L))',
        t, write_perm
      );
    end if;
  end loop;
end $$;

-- businesses: solo miembros activos pueden consultar su negocio;
-- la edicion de datos generales requiere settings.manage.
alter table public.businesses enable row level security;
drop policy if exists businesses_member_select on public.businesses;
drop policy if exists businesses_manage_update on public.businesses;
create policy businesses_member_select on public.businesses for select to authenticated
  using (public.is_business_member(id));
create policy businesses_manage_update on public.businesses for update to authenticated
  using (public.has_business_permission(id,'settings.manage'))
  with check (public.has_business_permission(id,'settings.manage'));

-- profiles: cada usuario solo consulta/edita su propio perfil.
alter table public.profiles enable row level security;
drop policy if exists profile_self_select on public.profiles;
drop policy if exists profile_self_update on public.profiles;
drop policy if exists profile_self_insert on public.profiles;
create policy profile_self_select on public.profiles for select to authenticated using (id = auth.uid());
create policy profile_self_insert on public.profiles for insert to authenticated with check (id = auth.uid());
create policy profile_self_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- permissions: catálogo global legible para usuarios autenticados.
alter table public.permissions enable row level security;
drop policy if exists permissions_authenticated_read on public.permissions;
create policy permissions_authenticated_read on public.permissions for select to authenticated using (true);

-- memberships y roles: lectura restringida al negocio; cambios solo team.manage.
alter table public.memberships enable row level security;
drop policy if exists memberships_select on public.memberships;
drop policy if exists memberships_write on public.memberships;
create policy memberships_select on public.memberships for select to authenticated
  using (public.is_business_member(business_id) or user_id = auth.uid());
create policy memberships_write on public.memberships for all to authenticated
  using (public.has_business_permission(business_id,'team.manage'))
  with check (public.has_business_permission(business_id,'team.manage'));

alter table public.roles enable row level security;
drop policy if exists roles_select on public.roles;
drop policy if exists roles_write on public.roles;
create policy roles_select on public.roles for select to authenticated using (public.is_business_member(business_id));
create policy roles_write on public.roles for all to authenticated
  using (public.has_business_permission(business_id,'team.manage'))
  with check (public.has_business_permission(business_id,'team.manage'));

alter table public.role_permissions enable row level security;
drop policy if exists role_permissions_select on public.role_permissions;
drop policy if exists role_permissions_write on public.role_permissions;
create policy role_permissions_select on public.role_permissions for select to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id and public.is_business_member(r.business_id)));
create policy role_permissions_write on public.role_permissions for all to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id and public.has_business_permission(r.business_id,'team.manage')))
  with check (exists (select 1 from public.roles r where r.id = role_id and public.has_business_permission(r.business_id,'team.manage')));

alter table public.membership_roles enable row level security;
drop policy if exists membership_roles_select on public.membership_roles;
drop policy if exists membership_roles_write on public.membership_roles;
create policy membership_roles_select on public.membership_roles for select to authenticated
  using (public.is_business_member(business_id));
create policy membership_roles_write on public.membership_roles for all to authenticated
  using (public.has_business_permission(business_id,'team.manage'))
  with check (public.has_business_permission(business_id,'team.manage'));

-- 5. Trigger updated_at
create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

do $$
declare r record;
begin
  for r in
    select table_schema, table_name
    from information_schema.columns
    where table_schema='public' and column_name='updated_at'
  loop
    execute format('drop trigger if exists trg_set_updated_at on %I.%I', r.table_schema, r.table_name);
    execute format('create trigger trg_set_updated_at before update on %I.%I for each row execute function public.set_updated_at()', r.table_schema, r.table_name);
  end loop;
end $$;

-- 6. Alta inicial del negocio. Crea empresa, propietario, rol completo,
-- almacén principal y caja. Ejecutar desde sesión autenticada.
create or replace function public.create_business(p_name text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_business uuid;
  v_membership uuid;
  v_role uuid;
  v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'Debes iniciar sesion'; end if;
  if nullif(trim(p_name),'') is null then raise exception 'Nombre de negocio obligatorio'; end if;
  insert into public.profiles(id) values (v_user) on conflict (id) do nothing;
  insert into public.businesses(name) values (trim(p_name)) returning id into v_business;
  insert into public.memberships(business_id,user_id,status,joined_at)
    values (v_business,v_user,'active',now()) returning id into v_membership;

  insert into public.roles(business_id,name,description,is_system)
    values (v_business,'Propietario','Acceso completo inicial',true) returning id into v_role;

  insert into public.role_permissions(role_id,permission_id)
    select v_role,id from public.permissions;

  insert into public.membership_roles(membership_id,business_id,role_id)
    values (v_membership,v_business,v_role);

  insert into public.warehouses(business_id,name,is_default)
    values (v_business,'Almacen principal',true);
  insert into public.cash_accounts(business_id,name,account_type)
    values (v_business,'Efectivo','cash'),
           (v_business,'Yape','yape'),
           (v_business,'Plin','plin'),
           (v_business,'Transferencia bancaria','bank');

  return v_business;
end;
$$;
revoke all on function public.create_business(text) from public;
grant execute on function public.create_business(text) to authenticated;

-- 7. Registrar pago de pedido en una transaccion: pago + caja + estado.
-- El anticipo de S/5 se exige UNA vez por pedido, no por linea/producto.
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
  v_paid numeric(14,2);
begin
  if not public.has_business_permission(p_business_id,'finance.write') then
    raise exception 'No tienes permiso para registrar pagos';
  end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Importe invalido'; end if;
  if nullif(trim(p_idempotency_key),'') is null then raise exception 'Idempotency key obligatoria'; end if;

  select * into v_order from public.orders
   where id=p_order_id and business_id=p_business_id for update;
  if not found then raise exception 'Pedido no encontrado'; end if;
  if v_order.status in ('cancelled','expired') then raise exception 'No se puede cobrar un pedido cancelado o vencido'; end if;

  if exists (select 1 from public.order_payments where business_id=p_business_id and idempotency_key=p_idempotency_key) then
    select id into v_payment_id from public.order_payments
     where business_id=p_business_id and idempotency_key=p_idempotency_key;
    return v_payment_id;
  end if;

  select coalesce(sum(amount),0) into v_paid from public.order_payments
   where business_id=p_business_id and order_id=p_order_id;
  if v_paid + p_amount > v_order.total then raise exception 'El pago supera el saldo del pedido'; end if;

  insert into public.order_payments(
    business_id,order_id,cash_account_id,amount,payment_method,reference_code,
    received_by,idempotency_key
  ) values (
    p_business_id,p_order_id,p_cash_account_id,p_amount,trim(p_payment_method),
    p_reference_code,auth.uid(),p_idempotency_key
  ) returning id into v_payment_id;

  insert into public.cash_movements(
    business_id,cash_account_id,direction,movement_type,amount,
    reference_type,reference_id,idempotency_key,description,actor_id
  ) values (
    p_business_id,p_cash_account_id,'in','order_payment',p_amount,
    'order_payment',v_payment_id,'payment:'||p_idempotency_key,
    'Pago de pedido '||v_order.order_number,auth.uid()
  );

  v_paid := v_paid + p_amount;
  update public.orders
     set payment_status = case
       when v_paid = total then 'paid'
       when v_paid > 0 then 'partial'
       else 'unpaid' end,
         status = case
           when status='pending_deposit' and v_paid >= deposit_required then 'reserved'
           else status end,
         deposit_confirmed_at = case
           when deposit_confirmed_at is null and v_paid >= deposit_required then now()
           else deposit_confirmed_at end,
         reservation_started_at = case
           when reservation_started_at is null and v_paid >= deposit_required then now()
           else reservation_started_at end,
         reservation_expires_at = case
           when reservation_expires_at is null and v_paid >= deposit_required then now() + interval '48 hours'
           else reservation_expires_at end
   where id=p_order_id and business_id=p_business_id;

  return v_payment_id;
end;
$$;
revoke all on function public.record_order_payment(uuid,uuid,uuid,numeric,text,text,text) from public;
grant execute on function public.record_order_payment(uuid,uuid,uuid,numeric,text,text,text) to authenticated;

-- 8. Ajuste de inventario auditado. No permite saldo fisico negativo.
create or replace function public.adjust_inventory(
  p_business_id uuid,
  p_warehouse_id uuid,
  p_product_id uuid,
  p_quantity_delta numeric,
  p_reason text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_physical numeric(14,3);
  v_id uuid;
begin
  if not public.has_business_permission(p_business_id,'inventory.write') then
    raise exception 'No tienes permiso para modificar inventario';
  end if;
  if p_quantity_delta = 0 then raise exception 'El ajuste no puede ser cero'; end if;
  if nullif(trim(p_reason),'') is null then raise exception 'El motivo del ajuste es obligatorio'; end if;
  if nullif(trim(p_idempotency_key),'') is null then raise exception 'Idempotency key obligatoria'; end if;

  if exists (select 1 from public.stock_movements where business_id=p_business_id and idempotency_key=p_idempotency_key) then
    select id into v_id from public.stock_movements where business_id=p_business_id and idempotency_key=p_idempotency_key;
    return v_id;
  end if;

  insert into public.inventory_balances(business_id,warehouse_id,product_id)
    values (p_business_id,p_warehouse_id,p_product_id)
    on conflict (warehouse_id,product_id) do nothing;

  select physical_qty into v_physical from public.inventory_balances
   where business_id=p_business_id and warehouse_id=p_warehouse_id and product_id=p_product_id
   for update;
  if v_physical + p_quantity_delta < 0 then raise exception 'El ajuste produciria inventario fisico negativo'; end if;

  insert into public.stock_movements(
    business_id,warehouse_id,product_id,movement_type,quantity_delta,
    reason,actor_id,idempotency_key
  ) values (
    p_business_id,p_warehouse_id,p_product_id,'adjustment',p_quantity_delta,
    trim(p_reason),auth.uid(),p_idempotency_key
  ) returning id into v_id;

  update public.inventory_balances
     set physical_qty=physical_qty+p_quantity_delta, updated_at=now()
   where business_id=p_business_id and warehouse_id=p_warehouse_id and product_id=p_product_id;

  return v_id;
end;
$$;
revoke all on function public.adjust_inventory(uuid,uuid,uuid,numeric,text,text) from public;
grant execute on function public.adjust_inventory(uuid,uuid,uuid,numeric,text,text) to authenticated;

-- 9. Reserva de stock para una linea de pedido. Disponible = fisico - reservado.
create or replace function public.reserve_order_item(
  p_business_id uuid,
  p_order_item_id uuid,
  p_warehouse_id uuid,
  p_quantity numeric,
  p_expires_at timestamptz default null,
  p_idempotency_key text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item public.order_items%rowtype;
  v_order public.orders%rowtype;
  v_available numeric(14,3);
  v_reservation uuid;
begin
  if not public.has_business_permission(p_business_id,'inventory.write') then
    raise exception 'No tienes permiso para reservar inventario';
  end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Cantidad invalida'; end if;
  if nullif(trim(p_idempotency_key),'') is null then raise exception 'Idempotency key obligatoria'; end if;
  select id into v_reservation from public.stock_reservations
   where business_id=p_business_id and idempotency_key=p_idempotency_key;
  if v_reservation is not null then return v_reservation; end if;

  select * into v_item from public.order_items
   where id=p_order_item_id and business_id=p_business_id;
  if not found or v_item.product_id is null then raise exception 'Linea de pedido o producto invalido'; end if;

  select * into v_order from public.orders
   where id=v_item.order_id and business_id=p_business_id for update;
  if v_order.status not in ('reserved','preparing') then
    raise exception 'El pedido debe tener anticipo confirmado antes de reservar stock';
  end if;
  if v_order.reservation_expires_at is not null and v_order.reservation_expires_at <= now() then
    raise exception 'La reserva del pedido ya vencio';
  end if;

  insert into public.inventory_balances(business_id,warehouse_id,product_id)
    values (p_business_id,p_warehouse_id,v_item.product_id)
    on conflict (warehouse_id,product_id) do nothing;

  select physical_qty-reserved_qty into v_available
   from public.inventory_balances
   where business_id=p_business_id and warehouse_id=p_warehouse_id and product_id=v_item.product_id
   for update;
  if v_available < p_quantity then raise exception 'Stock disponible insuficiente'; end if;

  insert into public.stock_reservations(
    business_id,order_item_id,warehouse_id,product_id,quantity,status,expires_at,created_by,idempotency_key
  ) values (
    p_business_id,p_order_item_id,p_warehouse_id,v_item.product_id,p_quantity,'active',
    coalesce(p_expires_at,v_order.reservation_expires_at),auth.uid(),p_idempotency_key
  ) returning id into v_reservation;

  insert into public.stock_movements(
    business_id,warehouse_id,product_id,movement_type,quantity_delta,reserved_delta,
    reference_type,reference_id,actor_id
  ) values (
    p_business_id,p_warehouse_id,v_item.product_id,'reservation',0,p_quantity,
    'stock_reservation',v_reservation,auth.uid()
  );

  update public.inventory_balances
     set reserved_qty=reserved_qty+p_quantity, updated_at=now()
   where business_id=p_business_id and warehouse_id=p_warehouse_id and product_id=v_item.product_id;

  return v_reservation;
end;
$$;
revoke all on function public.reserve_order_item(uuid,uuid,uuid,numeric,timestamptz,text) from public;
grant execute on function public.reserve_order_item(uuid,uuid,uuid,numeric,timestamptz,text) to authenticated;

-- 10. Vista segura para saldo de inventario (disponible calculado).
create or replace view public.v_inventory_available
with (security_invoker = true) as
select business_id, warehouse_id, product_id,
       physical_qty, reserved_qty,
       physical_qty-reserved_qty as available_qty,
       minimum_qty,
       case when physical_qty-reserved_qty <= 0 then 'out_of_stock'
            when physical_qty-reserved_qty <= minimum_qty then 'low_stock'
            else 'available' end as availability_status
from public.inventory_balances;

grant select on public.v_inventory_available to authenticated;

commit;

-- IMPORTANTE:
-- * Esta migracion asume que el esquema v1 fue aplicado en un proyecto Supabase nuevo.
-- * La membresia inicial/rol se crea con select public.create_business('Nombre').
-- * El anticipo se almacena una vez en orders.deposit_required (default S/5), nunca en order_items.
-- * record_order_payment inicia la reserva de 48 h al alcanzar el anticipo requerido.
-- * La reserva fisica por linea se ejecuta con reserve_order_item.
-- * La entrega/venta, recepcion de compras, devoluciones, cierre de caja, cambios de roles
--   y politica de reembolso necesitan sus RPC dedicadas y pruebas antes de operar dinero real.
-- * No conceder service_role al navegador. RLS no sustituye validacion de negocio en RPC.
