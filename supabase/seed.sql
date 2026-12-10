-- ============================================================================
-- SEED DE DESARROLLO (SIN SECRETOS NI CONTRASEÑAS)
-- Ejecutar únicamente en entornos de desarrollo local/staging tras las migraciones.
-- Si ya existe la empresa "Noma", asegura defaults (almacén, categorías, cuentas y roles).
-- ============================================================================

do $$
declare
  v_biz uuid;
begin
  select id into v_biz from public.businesses where name = 'Noma' limit 1;
  if v_biz is null then
    insert into public.businesses(name, currency_code, timezone)
    values ('Noma', 'PEN', 'America/Lima')
    returning id into v_biz;
  end if;

  perform public.seed_business_defaults(v_biz);

  -- Punto de recogida inicial de ejemplo (idempotente)
  if not exists (select 1 from public.delivery_points where business_id = v_biz) then
    insert into public.delivery_points(business_id, name, address, opening_hours, instructions)
    values (
      v_biz,
      'Punto Principal Noma',
      'Dirección por configurar en Administración',
      'Lun-Sáb 10:00 - 19:00',
      'Presentar número de pedido al recoger'
    );
  end if;
end $$;
