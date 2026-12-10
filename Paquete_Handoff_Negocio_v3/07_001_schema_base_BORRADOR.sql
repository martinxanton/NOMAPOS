-- BORRADOR HEREDADO. NO CERTIFICADO PARA PRODUCCION.
-- Revisar contra 05_estado_sql_y_seguridad.md y ejecutar pruebas antes de usar.

-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO
-- Esquema inicial PostgreSQL / Supabase
-- Versión: 1.0
-- Estado: migración base v1 para proyecto NUEVO; aplicar luego 002_hardening_rls_rpc.sql.
-- Moneda funcional inicial: PEN. Importes en NUMERIC, nunca FLOAT.
-- ============================================================================
begin;

create extension if not exists pgcrypto;

-- ---------- Organización, perfiles y autorización ----------
create table if not exists public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  currency_code char(3) not null default 'PEN',
  timezone text not null default 'America/Lima',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- profiles.id corresponde a auth.users.id; no duplicar credenciales.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.memberships (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  user_id uuid not null references public.profiles(id),
  status text not null default 'active'
    check (status in ('invited','active','suspended','left')),
  joined_at timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, user_id),
  unique (id, business_id)
);

create table if not exists public.permissions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  description text not null
);

create table if not exists public.roles (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  name text not null,
  description text,
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  unique (business_id, name),
  unique (id, business_id)
);

create table if not exists public.role_permissions (
  role_id uuid not null references public.roles(id) on delete cascade,
  permission_id uuid not null references public.permissions(id) on delete cascade,
  primary key (role_id, permission_id)
);

create table if not exists public.membership_roles (
  membership_id uuid not null,
  business_id uuid not null,
  role_id uuid not null,
  primary key (membership_id, role_id),
  foreign key (membership_id, business_id)
    references public.memberships(id, business_id) on delete cascade,
  foreign key (role_id, business_id)
    references public.roles(id, business_id) on delete cascade
);

-- ---------- Catálogo ----------
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  parent_id uuid,
  name text not null,
  description text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (business_id, name),
  unique (id, business_id),
  foreign key (parent_id, business_id)
    references public.categories(id, business_id)
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  category_id uuid,
  sku text not null,
  name text not null,
  description text,
  brand text,
  model text,
  unit_name text not null default 'unidad',
  sale_price numeric(14,2) not null default 0 check (sale_price >= 0),
  is_active boolean not null default true,
  archived_at timestamptz,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, sku),
  unique (id, business_id),
  foreign key (category_id, business_id)
    references public.categories(id, business_id)
);

create table if not exists public.product_codes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  product_id uuid not null,
  code_type text not null check (code_type in ('qr','ean','upc','barcode','other')),
  code_value text not null,
  code_normalized text not null,
  created_at timestamptz not null default now(),
  unique (business_id, code_normalized),
  foreign key (product_id, business_id)
    references public.products(id, business_id) on delete cascade
);

create table if not exists public.product_keywords (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  product_id uuid not null,
  keyword text not null,
  keyword_normalized text not null,
  foreign key (product_id, business_id)
    references public.products(id, business_id) on delete cascade,
  unique (product_id, keyword_normalized)
);

create table if not exists public.product_images (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  product_id uuid not null,
  storage_path text not null,
  alt_text text,
  is_primary boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  foreign key (product_id, business_id)
    references public.products(id, business_id) on delete cascade,
  unique (business_id, storage_path)
);

-- ---------- Proveedores y almacenes ----------
create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  name text not null,
  phone text,
  email text,
  address text,
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, business_id)
);

create table if not exists public.warehouses (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  name text not null,
  address text,
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (business_id, name),
  unique (id, business_id)
);

create table if not exists public.inventory_balances (
  business_id uuid not null references public.businesses(id),
  warehouse_id uuid not null,
  product_id uuid not null,
  physical_qty numeric(14,3) not null default 0 check (physical_qty >= 0),
  reserved_qty numeric(14,3) not null default 0 check (reserved_qty >= 0),
  minimum_qty numeric(14,3) not null default 0 check (minimum_qty >= 0),
  updated_at timestamptz not null default now(),
  primary key (warehouse_id, product_id),
  foreign key (warehouse_id, business_id)
    references public.warehouses(id, business_id),
  foreign key (product_id, business_id)
    references public.products(id, business_id),
  check (reserved_qty <= physical_qty)
);

