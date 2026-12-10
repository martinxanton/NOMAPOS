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
  const email = `f2.${label}.${crypto.randomUUID().slice(0, 8)}@noma.app`;
  const password = `Test!${crypto.randomBytes(6).toString('hex')}26`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  await admin.from('profiles').upsert({
    id: data.user.id,
    display_name: `F2 ${label}`,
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
    console.log('1. Preparando empresas de prueba A y B para Fase 2...');
    const ownerA = await createTempUser('ownerA');
    const ownerB = await createTempUser('ownerB');
    const operA = await createTempUser('operA');
    createdUserIds.push(ownerA.id, ownerB.id, operA.id);

    const { data: bizA } = await admin
      .from('businesses')
      .insert({ name: `F2BizA-${Date.now()}`, currency_code: 'PEN', timezone: 'America/Lima' })
      .select('id')
      .single();
    const { data: bizB } = await admin
      .from('businesses')
      .insert({ name: `F2BizB-${Date.now()}`, currency_code: 'PEN', timezone: 'America/Lima' })
      .select('id')
      .single();
    createdBizIds.push(bizA.id, bizB.id);

    const { data: perms } = await admin.from('permissions').select('id, code');
    const permMap = new Map(perms.map((p) => [p.code, p.id]));
    const allCodes = perms.map((p) => p.code);

    async function setupRole(bizId, roleKey, name, codes) {
      const { data: role, error } = await admin
        .from('roles')
        .insert({ business_id: bizId, role_key: roleKey, name, is_system: true })
        .select('id')
        .single();
      if (error) throw error;
      if (codes.length) {
        await admin.from('role_permissions').insert(
          codes.map((c) => ({ role_id: role.id, permission_id: permMap.get(c) }))
        );
      }
      return role.id;
    }

    async function attach(bizId, userId, roleId) {
      const { data: m } = await admin
        .from('memberships')
        .insert({ business_id: bizId, user_id: userId, status: 'active', joined_at: new Date().toISOString() })
        .select('id')
        .single();
      await admin.from('membership_roles').insert({ membership_id: m.id, business_id: bizId, role_id: roleId });
    }

    const rOwnA = await setupRole(bizA.id, 'owner', 'Propietario', allCodes);
    const rOperA = await setupRole(bizA.id, 'operator', 'Operador', ['products.read', 'inventory.read']);
    const rOwnB = await setupRole(bizB.id, 'owner', 'Propietario', allCodes);
    await attach(bizA.id, ownerA.id, rOwnA);
    await attach(bizA.id, operA.id, rOperA);
    await attach(bizB.id, ownerB.id, rOwnB);

    const { data: whA1 } = await admin.from('warehouses').insert({ business_id: bizA.id, name: 'Almacén Principal', is_default: true }).select('id').single();
    const { data: whA2 } = await admin.from('warehouses').insert({ business_id: bizA.id, name: 'Almacén Norte' }).select('id').single();
    const { data: caA } = await admin.from('cash_accounts').insert({ business_id: bizA.id, name: 'Efectivo', account_type: 'cash' }).select('id').single();

    const cOwnA = await signInAs(ownerA);
    const cOwnB = await signInAs(ownerB);
    const cOperA = await signInAs(operA);

    console.log('2. Probando Catálogo, SKU autogenerado, códigos, escáner y duplicados...');
    const { data: catId, error: catErr } = await cOwnA.rpc('upsert_category', {
      p_business_id: bizA.id,
      p_name: 'Tecnología',
    });
    assert.equal(catErr, null);

    const { data: prod1Id, error: p1Err } = await cOwnA.rpc('save_product', {
      p_business_id: bizA.id,
      p_name: 'Audífonos Inalámbricos Pro',
      p_brand: 'NomaTech',
      p_model: 'NT-100',
      p_category_id: catId,
      p_sale_price: 120,
      p_reference_cost: 60,
      p_keywords: ['bluetooth', 'audio', 'inalámbrico'],
      p_codes: [
        { code_type: 'ean', code_value: '7750001112223' },
        { code_type: 'qr', code_value: 'QR-NT100' },
      ],
    });
    assert.equal(p1Err, null);
    assert.ok(prod1Id);

    // Mismo código en otro producto de empresa A debe fallar
    const { error: dupCodeErr } = await cOwnA.rpc('save_product', {
      p_business_id: bizA.id,
      p_name: 'Otro Producto',
      p_sale_price: 50,
      p_codes: [{ code_type: 'ean', code_value: '7750001112223' }],
    });
    assert.ok(dupCodeErr, 'Código duplicado en misma empresa debe rechazarse');

    // Mismo SKU/código en empresa B sí debe permitirse
    const { data: prodBId, error: pBErr } = await cOwnB.rpc('save_product', {
      p_business_id: bizB.id,
      p_name: 'Audífonos B',
      p_sku: 'SKU-00001',
      p_sale_price: 99,
      p_codes: [{ code_type: 'ean', code_value: '7750001112223' }],
    });
    assert.equal(pBErr, null);
    assert.ok(prodBId);

    // Escáner: encontrado y desconocido
    const { data: scanHit } = await cOwnA.rpc('scan_product_lookup', {
      p_business_id: bizA.id,
      p_code: 'qr-nt100',
    });
    assert.equal(scanHit.length, 1);
    assert.equal(scanHit[0].product_id, prod1Id);

    const { data: scanMiss } = await cOwnA.rpc('scan_product_lookup', {
      p_business_id: bizA.id,
      p_code: 'NO-EXISTE-999',
    });
    assert.equal(scanMiss.length, 0);

    // Sugerencia de duplicados y búsqueda normalizada sin tildes
    const { data: dups } = await cOwnA.rpc('suggest_duplicate_products', {
      p_business_id: bizA.id,
      p_name: 'Audifonos Pro',
      p_keywords: ['audio'],
    });
    assert.ok(dups.some((d) => d.product_id === prod1Id), 'Debe sugerir posible duplicado');

    const { data: searchRows } = await cOwnA.rpc('search_products_paginated', {
      p_business_id: bizA.id,
      p_query: 'inalambrico',
      p_limit: 10,
      p_offset: 0,
    });
    assert.equal(searchRows.length, 1);
    assert.equal(searchRows[0].id, prod1Id);

    console.log('3. Probando Compras, Envíos, Recepción Parcial con Discrepancias y Promedio Ponderado...');
    const { data: supId, error: supErr } = await cOwnA.rpc('upsert_supplier', {
      p_business_id: bizA.id,
      p_name: 'Importadora Lima SAC',
    });
    assert.equal(supErr, null);

    // Compra a crédito: 10 unidades a S/ 50.00 = S/ 500.00
    const { data: purId, error: purErr } = await cOwnA.rpc('create_purchase', {
      p_business_id: bizA.id,
      p_supplier_id: supId,
      p_payment_terms: 'credit',
      p_items: [{ product_id: prod1Id, quantity_ordered: 10, unit_cost: 50 }],
      p_idempotency_key: 'pur-1',
    });
    assert.equal(purErr, null);

    // Compra NO debe incrementar stock físico
    const { data: invBefore } = await cOwnA.rpc('get_inventory_reconciliation', {
      p_business_id: bizA.id,
      p_warehouse_id: whA1.id,
      p_product_id: prod1Id,
    });
    assert.equal(Number(invBefore.balance_physical), 0);

    // Pagos parciales a proveedor y rechazo de sobrepago
    const { error: sp1Err } = await cOwnA.rpc('record_supplier_payment', {
      p_business_id: bizA.id,
      p_purchase_id: purId,
      p_cash_account_id: caA.id,
      p_amount: 200,
      p_payment_method: 'cash',
      p_idempotency_key: 'sp-1',
    });
    assert.equal(sp1Err, null);

    const { error: spOverErr } = await cOwnA.rpc('record_supplier_payment', {
      p_business_id: bizA.id,
      p_purchase_id: purId,
      p_cash_account_id: caA.id,
      p_amount: 350,
      p_payment_method: 'cash',
      p_idempotency_key: 'sp-over',
    });
    assert.ok(spOverErr, 'Pago superior al saldo de compra debe rechazarse');

    const { data: detailAfterPay } = await cOwnA.rpc('get_purchase_detail', {
      p_business_id: bizA.id,
      p_purchase_id: purId,
    });
    assert.equal(detailAfterPay.purchase.payment_status, 'partial');
    assert.equal(Number(detailAfterPay.paid_total), 200);

    // Despacho de 10 unidades
    const piId = detailAfterPay.items[0].id;
    const { data: shipId, error: shipErr } = await cOwnA.rpc('create_and_dispatch_shipment', {
      p_business_id: bizA.id,
      p_purchase_id: purId,
      p_warehouse_id: whA1.id,
      p_items: [{ purchase_item_id: piId, quantity_dispatched: 10 }],
      p_idempotency_key: 'ship-1',
    });
    assert.equal(shipErr, null);

    const { data: rcptCtx } = await cOwnA.rpc('get_shipment_receipt_context', {
      p_business_id: bizA.id,
      p_shipment_id: shipId,
    });
    const siId = rcptCtx.items[0].shipment_item_id;

    // Intentar cerrar con 8 recibidos, 6 aceptados (2 dañados, 2 faltantes) SIN resolución -> debe fallar
    const { error: unresErr } = await cOwnA.rpc('save_or_confirm_receipt', {
      p_business_id: bizA.id,
      p_shipment_id: shipId,
      p_confirm: true,
      p_items: [{
        shipment_item_id: siId,
        quantity_received: 8,
        quantity_accepted: 6,
      }],
      p_idempotency_key: 'rcpt-fail-1',
    });
    assert.ok(unresErr, 'No debe cerrar recepción con diferencias sin clasificación ni resolución');

    // Cerrar con discrepancia clasificada y resuelta -> solo 6 aceptados ingresan a stock a costo 50
    const { data: rcptId, error: rcptOkErr } = await cOwnA.rpc('save_or_confirm_receipt', {
      p_business_id: bizA.id,
      p_shipment_id: shipId,
      p_confirm: true,
      p_items: [{
        shipment_item_id: siId,
        quantity_received: 8,
        quantity_accepted: 6,
        discrepancy_type: 'damaged',
        discrepancy_resolution: 'supplier_credit',
        discrepancy_note: '2 dañados en transporte y 2 faltantes con nota de crédito',
      }],
      p_idempotency_key: 'rcpt-ok-1',
    });
    assert.equal(rcptOkErr, null);
    assert.ok(rcptId);

    // Reintento idempotente con misma clave no debe duplicar stock
    const { data: rcptIdRetry, error: rcptRetryErr } = await cOwnA.rpc('save_or_confirm_receipt', {
      p_business_id: bizA.id,
      p_shipment_id: shipId,
      p_confirm: true,
      p_items: [{
        shipment_item_id: siId,
        quantity_received: 8,
        quantity_accepted: 6,
        discrepancy_type: 'damaged',
        discrepancy_resolution: 'supplier_credit',
      }],
      p_idempotency_key: 'rcpt-ok-1',
    });
    assert.equal(rcptRetryErr, null);
    assert.equal(rcptIdRetry, rcptId);

    // Verificar saldo físico = 6 y promedio ponderado = 50.0000
    const { data: invRows1 } = await cOwnA.rpc('search_inventory_paginated', {
      p_business_id: bizA.id,
      p_warehouse_id: whA1.id,
    });
    assert.equal(Number(invRows1[0].physical_qty), 6);
    assert.equal(Number(invRows1[0].average_cost), 50);

    // Segunda compra de 4 unidades a S/ 80.00 -> nuevo promedio = (6*50 + 4*80)/10 = 620/10 = 62.0000
    const { data: pur2Id } = await cOwnA.rpc('create_purchase', {
      p_business_id: bizA.id,
      p_supplier_id: supId,
      p_payment_terms: 'cash',
      p_items: [{ product_id: prod1Id, quantity_ordered: 4, unit_cost: 80 }],
      p_idempotency_key: 'pur-2',
    });
    const { data: det2 } = await cOwnA.rpc('get_purchase_detail', { p_business_id: bizA.id, p_purchase_id: pur2Id });
    const { data: ship2Id } = await cOwnA.rpc('create_and_dispatch_shipment', {
      p_business_id: bizA.id,
      p_purchase_id: pur2Id,
      p_warehouse_id: whA1.id,
      p_items: [{ purchase_item_id: det2.items[0].id, quantity_dispatched: 4 }],
      p_idempotency_key: 'ship-2',
    });
    const { data: ctx2 } = await cOwnA.rpc('get_shipment_receipt_context', { p_business_id: bizA.id, p_shipment_id: ship2Id });
    await cOwnA.rpc('save_or_confirm_receipt', {
      p_business_id: bizA.id,
      p_shipment_id: ship2Id,
      p_confirm: true,
      p_items: [{ shipment_item_id: ctx2.items[0].shipment_item_id, quantity_received: 4, quantity_accepted: 4 }],
      p_idempotency_key: 'rcpt-2',
    });

    const { data: invRows2 } = await cOwnA.rpc('search_inventory_paginated', {
      p_business_id: bizA.id,
      p_warehouse_id: whA1.id,
    });
    assert.equal(Number(invRows2[0].physical_qty), 10);
    assert.equal(Number(invRows2[0].average_cost), 62);

    console.log('4. Probando Ajuste, Transferencia entre almacenes, Reconciliación y Permisos...');
    // Operador sin inventory.adjust debe ser rechazado
    const { error: operAdjErr } = await cOperA.rpc('adjust_inventory', {
      p_business_id: bizA.id,
      p_warehouse_id: whA1.id,
      p_product_id: prod1Id,
      p_quantity_delta: -1,
      p_reason: 'Intento sin permiso',
      p_idempotency_key: 'adj-oper',
    });
    assert.ok(operAdjErr, 'Operador sin permiso inventory.adjust debe ser rechazado');

    // Ajuste negativo que dejaría stock < 0 debe fallar
    const { error: negAdjErr } = await cOwnA.rpc('adjust_inventory', {
      p_business_id: bizA.id,
      p_warehouse_id: whA1.id,
      p_product_id: prod1Id,
      p_quantity_delta: -11,
      p_reason: 'Prueba negativo',
      p_idempotency_key: 'adj-neg',
    });
    assert.ok(negAdjErr, 'Ajuste que produzca stock negativo debe rechazarse');

    // Transferir 3 unidades a Almacén Norte (total global sigue en 10)
    const { error: trErr } = await cOwnA.rpc('transfer_inventory', {
      p_business_id: bizA.id,
      p_from_warehouse_id: whA1.id,
      p_to_warehouse_id: whA2.id,
      p_product_id: prod1Id,
      p_quantity: 3,
      p_reason: 'Reposición sucursal norte',
      p_idempotency_key: 'tr-1',
    });
    assert.equal(trErr, null);

    const { data: rec1 } = await cOwnA.rpc('get_inventory_reconciliation', {
      p_business_id: bizA.id,
      p_warehouse_id: whA1.id,
      p_product_id: prod1Id,
    });
    const { data: rec2 } = await cOwnA.rpc('get_inventory_reconciliation', {
      p_business_id: bizA.id,
      p_warehouse_id: whA2.id,
      p_product_id: prod1Id,
    });
    assert.equal(Number(rec1.balance_physical), 7);
    assert.equal(Number(rec1.movements_physical), 7);
    assert.equal(Number(rec2.balance_physical), 3);
    assert.equal(Number(rec2.movements_physical), 3);

    console.log('OK: Todas las pruebas RPC de Fase 2 pasaron correctamente.');
  } finally {
    for (const bizId of createdBizIds) {
      await admin.from('notifications').delete().eq('business_id', bizId);
    }
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  }
}

main().catch((err) => {
  console.error('FALLO EN TEST FASE 2:', err);
  process.exit(1);
});
