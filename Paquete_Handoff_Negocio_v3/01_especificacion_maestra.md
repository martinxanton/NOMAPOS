# ESPECIFICACIÓN MAESTRA CERRADA — SISTEMA DE GESTIÓN DEL NEGOCIO
Versión 3.0 | Fecha: 9 de diciembre de 2026
Estado: especificación funcional y técnica de handoff. La base SQL heredada requiere ejecución y validación antes de producción.

## 1. Propósito y regla de interpretación
Construir una aplicación web/PWA para administrar catálogo, inventario, compras, recepción, clientes, pedidos, reservas, preventas, entregas, ventas, devoluciones, caja, capital, gastos, notificaciones y reportes.

Este documento es la fuente rectora. Si un archivo heredado contradice este documento, prevalece esta versión. La IA desarrolladora no puede inventar políticas comerciales, alterar fórmulas, eliminar controles ni cambiar estados. Cualquier ambigüedad no resuelta debe registrarse como bloqueo y consultarse antes de implementarse. No sustituir una regla por una “práctica habitual”.

## 2. Decisiones cerradas de primera versión
1. Stack: React + Vite + TypeScript; Tailwind CSS; shadcn/ui/Radix; Supabase PostgreSQL, Auth y Storage; Recharts; ZXing Browser; React Hook Form + Zod; PWA.
2. Moneda PEN; zona horaria `America/Lima`.
3. Preparar multiempresa desde el inicio: `businesses` y `business_id` en datos de negocio, aunque inicialmente opere una empresa.
4. El identificador primario de producto es UUID. SKU interno legible único por negocio y autogenerado. QR/barcodes externos son opcionales y múltiples por producto.
5. Un almacén inicial, con modelo preparado para varios.
6. Disponible = stock físico − stock reservado. Preventa aún no recibida nunca incrementa stock físico ni disponible.
7. Todo cambio de inventario genera movimiento inmutable auditado. No editar saldo directamente ni borrar movimientos.
8. Flujo de compra: compra → preparación/envío → recepción y conciliación. Solo cantidad aceptada físicamente ingresa a stock.
9. Anticipo obligatorio inicial: S/ 5 por pedido completo, no por producto. Puede haber pagos parciales. El anticipo se aplica al total del pedido; no se cobra otro anticipo por delivery.
10. La reserva dura 48 horas. El reloj inicia cuando los pagos acumulados del pedido alcanzan S/ 5. El vencimiento libera automáticamente las reservas, mediante proceso programado idempotente.
11. Una sola reprogramación por pedido. La reprogramación cambia fecha de entrega, pero no reinicia ni extiende el reloj de reserva. Debe quedar auditada.
12. En V1 no se permite entrega parcial. La entrega completa confirma la venta y descuenta inventario atómicamente.
13. Delivery: tarifa fija por pedido, no por línea. Se guarda snapshot de tarifa y dirección en el pedido. El anticipo de S/5 se aplica al total del pedido, incluido delivery.
14. Cancelación no retiene automáticamente el anticipo. Registrar cancelación, pagos y reembolso/saldo por resolver. No automatizar penalidades ni retenciones.
15. Preventas: asignar stock recibido a pedidos elegibles por FIFO, según fecha/hora de pedido con anticipo confirmado. Ajustes manuales requieren motivo y auditoría.
16. Costeo de inventario: promedio ponderado móvil por producto y almacén, usando cantidades efectivamente aceptadas en recepción.
17. Cliente ocasional permitido: nombre y teléfono obligatorios; dirección solo obligatoria si es delivery.
18. Compras a crédito permitidas: generan cuenta por pagar; pagos a proveedor parciales.
19. Devoluciones: inspección y disposición de inventario, y reembolso financiero son decisiones/procesos relacionados pero separados.
20. Impuestos, facturación electrónica y comprobantes fiscales quedan fuera del MVP. No inventar tasas ni obligaciones.
21. Roles iniciales: Propietario, Administrador, Operador y Consulta. La matriz detallada de permisos de este paquete es obligatoria.
22. No usar Supabase `service_role` en navegador. RLS en todas las tablas expuestas. Operaciones críticas en funciones SQL/RPC transaccionales.
23. No borrar registros financieros, ventas, pagos, recepciones ni movimientos de inventario. Corregir con reversos/compensaciones auditadas.

