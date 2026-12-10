-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO (NOMA) - MIGRACIÓN 0002
-- Permisos granulares (03_matriz_permisos.md), RLS estricto, inmutabilidad
-- y Storage privado por business_id.
-- ============================================================================

-- 1. Catálogo completo de permisos granulares (mapeo 1:1 con 03_matriz_permisos.md)
insert into public.permissions(code, module, description) values
  ('dashboard.view',           'dashboard',     'Ver dashboard operativo'),
  ('reports.sensitive.view',   'reports',       'Ver reportes financieros sensibles'),
  ('products.read',            'catalog',       'Ver catálogo'),
  ('products.write',           'catalog',       'Crear, editar y archivar productos'),
  ('products.taxonomy.manage', 'catalog',       'Gestionar categorías y códigos'),
  ('inventory.read',           'inventory',     'Ver inventario y movimientos'),
  ('inventory.adjust',         'inventory',     'Ajustar inventario con motivo'),
  ('inventory.transfer',       'inventory',     'Transferir inventario entre almacenes'),
  ('purchases.read',           'purchases',     'Ver compras, proveedores y recepciones'),
  ('purchases.write',          'purchases',     'Crear compras y gestionar proveedores'),
  ('shipments.write',          'shipments',     'Registrar preparación y envío'),
  ('receipts.write',           'receipts',      'Contar y cerrar recepción'),
  ('receipts.discrepancies',   'receipts',      'Gestionar discrepancias de recepción'),
  ('customers.read',           'customers',     'Ver clientes'),
  ('customers.write',          'customers',     'Crear y editar clientes'),
  ('orders.read',              'orders',        'Ver pedidos'),
  ('orders.create',            'orders',        'Crear pedidos'),
  ('orders.payment.record',    'orders',        'Registrar pagos de clientes'),
  ('orders.reschedule_cancel', 'orders',        'Reprogramar o cancelar pedidos'),
  ('orders.prepare',           'orders',        'Preparar pedidos y marcar listo'),
  ('orders.deliver',           'orders',        'Confirmar entrega y generar venta'),
  ('sales.read',               'sales',         'Ver ventas y devoluciones'),
  ('returns.create',           'returns',       'Registrar devolución e inspección'),
  ('refunds.authorize',        'refunds',       'Autorizar reembolso financiero'),
  ('cash.read',                'finance',       'Ver caja operativa y movimientos'),
  ('expenses.write',           'finance',       'Registrar gastos operativos y retiros'),
  ('capital.manage',           'finance',       'Registrar aportes y devoluciones de capital'),
  ('supplier_payments.write',  'finance',       'Registrar pagos a proveedores'),
  ('cash.close',               'finance',       'Cerrar caja'),
  ('team.users.manage',        'admin',         'Gestionar usuarios y membresías'),
  ('team.roles.manage',        'admin',         'Gestionar roles y permisos'),
  ('audit.read',               'admin',         'Ver registro de auditoría'),
  ('settings.manage',          'admin',         'Configurar empresa, almacenes y métodos'),
  ('notifications.read',       'notifications', 'Consultar y gestionar notificaciones propias')
on conflict (code) do update
  set module = excluded.module,
      description = excluded.description;

-- 2. Funciones auxiliares de seguridad y parsing
create or replace function public.try_parse_uuid(p_text text)
returns uuid
language plpgsql
immutable
as $$
begin
  return p_text::uuid;
exception when others then
  return null;
end;
$$;

create or replace function public.is_business_member(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.memberships m
    join public.businesses b on b.id = m.business_id
    where m.business_id = p_business_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and b.is_active = true
  );
$$;

create or replace function public.is_business_owner(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id and mr.business_id = m.business_id
    join public.roles r on r.id = mr.role_id and r.business_id = mr.business_id
    where m.business_id = p_business_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and r.role_key = 'owner'
  );
$$;

create or replace function public.has_business_permission(p_business_id uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.memberships m
    join public.businesses b on b.id = m.business_id
    join public.membership_roles mr on mr.membership_id = m.id and mr.business_id = m.business_id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id
    where m.business_id = p_business_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and b.is_active = true
      and p.code = p_permission
  );
$$;

