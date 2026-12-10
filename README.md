# Noma — Sistema de Gestión Comercial (V1 PWA)

Aplicación web/PWA para gestión multiempresa de **Catálogo y Escáner ZXing**, **Inventario/Kardex**, **Proveedores, Compras, Envíos y Recepciones**, **Clientes y Puntos de Entrega**, **Pedidos, Pagos parciales, Reservas 48h y Preventas FIFO**, **Entregas/Ventas, Devoluciones e Inspección, Reembolsos**, **Caja, Capital, Cierres y Reportes**.

- **Moneda funcional:** `PEN` (`S/`)
- **Zona horaria operativa:** `America/Lima` (persistencia UTC en `timestamptz`)
- **Stack:** React 18 + Vite 6 + TypeScript + Tailwind CSS v4 + Supabase (PostgreSQL 17, Auth, RLS, RPC, Storage privado) + Recharts + ZXing Browser + React Hook Form + Zod + PWA (`vite-plugin-pwa`).

---

## 1. Requisitos e Instalación Local

- Node.js `>= 20` y npm `>= 10`
- Supabase CLI (`supabase >= 2.x / 3.x`)

```bash
npm install
cp .env.example .env.local
```

Completa `.env.local` **únicamente** con claves públicas (`anon` key):

```env
VITE_SUPABASE_URL=https://<tu-proyecto>.supabase.co
VITE_SUPABASE_ANON_KEY=<tu-anon-key>
VITE_APP_TIMEZONE=America/Lima
VITE_APP_CURRENCY=PEN
```

> **Seguridad:** Nunca coloques `service_role` ni credenciales privadas en `.env.local` ni en el código frontend.

---

## 2. Comandos Principales

| Comando | Descripción |
|---|---|
| `npm run dev` | Levanta el servidor de desarrollo Vite |
| `npm run build` | Verifica tipos TypeScript (`tsc -b`) y genera build de producción + PWA (`dist/`) |
| `npm run preview` | Previsualiza el build de producción |
| `npm test` | Ejecuta pruebas unitarias y de componentes (Vitest) |
| `npm run test:rls` | Ejecuta pruebas en vivo de aislamiento multiempresa, RLS, RBAC y Storage privado |
| `npm run test:fase2` | Pruebas RPC en vivo de Catálogo, Inventario, Compras, Envíos y Recepciones |
| `npm run test:fase3` | Pruebas RPC en vivo de Clientes, Pedidos, Anticipo S/5, 48h, Reprogramación y Preventas FIFO |
| `npm run test:fase4` | Pruebas RPC en vivo de Entrega atómica, Ventas, Devoluciones y Reembolsos |
| `npm run test:fase5` | Pruebas RPC en vivo de Caja, Gastos, Retiros, Capital, Cierres y Reportes |

---

## 3. Migraciones SQL y Base de Datos

Las 11 migraciones versionadas se encuentran en `supabase/migrations/` (`202612090001` a `202612090011`):

```bash
supabase link --project-ref <project-ref>
supabase db push --remote
```

El seed de desarrollo limpio (sin secretos) está en `supabase/seed.sql`.

---

## 4. Despliegue (Frontend SPA/PWA)

1. Conectar el repositorio a Vercel, Cloudflare Pages o Netlify.
2. Comando de build: `npm run build` · Directorio de salida: `dist`.
3. Configurar variables de entorno `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_APP_TIMEZONE=America/Lima`, `VITE_APP_CURRENCY=PEN`.
4. Configurar fallback SPA (`/* -> /index.html`) para `react-router-dom`.

---

## 5. Backup y Restore (Operación Supabase)

### Respaldo lógico (esquema + datos)
```bash
supabase db dump --remote --file backup_schema_$(date +%Y%m%d).sql
supabase db dump --remote --data-only --file backup_data_$(date +%Y%m%d).sql
```
Adicionalmente, habilitar **Daily Backups / Point-in-Time Recovery (PITR)** en el panel de Supabase para el proyecto en producción.

### Restauración en proyecto staging/limpio
1. Crear un proyecto Supabase destino limpio.
2. Aplicar migraciones versionadas (`supabase db push --remote`) o restaurar el dump de esquema (`psql "$DB_URL" -f backup_schema.sql`).
3. Restaurar datos (`psql "$DB_URL" -f backup_data.sql`) y verificar conteos + reconciliación de inventario (`get_inventory_reconciliation`) y saldos de caja (`get_financial_overview`).
4. Restaurar objetos del bucket privado `business-files` desde copia de Storage si aplica.

---

## 6. Documentación Adicional

- [Manual de Usuario y Administración](docs/MANUAL_USUARIO_Y_ADMIN.md)
- [Informe de Cobertura de Criterios de Aceptación y Limitaciones](docs/INFORME_COBERTURA_Y_LIMITACIONES.md)
