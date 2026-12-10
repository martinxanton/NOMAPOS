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
  const email = `f4.${label}.${crypto.randomUUID().slice(0, 8)}@noma.app`;
  const password = `Test!${crypto.randomBytes(6).toString('hex')}26`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  await admin.from('profiles').upsert({
    id: data.user.id,
    display_name: `F4 ${label}`,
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
    console.log('1. Preparando empresa de prueba para Fase 4...');
    const owner = await createTempUser('owner');
    const oper = await createTempUser('oper');
    createdUserIds.push(owner.id, oper.id);

    const { data: biz } = await admin
      .from('businesses')
      .insert({ name: `F4Biz-${Date.now()}`, currency_code: 'PEN', timezone: 'America/Lima' })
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
    await attach(oper.id, await setupRole('operator', 'Operador', ['orders.read', 'orders.prepare', 'sales.read']));

    const { data: wh } = await admin.from('warehouses').insert({ business_id: biz.id, name: 'Almacén Principal', is_default: true }).select('id').single();
    const { data: ca } = await admin.from('cash_accounts').insert({ business_id: biz.id, name: 'Efectivo', account_type: 'cash' }).select('id').single();

    const cOwn = await signInAs(owner);
    const cOper = await signInAs(oper);

    // Crear producto + compra/recepción de 5 unidades a costo S/ 25.00 (average_cost = 25)
    const { data: prodId } = await cOwn.rpc('save_product', {
      p_business_id: biz.id,
      p_name: 'Teclado Mecánico RGB',
      p_sale_price: 50,
      p_reference_cost: 25,
    });
    const { data: supId } = await cOwn.rpc('upsert_supplier', { p_business_id: biz.id, p_name: 'Prov F4' });
    const { data: purId } = await cOwn.rpc('create_purchase', {
      p_business_id: biz.id,
      p_supplier_id: supId,
      p_payment_terms: 'cash',
      p_items: [{ product_id: prodId, quantity_ordered: 5, unit_cost: 25 }],
      p_idempotency_key: 'f4-pur',
    });
    const { data: purDet } = await cOwn.rpc('get_purchase_detail', { p_business_id: biz.id, p_purchase_id: purId });
    const { data: shipId } = await cOwn.rpc('create_and_dispatch_shipment', {
      p_business_id: biz.id,
      p_purchase_id: purId,
      p_warehouse_id: wh.id,
      p_items: [{ purchase_item_id: purDet.items[0].id, quantity_dispatched: 5 }],
      p_idempotency_key: 'f4-ship',
    });
    const { data: rcptCtx } = await cOwn.rpc('get_shipment_receipt_context', { p_business_id: biz.id, p_shipment_id: shipId });
    await cOwn.rpc('save_or_confirm_receipt', {
      p_business_id: biz.id,
      p_shipment_id: shipId,
      p_confirm: true,
      p_items: [{ shipment_item_id: rcptCtx.items[0].shipment_item_id, quantity_received: 5, quantity_accepted: 5 }],
      p_idempotency_key: 'f4-rcpt',
    });

    // Crear pedido de 3 unidades a S/ 50 + delivery S/ 10 = S/ 160
    const { data: ordId } = await cOwn.rpc('create_order', {
      p_business_id: biz.id,
      p_sourcing_mode: 'stock',
      p_fulfillment_type: 'delivery',
      p_customer_name: 'Carlos Ruiz',
      p_customer_phone: '987654321',
      p_delivery_address: 'Av. Arequipa 1500',
      p_delivery_fee: 10,
      p_items: [{ product_id: prodId, warehouse_id: wh.id, quantity: 3 }],
      p_idempotency_key: 'f4-ord-1',
    });

    // Pagar anticipo S/ 5 y saldo S/ 155 -> total 2 movimientos de caja 'order_payment'
    await cOwn.rpc('record_order_payment', {
      p_business_id: biz.id,
      p_order_id: ordId,
      p_cash_account_id: ca.id,
      p_amount: 5,
      p_payment_method: 'cash',
      p_idempotency_key: 'f4-pay-1',
    });
    await cOwn.rpc('record_order_payment', {
      p_business_id: biz.id,
      p_order_id: ordId,
      p_cash_account_id: ca.id,
      p_amount: 155,
      p_payment_method: 'cash',
      p_idempotency_key: 'f4-pay-2',
    });

    console.log('2. Probando entrega atómica, bloqueos, COGS snapshot e idempotencia...');
    // Pedido en 'reserved' (no listo) NO puede entregarse
    const { error: notReadyErr } = await cOwn.rpc('deliver_order', {
      p_business_id: biz.id,
      p_order_id: ordId,
      p_idempotency_key: 'f4-del-fail',
    });
    assert.ok(notReadyErr, 'Pedido no listo no debe entregarse');

    // Marcar listo
    await cOwn.rpc('advance_order_status', { p_business_id: biz.id, p_order_id: ordId, p_target_status: 'ready' });

    // Operador sin orders.deliver NO puede entregar
    const { error: operDelErr } = await cOper.rpc('deliver_order', {
      p_business_id: biz.id,
      p_order_id: ordId,
      p_idempotency_key: 'f4-del-oper',
    });
    assert.ok(operDelErr, 'Operador sin orders.deliver debe ser rechazado');

    // Entrega completa
    const { data: saleId, error: delErr } = await cOwn.rpc('deliver_order', {
      p_business_id: biz.id,
      p_order_id: ordId,
      p_idempotency_key: 'f4-del-1',
    });
    assert.equal(delErr, null);
    assert.ok(saleId);

    // Reintento idempotente devuelve mismo sale_id y no descuenta doble stock
    const { data: saleIdRetry, error: delRetryErr } = await cOwn.rpc('deliver_order', {
      p_business_id: biz.id,
      p_order_id: ordId,
      p_idempotency_key: 'f4-del-1',
    });
    assert.equal(delRetryErr, null);
    assert.equal(saleIdRetry, saleId);

    // Stock físico debe quedar en 2 (5 - 3) y reservado en 0
    const { data: recAfterDel } = await cOwn.rpc('get_inventory_reconciliation', {
      p_business_id: biz.id,
      p_warehouse_id: wh.id,
      p_product_id: prodId,
    });
    assert.equal(Number(recAfterDel.balance_physical), 2);
    assert.equal(Number(recAfterDel.balance_reserved), 0);

    // Verificar que entregar NO duplicó movimientos de caja (debe haber exactamente 2 de los 2 pagos)
    const { data: cashMovs } = await admin
      .from('cash_movements')
      .select('id, movement_type')
      .eq('business_id', biz.id)
      .eq('movement_type', 'order_payment');
    assert.equal(cashMovs.length, 2, 'Entrega no debe duplicar movimientos de caja');

    // Verificar unit_cost snapshot = 25 en sale_items
    const { data: saleDetail } = await cOwn.rpc('get_sale_detail', {
      p_business_id: biz.id,
      p_sale_id: saleId,
    });
    const saleItemId = saleDetail.items[0].id;
    assert.equal(Number(saleDetail.items[0].unit_cost), 25);

    console.log('3. Probando devoluciones (sellable vs unsellable) y límite acumulado...');
    // 1 unidad vendible -> physical pasa de 2 a 3
    const { data: ret1Id, error: ret1Err } = await cOwn.rpc('create_sales_return', {
      p_business_id: biz.id,
      p_sale_id: saleId,
      p_sale_item_id: saleItemId,
      p_quantity: 1,
      p_inventory_disposition: 'sellable',
      p_reason: 'Cliente cambió de opinión, empaque sellado',
      p_idempotency_key: 'f4-ret-1',
    });
    assert.equal(ret1Err, null);

    // 1 unidad no vendible -> physical sigue en 3
    const { error: ret2Err } = await cOwn.rpc('create_sales_return', {
      p_business_id: biz.id,
      p_sale_id: saleId,
      p_sale_item_id: saleItemId,
      p_quantity: 1,
      p_inventory_disposition: 'unsellable',
      p_reason: 'Producto dañado por cliente',
      p_idempotency_key: 'f4-ret-2',
    });
    assert.equal(ret2Err, null);

    // Intentar devolver 2 más (2 + 2 = 4 > 3 vendidos) -> RECHAZADO
    const { error: retOverErr } = await cOwn.rpc('create_sales_return', {
      p_business_id: biz.id,
      p_sale_id: saleId,
      p_sale_item_id: saleItemId,
      p_quantity: 2,
      p_inventory_disposition: 'sellable',
      p_reason: 'Exceso',
      p_idempotency_key: 'f4-ret-over',
    });
    assert.ok(retOverErr, 'Devolución acumulada superior a vendida debe rechazarse');

    const { data: recAfterRet } = await cOwn.rpc('get_inventory_reconciliation', {
      p_business_id: biz.id,
      p_warehouse_id: wh.id,
      p_product_id: prodId,
    });
    assert.equal(Number(recAfterRet.balance_physical), 3, 'Solo disposición vendible reingresa stock');

    console.log('4. Probando reembolso financiero separado y permisos...');
    // Operador sin refunds.authorize debe ser rechazado
    const { error: operRefErr } = await cOper.rpc('record_customer_refund', {
      p_business_id: biz.id,
      p_order_id: ordId,
      p_cash_account_id: ca.id,
      p_amount: 45,
      p_payment_method: 'cash',
      p_reason: 'Intento sin permiso',
      p_idempotency_key: 'f4-ref-oper',
      p_sale_id: saleId,
      p_sales_return_id: ret1Id,
    });
    assert.ok(operRefErr, 'Operador no debe autorizar reembolsos');

    // Propietario autoriza reembolso S/ 45 (ej. ítem S/ 50 menos S/ 5 anticipo, sin devolver delivery S/ 10)
    const { data: refId, error: refErr } = await cOwn.rpc('record_customer_refund', {
      p_business_id: biz.id,
      p_order_id: ordId,
      p_cash_account_id: ca.id,
      p_amount: 45,
      p_payment_method: 'cash',
      p_reason: 'Reembolso por devolución DEV-00001 (sin delivery ni S/5)',
      p_idempotency_key: 'f4-ref-1',
      p_sale_id: saleId,
      p_sales_return_id: ret1Id,
    });
    assert.equal(refErr, null);
    assert.ok(refId);

    // Exceso sobre pagado neto (160 - 45 = 115) debe rechazarse
    const { error: refOverErr } = await cOwn.rpc('record_customer_refund', {
      p_business_id: biz.id,
      p_order_id: ordId,
      p_cash_account_id: ca.id,
      p_amount: 120,
      p_payment_method: 'cash',
      p_reason: 'Exceso',
      p_idempotency_key: 'f4-ref-over',
    });
    assert.ok(refOverErr, 'Reembolso superior al pagado neto debe rechazarse');

    const { data: saleAfterRef } = await cOwn.rpc('get_sale_detail', {
      p_business_id: biz.id,
      p_sale_id: saleId,
    });
    assert.equal(Number(saleAfterRef.sale.total), 160, 'La venta original permanece intacta');
    assert.equal(Number(saleAfterRef.refunded_total), 45);
    assert.equal(saleAfterRef.order.payment_status, 'partially_refunded');

    console.log('OK: Todas las pruebas RPC de Fase 4 pasaron correctamente.');
  } finally {
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  }
}

main().catch((err) => {
  console.error('FALLO EN TEST FASE 4:', err);
  process.exit(1);
});
