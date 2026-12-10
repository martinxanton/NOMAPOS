# PLAN DE PRUEBAS Y ACEPTACIÓN — V1

## Seguridad y multiempresa
- Crear empresas A y B; usuarios separados. Probar SELECT/INSERT/UPDATE/DELETE y RPC cruzadas; todas deben denegar acceso cruzado.
- Probar usuario sin membresía, membresía inactiva y rol Consulta.
- Probar que ocultar botón no es el único control: invocar RPC directamente.
- Probar Storage: lectura/escritura limitada a rutas del business_id autorizado.

## Catálogo y escáner
- SKU único; duplicado rechazado dentro de empresa y permitido en otra empresa.
- Código externo múltiple por producto; duplicado en otro producto rechazado.
- Escaneo existente abre producto; desconocido permite asociar o crear.
- Búsqueda normalizada encuentra coincidencias parciales y keywords.

## Inventario y recepción
- Reserva exacta al disponible permitida; una unidad adicional rechazada.
- Recepción parcial suma solo cantidad aceptada.
- Daño/faltante no suma stock.
- Ajuste requiere motivo y crea movimiento; historial inmutable.
- Balance proyectado coincide con suma de movimientos.
- Promedio ponderado se recalcula con unidades aceptadas.

## Pedidos, pagos y reserva
- Pago inferior a S/5 no activa reserva.
- Pago que completa S/5 inicia 48h una sola vez.
- Varios pagos parciales acumulados alcanzan anticipo correctamente.
- No permitir pago superior al saldo en V1.
- Reprogramación primera permitida y auditada; segunda rechazada.
- Reprogramar no modifica vencimiento.
- Vencimiento libera reservas una sola vez, incluso con job repetido.
- Cancelación libera reservas; no crea retención automática ni reembolso ficticio.

## Preventas y entrega
- Preventa no recibida no aumenta stock.
- Recepción asigna FIFO a pedidos elegibles; no sobreasigna.
- Entrega parcial rechazada.
- Entrega completa crea una venta, una salida de stock y un solo movimiento de caja por cada pago recibido.
- Reintento/idempotencia no duplica resultados.
- Pedido cancelado/vencido no puede entregarse.

## Devoluciones y finanzas
- Devolución acumulada superior a unidades vendidas rechazada.
- Solo disposición vendible aceptada reingresa stock.
- Reembolso no modifica venta original ni duplica caja.
- Aporte capital no aparece en ventas/ganancia.
- Devolución capital no aparece como gasto.
- Compra inventario no se registra como gasto operativo.
- Caja esperada, contado y diferencia calculan correctamente.
- Reportes concilian con tablas fuente.

## UX y rendimiento
- Cada pantalla tiene loading/empty/error/forbidden.
- Búsqueda con debounce y paginación servidor-side.
- Prueba con dataset de volumen representativo sin cargar todo el historial.
- Operaciones críticas con confirmación, feedback y bloqueo de doble envío.
- PWA no confirma operaciones críticas offline.
