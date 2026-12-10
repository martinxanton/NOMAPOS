-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO (NOMA) - MIGRACIÓN 0001
-- Esquema base revisado y endurecido para PostgreSQL 17 / Supabase
-- Moneda funcional: PEN | Zona horaria operativa: America/Lima (persistencia UTC)
-- ============================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;
create extension if not exists unaccent;

-- Función auxiliar para normalización de texto (búsqueda parcial)
create or replace function public.normalize_search_text(p_text text)
returns text
language sql
stable
set search_path = public, pg_temp
as $$
  select lower(trim(regexp_replace(coalesce(public.unaccent(p_text), ''), '\s+', ' ', 'g')));
$$;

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

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  dni text unique,
  display_name text not null default '',
  phone text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_dni_format_chk check (dni is null or dni ~ '^[0-9]{8,12}$')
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
  module text not null,
  description text not null
);

create table if not exists public.roles (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  role_key text not null default 'custom'
    check (role_key in ('owner','admin','operator','viewer','custom')),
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

create table if not exists public.business_sequences (
  business_id uuid not null references public.businesses(id),
  sequence_key text not null,
  last_value bigint not null default 0 check (last_value >= 0),
  primary key (business_id, sequence_key)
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
  reference_cost numeric(14,4) not null default 0 check (reference_cost >= 0),
  search_normalized text not null default '',
  is_active boolean not null default true,
  archived_at timestamptz,
  created_by uuid references public.profiles(id),
  updated_by uuid references public.profiles(id),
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
  created_by uuid references public.profiles(id),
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
  contact_name text,
  phone text,
  email text,
  address text,
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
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
  updated_at timestamptz not null default now(),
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
  average_cost numeric(14,4) not null default 0 check (average_cost >= 0),
  updated_at timestamptz not null default now(),
  primary key (warehouse_id, product_id),
  foreign key (warehouse_id, business_id)
    references public.warehouses(id, business_id),
  foreign key (product_id, business_id)
    references public.products(id, business_id),
  check (reserved_qty <= physical_qty)
);

create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  warehouse_id uuid not null,
  product_id uuid not null,
  movement_type text not null check (movement_type in
    ('purchase_receipt','reservation','reservation_release','sale','return_sellable',
     'return_unsellable','adjustment','transfer_in','transfer_out','presale_allocation')),
  quantity_delta numeric(14,3) not null default 0,
  reserved_delta numeric(14,3) not null default 0,
  unit_cost numeric(14,4),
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

-- ---------- Clientes, direcciones y puntos de entrega ----------
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  full_name text not null,
  phone text not null,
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
  unique (id, business_id),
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
  updated_at timestamptz not null default now(),
  unique (id, business_id)
);

-- ---------- Pedidos y reservas ----------
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_number text not null,
  customer_id uuid,
  sourcing_mode text not null default 'stock'
    check (sourcing_mode in ('stock','presale','on_order')),
  status text not null default 'pending_deposit'
    check (status in ('pending_deposit','reserved','preparing','ready','delivered','cancelled','expired')),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid','partial','paid','partially_refunded','refunded')),
  fulfillment_type text not null check (fulfillment_type in ('pickup','delivery')),
  delivery_point_id uuid,
  customer_address_id uuid,
  customer_name_snapshot text not null,
  customer_phone_snapshot text not null,
  delivery_point_name_snapshot text,
  delivery_address_snapshot text,
  delivery_reference_snapshot text,
  delivery_instructions_snapshot text,
  delivery_fee numeric(14,2) not null default 0 check (delivery_fee >= 0),
  subtotal numeric(14,2) not null default 0 check (subtotal >= 0),
  discount_total numeric(14,2) not null default 0 check (discount_total = 0),
  total numeric(14,2) not null default 0 check (total >= 0),
  deposit_required numeric(14,2) not null default 5.00 check (deposit_required >= 0),
  deposit_confirmed_at timestamptz,
  reservation_started_at timestamptz,
  reservation_expires_at timestamptz,
  requested_delivery_at timestamptz,
  notes text,
  cancellation_reason text,
  cancelled_by uuid references public.profiles(id),
  completed_by uuid references public.profiles(id),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  delivered_at timestamptz,
  cancelled_at timestamptz,
  unique (business_id, order_number),
  unique (id, business_id),
  unique (id, business_id, sourcing_mode),
  foreign key (customer_id, business_id)
    references public.customers(id, business_id),
  foreign key (delivery_point_id, business_id)
    references public.delivery_points(id, business_id),
  foreign key (customer_address_id, business_id)
    references public.customer_addresses(id, business_id),
  constraint orders_delivery_address_chk check (
    (fulfillment_type = 'delivery' and nullif(trim(coalesce(delivery_address_snapshot,'')), '') is not null)
    or fulfillment_type = 'pickup'
  )
);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_id uuid not null,
  warehouse_id uuid not null,
  product_id uuid not null,
  product_name_snapshot text not null,
  sku_snapshot text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  reserved_qty numeric(14,3) not null default 0 check (reserved_qty >= 0 and reserved_qty <= quantity),
  presale_allocated_qty numeric(14,3) not null default 0 check (presale_allocated_qty >= 0 and presale_allocated_qty <= quantity),
  prepared_qty numeric(14,3) not null default 0 check (prepared_qty >= 0 and prepared_qty <= quantity),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  unit_cost_snapshot numeric(14,4),
  line_total numeric(14,2) not null check (line_total >= 0),
  sourcing_type text not null default 'stock'
    check (sourcing_type in ('stock','on_order','presale')),
  line_status text not null default 'pending'
    check (line_status in ('pending','reserved','allocated','ready','delivered','cancelled')),
  created_at timestamptz not null default now(),
  unique (id, business_id),
  -- Impide mezclar preventa y stock dentro del mismo pedido
  foreign key (order_id, business_id, sourcing_type)
    references public.orders(id, business_id, sourcing_mode) on delete restrict,
  foreign key (warehouse_id, business_id)
    references public.warehouses(id, business_id),
  foreign key (product_id, business_id)
    references public.products(id, business_id)
);