## 3. Arquitectura
- Frontend SPA React/Vite/TS, diseño responsive móvil/tablet/escritorio, instalable como PWA.
- Supabase Auth para autenticación; PostgreSQL como fuente de verdad; Storage privado para imágenes/evidencias.
- Acceso por membresía y permisos. Todas las tablas de negocio llevan `business_id`.
- UUID para PK. Códigos humanos únicos por empresa: SKU, pedido, compra, venta, recepción y devolución.
- RLS por empresa y permiso. Validación también dentro de RPC; nunca confiar solo en ocultar botones.
- RPC transaccionales para: registrar pago, reservar/liberar, recepción, asignación de preventa, entrega/venta, cancelación, devolución/reembolso, pagos a proveedor, ajustes y cierre de caja.
- Idempotencia para acciones reintentables: clave única por operación/solicitud. Evitar doble pago, doble venta, doble recepción y doble salida de stock.
- Índices para business_id, estados, fechas, claves de búsqueda y relaciones. Paginación servidor-side.
- Búsqueda normalizada y eficiente; no descargar historiales completos.
- Imágenes comprimidas, WebP cuando sea viable y miniaturas en listados.
- Escaneo mediante cámara con alternativa de entrada manual.
- Manejo de errores de red, reintentos seguros y estados de carga/vacío/error.

## 4. Módulos y requisitos

### 4.1 Inicio de sesión y configuración
- Login, recuperación de contraseña y cierre de sesión.
- Crear empresa mediante flujo controlado; asociar usuario como propietario inicial.
- Configurar datos de empresa, moneda PEN, zona horaria America/Lima, almacén y cajas.
- Gestionar usuarios, membresías, roles y permisos.
- No permitir acceso a datos de empresa sin membresía activa.

### 4.2 Catálogo
Campos mínimos: UUID, business_id, SKU, nombre, descripción, marca, modelo, categoría, palabras clave, estado activo/archivado, precio de venta, costo de referencia, imágenes, fechas y actor de creación/actualización.
- Categorías dinámicas; iniciar con Juguetes y Tecnología.
- Keywords múltiples, editables.
- Códigos externos múltiples por producto en `product_codes`, únicos dentro del negocio.
- Escaneo busca coincidencia exacta por código externo y SKU. Si encuentra, mostrar nombre, imagen, categoría, precio y disponibilidad. Si no encuentra, ofrecer crear producto y registrar el código.
- Antes de crear, sugerir posibles duplicados por nombre, marca, modelo y keywords.
- Búsqueda parcial/normalizada por nombre, SKU, código, marca, modelo y keywords.
- No borrar productos con historial: archivar.
- No permitir SKU duplicado dentro de negocio ni código externo asignado a dos productos del mismo negocio.

### 4.3 Inventario
- Entidades: almacenes, saldos por producto/almacén, reservas, movimientos.
- Mostrar stock físico, reservado, disponible, comprometido en preventa y stock mínimo por separado.
- `disponible = físico - reservado`; no incluir preventas no recibidas.
- Reserva no puede superar disponible.
- No stock negativo.
- Tipos de movimiento: recepción aceptada, reserva, liberación, venta/entrega, devolución vendible, ajuste con motivo, transferencia.
- Ajuste exige motivo y actor. Toda corrección crea movimiento compensatorio.
- Balance rápido puede ser proyección, pero debe reconciliar con movimientos.
- Transferencia entre almacenes genera salida y entrada vinculadas; total global no cambia.

### 4.4 Proveedores y compras
- Proveedor: nombre, contactos, dirección, notas, estado.
- Compra: número, proveedor, fecha, líneas, cantidades, costo unitario, descuentos si se habilitan, total, estado de pago, responsable y notas.
- Compras al contado o crédito. Crédito genera saldo por pagar.
- Pagos parciales a proveedor con método, fecha, importe y referencia.
- Compra no incrementa stock hasta recepción aceptada.
- Costo histórico por línea y recepción preservado.

### 4.5 Envíos y recepción
- Preparación/envío permite escanear y confirmar cantidades enviadas.
- Recepción por usuario autorizado; registrar cantidades contadas y aceptadas.
- Comparar pedido, enviado y recibido.
- Diferencias por línea: faltante, sobrante, dañado, incorrecto; observación y evidencia opcional.
- Solo cantidad aceptada y vendible ingresa a stock.
- Recepciones parciales soportadas.
- Diferencias no se ajustan silenciosamente; requieren resolución/estado.
- Recepción actualiza promedio ponderado móvil con cantidad aceptada y costo atribuible según política de compra; cualquier costo adicional no especificado debe quedar configurable/no asumir.

