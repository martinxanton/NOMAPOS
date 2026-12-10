-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO (NOMA) - MIGRACIÓN 0004
-- Endurecimiento de privilegios (revocar EXECUTE a anon) y optimización RLS
-- ============================================================================

-- 1. Fijar search_path en try_parse_uuid
create or replace function public.try_parse_uuid(p_text text)
returns uuid
language plpgsql
immutable
set search_path = public, pg_temp
as $$
begin
  return p_text::uuid;
exception when others then
  return null;
end;
$$;

-- 2. Revocar EXECUTE a anon y public en todas las funciones SECURITY DEFINER de negocio
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef = true
  loop
    execute format('revoke all on function %s from public, anon', r.sig);
    if r.sig::text not like 'public.next_business_sequence%'
       and r.sig::text not like 'public.write_audit_log%'
       and r.sig::text not like 'public.seed_business_defaults%' then
      execute format('grant execute on function %s to authenticated', r.sig);
    end if;
  end loop;
end $$;

-- 3. Optimizar políticas RLS con (select auth.uid()) para evitar initplan por fila
drop policy if exists profile_self_or_coworker_select on public.profiles;
drop policy if exists profile_self_insert on public.profiles;
drop policy if exists profile_self_update on public.profiles;

create policy profile_self_or_coworker_select on public.profiles for select to authenticated
  using (
    id = (select auth.uid())
    or exists (
      select 1
      from public.memberships m_me
      join public.memberships m_other on m_other.business_id = m_me.business_id
      where m_me.user_id = (select auth.uid())
        and m_me.status = 'active'
        and m_other.user_id = profiles.id
    )
  );
create policy profile_self_insert on public.profiles for insert to authenticated
  with check (id = (select auth.uid()));
create policy profile_self_update on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

drop policy if exists memberships_select on public.memberships;
create policy memberships_select on public.memberships for select to authenticated
  using (user_id = (select auth.uid()) or public.is_business_member(business_id));

drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications for select to authenticated
  using (
    public.has_business_permission(business_id, 'notifications.read')
    and (recipient_user_id is null or recipient_user_id = (select auth.uid()))
  );