create table if not exists public.stock_reservations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_item_id uuid not null,
  warehouse_id uuid not null,
  product_id uuid not null,
  quantity numeric(14,3) not null check (quantity > 0),
  status text not null default 'active'
    check (status in ('active','released','consumed','expired')),
  expires_at timestamptz,
  released_at timestamptz,
  release_reason text,
  released_by uuid references public.profiles(id),
  created_by uuid references public.profiles(id),
  idempotency_key text,
  created_at timestamptz not null default now(),
  unique (id, business_id),
  foreign key (order_item_id, business_id)
    references public.order_items(id, business_id),
  foreign key (warehouse_id, business_id)
    references public.warehouses(id, business_id),
  foreign key (product_id, business_id)
    references public.products(id, business_id)
);

create unique index if not exists uq_stock_reservations_idempotency
  on public.stock_reservations(business_id, idempotency_key)
  where idempotency_key is not null;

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
  requested_by text not null,
  changed_by uuid references public.profiles(id),
  previous_delivery_at timestamptz,
  new_delivery_at timestamptz not null,
  reason text not null,
  created_at timestamptz not null default now(),
  foreign key (order_id, business_id)
    references public.orders(id, business_id)
);

create unique index if not exists uq_order_reschedules_one_per_order
  on public.order_reschedules(order_id);

-- ---------- Caja, métodos de pago y finanzas ----------
create table if not exists public.cash_accounts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  name text not null,
  account_type text not null check (account_type in ('cash','yape','plin','bank','other')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, name),
  unique (id, business_id)
);

create table if not exists public.payment_methods (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  code text not null,
  name text not null,
  default_cash_account_id uuid,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (business_id, code),
  unique (id, business_id),
  foreign key (default_cash_account_id, business_id)
    references public.cash_accounts(id, business_id)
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
  unique (id, business_id),
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  unique (business_id, idempotency_key)
);

create table if not exists public.order_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_id uuid not null,
  cash_account_id uuid not null,
  cash_movement_id uuid,
  amount numeric(14,2) not null check (amount > 0),
  payment_method text not null,
  reference_code text,
  received_at timestamptz not null default now(),
  received_by uuid references public.profiles(id),
  idempotency_key text,
  unique (id, business_id),
  foreign key (order_id, business_id)
    references public.orders(id, business_id),
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  foreign key (cash_movement_id, business_id)
    references public.cash_movements(id, business_id),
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
  actor_id uuid references public.profiles(id),
  idempotency_key text,
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  foreign key (cash_movement_id, business_id)
    references public.cash_movements(id, business_id),
  unique (business_id, idempotency_key)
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
  actor_id uuid references public.profiles(id),
  idempotency_key text,
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  foreign key (cash_movement_id, business_id)
    references public.cash_movements(id, business_id),
  unique (business_id, idempotency_key)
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
  idempotency_key text,
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  foreign key (cash_movement_id, business_id)
    references public.cash_movements(id, business_id),
  unique (business_id, idempotency_key)
);

create table if not exists public.withdrawals (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  owner_user_id uuid references public.profiles(id),
  amount numeric(14,2) not null check (amount > 0),
  withdrawn_at timestamptz not null default now(),
  cash_account_id uuid not null,
  cash_movement_id uuid,
  reason text not null,
  actor_id uuid references public.profiles(id),
  idempotency_key text,
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  foreign key (cash_movement_id, business_id)
    references public.cash_movements(id, business_id),
  unique (business_id, idempotency_key)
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
  idempotency_key text,
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  check (period_end > period_start),
  unique (business_id, idempotency_key)
);

