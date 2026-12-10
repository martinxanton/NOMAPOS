-- ============================================================================
-- SISTEMA DE GESTIÓN DEL NEGOCIO (NOMA) - MIGRACIÓN 0005
-- Revocar EXECUTE a authenticated en helpers internos y fijar search_path restante
-- ============================================================================

revoke all on function public.next_business_sequence(uuid, text, text, integer) from public, anon, authenticated;
revoke all on function public.write_audit_log(uuid, text, text, uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.seed_business_defaults(uuid) from public, anon, authenticated;

-- Asegurar search_path en normalize_search_text
create or replace function public.normalize_search_text(p_text text)
returns text
language sql
stable
set search_path = public, pg_temp
as $$
  select lower(trim(regexp_replace(coalesce(public.unaccent(p_text), ''), '\s+', ' ', 'g')));
$$;