### 4.6 Clientes y direcciones
- Cliente con nombre, teléfono, notas y estado.
- Varias direcciones etiquetadas (casa, trabajo, otra); una principal opcional.
- Buscar por nombre/teléfono.
- En pedido, seleccionar cliente y dirección guardada o añadir una nueva sin abandonar flujo.
- Pedido conserva snapshot de nombre, teléfono, dirección e instrucciones.
- Cliente ocasional: nombre y teléfono obligatorios; dirección obligatoria solo para delivery.
- Separar direcciones de cliente de `delivery_points` del negocio.
- Punto de entrega: nombre, dirección, referencia, coordenadas opcionales, horario/instrucciones y estado.
- Historial de pedidos realizados, entregados y cancelados.

### 4.7 Pedidos, pagos y reservas
- Pedido admite una o varias líneas.
- Línea registra producto, cantidad, precio snapshot, tipo de abastecimiento: stock, por encargo o preventa.
- Estado de pedido independiente de estado de pago.
- Anticipo requerido S/5 por pedido, configurable por empresa en futuro. V1 inicia en S/5.
- Pagos parciales permitidos. Saldo = total del pedido − pagos netos aplicados (considerar reembolsos).
- Anticipo se alcanza cuando suma de pagos válidos aplicados >= S/5.
- Al alcanzar anticipo, activar reserva de 48h para unidades reservables disponibles. Las líneas de preventa no recibida no generan reserva física.
- Reserva vence 48 horas después del instante de confirmación del anticipo. Guardar timestamp de inicio y vencimiento.
- Job programado marca pedido vencido y libera reservas, idempotente y auditable.
- Una sola reprogramación: guardar solicitante, actor, timestamp, fecha anterior/nueva y motivo. No reinicia el vencimiento.
- Estados pedido: Pendiente de anticipo, Reservado, Preparando, Listo para entregar, Entregado, Cancelado, Vencido. Transiciones restringidas.
- Estados pago derivados: Sin pago, Parcial, Pagado, Reembolso parcial, Reembolsado.
- Cancelar libera reservas; pagos quedan conciliados con reembolso o saldo por resolver. No retener automáticamente.
- No permitir entrega parcial en V1.
- Precios de pedido quedan congelados como snapshot; cambios posteriores del catálogo no alteran pedidos existentes.
- Delivery es tarifa fija por pedido; guardar monto snapshot, dirección snapshot e instrucciones.
- Punto de recogida usa `delivery_points`; delivery usa dirección del cliente/pedido.

### 4.8 Preventas
- Producto no recibido no suma a stock.
- Al recibir producto, primero registrar recepción aceptada y stock físico.
- Asignar a pedidos de preventa elegibles FIFO por fecha/hora de pedido con anticipo confirmado.
- Reserva de las unidades asignadas según disponibilidad; registro de asignación y movimiento.
- Ajuste manual de prioridad requiere permiso y motivo, con auditoría.
- No asignar más unidades que las aceptadas disponibles.

### 4.9 Entrega y venta
- Modalidad: recogida en punto del negocio o delivery.
- Validar que pedido está listo y que todas las líneas pueden cumplirse.
- Confirmar entrega registra actor, fecha/hora, modalidad y snapshot final.
- En una transacción: crear venta, líneas de venta, relacionar pagos, registrar salida de inventario, marcar pedido entregado.
- Venta conserva snapshot de nombre/SKU/precio/costo por línea.
- Idempotencia: doble clic, reintento o timeout no debe duplicar venta ni descontar dos veces.
- Anticipo recibido antes de entrega no se reconoce como venta.
- Relación pedido/venta/pagos no debe duplicar movimientos de caja.

### 4.10 Devoluciones y reembolsos
- Registrar venta, líneas, cantidades, motivo, responsable y fecha.
- Inspección determina disposición: vendible, no vendible o no reingresar.
- Solo vendible y aceptado reingresa stock.
- Reembolso financiero se registra como operación separada vinculada a pago/venta/devolución.
- Reembolso parcial o total; método y referencia.
- No alterar venta original; registrar devolución y reversos.
- Evitar devolución acumulada superior a cantidad vendida menos devoluciones anteriores.

### 4.11 Caja, finanzas y capital
- Métodos iniciales: efectivo, Yape, Plin y transferencia; métodos configurables.
- Cuentas de caja por método/cuenta.
- Movimientos de caja con referencia a entidad origen y actor.
- Aporte de capital: entrada de fondos, no venta ni ganancia.
- Devolución de capital: salida que reduce capital pendiente, no gasto operativo.
- Venta: ingreso comercial al entregar.
- Anticipo: dinero recibido de pedido pendiente, no ingreso por venta reconocido.
- Compra de inventario: activo/inventario, no gasto completo del periodo. Costo de venta reconocido al vender.
- Gastos operativos separados de compras de inventario.
- Retiros personales separados de gastos y devolución de capital.
- Cierre de caja: saldo esperado vs contado, diferencia, responsable, fecha y notas.
- Mostrar por separado: caja, inventario valorizado, cuentas por cobrar, cuentas por pagar, capital aportado/pendiente, resultado.
- No llamar “ganancia” al saldo de caja.