-- ---------- Compras, pagos a proveedor, envíos y recepción ----------
create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  purchase_number text not null,
  supplier_id uuid not null,
  status text not null default 'draft'
    check (status in ('draft','sent','partially_received','received','cancelled')),
  payment_terms text not null default 'cash'
    check (payment_terms in ('cash','credit')),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid','partial','paid')),
  purchased_at timestamptz not null default now(),
  subtotal numeric(14,2) not null default 0 check (subtotal >= 0),
  discount_total numeric(14,2) not null default 0 check (discount_total = 0),
  total_amount numeric(14,2) not null default 0 check (total_amount >= 0),
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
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
  unique (id, business_id),
  foreign key (purchase_id, business_id)
    references public.purchases(id, business_id),
  foreign key (product_id, business_id)
    references public.products(id, business_id)
);

create table if not exists public.supplier_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  purchase_id uuid not null,
  cash_account_id uuid not null,
  cash_movement_id uuid,
  amount numeric(14,2) not null check (amount > 0),
  payment_method text not null,
  reference_code text,
  notes text,
  paid_at timestamptz not null default now(),
  paid_by uuid references public.profiles(id),
  idempotency_key text,
  foreign key (purchase_id, business_id)
    references public.purchases(id, business_id),
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  foreign key (cash_movement_id, business_id)
    references public.cash_movements(id, business_id),
  unique (business_id, idempotency_key)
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
  unique (id, business_id),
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
  unique (id, business_id),
  foreign key (shipment_id, business_id)
    references public.shipments(id, business_id),
  foreign key (purchase_item_id, business_id)
    references public.purchase_items(id, business_id)
);

create table if not exists public.receipts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  receipt_number text not null,
  shipment_id uuid not null,
  received_by uuid references public.profiles(id),
  closed_by uuid references public.profiles(id),
  status text not null default 'draft'
    check (status in ('draft','counting','partial','with_differences','accepted_closed')),
  received_at timestamptz not null default now(),
  closed_at timestamptz,
  notes text,
  idempotency_key text,
  unique (business_id, receipt_number),
  unique (id, business_id),
  unique (business_id, idempotency_key),
  foreign key (shipment_id, business_id)
    references public.shipments(id, business_id)
);

create table if not exists public.receipt_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  receipt_id uuid not null,
  shipment_item_id uuid not null,
  quantity_received numeric(14,3) not null default 0 check (quantity_received >= 0),
  quantity_accepted numeric(14,3) not null default 0 check (quantity_accepted >= 0),
  discrepancy_type text check (discrepancy_type in ('missing','extra','damaged','wrong_item','other')),
  discrepancy_resolution text not null default 'none'
    check (discrepancy_resolution in ('none','pending','accepted_shortage','returned_to_supplier','supplier_credit','extra_accepted')),
  discrepancy_note text,
  evidence_storage_path text,
  resolved_by uuid references public.profiles(id),
  resolved_at timestamptz,
  resolution_note text,
  unique (id, business_id),
  check (quantity_accepted <= quantity_received),
  foreign key (receipt_id, business_id)
    references public.receipts(id, business_id),
  foreign key (shipment_item_id, business_id)
    references public.shipment_items(id, business_id)
);

create table if not exists public.presale_allocations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  receipt_item_id uuid not null,
  order_item_id uuid not null,
  product_id uuid not null,
  warehouse_id uuid not null,
  quantity numeric(14,3) not null check (quantity > 0),
  allocation_type text not null default 'fifo'
    check (allocation_type in ('fifo','manual_override')),
  override_reason text,
  allocated_by uuid references public.profiles(id),
  allocated_at timestamptz not null default now(),
  idempotency_key text,
  unique (business_id, idempotency_key),
  foreign key (receipt_item_id, business_id)
    references public.receipt_items(id, business_id),
  foreign key (order_item_id, business_id)
    references public.order_items(id, business_id),
  foreign key (product_id, business_id)
    references public.products(id, business_id),
  foreign key (warehouse_id, business_id)
    references public.warehouses(id, business_id)
);

-- ---------- Ventas, devoluciones y reembolsos ----------
create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  sale_number text not null,
  order_id uuid not null,
  sold_at timestamptz not null default now(),
  subtotal numeric(14,2) not null check (subtotal >= 0),
  delivery_fee numeric(14,2) not null default 0 check (delivery_fee >= 0),
  discount_total numeric(14,2) not null default 0 check (discount_total = 0),
  total numeric(14,2) not null check (total >= 0),
  created_by uuid references public.profiles(id),
  idempotency_key text,
  unique (business_id, sale_number),
  unique (order_id),
  unique (id, business_id),
  unique (business_id, idempotency_key),
  foreign key (order_id, business_id)
    references public.orders(id, business_id)
);

