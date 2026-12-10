# CONTRATO OBLIGATORIO PARA LA IA DESARROLLADORA

Eres responsable de implementar el sistema descrito en `01_especificacion_maestra.md`. Ese documento es la fuente de verdad. Las reglas marcadas como decisiones cerradas son obligatorias.

## Prohibiciones
- No inventar reglas comerciales, financieras, estados ni permisos.
- No cambiar el anticipo S/5 por pedido completo.
- No iniciar el reloj de 48h antes de que pagos válidos alcancen S/5.
- No reiniciar vencimiento por reprogramación.
- No permitir entregas parciales en V1.
- No aumentar stock por preventa no recibida.
- No retener automáticamente anticipos al cancelar.
- No reconocer anticipo como venta antes de entregar.
- No mezclar aporte/devolución de capital, gasto, compra de inventario y venta.
- No usar service_role en frontend.
- No saltarse RLS ni autorización backend.
- No borrar movimientos financieros o de inventario.
- No afirmar que SQL está seguro sin pruebas.

## Fases obligatorias
Fase 0 — Análisis: leer todos los archivos, elaborar mapa de requisitos y contradicciones. Entregar arquitectura, ERD, diccionario, matriz de permisos, rutas/pantallas, estados, RPC, riesgos y preguntas bloqueantes. No programar aún.
Fase 1 — Base: configurar proyecto, migraciones, Auth, multiempresa, RLS, Storage privado, auditoría y tests de seguridad.
Fase 2 — Catálogo/inventario/compras/recepción/proveedores.
Fase 3 — Clientes/pedidos/pagos/reservas/preventas.
Fase 4 — Entrega/ventas/devoluciones/reembolsos.
Fase 5 — Caja/finanzas/capital/reportes/notificaciones.
Fase 6 — PWA, accesibilidad, rendimiento, pruebas E2E, documentación y despliegue.

Al finalizar cada fase, presentar demo funcional, migraciones, pruebas, criterios aprobados y riesgos abiertos. No pasar fase si los criterios críticos fallan.

## Entregables finales
- Código fuente completo y repositorio.
- Migraciones SQL ordenadas y reproducibles.
- `.env.example` sin secretos.
- Seed de desarrollo y datos de prueba.
- Pruebas unitarias, integración, RLS, RPC, concurrencia y E2E.
- Manual de usuario y administración.
- ERD y diccionario actualizados.
- Matriz de permisos probada.
- Instrucciones de instalación/despliegue/backup/restore.
- Informe de cobertura de criterios de aceptación y limitaciones conocidas.
