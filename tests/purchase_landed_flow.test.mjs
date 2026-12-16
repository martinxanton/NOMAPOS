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
  const email = `lote.${label}.${crypto.randomUUID().slice(0, 8)}@noma.app`;
  const password = `Test!${crypto.randomBytes(6).toString('hex')}26`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  await admin.from('profiles').upsert({
    id: data.user.id,
    display_name: `Test ${label}`,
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

const run = async () => {
  let ownerUser = null;
  let bizId = null;

  try {
    console.log('1. Creando empresa temporal y usuario Propietario...');
    ownerUser = await createTempUser('owner');

    const { data: createdBiz, error: bizErr } = await admin
      .from('businesses')
      .insert({ name: `Lote Test ${Date.now()}`, currency_code: 'PEN', timezone: 'America/Lima' })
      .select('id')
      .single();
    if (bizErr) throw bizErr;
    bizId = createdBiz.id;

    const { data: perms } = await admin.from('permissions').select('id, code');
    const { data: role, error: roleErr } = await admin
      .from('roles')
      .insert({ business_id: bizId, role_key: 'owner', name: 'Propietario', is_system: true })
      .select('id')
      .single();
    if (roleErr) throw roleErr;
    const { data: rpErrCheck, error: rpErr } = await admin.from('role_permissions').insert(
      perms.map((p) => ({ role_id: role.id, permission_id: p.id }))
    );
    void rpErrCheck;
    if (rpErr) throw rpErr;
    const { data: mem, error: memErr } = await admin
      .from('memberships')
      .insert({ business_id: bizId, user_id: ownerUser.id, status: 'active', joined_at: new Date().toISOString() })
      .select('id')
      .single();
    if (memErr) throw memErr;
    const { error: mrErr } = await admin
      .from('membership_roles')
      .insert({ membership_id: mem.id, business_id: bizId, role_id: role.id });
    if (mrErr) throw mrErr;
    const { data: wh, error: whErr } = await admin
      .from('warehouses')
      .insert({ business_id: bizId, name: 'Almacén Principal', is_default: true, is_active: true })
      .select('id')
      .single();
    if (whErr) throw whErr;
    const { data: ca, error: caErr } = await admin
      .from('cash_accounts')
      .insert({ business_id: bizId, name: 'Caja Principal', account_type: 'cash', is_active: true })
      .select('id')
      .single();
    if (caErr) throw caErr;

    const owner = await signInAs(ownerUser);
    const warehouseId = wh.id;
    const cashAccountId = ca.id;

    console.log('2. Creando proveedor y 2 productos (existente + nuevo)...');
    const { data: supId, error: supErr } = await owner.rpc('upsert_supplier', {
      p_business_id: bizId,
      p_name: 'Mayorista Centro',
      p_phone: '999111222',
    });
    if (supErr) throw supErr;

    const { data: prod1Id, error: p1Err } = await owner.rpc('save_product', {
      p_business_id: bizId,
      p_name: 'Audífono Pro Lote',
      p_sale_price: 45,
      p_reference_cost: 20,
    });
    if (p1Err) throw p1Err;

    const { data: prod2Id, error: p2Err } = await owner.rpc('save_product', {
      p_business_id: bizId,
      p_name: 'Cable USB-C Lote',
      p_sale_price: 25,
      p_reference_cost: 10,
    });
    if (p2Err) throw p2Err;

    console.log('3. Creando lote de compra con fecha, gastos iniciales (Taxi + Envío) y boleta adjunta...');
    const { data: purchaseId, error: purErr } = await owner.rpc('create_purchase', {
      p_business_id: bizId,
      p_supplier_id: supId,
      p_payment_terms: 'cash',
      p_notes: 'Compra de prueba por lote',
      p_items: [
        { product_id: prod1Id, quantity_ordered: 10, unit_cost: 20 }, // 200 (80%)
        { product_id: prod2Id, quantity_ordered: 5, unit_cost: 10 },  // 50 (20%)
      ],
      p_idempotency_key: `pur_${crypto.randomUUID()}`,
      p_purchased_at: '2026-12-15T15:00:00Z',
      p_batch_label: 'Lote Lima Centro 15/12',
      p_additional_costs: [
        { label: 'Taxi', amount: 15, notes: 'Ida y vuelta' },
        { label: 'Envío', amount: 25, notes: 'Agencia' },
      ],
      p_attachments: [
        { label: 'Boleta B001-123', storage_path: `${bizId}/receipts/test/b001.webp` },
      ],
    });
    if (purErr) throw purErr;

    const { data: detail1, error: d1Err } = await owner.rpc('get_purchase_detail', {
      p_business_id: bizId,
      p_purchase_id: purchaseId,
    });
    if (d1Err) throw d1Err;
    assert.equal(detail1.purchase.batch_label, 'Lote Lima Centro 15/12');
    assert.equal(Number(detail1.purchase.additional_costs_total), 40);
    assert.equal(Number(detail1.purchase.landed_total), 290);
    assert.equal(detail1.attachments.length, 1);

    console.log('4. Agregando gasto adicional posterior (Comida S/ 10) -> total extra S/ 50...');
    const { error: extraErr } = await owner.rpc('save_purchase_additional_cost', {
      p_business_id: bizId,
      p_purchase_id: purchaseId,
      p_label: 'Comida',
      p_amount: 10,
      p_notes: 'Almuerzo durante compra',
    });
    if (extraErr) throw extraErr;

    const { data: detail2 } = await owner.rpc('get_purchase_detail', {
      p_business_id: bizId,
      p_purchase_id: purchaseId,
    });
    assert.equal(Number(detail2.purchase.additional_costs_total), 50);
    const item1 = detail2.items.find((i) => i.product_id === prod1Id);
    const item2 = detail2.items.find((i) => i.product_id === prod2Id);
    // 80% de 50 = 40 / 10 = +4 -> 24.00; 20% de 50 = 10 / 5 = +2 -> 12.00
    assert.equal(Number(item1.landed_unit_cost), 24);
    assert.equal(Number(item2.landed_unit_cost), 12);

    console.log('5. Despachando y recepcionando con observación parcial (8 aceptados, 2 faltantes)...');
    const { data: shipId, error: shErr } = await owner.rpc('create_and_dispatch_shipment', {
      p_business_id: bizId,
      p_purchase_id: purchaseId,
      p_warehouse_id: warehouseId,
      p_items: [
        { purchase_item_id: item1.id, quantity_dispatched: 10 },
        { purchase_item_id: item2.id, quantity_dispatched: 5 },
      ],
      p_idempotency_key: `ship_${crypto.randomUUID()}`,
    });
    if (shErr) throw shErr;

    const { data: rcptCtx } = await owner.rpc('get_shipment_receipt_context', {
      p_business_id: bizId,
      p_shipment_id: shipId,
    });
    const si1 = rcptCtx.items.find((i) => i.product_id === prod1Id);
    const si2 = rcptCtx.items.find((i) => i.product_id === prod2Id);

    const { error: recErr } = await owner.rpc('save_or_confirm_receipt', {
      p_business_id: bizId,
      p_shipment_id: shipId,
      p_confirm: true,
      p_notes: 'Recepción con 2 faltantes en Audífono Pro',
      p_items: [
        {
          shipment_item_id: si1.shipment_item_id,
          quantity_received: 8,
          quantity_accepted: 8,
          discrepancy_type: 'missing',
          discrepancy_resolution: 'supplier_credit',
          discrepancy_note: 'Faltaron 2 unidades en caja',
        },
        {
          shipment_item_id: si2.shipment_item_id,
          quantity_received: 5,
          quantity_accepted: 5,
        },
      ],
      p_idempotency_key: `rec_${crypto.randomUUID()}`,
    });
    if (recErr) throw recErr;

    // Verificar que SOLO entraron las unidades aceptadas (8 y 5) con costo aterrizado (24 y 12)
    const { data: balances1 } = await owner
      .from('inventory_balances')
      .select('product_id, physical_qty, average_cost')
      .eq('business_id', bizId)
      .eq('warehouse_id', warehouseId);
    const b1 = balances1.find((b) => b.product_id === prod1Id);
    const b2 = balances1.find((b) => b.product_id === prod2Id);
    assert.equal(Number(b1.physical_qty), 8, 'Solo deben pasar a stock las 8 unidades aceptadas');
    assert.equal(Number(b1.average_cost), 24, 'El costo promedio debe incluir los gastos adicionales (S/ 24)');
    assert.equal(Number(b2.physical_qty), 5);
    assert.equal(Number(b2.average_cost), 12);

    console.log('6. Agregando gasto tardío DESPUÉS de la recepción (Delivery almacén S/ 25 -> total extra S/ 75)...');
    const { error: lateErr } = await owner.rpc('save_purchase_additional_cost', {
      p_business_id: bizId,
      p_purchase_id: purchaseId,
      p_label: 'Delivery almacén',
      p_amount: 25,
    });
    if (lateErr) throw lateErr;

    // 80% de 75 = 60 / 10 = +6 -> 26.00; 20% de 75 = 15 / 5 = +3 -> 13.00
    const { data: balances2 } = await owner
      .from('inventory_balances')
      .select('product_id, average_cost')
      .eq('business_id', bizId)
      .eq('warehouse_id', warehouseId);
    const b1After = balances2.find((b) => b.product_id === prod1Id);
    const b2After = balances2.find((b) => b.product_id === prod2Id);
    assert.equal(Number(b1After.average_cost), 26, 'El costo mínimo debe actualizarse retroactivamente a S/ 26');
    assert.equal(Number(b2After.average_cost), 13, 'El costo mínimo debe actualizarse retroactivamente a S/ 13');

    console.log('7. Validando rechazo de venta por debajo del mínimo (S/ 25 < S/ 26)...');
    const { error: belowMinErr } = await owner.rpc('create_order', {
      p_business_id: bizId,
      p_sourcing_mode: 'stock',
      p_fulfillment_type: 'pickup',
      p_customer_name: 'Cliente Prueba',
      p_customer_phone: '988777666',
      p_items: [{ product_id: prod1Id, quantity: 1, unit_price: 25, sourcing_type: 'stock' }],
      p_idempotency_key: `ord_fail_${crypto.randomUUID()}`,
    });
    assert.ok(belowMinErr, 'Debe rechazarse vender por debajo del costo mínimo con gastos');
    assert.match(belowMinErr.message, /mínimo permitido/i);

    console.log('8. Creando pedido con precio negociado menor al de lista (S/ 30 < S/ 45, pero >= S/ 26 mínimo)...');
    const { data: orderId, error: ordErr } = await owner.rpc('create_order', {
      p_business_id: bizId,
      p_sourcing_mode: 'stock',
      p_fulfillment_type: 'pickup',
      p_customer_name: 'Cliente Frecuente',
      p_customer_phone: '988777666',
      p_items: [
        {
          product_id: prod1Id,
          quantity: 2,
          unit_price: 30,
          price_override_reason: 'Cliente frecuente',
          sourcing_type: 'stock',
        },
      ],
      p_idempotency_key: `ord_ok_${crypto.randomUUID()}`,
    });
    if (ordErr) throw ordErr;

    const { data: orderDetail } = await owner.rpc('get_order_detail', {
      p_business_id: bizId,
      p_order_id: orderId,
    });
    assert.equal(Number(orderDetail.items[0].list_price), 45);
    assert.equal(Number(orderDetail.items[0].unit_price), 30);
    assert.equal(Number(orderDetail.items[0].min_price_snapshot), 26);
    assert.equal(orderDetail.items[0].price_override_reason, 'Cliente frecuente');

    console.log('9. Pagando, preparando y entregando el pedido -> verificando registro en sale_items...');
    const { error: payErr } = await owner.rpc('record_order_payment', {
      p_business_id: bizId,
      p_order_id: orderId,
      p_cash_account_id: cashAccountId,
      p_amount: 60,
      p_payment_method: 'cash',
      p_idempotency_key: `pay_${crypto.randomUUID()}`,
    });
    if (payErr) throw payErr;

    const { error: prepErr } = await owner.rpc('advance_order_status', {
      p_business_id: bizId,
      p_order_id: orderId,
      p_target_status: 'preparing',
    });
    if (prepErr) throw prepErr;

    const { error: readyErr } = await owner.rpc('advance_order_status', {
      p_business_id: bizId,
      p_order_id: orderId,
      p_target_status: 'ready',
    });
    if (readyErr) throw readyErr;

    const { data: saleId, error: delErr } = await owner.rpc('deliver_order', {
      p_business_id: bizId,
      p_order_id: orderId,
      p_idempotency_key: `del_${crypto.randomUUID()}`,
    });
    if (delErr) throw delErr;

    const { data: saleItems } = await owner
      .from('sale_items')
      .select('list_price, unit_price, min_price_snapshot, unit_cost, quantity')
      .eq('business_id', bizId)
      .eq('sale_id', saleId);

    assert.equal(saleItems.length, 1);
    assert.equal(Number(saleItems[0].list_price), 45);
    assert.equal(Number(saleItems[0].unit_price), 30);
    assert.equal(Number(saleItems[0].min_price_snapshot), 26);
    assert.equal(Number(saleItems[0].unit_cost), 26);
    assert.equal(Number(saleItems[0].quantity), 2);

    console.log('✅ FLUJO COMPLETO LOTE -> GASTOS EDITABLES -> RECEPCIÓN PARCIAL -> PRECIO MÍNIMO -> VENTA PASÓ AL 100%');
  } finally {
    if (bizId) {
      await admin.from('businesses').delete().eq('id', bizId);
    }
    if (ownerUser) {
      await admin.auth.admin.deleteUser(ownerUser.id);
    }
  }
};

run().catch((err) => {
  console.error('❌ FALLÓ LA PRUEBA DE FLUJO:', err);
  process.exit(1);
});