-- Movimientos inmutables: quantity_delta afecta físico; reserved_delta afecta reservado.
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  warehouse_id uuid not null,
  product_id uuid not null,
  movement_type text not null check (movement_type in
    ('purchase_receipt','reservation','reservation_release','sale','return_sellable',
     'return_unsellable','adjustment','transfer_in','transfer_out')),
  quantity_delta numeric(14,3) not null default 0,
  reserved_delta numeric(14,3) not null default 0,
  reference_type text,
  reference_id uuid,
  idempotency_key text,
  reason text,
  actor_id uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  foreign key (warehouse_id, business_id)
    references public.warehouses(id, business_id),
  foreign key (product_id, business_id)
    references public.products(id, business_id),
  unique (business_id, idempotency_key)
);

create table if not exists public.stock_reservations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_item_id uuid,
  warehouse_id uuid not null,
  product_id uuid not null,
  quantity numeric(14,3) not null check (quantity > 0),
  status text not null default 'active'
    check (status in ('active','released','consumed','expired')),
  expires_at timestamptz,
  released_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (warehouse_id, business_id)
    references public.warehouses(id, business_id),
  foreign key (product_id, business_id)
    references public.products(id, business_id)
);

-- ---------- Clientes, direcciones y puntos de entrega ----------
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  full_name text not null,
  phone text,
  email text,
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, business_id)
);

create table if not exists public.customer_addresses (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  customer_id uuid not null,
  label text,
  address text not null,
  reference text,
  district text,
  city text,
  latitude numeric(10,7),
  longitude numeric(10,7),
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (customer_id, business_id)
    references public.customers(id, business_id)
);

create table if not exists public.delivery_points (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  name text not null,
  address text not null,
  reference text,
  latitude numeric(10,7),
  longitude numeric(10,7),
  instructions text,
  opening_hours text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, business_id)
);

-- ---------- Pedidos ----------
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_number text not null,
  customer_id uuid,
  status text not null default 'pending_deposit'
    check (status in ('pending_deposit','reserved','preparing','ready','delivered','cancelled','expired')),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid','partial','paid','partially_refunded','refunded')),
  fulfillment_type text not null check (fulfillment_type in ('pickup','delivery')),
  delivery_point_id uuid,
  customer_address_id uuid,
  customer_name_snapshot text not null,
  customer_phone_snapshot text,
  delivery_address_snapshot text,
  delivery_reference_snapshot text,
  delivery_fee numeric(14,2) not null default 0 check (delivery_fee >= 0),
  subtotal numeric(14,2) not null default 0 check (subtotal >= 0),
  discount_total numeric(14,2) not null default 0 check (discount_total >= 0),
  total numeric(14,2) not null default 0 check (total >= 0),
  deposit_required numeric(14,2) not null default 5 check (deposit_required >= 0),
  reservation_expires_at timestamptz,
  requested_delivery_at timestamptz,
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  delivered_at timestamptz,
  cancelled_at timestamptz,
  unique (business_id, order_number),
  unique (id, business_id),
  foreign key (customer_id, business_id)
    references public.customers(id, business_id),
  foreign key (delivery_point_id, business_id)
    references public.delivery_points(id, business_id),
  foreign key (customer_address_id, business_id)
    references public.customer_addresses(id, business_id)
);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_id uuid not null,
  product_id uuid,
  product_name_snapshot text not null,
  sku_snapshot text,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  unit_cost_snapshot numeric(14,4),
  line_total numeric(14,2) not null check (line_total >= 0),
  sourcing_type text not null default 'stock'
    check (sourcing_type in ('stock','on_order','presale')),
  created_at timestamptz not null default now(),
  foreign key (order_id, business_id)
    references public.orders(id, business_id) on delete restrict,
  foreign key (product_id, business_id)
    references public.products(id, business_id)
);

alter table public.stock_reservations
  add constraint stock_reservations_order_item_fk
  foreign key (order_item_id) references public.order_items(id);

create table if not exists public.order_status_history (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_id uuid not null,
  old_status text,
  new_status text not null,
  note text,
  actor_id uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  foreign key (order_id, business_id)
    references public.orders(id, business_id)
);

create table if not exists public.order_reschedules (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_id uuid not null,
  requested_by text,
  changed_by uuid references public.profiles(id),
  previous_delivery_at timestamptz,
  new_delivery_at timestamptz not null,
  reason text not null,
  created_at timestamptz not null default now(),
  foreign key (order_id, business_id)
    references public.orders(id, business_id)
);

-- ---------- Caja, pagos y finanzas ----------
create table if not exists public.cash_accounts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  name text not null,
  account_type text not null check (account_type in ('cash','yape','plin','bank','other')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (business_id, name),
  unique (id, business_id)
);

create table if not exists public.order_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_id uuid not null,
  cash_account_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  payment_method text not null,
  reference_code text,
  received_at timestamptz not null default now(),
  received_by uuid references public.profiles(id),
  idempotency_key text,
  foreign key (order_id, business_id)
    references public.orders(id, business_id),
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  unique (business_id, idempotency_key)
);