create or replace function public.has_any_business_permission(p_business_id uuid, p_permissions text[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.memberships m
    join public.businesses b on b.id = m.business_id
    join public.membership_roles mr on mr.membership_id = m.id and mr.business_id = m.business_id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id
    where m.business_id = p_business_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and b.is_active = true
      and p.code = any(p_permissions)
  );
$$;

revoke all on function public.is_business_member(uuid) from public;
revoke all on function public.is_business_owner(uuid) from public;
revoke all on function public.has_business_permission(uuid, text) from public;
revoke all on function public.has_any_business_permission(uuid, text[]) from public;
grant execute on function public.is_business_member(uuid) to authenticated;
grant execute on function public.is_business_owner(uuid) to authenticated;
grant execute on function public.has_business_permission(uuid, text) to authenticated;
grant execute on function public.has_any_business_permission(uuid, text[]) to authenticated;

-- 3. Triggers de updated_at, normalización de búsqueda e inmutabilidad
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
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
    where table_schema = 'public' and column_name = 'updated_at'
  loop
    execute format('drop trigger if exists trg_set_updated_at on %I.%I', r.table_schema, r.table_name);
    execute format('create trigger trg_set_updated_at before update on %I.%I for each row execute function public.set_updated_at()', r.table_schema, r.table_name);
  end loop;
end $$;

create or replace function public.trg_products_search_normalized()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.search_normalized := public.normalize_search_text(
    coalesce(new.sku, '') || ' ' || coalesce(new.name, '') || ' ' || coalesce(new.brand, '') || ' ' || coalesce(new.model, '')
  );
  return new;
end;
$$;

drop trigger if exists trg_products_search_norm on public.products;
create trigger trg_products_search_norm
  before insert or update on public.products
  for each row execute function public.trg_products_search_normalized();

-- Inmutabilidad estricta en tablas de libro mayor y auditoría
create or replace function public.prevent_immutable_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'Los registros de % son inmutables y no pueden modificarse ni eliminarse', tg_table_name;
end;
$$;

do $$
declare
  t text;
  immutable_tables text[] := array[
    'stock_movements',
    'cash_movements',
    'order_status_history',
    'order_reschedules',
    'audit_logs',
    'order_payments',
    'supplier_payments',
    'sales',
    'sale_items',
    'capital_contributions',
    'capital_returns',
    'expenses',
    'withdrawals',
    'cash_closings',
    'presale_allocations'
  ];
begin
  foreach t in array immutable_tables loop
    execute format('drop trigger if exists trg_immutable_no_ud on public.%I', t);
    execute format(
      'create trigger trg_immutable_no_ud before update or delete on public.%I for each row execute function public.prevent_immutable_mutation()',
      t
    );
  end loop;
end $$;

-- 4. Habilitar RLS en todas las tablas de public y limpiar políticas previas
do $$
declare r record;
begin
  for r in
    select tablename
    from pg_tables
    where schemaname = 'public'
      and tablename not in ('spatial_ref_sys')
  loop
    execute format('alter table public.%I enable row level security', r.tablename);
  end loop;
end $$;

-- Políticas de organización y autorización
drop policy if exists businesses_member_select on public.businesses;
drop policy if exists businesses_manage_update on public.businesses;
create policy businesses_member_select on public.businesses for select to authenticated
  using (public.is_business_member(id));
create policy businesses_manage_update on public.businesses for update to authenticated
  using (public.has_business_permission(id, 'settings.manage'))
  with check (public.has_business_permission(id, 'settings.manage'));

drop policy if exists profile_self_or_coworker_select on public.profiles;
drop policy if exists profile_self_insert on public.profiles;
drop policy if exists profile_self_update on public.profiles;
create policy profile_self_or_coworker_select on public.profiles for select to authenticated
  using (
    id = auth.uid()
    or exists (
      select 1
      from public.memberships m_me
      join public.memberships m_other on m_other.business_id = m_me.business_id
      where m_me.user_id = auth.uid()
        and m_me.status = 'active'
        and m_other.user_id = profiles.id
    )
  );
create policy profile_self_insert on public.profiles for insert to authenticated
  with check (id = auth.uid());
create policy profile_self_update on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

drop policy if exists permissions_authenticated_read on public.permissions;
create policy permissions_authenticated_read on public.permissions for select to authenticated
  using (true);

drop policy if exists memberships_select on public.memberships;
create policy memberships_select on public.memberships for select to authenticated
  using (user_id = auth.uid() or public.is_business_member(business_id));

drop policy if exists roles_select on public.roles;
create policy roles_select on public.roles for select to authenticated
  using (public.is_business_member(business_id));

drop policy if exists role_permissions_select on public.role_permissions;
create policy role_permissions_select on public.role_permissions for select to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id and public.is_business_member(r.business_id)));