### 4.12 Notificaciones
- Bandeja con filtros por no leídas, críticas y tipo.
- Al marcar vista/leída o descartar, sale de bandeja principal pero permanece registro.
- Marcar todas como leídas.
- Críticas pueden permanecer hasta atendidas según configuración.
- Eventos: reserva próxima a vencer/vencida, recepción pendiente/diferencias, pedido listo, stock mínimo/agotado, preventa recibida, reprogramación, pago, compra.
- Click abre entidad origen.
- Notificación no reemplaza registro operativo.

### 4.13 Dashboard e informes
- Ventas por periodo y evolución.
- Ganancia bruta y neta, con fórmula visible.
- Productos más vendidos y rentabilidad.
- Rotación y productos sin movimiento.
- Stock físico/reservado/disponible/mínimo.
- Pedidos por estado, vencimientos y saldos.
- Compras, gastos y métodos de pago.
- Aportes, devoluciones de capital y retiros por propietario.
- Filtros por fecha, categoría, producto, almacén, usuario, estado y método.
- Consultas agregadas en SQL/views; paginación y límites.

## 5. Fórmulas obligatorias
- Disponible = stock físico − stock reservado.
- Saldo pedido = total pedido − pagos netos aplicados.
- Pagos netos = pagos recibidos − reembolsos asociados.
- Anticipo alcanzado = pagos válidos acumulados >= anticipo requerido del pedido.
- Reserva expira = fecha_hora_inicio_reserva + 48 horas.
- Valor inventario = suma(cantidad física valorizada × costo promedio vigente) por producto/almacén.
- Promedio ponderado nuevo = (valor inventario previo + costo aceptado de recepción) / (unidades previas + unidades aceptadas). Si el denominador es cero, usar costo de recepción. No actualizar por cantidades dañadas/no aceptadas.
- Ganancia bruta = ventas netas reconocidas − costo de ventas.
- Ventas netas = ventas entregadas − devoluciones/reembolsos de venta reconocidos según política contable definida; no incluir anticipos de pedidos no entregados.
- Resultado operativo = ganancia bruta − gastos operativos.
- Capital pendiente = aportes acumulados − devoluciones de capital acumuladas.
- Caja esperada = saldo inicial + entradas de caja − salidas de caja.
- Diferencia cierre = efectivo/caja contado − saldo esperado.
- Cuentas por pagar = compras a crédito − pagos a proveedor.
Nota: cualquier tratamiento fiscal/contable formal debe validarse fuera del MVP; la app debe conservar trazabilidad y no presentar resultados como estados financieros certificados.

## 6. Estados y transiciones principales
Pedido:
- Pendiente de anticipo → Reservado cuando pagos alcanzan anticipo y se reservan unidades disponibles.
- Reservado → Preparando cuando se inicia preparación.
- Preparando → Listo para entregar cuando todas las líneas están listas.
- Listo para entregar → Entregado mediante confirmación atómica de entrega.
- Estados activos → Cancelado mediante acción autorizada, liberando reservas.
- Reservado → Vencido al superar 48h, liberando reservas.
- No permitir transiciones arbitrarias ni editar directamente estado.
Pago:
- Sin pago, Parcial, Pagado, Reembolso parcial, Reembolsado; derivado de movimientos, no editable manualmente.
Recepción:
- Borrador, En conteo, Parcial, Con diferencias, Aceptada/Cerrada; solo cierre aceptado incrementa stock por cantidades aceptadas.
Compra:
- Borrador, Enviada, Parcialmente recibida, Recibida, Cancelada; pago separado (pendiente/parcial/pagado).

## 7. Permisos iniciales
Propietario: todo, incluida configuración, usuarios, permisos, finanzas, reversos y auditoría.
Administrador: catálogo, inventario, compras, recepción, clientes, pedidos, entregas, devoluciones, caja operativa, reportes operativos; no gestionar propietario ni transferir propiedad. Acceso a finanzas sensibles solo si el propietario concede permiso explícito.
Operador: consultar catálogo, registrar clientes/pedidos/pagos autorizados, preparar pedidos, recepción según permiso, confirmar entregas y devoluciones según permiso. No gestionar usuarios/roles ni ver reportes financieros sensibles ni capital.
Consulta: solo lectura de módulos concedidos; no crear/editar/confirmar.
Permisos granulares por acción y módulo; cada operación RPC valida permiso. El propietario puede ajustar asignaciones. Denegar por defecto.