create table if not exists public.cash_movements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  cash_account_id uuid not null,
  direction text not null check (direction in ('in','out')),
  movement_type text not null check (movement_type in
    ('order_payment','expense','capital_contribution','capital_return','withdrawal',
     'supplier_payment','customer_refund','adjustment')),
  amount numeric(14,2) not null check (amount > 0),
  reference_type text,
  reference_id uuid,
  idempotency_key text,
  description text,
  actor_id uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  unique (business_id, idempotency_key)
);

create table if not exists public.capital_contributions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  owner_user_id uuid references public.profiles(id),
  amount numeric(14,2) not null check (amount > 0),
  contributed_at timestamptz not null default now(),
  cash_account_id uuid not null,
  cash_movement_id uuid,
  notes text,
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id)
);

create table if not exists public.capital_returns (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  owner_user_id uuid references public.profiles(id),
  amount numeric(14,2) not null check (amount > 0),
  returned_at timestamptz not null default now(),
  cash_account_id uuid not null,
  cash_movement_id uuid,
  notes text,
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id)
);

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  category text not null,
  description text not null,
  amount numeric(14,2) not null check (amount > 0),
  incurred_at timestamptz not null default now(),
  cash_account_id uuid not null,
  cash_movement_id uuid,
  receipt_storage_path text,
  created_by uuid references public.profiles(id),
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id)
);

create table if not exists public.withdrawals (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  owner_user_id uuid references public.profiles(id),
  amount numeric(14,2) not null check (amount > 0),
  withdrawn_at timestamptz not null default now(),
  cash_account_id uuid not null,
  cash_movement_id uuid,
  reason text,
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id)
);

create table if not exists public.cash_closings (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  cash_account_id uuid not null,
  period_start timestamptz not null,
  period_end timestamptz not null,
  expected_amount numeric(14,2) not null,
  counted_amount numeric(14,2) not null,
  difference_amount numeric(14,2) generated always as (counted_amount - expected_amount) stored,
  notes text,
  closed_by uuid references public.profiles(id),
  closed_at timestamptz not null default now(),
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  check (period_end > period_start)
);

-- ---------- Compras, envíos y recepción ----------
create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  purchase_number text not null,
  supplier_id uuid,
  status text not null default 'registered'
    check (status in ('draft','registered','preparing','shipped','partially_received','received','cancelled')),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid','partial','paid')),
  purchased_at timestamptz not null default now(),
  total_amount numeric(14,2) not null default 0 check (total_amount >= 0),
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (business_id, purchase_number),
  unique (id, business_id),
  foreign key (supplier_id, business_id)
    references public.suppliers(id, business_id)
);

create table if not exists public.purchase_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  purchase_id uuid not null,
  product_id uuid not null,
  quantity_ordered numeric(14,3) not null check (quantity_ordered > 0),
  unit_cost numeric(14,4) not null check (unit_cost >= 0),
  line_total numeric(14,2) not null check (line_total >= 0),
  foreign key (purchase_id, business_id)
    references public.purchases(id, business_id),
  foreign key (product_id, business_id)
    references public.products(id, business_id)
);

create table if not exists public.shipments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  purchase_id uuid not null,
  warehouse_id uuid not null,
  status text not null default 'preparing'
    check (status in ('preparing','dispatched','partially_received','received','cancelled')),
  prepared_by uuid references public.profiles(id),
  dispatched_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  foreign key (purchase_id, business_id)
    references public.purchases(id, business_id),
  foreign key (warehouse_id, business_id)
    references public.warehouses(id, business_id)
);

create table if not exists public.shipment_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  shipment_id uuid not null,
  purchase_item_id uuid not null,
  quantity_dispatched numeric(14,3) not null check (quantity_dispatched > 0),
  foreign key (shipment_id) references public.shipments(id),
  foreign key (purchase_item_id) references public.purchase_items(id)
);

create table if not exists public.receipts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  shipment_id uuid not null,
  received_by uuid references public.profiles(id),
  status text not null default 'in_progress'
    check (status in ('in_progress','partial','with_differences','confirmed')),
  received_at timestamptz not null default now(),
  notes text,
  foreign key (shipment_id) references public.shipments(id)
);

create table if not exists public.receipt_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  receipt_id uuid not null,
  shipment_item_id uuid not null,
  quantity_received numeric(14,3) not null default 0 check (quantity_received >= 0),
  quantity_accepted numeric(14,3) not null default 0 check (quantity_accepted >= 0),
  discrepancy_type text check (discrepancy_type in ('missing','extra','damaged','wrong_item','other')),
  discrepancy_note text,
  evidence_storage_path text,
  check (quantity_accepted <= quantity_received),
  foreign key (receipt_id) references public.receipts(id),
  foreign key (shipment_item_id) references public.shipment_items(id)
);

