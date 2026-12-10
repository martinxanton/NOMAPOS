import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !ANON_KEY || !SERVICE_ROLE_KEY) {
  console.error('Faltan SUPABASE_URL, SUPABASE_ANON_KEY o SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function makeAnonClient() {
  return createClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function createTempUser(label) {
  const email = `f5.${label}.${crypto.randomUUID().slice(0, 8)}@noma.app`;
  const password = `Test!${crypto.randomBytes(6).toString('hex')}26`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  await admin.from('profiles').upsert({
    id: data.user.id,
    display_name: `F5 ${label}`,
    is_active: true,
  });
  return { id: data.user.id, email, password };
}

async function signInAs(user) {
  const client = makeAnonClient();
  const { error } = await client.auth.signInWithPassword({
    email: user.email,
    password: user.password,
  });
  if (error) throw error;
  return client;
}

async function main() {
  const createdUserIds = [];

  try {
    console.log('1. Preparando empresa de prueba para Fase 5...');
    const owner = await createTempUser('owner');
    const oper = await createTempUser('oper');
    createdUserIds.push(owner.id, oper.id);

    const { data: biz } = await admin
      .from('businesses')
      .insert({ name: `F5Biz-${Date.now()}`, currency_code: 'PEN', timezone: 'America/Lima' })
      .select('id')
      .single();

    const { data: perms } = await admin.from('permissions').select('id, code');
    const permMap = new Map(perms.map((p) => [p.code, p.id]));
    const allCodes = perms.map((p) => p.code);

    async function setupRole(roleKey, name, codes) {
      const { data: role } = await admin
        .from('roles')
        .insert({ business_id: biz.id, role_key: roleKey, name, is_system: true })
        .select('id')
        .single();
      if (codes.length) {
        await admin.from('role_permissions').insert(
          codes.map((c) => ({ role_id: role.id, permission_id: permMap.get(c) }))
        );
      }
      return role.id;
    }

    async function attach(userId, roleId) {
      const { data: m } = await admin
        .from('memberships')
        .insert({ business_id: biz.id, user_id: userId, status: 'active', joined_at: new Date().toISOString() })
        .select('id')
        .single();
      await admin.from('membership_roles').insert({ membership_id: m.id, business_id: biz.id, role_id: roleId });
    }

    await attach(owner.id, await setupRole('owner', 'Propietario', allCodes));
    await attach(oper.id, await setupRole('operator', 'Operador', ['dashboard.view', 'orders.read']));

    const { data: wh } = await admin.from('warehouses').insert({ business_id: biz.id, name: 'Almacén Principal', is_default: true }).select('id').single();
    const { data: ca } = await admin.from('cash_accounts').insert({ business_id: biz.id, name: 'Efectivo', account_type: 'cash' }).select('id').single();

    const cOwn = await signInAs(owner);
    const cOper = await signInAs(oper);

    const tStart = new Date(Date.now() - 60000).toISOString();

    console.log('2. Probando separación estricta de Capital, Gastos, Retiros, Compras, Anticipos y Ventas...');
    // Operador bloqueado en capital y finanzas
    const { error: operCapErr } = await cOper.rpc('record_capital_contribution', {
      p_business_id: biz.id,
      p_cash_account_id: ca.id,
      p_amount: 500,
      p_idempotency_key: 'f5-oper-cap',
    });
    assert.ok(operCapErr, 'Operador no puede registrar capital');

    // Aporte capital S/ 1000 y devolución capital S/ 200 -> capital pendiente 800
    await cOwn.rpc('record_capital_contribution', {
      p_business_id: biz.id,
      p_cash_account_id: ca.id,
      p_amount: 1000,
      p_idempotency_key: 'f5-cap-in',
      p_notes: 'Capital inicial',
    });
    await cOwn.rpc('record_capital_return', {
      p_business_id: biz.id,
      p_cash_account_id: ca.id,
      p_amount: 200,
      p_idempotency_key: 'f5-cap-out',
      p_notes: 'Devolución parcial',
    });
    const { error: capOverErr } = await cOwn.rpc('record_capital_return', {
      p_business_id: biz.id,
      p_cash_account_id: ca.id,
      p_amount: 900,
      p_idempotency_key: 'f5-cap-over',
    });
    assert.ok(capOverErr, 'Devolución de capital superior al saldo pendiente debe rechazarse');

    // Compra a crédito de 5 unidades a S/ 60 = S/ 300; pago parcial a proveedor S/ 100 -> CxP = 200
    const { data: prodId } = await cOwn.rpc('save_product', {
      p_business_id: biz.id,
      p_name: 'Smartwatch X',
      p_sale_price: 100,
      p_reference_cost: 60,
    });
    const { data: supId } = await cOwn.rpc('upsert_supplier', { p_business_id: biz.id, p_name: 'Prov F5' });
    const { data: purId } = await cOwn.rpc('create_purchase', {
      p_business_id: biz.id,
      p_supplier_id: supId,
      p_payment_terms: 'credit',
      p_items: [{ product_id: prodId, quantity_ordered: 5, unit_cost: 60 }],
      p_idempotency_key: 'f5-pur',
    });
    await cOwn.rpc('record_supplier_payment', {
      p_business_id: biz.id,
      p_purchase_id: purId,
      p_cash_account_id: ca.id,
      p_amount: 100,
      p_payment_method: 'cash',
      p_idempotency_key: 'f5-spay',
    });
    const { data: purDet } = await cOwn.rpc('get_purchase_detail', { p_business_id: biz.id, p_purchase_id: purId });
    const { data: shipId } = await cOwn.rpc('create_and_dispatch_shipment', {
      p_business_id: biz.id,
      p_purchase_id: purId,
      p_warehouse_id: wh.id,
      p_items: [{ purchase_item_id: purDet.items[0].id, quantity_dispatched: 5 }],
      p_idempotency_key: 'f5-ship',
    });
    const { data: rcptCtx } = await cOwn.rpc('get_shipment_receipt_context', { p_business_id: biz.id, p_shipment_id: shipId });
    await cOwn.rpc('save_or_confirm_receipt', {
      p_business_id: biz.id,
      p_shipment_id: shipId,
      p_confirm: true,
      p_items: [{ shipment_item_id: rcptCtx.items[0].shipment_item_id, quantity_received: 5, quantity_accepted: 5 }],
      p_idempotency_key: 'f5-rcpt',
    });

    // Gasto operativo S/ 40 + Retiro personal S/ 60
    await cOwn.rpc('record_expense', {
      p_business_id: biz.id,
      p_cash_account_id: ca.id,
      p_category: 'Empaques',
      p_description: 'Bolsas y etiquetas',
      p_amount: 40,
      p_idempotency_key: 'f5-exp',
    });
    await cOwn.rpc('record_withdrawal', {
      p_business_id: biz.id,
      p_cash_account_id: ca.id,
      p_amount: 60,
      p_reason: 'Retiro personal del mes',
      p_idempotency_key: 'f5-wdr',
    });

    // Pedido 1 NO entregado con anticipo S/ 15 (no debe sumarse a ventas!)
    const { data: ordPendingId } = await cOwn.rpc('create_order', {
      p_business_id: biz.id,
      p_sourcing_mode: 'stock',
      p_fulfillment_type: 'pickup',
      p_customer_name: 'Cliente Anticipo',
      p_customer_phone: '900111222',
      p_items: [{ product_id: prodId, warehouse_id: wh.id, quantity: 1 }],
      p_idempotency_key: 'f5-ord-pend',
    });
    await cOwn.rpc('record_order_payment', {
      p_business_id: biz.id,
      p_order_id: ordPendingId,
      p_cash_account_id: ca.id,
      p_amount: 15,
      p_payment_method: 'cash',
      p_idempotency_key: 'f5-pay-pend',
    });

    // Pedido 2 ENTREGADO (2 unidades * S/ 100 = S/ 200, COGS = 2 * 60 = 120)
    const { data: ordDelivId } = await cOwn.rpc('create_order', {
      p_business_id: biz.id,
      p_sourcing_mode: 'stock',
      p_fulfillment_type: 'pickup',
      p_customer_name: 'Cliente Venta',
      p_customer_phone: '900333444',
      p_items: [{ product_id: prodId, warehouse_id: wh.id, quantity: 2 }],
      p_idempotency_key: 'f5-ord-deliv',
    });
    await cOwn.rpc('record_order_payment', {
      p_business_id: biz.id,
      p_order_id: ordDelivId,
      p_cash_account_id: ca.id,
      p_amount: 200,
      p_payment_method: 'cash',
      p_idempotency_key: 'f5-pay-deliv',
    });
    await cOwn.rpc('advance_order_status', { p_business_id: biz.id, p_order_id: ordDelivId, p_target_status: 'ready' });
    await cOwn.rpc('deliver_order', { p_business_id: biz.id, p_order_id: ordDelivId, p_idempotency_key: 'f5-deliv' });

    console.log('3. Validando fórmulas y conciliación en get_financial_overview...');
    const { data: ov, error: ovErr } = await cOwn.rpc('get_financial_overview', {
      p_business_id: biz.id,
    });
    assert.equal(ovErr, null);
    // Caja: +1000 (cap) -200 (dev cap) -100 (prov) -40 (gasto) -60 (retiro) +15 (anticipo) +200 (venta) = 815
    assert.equal(Number(ov.cash_total), 815);
    assert.equal(Number(ov.inventory_value), 180, '3 unidades restantes * costo 60 = 180');
    assert.equal(Number(ov.accounts_payable), 200, '300 compra - 100 pagado = 200');
    assert.equal(Number(ov.unearned_deposits), 15, 'Anticipo no entregado separado de ventas');
    assert.equal(Number(ov.sales_net), 200, 'Solo venta entregada (sin anticipo ni aporte capital)');
    assert.equal(Number(ov.cogs), 120);
    assert.equal(Number(ov.gross_profit), 80, '200 ventas netas - 120 COGS = 80');
    assert.equal(Number(ov.operating_expenses), 40, 'Solo gasto operativo (sin compra, sin retiro, sin dev capital)');
    assert.equal(Number(ov.operating_result), 40, '80 ganancia bruta - 40 gasto = 40');
    assert.equal(Number(ov.capital_contributed), 1000);
    assert.equal(Number(ov.capital_returned), 200);
    assert.equal(Number(ov.capital_pending), 800);
    assert.equal(Number(ov.personal_withdrawals), 60);

    console.log('4. Probando cierre de caja (esperado vs contado y bloqueo de solapamiento)...');
    const tEnd = new Date(Date.now() + 60000).toISOString();
    const { data: closing, error: clErr } = await cOwn.rpc('close_cash_register', {
      p_business_id: biz.id,
      p_cash_account_id: ca.id,
      p_period_start: tStart,
      p_period_end: tEnd,
      p_counted_amount: 810,
      p_idempotency_key: 'f5-close-1',
      p_notes: 'Faltante de S/ 5 por verificar',
    });
    assert.equal(clErr, null);
    assert.equal(Number(closing.expected_amount), 815);
    assert.equal(Number(closing.counted_amount), 810);
    assert.equal(Number(closing.difference_amount), -5);

    // Cierre solapado debe rechazarse
    const { error: clOverlapErr } = await cOwn.rpc('close_cash_register', {
      p_business_id: biz.id,
      p_cash_account_id: ca.id,
      p_period_start: tStart,
      p_period_end: tEnd,
      p_counted_amount: 810,
      p_idempotency_key: 'f5-close-overlap',
    });
    assert.ok(clOverlapErr, 'No se debe permitir cierre de caja solapado');

    // Reporte de ventas y productos concilia con tablas fuente
    const { data: rep, error: repErr } = await cOwn.rpc('get_sales_and_products_report', {
      p_business_id: biz.id,
    });
    assert.equal(repErr, null);
    assert.equal(rep.top_products.length, 1);
    assert.equal(Number(rep.top_products[0].revenue), 200);
    assert.equal(Number(rep.top_products[0].gross_profit), 80);

    console.log('OK: Todas las pruebas RPC de Fase 5 pasaron correctamente.');
  } finally {
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  }
}

main().catch((err) => {
  console.error('FALLO EN TEST FASE 5:', err);
  process.exit(1);
});
