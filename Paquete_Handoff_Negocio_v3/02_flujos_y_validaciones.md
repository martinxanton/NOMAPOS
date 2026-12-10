# FLUJOS OPERATIVOS Y REGLAS DE VALIDACIÓN — V1

## A. Crear producto
1. Buscar por nombre/SKU/código/marca/modelo/keywords.
2. Mostrar duplicados probables.
3. Si escanea código conocido: abrir producto.
4. Si código desconocido: permitir asociarlo a producto existente o crear nuevo.
5. Validar nombre, categoría, precio, SKU único y código único.
6. Guardar actor/fecha. Producto con historial se archiva, no se elimina.

## B. Compra y recepción
1. Crear compra con proveedor, líneas, cantidad y costo.
2. Marcar enviada y registrar cantidades despachadas.
3. Receptor abre recepción y cuenta por línea.
4. Comparar ordenada, enviada, recibida y aceptada.
5. Registrar faltante/sobrante/daño/incorrecto y evidencia opcional.
6. Solo aceptado vendible suma stock y actualiza promedio ponderado.
7. Recepción parcial deja compra abierta; cierre completo exige resolución de discrepancias.
8. Registrar pago a proveedor total o parcial, independiente de recepción.

## C. Pedido y anticipo
1. Seleccionar cliente existente o cliente ocasional.
2. Añadir una o varias líneas; precio queda como snapshot.
3. Seleccionar stock, por encargo o preventa por línea.
4. Seleccionar recogida o delivery; si delivery, dirección obligatoria y tarifa fija por pedido.
5. Calcular total; anticipo requerido S/5 por pedido completo.
6. Registrar pago(s). Los pagos pueden ser parciales.
7. Al alcanzar S/5 acumulados: activar reserva 48h para unidades disponibles y guardar inicio/vencimiento.
8. Si no hay disponibilidad para alguna línea, no simular reserva; dejar línea pendiente de abastecimiento/preventa y reflejarlo.
9. Permitir una reprogramación; guardar historial y no alterar vencimiento.
10. Cancelación libera reserva; no auto-retener anticipo. Registrar reembolso o saldo por resolver.

## D. Preparación, preventa y entrega
1. Preparar líneas disponibles.
2. Producto de preventa no se cuenta hasta recepción aceptada.
3. Al recibir unidades, asignar FIFO a pedidos elegibles con anticipo confirmado.
4. Cuando todas las líneas estén listas, estado Listo para entregar.
5. V1 no permite entrega parcial.
6. Confirmar entrega exige permiso y confirmación explícita.
7. RPC transaccional crea venta, líneas, salida de inventario y actualiza pedido.
8. Reintento con misma idempotency key no duplica venta ni movimientos.

## E. Devolución
1. Seleccionar venta y línea.
2. Validar cantidad devuelta <= cantidad vendida menos devoluciones previas.
3. Registrar motivo y responsable.
4. Inspeccionar: vendible/no vendible/no reingresar.
5. Solo vendible aceptado genera entrada de stock.
6. Registrar reembolso como movimiento separado, parcial o total, con método y referencia.
7. No modificar ni borrar venta original.

## F. Caja y capital
- Registrar cada entrada/salida con cuenta, método, monto, referencia, actor y fecha.
- Aporte capital: entrada de capital, no venta.
- Devolución capital: salida que reduce saldo de capital pendiente, no gasto.
- Retiro personal: categoría separada.
- Gasto operativo: no mezclar con compra de inventario.
- Compra de inventario: afecta inventario/cuentas por pagar; costo de venta se reconoce al entregar.
- Cierre compara saldo esperado y contado; diferencia se guarda y no se corrige sin movimiento auditado.

## G. Validaciones y bloqueos
- Montos >= 0; cantidades > 0 salvo movimiento correctivo explícito.
- No reservar más que disponible.
- No entregar pedido vencido/cancelado/no listo.
- No entregar si cualquier línea no está completa.
- No cerrar recepción con diferencias sin clasificación/resolución.
- No devolver más unidades que las vendidas netas.
- No registrar pagos superiores al saldo sin flujo explícito de crédito a favor; V1 debe bloquear exceso.
- No borrar registros con efecto financiero o de inventario.
- Toda acción sensible exige permiso, actor, timestamp y motivo cuando corresponda.