-- ---------- Ventas y devoluciones ----------
create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  sale_number text not null,
  order_id uuid not null,
  sold_at timestamptz not null default now(),
  subtotal numeric(14,2) not null check (subtotal >= 0),
  delivery_fee numeric(14,2) not null default 0 check (delivery_fee >= 0),
  discount_total numeric(14,2) not null default 0 check (discount_total >= 0),
  total numeric(14,2) not null check (total >= 0),
  created_by uuid references public.profiles(id),
  unique (business_id, sale_number),
  unique (order_id),
  foreign key (order_id, business_id)
    references public.orders(id, business_id)
);

create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  sale_id uuid not null references public.sales(id),
  order_item_id uuid not null references public.order_items(id),
  product_id uuid,
  product_name_snapshot text not null,
  sku_snapshot text,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  unit_cost numeric(14,4),
  line_total numeric(14,2) not null check (line_total >= 0)
);

create table if not exists public.sales_returns (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  sale_id uuid not null references public.sales(id),
  sale_item_id uuid not null references public.sale_items(id),
  quantity numeric(14,3) not null check (quantity > 0),
  reason text not null,
  inventory_disposition text not null
    check (inventory_disposition in ('sellable','unsellable','no_restock')),
  refund_amount numeric(14,2) not null default 0 check (refund_amount >= 0),
  returned_at timestamptz not null default now(),
  processed_by uuid references public.profiles(id)
);

-- ---------- Notificaciones, configuración y auditoría ----------
create table if not exists public.business_settings (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  setting_key text not null,
  setting_value jsonb not null,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  unique (business_id, setting_key)
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  recipient_user_id uuid references public.profiles(id),
  notification_type text not null,
  title text not null,
  body text,
  entity_type text,
  entity_id uuid,
  severity text not null default 'info'
    check (severity in ('info','warning','critical')),
  read_at timestamptz,
  dismissed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  actor_id uuid references public.profiles(id),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  before_data jsonb,
  after_data jsonb,
  context jsonb,
  created_at timestamptz not null default now()
);

-- ---------- Índices operativos ----------
create index if not exists idx_memberships_user_status on public.memberships(user_id, status);
create index if not exists idx_products_business_name on public.products(business_id, name);
create index if not exists idx_products_business_category on public.products(business_id, category_id);
create index if not exists idx_product_codes_lookup on public.product_codes(business_id, code_normalized);
create index if not exists idx_keywords_lookup on public.product_keywords(business_id, keyword_normalized);
create index if not exists idx_balances_product on public.inventory_balances(business_id, product_id);
create index if not exists idx_stock_movements_product_date on public.stock_movements(business_id, product_id, created_at desc);
create index if not exists idx_orders_status_date on public.orders(business_id, status, created_at desc);
create index if not exists idx_orders_customer on public.orders(business_id, customer_id, created_at desc);
create index if not exists idx_order_payments_order on public.order_payments(business_id, order_id, received_at);
create index if not exists idx_purchases_supplier_date on public.purchases(business_id, supplier_id, purchased_at desc);
create index if not exists idx_notifications_inbox on public.notifications(business_id, recipient_user_id, dismissed_at, created_at desc);
create index if not exists idx_audit_logs_entity on public.audit_logs(business_id, entity_type, entity_id, created_at desc);

-- ---------- Funciones auxiliares de autorización ----------
create or replace function public.is_business_member(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.business_id = p_business_id
      and m.user_id = auth.uid()
      and m.status = 'active'
  );
$$;

-- Habilitar RLS. Las políticas por tabla/acción se deben añadir y probar
-- antes de exponer la aplicación. RLS activado sin políticas equivale a denegar.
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

commit;

-- NOTAS DE IMPLEMENTACIÓN IMPORTANTES:
-- 1) Este archivo define estructura inicial, no toda la lógica de negocio.
-- 2) Crear políticas RLS específicas por tabla y operación antes de uso real.
-- 3) Implementar RPC transaccionales: create_order, record_order_payment,
--    reserve_order_stock, confirm_receipt, complete_order, process_return,
--    post_cash_movement, close_cash_register.
-- 4) Las tablas con referencias polimórficas (reference_type/reference_id y
--    entity_type/entity_id) requieren validación en RPC; no tienen FK directa.
-- 5) Añadir triggers/funciones para updated_at, auditoría y sincronización
--    inventory_balances <-> stock_movements.
-- 6) Añadir regla de máximo una reprogramación por pedido mediante índice
--    único parcial o validación transaccional.
-- 7) Validar cantidades acumuladas recibidas y devueltas en funciones SQL.
-- 8) Revisar las FK simples en tablas hijas de envío/recepción/venta para
--    reforzar business_id compuesto en la siguiente iteración.
