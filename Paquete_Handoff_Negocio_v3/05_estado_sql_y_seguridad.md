# ESTADO Y REQUISITOS DE BASE DE DATOS — NO CONFUNDIR CON CERTIFICACIÓN
Los archivos `001_schema_base.sql` y `002_hardening_rls_rpc.sql` heredados se incluyen como borradores de partida, no como migraciones certificadas. No ejecutar en producción sin revisión y pruebas.

## Trabajo obligatorio antes de producción
1. Ejecutar en proyecto Supabase de desarrollo limpio y registrar versión PostgreSQL/Supabase.
2. Corregir errores de sintaxis, nombres de constraints, referencias, tipos y orden de migración.
3. Verificar idempotencia y comportamiento de re-ejecución; usar migraciones versionadas no destructivas.
4. Completar RPC transaccionales: recepción, discrepancias, asignación FIFO, entrega/venta, cancelación/liberación, vencimiento, devolución, reembolso, pagos a proveedores y cierre de caja.
5. Implementar claves idempotentes únicas por empresa y operación.
6. Revisar concurrencia: locks apropiados al reservar, recibir, asignar preventa y entregar.
7. RLS en absolutamente todas las tablas expuestas, incluida auditoría y notificaciones.
8. Probar permisos por rol y dos empresas distintas mediante pruebas SQL automatizadas.
9. Crear Storage bucket privado y políticas por empresa/ruta; nunca bucket público para evidencias privadas.
10. Crear índices, constraints de unicidad por business_id y claves foráneas compuestas que eviten referencias cruzadas.
11. Añadir triggers o RPC para auditoría consistente, evitando que el cliente pueda falsificar actor.
12. Programar job de vencimientos y notificaciones; demostrar que es idempotente.
13. Validar fórmulas de costo promedio, ventas, reembolsos, caja y cuentas por pagar con fixtures.
14. Documentar rollback/backup y probar restauración.

## Condiciones de salida
No declarar “listo para producción” hasta que:
- Todas las migraciones corran desde cero sin error.
- Pruebas RLS multiempresa y por rol pasen.
- Pruebas de concurrencia/idempotencia pasen.
- Todas las RPC críticas tengan tests.
- Storage esté protegido.
- Backup/restore esté probado.
- No existan secretos en frontend ni repositorio.