drop policy if exists membership_roles_select on public.membership_roles;
create policy membership_roles_select on public.membership_roles for select to authenticated
  using (public.is_business_member(business_id));

-- Catálogo
drop policy if exists categories_select on public.categories;
drop policy if exists categories_insert on public.categories;
drop policy if exists categories_update on public.categories;
create policy categories_select on public.categories for select to authenticated
  using (public.has_any_business_permission(business_id, array['products.read','products.write','products.taxonomy.manage']));
create policy categories_insert on public.categories for insert to authenticated
  with check (public.has_business_permission(business_id, 'products.taxonomy.manage'));
create policy categories_update on public.categories for update to authenticated
  using (public.has_business_permission(business_id, 'products.taxonomy.manage'))
  with check (public.has_business_permission(business_id, 'products.taxonomy.manage'));

drop policy if exists products_select on public.products;
drop policy if exists products_insert on public.products;
drop policy if exists products_update on public.products;
create policy products_select on public.products for select to authenticated
  using (public.has_any_business_permission(business_id, array['products.read','products.write','products.taxonomy.manage','inventory.read','orders.read','orders.create','purchases.read']));
create policy products_insert on public.products for insert to authenticated
  with check (public.has_business_permission(business_id, 'products.write'));
create policy products_update on public.products for update to authenticated
  using (public.has_business_permission(business_id, 'products.write'))
  with check (public.has_business_permission(business_id, 'products.write'));

drop policy if exists product_codes_select on public.product_codes;
drop policy if exists product_codes_insert on public.product_codes;
drop policy if exists product_codes_delete on public.product_codes;
create policy product_codes_select on public.product_codes for select to authenticated
  using (public.has_any_business_permission(business_id, array['products.read','products.write','products.taxonomy.manage','inventory.read','orders.create','purchases.read']));
create policy product_codes_insert on public.product_codes for insert to authenticated
  with check (public.has_any_business_permission(business_id, array['products.write','products.taxonomy.manage']));
create policy product_codes_delete on public.product_codes for delete to authenticated
  using (public.has_any_business_permission(business_id, array['products.write','products.taxonomy.manage']));

drop policy if exists product_keywords_select on public.product_keywords;
drop policy if exists product_keywords_insert on public.product_keywords;
drop policy if exists product_keywords_delete on public.product_keywords;
create policy product_keywords_select on public.product_keywords for select to authenticated
  using (public.has_any_business_permission(business_id, array['products.read','products.write','products.taxonomy.manage']));
create policy product_keywords_insert on public.product_keywords for insert to authenticated
  with check (public.has_any_business_permission(business_id, array['products.write','products.taxonomy.manage']));
create policy product_keywords_delete on public.product_keywords for delete to authenticated
  using (public.has_any_business_permission(business_id, array['products.write','products.taxonomy.manage']));

drop policy if exists product_images_select on public.product_images;
drop policy if exists product_images_insert on public.product_images;
drop policy if exists product_images_update on public.product_images;
drop policy if exists product_images_delete on public.product_images;
create policy product_images_select on public.product_images for select to authenticated
  using (public.has_any_business_permission(business_id, array['products.read','products.write','orders.create']));
create policy product_images_insert on public.product_images for insert to authenticated
  with check (public.has_business_permission(business_id, 'products.write'));
create policy product_images_update on public.product_images for update to authenticated
  using (public.has_business_permission(business_id, 'products.write'))
  with check (public.has_business_permission(business_id, 'products.write'));
create policy product_images_delete on public.product_images for delete to authenticated
  using (public.has_business_permission(business_id, 'products.write'));

-- Almacenes e inventario (mutaciones de saldos/reservas solo vía RPC)
drop policy if exists warehouses_select on public.warehouses;
create policy warehouses_select on public.warehouses for select to authenticated
  using (public.has_any_business_permission(business_id, array['inventory.read','orders.read','orders.create','purchases.read','settings.manage']));

