# MATRIZ DE PERMISOS — V1
Convención: ✓ permitido por defecto; △ requiere permiso explícito del propietario; — denegado. Toda autorización se valida en backend/RPC y RLS; la UI solo refleja permisos.

| Módulo/acción | Propietario | Administrador | Operador | Consulta |
|---|---:|---:|---:|---:|
| Ver dashboard operativo | ✓ | ✓ | ✓ | △ |
| Ver reportes financieros sensibles | ✓ | △ | — | — |
| Ver catálogo | ✓ | ✓ | ✓ | △ |
| Crear/editar/archivar productos | ✓ | ✓ | △ | — |
| Gestionar categorías/códigos | ✓ | ✓ | △ | — |
| Ver inventario y movimientos | ✓ | ✓ | ✓ | △ |
| Ajustar inventario | ✓ | △ | — | — |
| Transferir almacén | ✓ | △ | — | — |
| Crear compras/proveedores | ✓ | ✓ | △ | — |
| Registrar envío | ✓ | ✓ | △ | — |
| Contar/cerrar recepción | ✓ | ✓ | △ | — |
| Gestionar discrepancias | ✓ | ✓ | △ | — |
| Ver clientes | ✓ | ✓ | ✓ | △ |
| Crear/editar clientes | ✓ | ✓ | ✓ | — |
| Crear pedidos | ✓ | ✓ | ✓ | — |
| Registrar pagos de clientes | ✓ | ✓ | △ | — |
| Reprogramar/cancelar pedidos | ✓ | △ | △ | — |
| Preparar/marcar listo | ✓ | ✓ | ✓ | — |
| Confirmar entrega | ✓ | ✓ | △ | — |
| Registrar devolución | ✓ | ✓ | △ | — |
| Autorizar reembolso | ✓ | △ | — | — |
| Ver caja operativa | ✓ | △ | — | — |
| Registrar gasto/retiro | ✓ | △ | — | — |
| Aportes/devoluciones capital | ✓ | — | — | — |
| Registrar pago proveedor | ✓ | △ | — | — |
| Cerrar caja | ✓ | △ | — | — |
| Gestionar usuarios | ✓ | △ | — | — |
| Gestionar roles/permisos | ✓ | △ limitado | — | — |
| Ver auditoría | ✓ | △ | — | — |
| Configurar empresa/almacenes | ✓ | △ | — | — |

Administrador no puede gestionar propietario ni transferir propiedad. Las acciones △ deben concederse individualmente; denegar por defecto. El propietario puede modificar permisos y la app debe auditar cambios. Consulta es solo lectura.
