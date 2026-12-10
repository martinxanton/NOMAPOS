# Manual de Usuario y Administración — Noma V1

## 1. Acceso e Inicio de Sesión
- Ingresa en `/login` con tu **DNI (8 dígitos)** (por ejemplo `72730416`) o correo electrónico y tu contraseña.
- La aplicación funciona como PWA instalable en móvil/escritorio. Si pierdes conexión a internet, aparecerá un aviso superior y **todas las operaciones críticas quedarán bloqueadas** hasta recuperar conexión.

---

## 2. Roles y Permisos (Administración)
En `/administracion` el **Propietario** gestiona:
- **Empresa y almacenes:** renombrar empresa, crear almacenes adicionales y verificar configuración (`PEN`, `America/Lima`, anticipo `S/ 5.00`, descuentos deshabilitados en V1).
- **Equipo y permisos granulares:**
  - `Propietario`: acceso total, único rol autorizado para aportes/devoluciones de capital y gestión de otros propietarios.
  - `Administrador`: operación integral; los permisos sensibles (`reports.sensitive.view`, `cash.read`, `cash.close`, `refunds.authorize`, `inventory.adjust`, etc.) son concedidos explícitamente por el Propietario.
  - `Operador`: catálogo, inventario (lectura), clientes, pedidos y preparación. No puede ver capital ni modificar permisos.
  - `Consulta`: estrictamente solo lectura en los módulos expresamente concedidos.
- **Auditoría:** visor paginado e inmutable de acciones sensibles con fecha en `America/Lima`, actor y entidad.

---

## 3. Flujos Operativos Diarios

### Catálogo y Escáner (`/catalogo`)
- Crea productos con SKU autogenerado (`SKU-00001`), categoría, precio de venta, costo de referencia, palabras clave, múltiples códigos de barras/QR e imagen principal (comprimida a WebP en Storage privado).
- El sistema avisa automáticamente si detecta **posibles duplicados** antes de guardar.
- Usa **Escanear código** (cámara o teclado manual): si existe, muestra precio y stock; si no existe, permite crear producto nuevo o asociar el código a uno existente.
- Los productos con historial nunca se eliminan: se **archivan**.

### Compras, Envíos y Recepciones (`/compras`, `/recepciones`)
1. Crea proveedor y registra la compra (**contado** o **crédito**). La compra **no** suma stock todavía.
2. Si aplica, registra pagos totales o parciales al proveedor (descuenta de caja y actualiza CxP).
3. Despacha un envío hacia el almacén destino desde el detalle de la compra.
4. En `/recepciones`, cuenta las cantidades recibidas físicas y las **aceptadas vendibles** (puedes usar el escáner `+1`).
5. Si existen diferencias (`faltante`, `dañado`, `sobrante`, `incorrecto`), clasifícalas, adjunta foto evidencia opcional y resuélvelas antes de cerrar. Al cerrar, **solo lo aceptado vendible** ingresa al stock físico y recalcula el **costo promedio ponderado móvil**.

### Pedidos, Pagos, Reserva 48h y Preventas (`/pedidos`, `/preventas`)
- **Regla V1:** Stock y Preventa no se mezclan en un mismo pedido (se registran como pedidos separados). Descuentos deshabilitados en V1.
- Cliente registrado (con direcciones guardadas) u ocasional (nombre y teléfono obligatorios; dirección obligatoria solo en delivery).
- Registra pagos parciales o totales. Al alcanzar **S/ 5.00 acumulados**:
  - En pedidos de **Stock**: se reserva físicamente el inventario disponible y arranca el reloj de **48 horas**.
  - En pedidos de **Preventa**: el pedido entra a la **cola FIFO** y el reloj de 48h inicia **recién cuando llega la mercadería y se asigna stock físico** en `/preventas`.
- **Reprogramación:** máximo **1 vez** por pedido (solo tras confirmar anticipo). Cambia la fecha de entrega pero **no reinicia el reloj de 48h**.
- **Cancelación:** libera reservas activas sin retener automáticamente pagos; el saldo pagado aparece en `/ventas` → *Cancelados por resolver*.

### Entregas, Ventas, Devoluciones y Reembolsos (`/pedidos`, `/ventas`)
- En `/pedidos`, cuando todas las líneas están completas (`ready`), pulsa **Confirmar entrega (crear venta)** (sin entregas parciales en V1). En una sola transacción se genera la venta (`VTA-00001`), se congela el costo unitario y se descuenta el inventario sin duplicar caja.
- En `/ventas`, las devoluciones e inspección física (`vendible`, `no vendible`, `no reingresar`) están separadas de la **autorización de reembolso financiero** (donde se muestra delivery y anticipo para decisión explícita del Propietario).

### Caja, Capital, Cierres y Reportes (`/finanzas`, `/reportes`)
- En `/finanzas` se muestran separados: **Saldo de caja** (liquidez, nunca llamado ganancia), **Inventario valorizado**, **CxC**, **CxP**, **Anticipos no entregados**, **Gastos operativos**, **Retiros personales** y **Capital (aportes/devoluciones)**.
- En **Cierres de caja**, el sistema calcula el saldo esperado en servidor y guarda la diferencia respecto al efectivo contado.
- En `/reportes` (solo usuarios con `reports.sensitive.view`), consulta ventas netas, ganancia bruta, resultado operativo, evolución diaria, rentabilidad por producto, métodos de pago y productos sin movimiento.