drop policy if exists inventory_balances_select on public.inventory_balances;
create policy inventory_balances_select on public.inventory_balances for select to authenticated
  using (public.has_any_business_permission(business_id, array['inventory.read','orders.read','orders.create','purchases.read']));

drop policy if exists stock_movements_select on public.stock_movements;
create policy stock_movements_select on public.stock_movements for select to authenticated
  using (public.has_business_permission(business_id, 'inventory.read'));

drop policy if exists stock_reservations_select on public.stock_reservations;
create policy stock_reservations_select on public.stock_reservations for select to authenticated
  using (public.has_any_business_permission(business_id, array['inventory.read','orders.read']));

-- Proveedores, compras, envíos, recepciones y preventas
drop policy if exists suppliers_select on public.suppliers;
drop policy if exists suppliers_insert on public.suppliers;
drop policy if exists suppliers_update on public.suppliers;
create policy suppliers_select on public.suppliers for select to authenticated
  using (public.has_any_business_permission(business_id, array['purchases.read','purchases.write']));
create policy suppliers_insert on public.suppliers for insert to authenticated
  with check (public.has_business_permission(business_id, 'purchases.write'));
create policy suppliers_update on public.suppliers for update to authenticated
  using (public.has_business_permission(business_id, 'purchases.write'))
  with check (public.has_business_permission(business_id, 'purchases.write'));

drop policy if exists purchases_select on public.purchases;
create policy purchases_select on public.purchases for select to authenticated
  using (public.has_any_business_permission(business_id, array['purchases.read','purchases.write','receipts.write']));

drop policy if exists purchase_items_select on public.purchase_items;
create policy purchase_items_select on public.purchase_items for select to authenticated
  using (public.has_any_business_permission(business_id, array['purchases.read','purchases.write','receipts.write']));

drop policy if exists supplier_payments_select on public.supplier_payments;
create policy supplier_payments_select on public.supplier_payments for select to authenticated
  using (public.has_any_business_permission(business_id, array['purchases.read','cash.read','reports.sensitive.view']));

drop policy if exists shipments_select on public.shipments;
create policy shipments_select on public.shipments for select to authenticated
  using (public.has_any_business_permission(business_id, array['purchases.read','shipments.write','receipts.write']));

drop policy if exists shipment_items_select on public.shipment_items;
create policy shipment_items_select on public.shipment_items for select to authenticated
  using (public.has_any_business_permission(business_id, array['purchases.read','shipments.write','receipts.write']));

drop policy if exists receipts_select on public.receipts;
create policy receipts_select on public.receipts for select to authenticated
  using (public.has_any_business_permission(business_id, array['purchases.read','receipts.write','receipts.discrepancies']));

drop policy if exists receipt_items_select on public.receipt_items;
create policy receipt_items_select on public.receipt_items for select to authenticated
  using (public.has_any_business_permission(business_id, array['purchases.read','receipts.write','receipts.discrepancies']));

drop policy if exists presale_allocations_select on public.presale_allocations;
create policy presale_allocations_select on public.presale_allocations for select to authenticated
  using (public.has_any_business_permission(business_id, array['orders.read','purchases.read','receipts.write']));

-- Clientes y puntos de entrega
drop policy if exists customers_select on public.customers;
drop policy if exists customers_insert on public.customers;
drop policy if exists customers_update on public.customers;
create policy customers_select on public.customers for select to authenticated
  using (public.has_any_business_permission(business_id, array['customers.read','customers.write','orders.read','orders.create']));
create policy customers_insert on public.customers for insert to authenticated
  with check (public.has_business_permission(business_id, 'customers.write'));
create policy customers_update on public.customers for update to authenticated
  using (public.has_business_permission(business_id, 'customers.write'))
  with check (public.has_business_permission(business_id, 'customers.write'));

drop policy if exists customer_addresses_select on public.customer_addresses;
drop policy if exists customer_addresses_insert on public.customer_addresses;
drop policy if exists customer_addresses_update on public.customer_addresses;
create policy customer_addresses_select on public.customer_addresses for select to authenticated
  using (public.has_any_business_permission(business_id, array['customers.read','customers.write','orders.read','orders.create']));
create policy customer_addresses_insert on public.customer_addresses for insert to authenticated
  with check (public.has_business_permission(business_id, 'customers.write'));
