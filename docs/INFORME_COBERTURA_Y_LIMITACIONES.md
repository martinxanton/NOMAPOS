# Informe de Cobertura de Criterios de Aceptación y Limitaciones — V1

Proyecto Supabase verificado: **Noma** (`tzadratahmgdnntbldxf`, PostgreSQL 17.12).  
Migraciones aplicadas y sincronizadas: `202612090001` a `202612090011` (11 archivos en `supabase/migrations/`).

---

## 1. Cobertura de los 18 Criterios de Aceptación Globales (`01_especificacion_maestra.md` §10)

| # | Criterio de aceptación | Estado | Evidencia de prueba |
|---|---|---|---|
| 1 | Aislamiento multiempresa (A vs B en API y RPC) | **Aprobado** | `npm run test:rls` (`tests/rls_security.test.mjs`) |
| 2 | Operador no cambia permisos ni ve capital sin concesión | **Aprobado** | `npm run test:rls`, `npm run test:fase5` |
| 3 | Escaneo SKU/código encuentra producto; desconocido permite crear o asociar sin duplicar | **Aprobado** | `npm run test:fase2` + `CatalogPage.tsx` / `BarcodeScannerModal.tsx` |
| 4 | Reservar nunca supera disponible; `disponible = físico − reservado` | **Aprobado** | Constraints SQL + `npm run test:fase2`, `npm run test:fase3` |
| 5 | Recepción parcial solo ingresa cantidades aceptadas con movimientos auditados | **Aprobado** | `npm run test:fase2` (`save_or_confirm_receipt`) |
| 6 | Pago parcial < S/ 5 no activa reserva | **Aprobado** | `npm run test:fase3` (pago S/ 3 mantiene `pending_deposit`) |
| 7 | Al alcanzar S/ 5 inicia exactamente un reloj de 48h (desde stock físico) | **Aprobado** | `npm run test:fase3` (`record_order_payment` y `allocate_presale_stock`) |
| 8 | Reprogramar 1 vez no reinicia reloj; 2da reprogramación rechazada | **Aprobado** | `npm run test:fase3` (`uq_order_reschedules_one_per_order`) |
| 9 | Job de vencimiento libera reserva una sola vez y audita | **Aprobado** | `npm run test:fase3` (`expire_overdue_reservations` x2 idempotente) + `pg_cron` |
| 10 | Preventa no recibida no altera físico ni disponible | **Aprobado** | `npm run test:fase3` |
| 11 | Recepción de preventa asigna FIFO sin sobreasignar | **Aprobado** | `npm run test:fase3` (4 recibidas -> 3 a P1, 1 a P2) |
| 12 | Entrega completa crea 1 venta y 1 salida de stock idempotente | **Aprobado** | `npm run test:fase4` (`deliver_order` x2 + 0 caja duplicada) |
| 13 | Cancelar libera reservas y no retiene dinero automáticamente | **Aprobado** | `npm run test:fase3` (`cancel_order` devuelve `paid_to_resolve`) |
| 14 | Devolución no excede vendidas; solo `sellable` reingresa stock | **Aprobado** | `npm run test:fase4` (`create_sales_return`) |
| 15 | Aportes, devolución capital, gastos, compras y ventas clasificados por separado | **Aprobado** | `npm run test:fase5` (`get_financial_overview`) |
| 16 | Caja no se presenta como ganancia | **Aprobado** | `FinancePage.tsx` y `ReportsPage.tsx` |
| 17 | Historial financiero e inventario inmutable (no se borra) | **Aprobado** | Triggers `trg_immutable_no_ud` + `npm run test:rls` |
| 18 | Filtros/paginación servidor-side y reportes concilian con tablas fuente | **Aprobado** | RPC paginadas + `npm run test:fase5` |

---

## 2. Limitaciones Conocidas en V1

1. **Alta de nuevos usuarios en `auth.users` desde la UI:** Por seguridad (`service_role` nunca reside en el navegador), las 2 cuentas iniciales por DNI (`72730416` y `72849091`) se aprovisionaron vía Admin API. Para crear nuevas cuentas de `Operador`/`Administrador` directamente desde `/administracion` sin panel de Supabase, se recomienda desplegar una Supabase Edge Function autenticada por JWT con `SUPABASE_SERVICE_ROLE_KEY` en el servidor.
2. **Descuentos manuales:** Deshabilitados por decisión cerrada de V1 (`discount_total = 0` validado en esquema SQL).
3. **Impuestos y facturación electrónica (SUNAT/IGV):** Fuera del alcance V1; los reportes son gerenciales internos y no sustituyen contabilidad fiscal certificada.
4. **Entregas parciales:** Prohibidas en V1; todo pedido debe estar completo antes de pasar a `ready` y `delivered`.
5. **Pruebas E2E en navegador real (Playwright):** La verificación automatizada actual cubre pruebas unitarias/componentes (Vitest) y pruebas de integración reales end-to-end contra PostgreSQL/Auth/RLS/RPC/Storage (`test:rls`, `test:fase2`–`test:fase5`); la automatización visual de navegador Playwright puede agregarse como pipeline CI adicional.
6. **Prueba de Restore completa:** Los comandos de backup y restore están documentados en `README.md`; se recomienda ejecutar una restauración de prueba sobre un proyecto Supabase de staging antes de salir a producción con dinero real.
