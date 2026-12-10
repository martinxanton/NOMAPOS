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
  const email = `f3.${label}.${crypto.randomUUID().slice(0, 8)}@noma.app`;
  const password = `Test!${crypto.randomBytes(6).toString('hex')}26`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  await admin.from('profiles').upsert({
    id: data.user.id,
    display_name: `F3 ${label}`,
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
  const createdBizIds = [];

  try {
    console.log('1. Preparando empresa de prueba para Fase 3...');
    const owner = await createTempUser('owner');
    const oper = await createTempUser('oper');
    createdUserIds.push(owner.id, oper.id);

    const { data: biz } = await admin
      .from('businesses')
      .insert({ name: `F3Biz-${Date.now()}`, currency_code: 'PEN', timezone: 'America/Lima' })
      .select('id')
      .single();
    createdBizIds.push(biz.id);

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
    await attach(oper.id, await setupRole('operator', 'Operador', ['customers.read', 'customers.write', 'orders.read', 'orders.create', 'orders.prepare']));

    const { data: wh } = await admin.from('warehouses').insert({ business_id: biz.id, name: 'Almacén Principal', is_default: true }).select('id').single();
    const { data: ca } = await admin.from('cash_accounts').insert({ business_id: biz.id, name: 'Yape', account_type: 'yape' }).select('id').single();
    await admin.from('business_settings').insert({ business_id: biz.id, setting_key: 'deposit_amount', setting_value: 5 });

    const cOwn = await signInAs(owner);
    const cOper = await signInAs(oper);

    // Crear producto con 5 unidades físicas iniciales (ajuste)
    const { data: prodId } = await cOwn.rpc('save_product', {
      p_business_id: biz.id,
      p_name: 'Lego Star Wars',
      p_sale_price: 40,
      p_reference_cost: 20,
    });
    await cOwn.rpc('adjust_inventory', {
      p_business_id: biz.id,
      p_warehouse_id: wh.id,
      p_product_id: prodId,
      p_quantity_delta: 5,
      p_reason: 'Stock inicial de prueba',
      p_idempotency_key: 'f3-init-stock',
    });

    // Crear cliente, dirección y punto de recogida
    const { data: custId } = await cOper.rpc('upsert_customer', {
      p_business_id: biz.id,
      p_full_name: 'María Pérez',
      p_phone: '999888777',
    });
    const { data: addrId } = await cOper.rpc('upsert_customer_address', {
      p_business_id: biz.id,
      p_customer_id: custId,
      p_label: 'Casa',
      p_address: 'Av. Larco 123, Miraflores',
      p_is_default: true,
    });
    const { data: dpId } = await cOwn.rpc('upsert_delivery_point', {
      p_business_id: biz.id,
      p_name: 'Tienda Miraflores',
      p_address: 'Calle Shell 456',
    });
    assert.ok(addrId && dpId);

    console.log('2. Probando bloqueo de mezcla stock + preventa y validaciones de delivery...');
    const { error: mixErr } = await cOwn.rpc('create_order', {
      p_business_id: biz.id,
      p_sourcing_mode: 'stock',
      p_fulfillment_type: 'pickup',
      p_customer_id: custId,
      p_delivery_point_id: dpId,
      p_items: [
        { product_id: prodId, warehouse_id: wh.id, quantity: 1, sourcing_type: 'stock' },
        { product_id: prodId, warehouse_id: wh.id, quantity: 1, sourcing_type: 'presale' },
      ],
      p_idempotency_key: 'ord-mix-fail',
    });
    assert.ok(mixErr, 'No se puede mezclar preventa y stock en un mismo pedido');

    const { error: delNoAddrErr } = await cOwn.rpc('create_order', {
      p_business_id: biz.id,
      p_sourcing_mode: 'stock',
      p_fulfillment_type: 'delivery',
      p_customer_name: 'Ocasional',
      p_customer_phone: '911222333',
      p_items: [{ product_id: prodId, warehouse_id: wh.id, quantity: 1 }],
      p_idempotency_key: 'ord-del-noaddr',
    });
    assert.ok(delNoAddrErr, 'Delivery exige dirección obligatoria');

    console.log('3. Probando anticipo S/5 acumulado, reserva 48h, reprogramación única y cancelación...');
    const { data: ord1Id, error: o1Err } = await cOwn.rpc('create_order', {
      p_business_id: biz.id,
      p_sourcing_mode: 'stock',
      p_fulfillment_type: 'delivery',
      p_customer_id: custId,
      p_customer_address_id: addrId,
      p_delivery_fee: 10,
      p_items: [{ product_id: prodId, warehouse_id: wh.id, quantity: 2 }],
      p_idempotency_key: 'ord-1',
    });
    assert.equal(o1Err, null);

    // Pago S/ 3 (< S/ 5) no activa reserva
    await cOwn.rpc('record_order_payment', {
      p_business_id: biz.id,
      p_order_id: ord1Id,
      p_cash_account_id: ca.id,
      p_amount: 3,
      p_payment_method: 'yape',
      p_idempotency_key: 'pay-1a',
    });
    let { data: d1 } = await cOwn.rpc('get_order_detail', { p_business_id: biz.id, p_order_id: ord1Id });
    assert.equal(d1.order.status, 'pending_deposit');
    assert.equal(d1.order.payment_status, 'partial');
    assert.equal(d1.order.reservation_expires_at, null);

    // Reprogramación antes de confirmar anticipo debe fallar (Decisión #3)
    const { error: reschEarlyErr } = await cOwn.rpc('reschedule_order', {
      p_business_id: biz.id,
      p_order_id: ord1Id,
      p_new_delivery_at: new Date(Date.now() + 86400000).toISOString(),
      p_requested_by: 'Cliente',
      p_reason: 'Antes de anticipo',
    });
    assert.ok(reschEarlyErr, 'No se puede reprogramar antes de tener anticipo');

    // Pago S/ 2 completa S/ 5 -> reserva 2 unidades e inicia reloj 48h
    await cOwn.rpc('record_order_payment', {
      p_business_id: biz.id,
      p_order_id: ord1Id,
      p_cash_account_id: ca.id,
      p_amount: 2,
      p_payment_method: 'yape',
      p_idempotency_key: 'pay-1b',
    });
    ({ data: d1 } = await cOwn.rpc('get_order_detail', { p_business_id: biz.id, p_order_id: ord1Id }));
    assert.equal(d1.order.status, 'reserved');
    assert.ok(d1.order.reservation_expires_at, 'Debe iniciar reloj de 48h al reservar stock físico');
    const originalExpires = d1.order.reservation_expires_at;

    // Pago superior al saldo (total 90, pagado 5 -> saldo 85) debe fallar
    const { error: overPayErr } = await cOwn.rpc('record_order_payment', {
      p_business_id: biz.id,
      p_order_id: ord1Id,
      p_cash_account_id: ca.id,
      p_amount: 86,
      p_payment_method: 'yape',
      p_idempotency_key: 'pay-1-over',
    });
    assert.ok(overPayErr, 'No se debe permitir pago superior al saldo');

    // Reprogramación #1 permitida y NO modifica reservation_expires_at
    const { error: resch1Err } = await cOwn.rpc('reschedule_order', {
      p_business_id: biz.id,
      p_order_id: ord1Id,
      p_new_delivery_at: new Date(Date.now() + 36 * 3600000).toISOString(),
      p_requested_by: 'María Pérez',
      p_reason: 'Cambio de horario laboral',
    });
    assert.equal(resch1Err, null);
    ({ data: d1 } = await cOwn.rpc('get_order_detail', { p_business_id: biz.id, p_order_id: ord1Id }));
    assert.equal(d1.order.reservation_expires_at, originalExpires, 'Reprogramar no debe reiniciar ni extender vencimiento 48h');

    // Reprogramación #2 rechazada
    const { error: resch2Err } = await cOwn.rpc('reschedule_order', {
      p_business_id: biz.id,
      p_order_id: ord1Id,
      p_new_delivery_at: new Date(Date.now() + 40 * 3600000).toISOString(),
      p_requested_by: 'María Pérez',
      p_reason: 'Segundo cambio',
    });
    assert.ok(resch2Err, 'Segunda reprogramación debe rechazarse');

    // Cancelar libera reservas y devuelve saldo por resolver sin retención automática
    const { data: cancelRes, error: cancelErr } = await cOwn.rpc('cancel_order', {
      p_business_id: biz.id,
      p_order_id: ord1Id,
      p_reason: 'Cliente desistió',
    });
    assert.equal(cancelErr, null);
    assert.equal(Number(cancelRes.paid_to_resolve), 5);
    const { data: recAfterCancel } = await cOwn.rpc('get_inventory_reconciliation', {
      p_business_id: biz.id,
      p_warehouse_id: wh.id,
      p_product_id: prodId,
    });
    assert.equal(Number(recAfterCancel.balance_reserved), 0);

    console.log('4. Probando job idempotente de vencimiento 48h...');
    const { data: ordExpId } = await cOwn.rpc('create_order', {
      p_business_id: biz.id,
      p_sourcing_mode: 'stock',
      p_fulfillment_type: 'pickup',
      p_customer_id: custId,
      p_delivery_point_id: dpId,
      p_items: [{ product_id: prodId, warehouse_id: wh.id, quantity: 2 }],
      p_idempotency_key: 'ord-exp',
    });
    await cOwn.rpc('record_order_payment', {
      p_business_id: biz.id,
      p_order_id: ordExpId,
      p_cash_account_id: ca.id,
      p_amount: 5,
      p_payment_method: 'yape',
      p_idempotency_key: 'pay-exp',
    });
    // Simular 48h vencidas vía admin
    await admin
      .from('orders')
      .update({ reservation_expires_at: new Date(Date.now() - 60000).toISOString() })
      .eq('id', ordExpId);

    const { data: expRun1, error: expErr1 } = await cOwn.rpc('expire_overdue_reservations', { p_business_id: biz.id });
    assert.equal(expErr1, null);
    assert.equal(expRun1, 1);
    const { data: expRun2 } = await cOwn.rpc('expire_overdue_reservations', { p_business_id: biz.id });
    assert.equal(expRun2, 0, 'Segunda corrida del job de vencimiento debe ser idempotente');

    const { data: recAfterExp } = await cOwn.rpc('get_inventory_reconciliation', {
      p_business_id: biz.id,
      p_warehouse_id: wh.id,
      p_product_id: prodId,
    });
    assert.equal(Number(recAfterExp.balance_reserved), 0);

    console.log('5. Probando Preventas FIFO y reloj 48h desde stock físico asignado...');
    const { data: preProdId } = await cOwn.rpc('save_product', {
      p_business_id: biz.id,
      p_name: 'Figura Preventa Edición Especial',
      p_sale_price: 80,
      p_reference_cost: 40,
    });
    const { data: pre1Id } = await cOwn.rpc('create_order', {
      p_business_id: biz.id,
      p_sourcing_mode: 'presale',
      p_fulfillment_type: 'pickup',
      p_customer_id: custId,
      p_delivery_point_id: dpId,
      p_items: [{ product_id: preProdId, warehouse_id: wh.id, quantity: 3 }],
      p_idempotency_key: 'pre-1',
    });
    const { data: pre2Id } = await cOwn.rpc('create_order', {
      p_business_id: biz.id,
      p_sourcing_mode: 'presale',
      p_fulfillment_type: 'pickup',
      p_customer_id: custId,
      p_delivery_point_id: dpId,
      p_items: [{ product_id: preProdId, warehouse_id: wh.id, quantity: 3 }],
      p_idempotency_key: 'pre-2',
    });

    // Confirmar anticipo en pre1 primero, luego pre2
    await cOwn.rpc('record_order_payment', {
      p_business_id: biz.id,
      p_order_id: pre1Id,
      p_cash_account_id: ca.id,
      p_amount: 5,
      p_payment_method: 'yape',
      p_idempotency_key: 'pay-pre1',
    });
    await cOwn.rpc('record_order_payment', {
      p_business_id: biz.id,
      p_order_id: pre2Id,
      p_cash_account_id: ca.id,
      p_amount: 5,
      p_payment_method: 'yape',
      p_idempotency_key: 'pay-pre2',
    });

    // Preventa no recibida no suma físico ni inicia reloj 48h (Decisión #1)
    const { data: dPre1Before } = await cOwn.rpc('get_order_detail', { p_business_id: biz.id, p_order_id: pre1Id });
    assert.equal(dPre1Before.order.reservation_expires_at, null, 'Reloj 48h en preventa NO debe iniciar antes de recibir stock físico');
    const { data: preInvBefore } = await cOwn.rpc('get_inventory_reconciliation', {
      p_business_id: biz.id,
      p_warehouse_id: wh.id,
      p_product_id: preProdId,
    });
    assert.equal(Number(preInvBefore.balance_physical), 0);

    // Recibir 4 unidades del producto de preventa vía compra -> envío -> recepción
    const { data: supId } = await cOwn.rpc('upsert_supplier', { p_business_id: biz.id, p_name: 'Prov Preventa' });
    const { data: purId } = await cOwn.rpc('create_purchase', {
      p_business_id: biz.id,
      p_supplier_id: supId,
      p_payment_terms: 'cash',
      p_items: [{ product_id: preProdId, quantity_ordered: 4, unit_cost: 40 }],
      p_idempotency_key: 'pur-pre',
    });
    const { data: purDet } = await cOwn.rpc('get_purchase_detail', { p_business_id: biz.id, p_purchase_id: purId });
    const { data: shipId } = await cOwn.rpc('create_and_dispatch_shipment', {
      p_business_id: biz.id,
      p_purchase_id: purId,
      p_warehouse_id: wh.id,
      p_items: [{ purchase_item_id: purDet.items[0].id, quantity_dispatched: 4 }],
      p_idempotency_key: 'ship-pre',
    });
    const { data: rcptCtx } = await cOwn.rpc('get_shipment_receipt_context', { p_business_id: biz.id, p_shipment_id: shipId });
    await cOwn.rpc('save_or_confirm_receipt', {
      p_business_id: biz.id,
      p_shipment_id: shipId,
      p_confirm: true,
      p_items: [{ shipment_item_id: rcptCtx.items[0].shipment_item_id, quantity_received: 4, quantity_accepted: 4 }],
      p_idempotency_key: 'rcpt-pre',
    });

    const { data: batches } = await cOwn.rpc('list_allocatable_receipt_items', { p_business_id: biz.id });
    assert.equal(batches.length, 1);

    // Asignar FIFO las 4 unidades -> pre1 recibe 3 (completo + 48h inicia), pre2 recibe 1 (parcial)
    const { data: allocRes, error: allocErr } = await cOwn.rpc('allocate_presale_stock', {
      p_business_id: biz.id,
      p_receipt_item_id: batches[0].receipt_item_id,
      p_mode: 'fifo',
      p_idempotency_key: 'alloc-fifo-1',
    });
    assert.equal(allocErr, null);
    assert.equal(Number(allocRes.allocated_units), 4);

    const { data: dPre1After } = await cOwn.rpc('get_order_detail', { p_business_id: biz.id, p_order_id: pre1Id });
    const { data: dPre2After } = await cOwn.rpc('get_order_detail', { p_business_id: biz.id, p_order_id: pre2Id });
    assert.equal(Number(dPre1After.items[0].presale_allocated_qty), 3);
    assert.ok(dPre1After.order.reservation_expires_at, 'Al asignar stock físico de preventa debe iniciar reloj 48h');
    assert.equal(Number(dPre2After.items[0].presale_allocated_qty), 1);

    // pre2 (solo 1 de 3 unidades) NO puede marcarse listo
    const { error: readyIncompleteErr } = await cOwn.rpc('advance_order_status', {
      p_business_id: biz.id,
      p_order_id: pre2Id,
      p_target_status: 'ready',
    });
    assert.ok(readyIncompleteErr, 'No se puede marcar listo un pedido con líneas incompletas');

    // pre1 (3 de 3 unidades) SÍ puede avanzar a preparing -> ready
    await cOwn.rpc('advance_order_status', { p_business_id: biz.id, p_order_id: pre1Id, p_target_status: 'preparing' });
    const { error: readyOkErr } = await cOwn.rpc('advance_order_status', { p_business_id: biz.id, p_order_id: pre1Id, p_target_status: 'ready' });
    assert.equal(readyOkErr, null);

    console.log('OK: Todas las pruebas RPC de Fase 3 pasaron correctamente.');
  } finally {
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  }
}

main().catch((err) => {
  console.error('FALLO EN TEST FASE 3:', err);
  process.exit(1);
});