create policy customer_addresses_update on public.customer_addresses for update to authenticated
  using (public.has_business_permission(business_id, 'customers.write'))
  with check (public.has_business_permission(business_id, 'customers.write'));

drop policy if exists delivery_points_select on public.delivery_points;
drop policy if exists delivery_points_insert on public.delivery_points;
drop policy if exists delivery_points_update on public.delivery_points;
create policy delivery_points_select on public.delivery_points for select to authenticated
  using (public.has_any_business_permission(business_id, array['customers.read','orders.read','orders.create','settings.manage']));
create policy delivery_points_insert on public.delivery_points for insert to authenticated
  with check (public.has_business_permission(business_id, 'settings.manage'));
create policy delivery_points_update on public.delivery_points for update to authenticated
  using (public.has_business_permission(business_id, 'settings.manage'))
  with check (public.has_business_permission(business_id, 'settings.manage'));

-- Pedidos (solo lectura directa; todas las mutaciones vía RPC)
drop policy if exists orders_select on public.orders;
create policy orders_select on public.orders for select to authenticated
  using (public.has_any_business_permission(business_id, array['orders.read','sales.read','reports.sensitive.view']));

drop policy if exists order_items_select on public.order_items;
create policy order_items_select on public.order_items for select to authenticated
  using (public.has_any_business_permission(business_id, array['orders.read','sales.read','reports.sensitive.view']));

drop policy if exists order_status_history_select on public.order_status_history;
create policy order_status_history_select on public.order_status_history for select to authenticated
  using (public.has_business_permission(business_id, 'orders.read'));

drop policy if exists order_reschedules_select on public.order_reschedules;
create policy order_reschedules_select on public.order_reschedules for select to authenticated
  using (public.has_business_permission(business_id, 'orders.read'));

-- Ventas, devoluciones y reembolsos
drop policy if exists sales_select on public.sales;
create policy sales_select on public.sales for select to authenticated
  using (public.has_any_business_permission(business_id, array['sales.read','orders.read','reports.sensitive.view']));

drop policy if exists sale_items_select on public.sale_items;
create policy sale_items_select on public.sale_items for select to authenticated
  using (public.has_any_business_permission(business_id, array['sales.read','orders.read','reports.sensitive.view']));

drop policy if exists sales_returns_select on public.sales_returns;
create policy sales_returns_select on public.sales_returns for select to authenticated
  using (public.has_any_business_permission(business_id, array['sales.read','returns.create','reports.sensitive.view']));

drop policy if exists customer_refunds_select on public.customer_refunds;
create policy customer_refunds_select on public.customer_refunds for select to authenticated
  using (public.has_any_business_permission(business_id, array['orders.read','sales.read','cash.read','refunds.authorize','reports.sensitive.view']));

-- Caja y finanzas (capital estrictamente restringido)
drop policy if exists cash_accounts_select on public.cash_accounts;
create policy cash_accounts_select on public.cash_accounts for select to authenticated
  using (public.has_any_business_permission(business_id, array['cash.read','orders.payment.record','expenses.write','supplier_payments.write','refunds.authorize','capital.manage','settings.manage','cash.close']));

drop policy if exists payment_methods_select on public.payment_methods;
create policy payment_methods_select on public.payment_methods for select to authenticated
  using (public.has_any_business_permission(business_id, array['cash.read','orders.payment.record','expenses.write','supplier_payments.write','refunds.authorize','settings.manage']));

drop policy if exists order_payments_select on public.order_payments;
create policy order_payments_select on public.order_payments for select to authenticated
  using (public.has_any_business_permission(business_id, array['orders.read','cash.read','reports.sensitive.view']));

drop policy if exists cash_movements_select on public.cash_movements;
create policy cash_movements_select on public.cash_movements for select to authenticated
  using (public.has_any_business_permission(business_id, array['cash.read','cash.close','reports.sensitive.view']));

drop policy if exists expenses_select on public.expenses;
create policy expenses_select on public.expenses for select to authenticated
  using (public.has_any_business_permission(business_id, array['cash.read','expenses.write','reports.sensitive.view']));

drop policy if exists cash_closings_select on public.cash_closings;
create policy cash_closings_select on public.cash_closings for select to authenticated
  using (public.has_any_business_permission(business_id, array['cash.read','cash.close','reports.sensitive.view']));