## 8. Mapa de pantallas
1. Autenticación: login, recuperación.
2. Inicio/Dashboard: KPIs, alertas, accesos.
3. Pedidos: lista, filtros, detalle, crear/editar borrador, registrar pago, reprogramar, cancelar, preparar, marcar listo, confirmar entrega.
4. Catálogo: lista, crear/editar, detalle, escáner, duplicados sugeridos, códigos.
5. Inventario: resumen, detalle por almacén, movimientos, ajustes, transferencias, mínimos.
6. Compras: lista, crear, detalle, pagos proveedor.
7. Envíos: preparación/escaneo y confirmación de envío.
8. Recepciones: cola, conteo, discrepancias, evidencias, cierre.
9. Preventas: cola FIFO, asignaciones y ajustes auditados.
10. Clientes: lista, ficha, direcciones e historial.
11. Proveedores: lista y ficha.
12. Entregas/puntos: puntos de recogida y configuración delivery.
13. Ventas: lista, detalle, devoluciones.
14. Finanzas: caja, movimientos, gastos, retiros, aportes, devoluciones de capital, cuentas por pagar/cobrar, cierres.
15. Notificaciones: bandeja, filtros y marcar leída.
16. Reportes: ventas, margen, inventario, pedidos, compras, gastos, capital.
17. Administración: empresa, almacenes, métodos de pago, usuarios, roles, permisos, auditoría.
Cada pantalla debe incluir estados loading/empty/error/forbidden y confirmaciones para operaciones irreversibles.

## 9. Requisitos no funcionales
- Responsive y accesible; foco visible, etiquetas, navegación teclado donde aplique.
- Rendimiento: paginación servidor-side, índices, debounce en búsqueda, no traer todos los registros.
- Seguridad: RLS por empresa, autorización en RPC, validación Zod y restricciones SQL.
- Privacidad: no registrar contraseñas, tokens ni datos sensibles en logs.
- Storage privado, políticas por `business_id`, rutas no predecibles y acceso firmado cuando aplique.
- Auditoría: actor, empresa, fecha, acción, entidad, id y contexto mínimo.
- Fechas persistidas en UTC; presentación `America/Lima`.
- Errores claros sin exponer SQL interno.
- PWA con fallback razonable; no confirmar operaciones críticas offline.
- Backup y recuperación documentados por el operador del proyecto.

## 10. Criterios de aceptación globales
1. Usuario de empresa A no puede leer ni modificar datos de B, incluso llamando directamente a API/RPC.
2. Operador no puede cambiar permisos ni ver capital si no se le concedió.
3. Escanear SKU/código encuentra producto correcto; código desconocido permite crear y asociar sin duplicar.
4. Reservar nunca supera disponible; disponible siempre coincide con físico menos reservado.
5. Recepción parcial solo ingresa cantidades aceptadas y genera movimientos auditados.
6. Pago parcial no activa reserva hasta alcanzar S/5 acumulados.
7. Al alcanzar S/5 se inicia exactamente un reloj de 48h.
8. Reprogramar una vez no reinicia reloj; segunda reprogramación es rechazada.
9. Job de vencimiento libera reserva una sola vez y registra auditoría.
10. Preventa no recibida no altera físico/disponible.
11. Recepción de preventa asigna FIFO a pedidos elegibles y no sobreasigna.
12. Entrega completa crea una venta y salida de stock una sola vez.
13. Cancelar libera reservas y no retiene dinero automáticamente.
14. Devolución no excede unidades vendidas; solo vendible reingresa.
15. Aportes, devolución de capital, gastos, compras y ventas se clasifican por separado.
16. Caja no se presenta como ganancia.
17. Historial financiero e inventario no se borra; correcciones dejan rastro.
18. Filtros y paginación funcionan en servidor y reportes coinciden con operaciones fuente.

## 11. Entregables obligatorios de la IA desarrolladora
Antes de programar: arquitectura detallada, ERD actualizado, diccionario de datos, matriz permisos, mapa de rutas/pantallas, diagramas de estados, catálogo de RPC, reglas de validación, plan de pruebas y lista de dudas bloqueantes.
Durante: migraciones versionadas, componentes, tests unitarios/integración/E2E, documentación y registro de decisiones.
Al finalizar: repositorio, instrucciones de entorno, `.env.example` sin secretos, migraciones ejecutables, seed de desarrollo, pruebas, manual usuario, manual administración, matriz RLS probada, evidencia de pruebas y lista explícita de limitaciones.
No declarar terminado si hay criterios de aceptación sin probar.