create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  sale_id uuid not null,
  order_item_id uuid not null,
  product_id uuid not null,
  warehouse_id uuid not null,
  product_name_snapshot text not null,
  sku_snapshot text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  unit_cost numeric(14,4) not null default 0 check (unit_cost >= 0),
  line_total numeric(14,2) not null check (line_total >= 0),
  unique (id, business_id),
  foreign key (sale_id, business_id)
    references public.sales(id, business_id),
  foreign key (order_item_id, business_id)
    references public.order_items(id, business_id),
  foreign key (product_id, business_id)
    references public.products(id, business_id),
  foreign key (warehouse_id, business_id)
    references public.warehouses(id, business_id)
);

create table if not exists public.sales_returns (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  return_number text not null,
  sale_id uuid not null,
  sale_item_id uuid not null,
  warehouse_id uuid not null,
  quantity numeric(14,3) not null check (quantity > 0),
  reason text not null,
  inventory_disposition text not null
    check (inventory_disposition in ('sellable','unsellable','no_restock')),
  inspection_status text not null default 'inspected'
    check (inspection_status in ('pending','inspected')),
  returned_at timestamptz not null default now(),
  processed_by uuid references public.profiles(id),
  idempotency_key text,
  unique (business_id, return_number),
  unique (id, business_id),
  unique (business_id, idempotency_key),
  foreign key (sale_id, business_id)
    references public.sales(id, business_id),
  foreign key (sale_item_id, business_id)
    references public.sale_items(id, business_id),
  foreign key (warehouse_id, business_id)
    references public.warehouses(id, business_id)
);

create table if not exists public.customer_refunds (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  order_id uuid not null,
  sale_id uuid,
  sales_return_id uuid,
  cash_account_id uuid,
  cash_movement_id uuid,
  amount numeric(14,2) not null check (amount > 0),
  payment_method text,
  reference_code text,
  reason text not null,
  status text not null default 'refunded'
    check (status in ('pending','refunded','settled_as_credit')),
  authorized_by uuid references public.profiles(id),
  refunded_at timestamptz not null default now(),
  idempotency_key text,
  unique (id, business_id),
  unique (business_id, idempotency_key),
  foreign key (order_id, business_id)
    references public.orders(id, business_id),
  foreign key (sale_id, business_id)
    references public.sales(id, business_id),
  foreign key (sales_return_id, business_id)
    references public.sales_returns(id, business_id),
  foreign key (cash_account_id, business_id)
    references public.cash_accounts(id, business_id),
  foreign key (cash_movement_id, business_id)
    references public.cash_movements(id, business_id)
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
  dedupe_key text,
  created_at timestamptz not null default now(),
  unique (business_id, dedupe_key)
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

-- ---------- Índices operativos y de búsqueda ----------
create index if not exists idx_memberships_user_status on public.memberships(user_id, status);
create index if not exists idx_products_business_name on public.products(business_id, name);
create index if not exists idx_products_business_category on public.products(business_id, category_id);
create index if not exists idx_products_search_trgm on public.products using gin (search_normalized gin_trgm_ops);
create index if not exists idx_product_codes_lookup on public.product_codes(business_id, code_normalized);
create index if not exists idx_keywords_lookup on public.product_keywords(business_id, keyword_normalized);
create index if not exists idx_balances_product on public.inventory_balances(business_id, product_id);
create index if not exists idx_stock_movements_product_date on public.stock_movements(business_id, product_id, created_at desc);
create index if not exists idx_orders_status_date on public.orders(business_id, status, created_at desc);
create index if not exists idx_orders_expires_at on public.orders(business_id, reservation_expires_at) where status = 'reserved';
create index if not exists idx_orders_customer on public.orders(business_id, customer_id, created_at desc);
create index if not exists idx_order_items_presale_queue on public.order_items(business_id, product_id, created_at) where sourcing_type = 'presale';
create index if not exists idx_order_payments_order on public.order_payments(business_id, order_id, received_at);
create index if not exists idx_cash_movements_account_date on public.cash_movements(business_id, cash_account_id, created_at desc);
create index if not exists idx_purchases_supplier_date on public.purchases(business_id, supplier_id, purchased_at desc);
create index if not exists idx_supplier_payments_purchase on public.supplier_payments(business_id, purchase_id, paid_at);
create index if not exists idx_customer_refunds_order on public.customer_refunds(business_id, order_id, refunded_at);
create index if not exists idx_notifications_inbox on public.notifications(business_id, recipient_user_id, dismissed_at, created_at desc);
create index if not exists idx_audit_logs_entity on public.audit_logs(business_id, entity_type, entity_id, created_at desc);
create index if not exists idx_audit_logs_created on public.audit_logs(business_id, created_at desc);