drop policy if exists capital_contributions_select on public.capital_contributions;
create policy capital_contributions_select on public.capital_contributions for select to authenticated
  using (public.has_any_business_permission(business_id, array['capital.manage','reports.sensitive.view']));

drop policy if exists capital_returns_select on public.capital_returns;
create policy capital_returns_select on public.capital_returns for select to authenticated
  using (public.has_any_business_permission(business_id, array['capital.manage','reports.sensitive.view']));

drop policy if exists withdrawals_select on public.withdrawals;
create policy withdrawals_select on public.withdrawals for select to authenticated
  using (public.has_any_business_permission(business_id, array['capital.manage','expenses.write','reports.sensitive.view']));

-- Configuración, notificaciones y auditoría
drop policy if exists business_settings_select on public.business_settings;
create policy business_settings_select on public.business_settings for select to authenticated
  using (public.is_business_member(business_id));

drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications for select to authenticated
  using (
    public.has_business_permission(business_id, 'notifications.read')
    and (recipient_user_id is null or recipient_user_id = auth.uid())
  );

drop policy if exists audit_logs_select on public.audit_logs;
create policy audit_logs_select on public.audit_logs for select to authenticated
  using (public.has_business_permission(business_id, 'audit.read'));

-- 5. Vista segura de disponibilidad de inventario (security_invoker = true)
create or replace view public.v_inventory_available
with (security_invoker = true) as
select
  ib.business_id,
  ib.warehouse_id,
  ib.product_id,
  ib.physical_qty,
  ib.reserved_qty,
  (ib.physical_qty - ib.reserved_qty) as available_qty,
  ib.minimum_qty,
  ib.average_cost,
  coalesce(
    (
      select sum(oi.quantity - oi.presale_allocated_qty)
      from public.order_items oi
      join public.orders o on o.id = oi.order_id and o.business_id = oi.business_id
      where oi.business_id = ib.business_id
        and oi.warehouse_id = ib.warehouse_id
        and oi.product_id = ib.product_id
        and oi.sourcing_type = 'presale'
        and o.status not in ('delivered','cancelled','expired')
    ),
    0::numeric(14,3)
  ) as presale_committed_qty,
  case
    when (ib.physical_qty - ib.reserved_qty) <= 0 then 'out_of_stock'
    when (ib.physical_qty - ib.reserved_qty) <= ib.minimum_qty then 'low_stock'
    else 'available'
  end as availability_status
from public.inventory_balances ib;

grant select on public.v_inventory_available to authenticated;

-- 6. Storage privado para archivos del negocio (productos, evidencias, comprobantes)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'business-files',
  'business-files',
  false,
  5242880,
  array['image/webp', 'image/jpeg', 'image/png', 'application/pdf']
)
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880,
      allowed_mime_types = array['image/webp', 'image/jpeg', 'image/png', 'application/pdf'];

drop policy if exists business_files_select on storage.objects;
drop policy if exists business_files_insert on storage.objects;
drop policy if exists business_files_delete on storage.objects;

create policy business_files_select on storage.objects for select to authenticated
  using (
    bucket_id = 'business-files'
    and public.try_parse_uuid((storage.foldername(name))[1]) is not null
    and public.is_business_member(public.try_parse_uuid((storage.foldername(name))[1]))
  );

create policy business_files_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'business-files'
    and public.try_parse_uuid((storage.foldername(name))[1]) is not null
    and (
      ((storage.foldername(name))[2] = 'products' and public.has_business_permission(public.try_parse_uuid((storage.foldername(name))[1]), 'products.write'))
      or ((storage.foldername(name))[2] = 'receipts' and public.has_business_permission(public.try_parse_uuid((storage.foldername(name))[1]), 'receipts.write'))
      or ((storage.foldername(name))[2] = 'expenses' and public.has_business_permission(public.try_parse_uuid((storage.foldername(name))[1]), 'expenses.write'))
    )
  );

create policy business_files_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'business-files'
    and public.try_parse_uuid((storage.foldername(name))[1]) is not null
    and (storage.foldername(name))[2] = 'products'
    and public.has_business_permission(public.try_parse_uuid((storage.foldername(name))[1]), 'products.write')
  );
