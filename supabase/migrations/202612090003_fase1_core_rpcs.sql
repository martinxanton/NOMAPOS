-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO (NOMA) - MIGRACIÓN 0003
-- RPCs base de Fase 1: multiempresa, roles/permisos, configuración y notificaciones
-- ============================================================================

-- 1. Generador atómico de correlativos por negocio
create or replace function public.next_business_sequence(
  p_business_id uuid,
  p_sequence_key text,
  p_prefix text,
  p_pad integer default 5
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_next bigint;
begin
  insert into public.business_sequences(business_id, sequence_key, last_value)
  values (p_business_id, p_sequence_key, 0)
  on conflict (business_id, sequence_key) do nothing;

  update public.business_sequences
     set last_value = last_value + 1
   where business_id = p_business_id
     and sequence_key = p_sequence_key
  returning last_value into v_next;

  return p_prefix || '-' || lpad(v_next::text, p_pad, '0');
end;
$$;

revoke all on function public.next_business_sequence(uuid, text, text, integer) from public;

-- 2. Helper interno de auditoría (actor siempre tomado de auth.uid(), nunca del cliente)
create or replace function public.write_audit_log(
  p_business_id uuid,
  p_action text,
  p_entity_type text,
  p_entity_id uuid default null,
  p_before_data jsonb default null,
  p_after_data jsonb default null,
  p_context jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  insert into public.audit_logs(
    business_id, actor_id, action, entity_type, entity_id, before_data, after_data, context
  ) values (
    p_business_id, auth.uid(), p_action, p_entity_type, p_entity_id, p_before_data, p_after_data, p_context
  )
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.write_audit_log(uuid, text, text, uuid, jsonb, jsonb, jsonb) from public;

-- 3. Inicializador de roles del sistema (03_matriz_permisos.md) y catálogos base
create or replace function public.seed_business_defaults(p_business_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_role uuid;
  v_admin_role uuid;
  v_oper_role  uuid;
  v_view_role  uuid;
  v_cash_id    uuid;
  v_yape_id    uuid;
  v_plin_id    uuid;
  v_bank_id    uuid;
begin
  -- Roles de sistema
  insert into public.roles(business_id, role_key, name, description, is_system)
  values (p_business_id, 'owner', 'Propietario', 'Control total del negocio, finanzas sensibles, capital y permisos', true)
  on conflict (business_id, name) do update set role_key = 'owner'
  returning id into v_owner_role;

  insert into public.roles(business_id, role_key, name, description, is_system)
  values (p_business_id, 'admin', 'Administrador', 'Gestión operativa integral; finanzas sensibles y capital restringidos', true)
  on conflict (business_id, name) do update set role_key = 'admin'
  returning id into v_admin_role;

  insert into public.roles(business_id, role_key, name, description, is_system)
  values (p_business_id, 'operator', 'Operador', 'Operación diaria de catálogo, clientes, pedidos y preparación', true)
  on conflict (business_id, name) do update set role_key = 'operator'
  returning id into v_oper_role;

  insert into public.roles(business_id, role_key, name, description, is_system)
  values (p_business_id, 'viewer', 'Consulta', 'Solo lectura en los módulos expresamente concedidos', true)
  on conflict (business_id, name) do update set role_key = 'viewer'
  returning id into v_view_role;

  -- Propietario: todos los permisos (✓)
  insert into public.role_permissions(role_id, permission_id)
  select v_owner_role, id from public.permissions
  on conflict do nothing;

  -- Administrador: permisos por defecto (✓) según 03_matriz_permisos.md
  insert into public.role_permissions(role_id, permission_id)
  select v_admin_role, id
  from public.permissions
  where code = any(array[
    'dashboard.view',
    'products.read','products.write','products.taxonomy.manage',
    'inventory.read',
    'purchases.read','purchases.write','shipments.write','receipts.write','receipts.discrepancies',
    'customers.read','customers.write',
    'orders.read','orders.create','orders.payment.record','orders.prepare','orders.deliver',
    'sales.read','returns.create',
    'notifications.read'
  ])
  on conflict do nothing;

  -- Operador: permisos por defecto (✓) según 03_matriz_permisos.md
  insert into public.role_permissions(role_id, permission_id)
  select v_oper_role, id
  from public.permissions
  where code = any(array[
    'dashboard.view',
    'products.read',
    'inventory.read',
    'customers.read','customers.write',
    'orders.read','orders.create','orders.prepare',
    'sales.read',
    'notifications.read'
  ])
  on conflict do nothing;

  -- Consulta: todos los módulos requieren concesión explícita (△ / —), ninguno por defecto salvo notificaciones opcionales
  -- Se deja sin permisos por defecto (denegar por defecto).

  -- Almacén inicial
  if not exists (select 1 from public.warehouses where business_id = p_business_id) then
    insert into public.warehouses(business_id, name, is_default)
    values (p_business_id, 'Almacén principal', true);
  end if;

  -- Cuentas de caja iniciales y métodos de pago
  insert into public.cash_accounts(business_id, name, account_type)
  values (p_business_id, 'Efectivo', 'cash')
  on conflict (business_id, name) do update set is_active = true
  returning id into v_cash_id;

  insert into public.cash_accounts(business_id, name, account_type)
  values (p_business_id, 'Yape', 'yape')
  on conflict (business_id, name) do update set is_active = true
  returning id into v_yape_id;

  insert into public.cash_accounts(business_id, name, account_type)
  values (p_business_id, 'Plin', 'plin')
  on conflict (business_id, name) do update set is_active = true
  returning id into v_plin_id;

  insert into public.cash_accounts(business_id, name, account_type)
  values (p_business_id, 'Transferencia bancaria', 'bank')
  on conflict (business_id, name) do update set is_active = true
  returning id into v_bank_id;

  insert into public.payment_methods(business_id, code, name, default_cash_account_id)
  values
    (p_business_id, 'cash', 'Efectivo', v_cash_id),
    (p_business_id, 'yape', 'Yape', v_yape_id),
    (p_business_id, 'plin', 'Plin', v_plin_id),
    (p_business_id, 'transfer', 'Transferencia', v_bank_id)
  on conflict (business_id, code) do nothing;

  -- Categorías iniciales (Spec §4.2: iniciar con Juguetes y Tecnología)
  insert into public.categories(business_id, name, description)
  values
    (p_business_id, 'Juguetes', 'Categoría inicial de juguetes'),
    (p_business_id, 'Tecnología', 'Categoría inicial de tecnología')
  on conflict (business_id, name) do nothing;

  -- Configuración inicial
  insert into public.business_settings(business_id, setting_key, setting_value)
  values
    (p_business_id, 'deposit_amount', '5.00'::jsonb),
    (p_business_id, 'reservation_hours', '48'::jsonb),
    (p_business_id, 'discounts_enabled', 'false'::jsonb),
    (p_business_id, 'delivery_default_fee', '0.00'::jsonb),
    (p_business_id, 'allow_partial_delivery', 'false'::jsonb)
  on conflict (business_id, setting_key) do nothing;
end;
$$;

revoke all on function public.seed_business_defaults(uuid) from public;

-- 4. Alta controlada de empresa (solo bootstrap inicial si no existen empresas o por un Propietario existente)
create or replace function public.create_business(p_name text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_business uuid;
  v_membership uuid;
  v_owner_role uuid;
  v_existing_businesses bigint;
  v_is_existing_owner boolean;
begin
  if v_user is null then
    raise exception 'Debes iniciar sesión';
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'El nombre de la empresa es obligatorio';
  end if;

  select count(*) into v_existing_businesses from public.businesses;
  select exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id and mr.business_id = m.business_id
    join public.roles r on r.id = mr.role_id and r.business_id = mr.business_id
    where m.user_id = v_user and m.status = 'active' and r.role_key = 'owner'
  ) into v_is_existing_owner;

  if v_existing_businesses > 0 and not v_is_existing_owner then
    raise exception 'Solo un propietario autorizado puede crear nuevas empresas';
  end if;

  insert into public.profiles(id) values (v_user) on conflict (id) do nothing;

  insert into public.businesses(name) values (trim(p_name)) returning id into v_business;

  perform public.seed_business_defaults(v_business);

  select id into v_owner_role
  from public.roles
  where business_id = v_business and role_key = 'owner'
  limit 1;

  insert into public.memberships(business_id, user_id, status, joined_at)
  values (v_business, v_user, 'active', now())
  returning id into v_membership;

  insert into public.membership_roles(membership_id, business_id, role_id)
  values (v_membership, v_business, v_owner_role);

  perform public.write_audit_log(
    v_business, 'business.created', 'business', v_business,
    null, jsonb_build_object('name', trim(p_name)), null
  );

  return v_business;
end;
$$;

revoke all on function public.create_business(text) from public;
grant execute on function public.create_business(text) to authenticated;

-- 5. Contexto del usuario autenticado (empresas, roles y permisos efectivos)
create or replace function public.get_my_businesses()
returns table (
  business_id uuid,
  business_name text,
  currency_code char(3),
  timezone text,
  membership_id uuid,
  membership_status text,
  role_id uuid,
  role_key text,
  role_name text,
  permission_codes text[]
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    b.id as business_id,
    b.name as business_name,
    b.currency_code,
    b.timezone,
    m.id as membership_id,
    m.status as membership_status,
    r.id as role_id,
    r.role_key,
    r.name as role_name,
    coalesce(
      (
        select array_agg(distinct p.code order by p.code)
        from public.membership_roles mr2
        join public.role_permissions rp2 on rp2.role_id = mr2.role_id
        join public.permissions p on p.id = rp2.permission_id
        where mr2.membership_id = m.id and mr2.business_id = m.business_id
      ),
      array[]::text[]
    ) as permission_codes
  from public.memberships m
  join public.businesses b on b.id = m.business_id
  left join public.membership_roles mr on mr.membership_id = m.id and mr.business_id = m.business_id
  left join public.roles r on r.id = mr.role_id and r.business_id = mr.business_id
  where m.user_id = auth.uid()
    and m.status = 'active'
    and b.is_active = true
  order by b.created_at asc;
$$;

revoke all on function public.get_my_businesses() from public;
grant execute on function public.get_my_businesses() to authenticated;

-- 6. Gestión segura de roles, permisos y membresías (con protección de Propietario)
create or replace function public.admin_set_role_permissions(
  p_business_id uuid,
  p_role_id uuid,
  p_permission_codes text[]
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.roles%rowtype;
  v_caller_is_owner boolean;
  v_before jsonb;
  v_after jsonb;
  v_forbidden_for_role text[];
begin
  if not public.has_business_permission(p_business_id, 'team.roles.manage') then
    raise exception 'No tienes permiso para gestionar roles y permisos';
  end if;

  select * into v_role
  from public.roles
  where id = p_role_id and business_id = p_business_id
  for update;

  if not found then
    raise exception 'Rol no encontrado en esta empresa';
  end if;

  v_caller_is_owner := public.is_business_owner(p_business_id);

  if v_role.role_key = 'owner' then
    raise exception 'El rol Propietario mantiene todos los permisos y no puede reducirse';
  end if;

  if not v_caller_is_owner and ('capital.manage' = any(coalesce(p_permission_codes, array[]::text[]))
     or 'reports.sensitive.view' = any(coalesce(p_permission_codes, array[]::text[]))) then
    raise exception 'Solo el Propietario puede conceder permisos financieros sensibles o de capital';
  end if;

  -- Reglas duras de 03_matriz_permisos.md (acciones marcadas con — nunca se conceden)
  if v_role.role_key = 'admin' then
    if 'capital.manage' = any(coalesce(p_permission_codes, array[]::text[])) then
      raise exception 'El rol Administrador no puede gestionar aportes ni devoluciones de capital';
    end if;
  elsif v_role.role_key = 'operator' then
    v_forbidden_for_role := array[
      'reports.sensitive.view','inventory.adjust','inventory.transfer',
      'refunds.authorize','cash.read','expenses.write','capital.manage',
      'supplier_payments.write','cash.close','team.users.manage',
      'team.roles.manage','audit.read','settings.manage'
    ];
    if exists (select 1 from unnest(coalesce(p_permission_codes, array[]::text[])) c where c = any(v_forbidden_for_role)) then
      raise exception 'Permiso no permitido para el rol Operador según la matriz de permisos';
    end if;
  elsif v_role.role_key = 'viewer' then
    v_forbidden_for_role := array[
      'reports.sensitive.view','products.write','products.taxonomy.manage',
      'inventory.adjust','inventory.transfer','purchases.write','shipments.write',
      'receipts.write','receipts.discrepancies','customers.write','orders.create',
      'orders.payment.record','orders.reschedule_cancel','orders.prepare','orders.deliver',
      'returns.create','refunds.authorize','cash.read','expenses.write','capital.manage',
      'supplier_payments.write','cash.close','team.users.manage','team.roles.manage',
      'audit.read','settings.manage'
    ];
    if exists (select 1 from unnest(coalesce(p_permission_codes, array[]::text[])) c where c = any(v_forbidden_for_role)) then
      raise exception 'El rol Consulta es estrictamente de solo lectura';
    end if;
  end if;

  select jsonb_agg(p.code order by p.code) into v_before
  from public.role_permissions rp
  join public.permissions p on p.id = rp.permission_id
  where rp.role_id = p_role_id;

  delete from public.role_permissions where role_id = p_role_id;

  insert into public.role_permissions(role_id, permission_id)
  select p_role_id, p.id
  from public.permissions p
  where p.code = any(coalesce(p_permission_codes, array[]::text[]))
  on conflict do nothing;

  select jsonb_agg(p.code order by p.code) into v_after
  from public.role_permissions rp
  join public.permissions p on p.id = rp.permission_id
  where rp.role_id = p_role_id;

  perform public.write_audit_log(
    p_business_id, 'role_permissions.updated', 'role', p_role_id,
    jsonb_build_object('role_name', v_role.name, 'permissions', coalesce(v_before, '[]'::jsonb)),
    jsonb_build_object('role_name', v_role.name, 'permissions', coalesce(v_after, '[]'::jsonb)),
    null
  );
end;
$$;

revoke all on function public.admin_set_role_permissions(uuid, uuid, text[]) from public;
grant execute on function public.admin_set_role_permissions(uuid, uuid, text[]) to authenticated;

create or replace function public.admin_assign_member_role(
  p_business_id uuid,
  p_membership_id uuid,
  p_role_id uuid,
  p_status text default 'active'
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership public.memberships%rowtype;
  v_target_role public.roles%rowtype;
  v_current_is_owner boolean;
  v_caller_is_owner boolean;
  v_active_owners bigint;
begin
  if not public.has_business_permission(p_business_id, 'team.users.manage') then
    raise exception 'No tienes permiso para gestionar usuarios';
  end if;

  if p_status not in ('active','suspended','left') then
    raise exception 'Estado de membresía inválido';
  end if;

  select * into v_membership
  from public.memberships
  where id = p_membership_id and business_id = p_business_id
  for update;

  if not found then
    raise exception 'Membresía no encontrada';
  end if;

  select * into v_target_role
  from public.roles
  where id = p_role_id and business_id = p_business_id;

  if not found then
    raise exception 'Rol destino no encontrado';
  end if;

  select exists (
    select 1
    from public.membership_roles mr
    join public.roles r on r.id = mr.role_id and r.business_id = mr.business_id
    where mr.membership_id = p_membership_id and mr.business_id = p_business_id and r.role_key = 'owner'
  ) into v_current_is_owner;

  v_caller_is_owner := public.is_business_owner(p_business_id);

  if (v_current_is_owner or v_target_role.role_key = 'owner') and not v_caller_is_owner then
    raise exception 'Solo un Propietario puede gestionar o asignar el rol Propietario';
  end if;

  if v_current_is_owner and (v_target_role.role_key <> 'owner' or p_status <> 'active') then
    select count(*) into v_active_owners
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id and mr.business_id = m.business_id
    join public.roles r on r.id = mr.role_id and r.business_id = mr.business_id
    where m.business_id = p_business_id
      and m.status = 'active'
      and r.role_key = 'owner'
      and m.id <> p_membership_id;

    if v_active_owners = 0 then
      raise exception 'La empresa debe mantener al menos un Propietario activo';
    end if;
  end if;

  update public.memberships
     set status = p_status,
         joined_at = coalesce(joined_at, case when p_status = 'active' then now() else null end)
   where id = p_membership_id and business_id = p_business_id;

  delete from public.membership_roles
   where membership_id = p_membership_id and business_id = p_business_id;

  insert into public.membership_roles(membership_id, business_id, role_id)
  values (p_membership_id, p_business_id, p_role_id);

  perform public.write_audit_log(
    p_business_id, 'membership.updated', 'membership', p_membership_id,
    jsonb_build_object('status', v_membership.status),
    jsonb_build_object('status', p_status, 'role_id', p_role_id, 'role_name', v_target_role.name),
    null
  );
end;
$$;

revoke all on function public.admin_assign_member_role(uuid, uuid, uuid, text) from public;
grant execute on function public.admin_assign_member_role(uuid, uuid, uuid, text) to authenticated;

-- 7. Configuración operativa de empresa, almacenes y cajas
create or replace function public.update_business_setting(
  p_business_id uuid,
  p_key text,
  p_value jsonb
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before jsonb;
begin
  if not public.has_business_permission(p_business_id, 'settings.manage') then
    raise exception 'No tienes permiso para configurar el negocio';
  end if;

  if p_key = 'discounts_enabled' and (p_value::text <> 'false') then
    raise exception 'Los descuentos están deshabilitados en V1';
  end if;

  select setting_value into v_before
  from public.business_settings
  where business_id = p_business_id and setting_key = p_key;

  insert into public.business_settings(business_id, setting_key, setting_value, updated_by)
  values (p_business_id, p_key, p_value, auth.uid())
  on conflict (business_id, setting_key) do update
    set setting_value = excluded.setting_value,
        updated_by = auth.uid(),
        updated_at = now();

  perform public.write_audit_log(
    p_business_id, 'business_setting.updated', 'business_settings', null,
    jsonb_build_object('key', p_key, 'value', v_before),
    jsonb_build_object('key', p_key, 'value', p_value),
    null
  );
end;
$$;

revoke all on function public.update_business_setting(uuid, text, jsonb) from public;
grant execute on function public.update_business_setting(uuid, text, jsonb) to authenticated;

create or replace function public.upsert_warehouse(
  p_business_id uuid,
  p_warehouse_id uuid default null,
  p_name text default '',
  p_address text default null,
  p_is_default boolean default false,
  p_is_active boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if not public.has_business_permission(p_business_id, 'settings.manage') then
    raise exception 'No tienes permiso para gestionar almacenes';
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'El nombre del almacén es obligatorio';
  end if;

  if p_is_default then
    update public.warehouses set is_default = false where business_id = p_business_id;
  end if;

  if p_warehouse_id is null then
    insert into public.warehouses(business_id, name, address, is_default, is_active)
    values (p_business_id, trim(p_name), p_address, p_is_default, p_is_active)
    returning id into v_id;
  else
    update public.warehouses
       set name = trim(p_name),
           address = p_address,
           is_default = p_is_default,
           is_active = p_is_active
     where id = p_warehouse_id and business_id = p_business_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Almacén no encontrado';
    end if;
  end if;

  perform public.write_audit_log(
    p_business_id, 'warehouse.upserted', 'warehouse', v_id,
    null, jsonb_build_object('name', trim(p_name), 'is_default', p_is_default, 'is_active', p_is_active), null
  );

  return v_id;
end;
$$;

revoke all on function public.upsert_warehouse(uuid, uuid, text, text, boolean, boolean) from public;
grant execute on function public.upsert_warehouse(uuid, uuid, text, text, boolean, boolean) to authenticated;

-- 8. Notificaciones (lectura / descarte controlado)
create or replace function public.mark_notification_read(
  p_business_id uuid,
  p_notification_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.has_business_permission(p_business_id, 'notifications.read') then
    raise exception 'No tienes permiso para gestionar notificaciones';
  end if;

  update public.notifications
     set read_at = coalesce(read_at, now())
   where id = p_notification_id
     and business_id = p_business_id
     and (recipient_user_id is null or recipient_user_id = auth.uid());
end;
$$;

create or replace function public.mark_all_notifications_read(p_business_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.has_business_permission(p_business_id, 'notifications.read') then
    raise exception 'No tienes permiso para gestionar notificaciones';
  end if;

  update public.notifications
     set read_at = coalesce(read_at, now())
   where business_id = p_business_id
     and read_at is null
     and (recipient_user_id is null or recipient_user_id = auth.uid());
end;
$$;

create or replace function public.dismiss_notification(
  p_business_id uuid,
  p_notification_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.has_business_permission(p_business_id, 'notifications.read') then
    raise exception 'No tienes permiso para gestionar notificaciones';
  end if;

  update public.notifications
     set read_at = coalesce(read_at, now()),
         dismissed_at = coalesce(dismissed_at, now())
   where id = p_notification_id
     and business_id = p_business_id
     and (recipient_user_id is null or recipient_user_id = auth.uid());
end;
$$;

revoke all on function public.mark_notification_read(uuid, uuid) from public;
revoke all on function public.mark_all_notifications_read(uuid) from public;
revoke all on function public.dismiss_notification(uuid, uuid) from public;
grant execute on function public.mark_notification_read(uuid, uuid) to authenticated;
grant execute on function public.mark_all_notifications_read(uuid) to authenticated;
grant execute on function public.dismiss_notification(uuid, uuid) to authenticated;
