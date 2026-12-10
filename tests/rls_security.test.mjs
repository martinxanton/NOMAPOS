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
  const email = `test.${label}.${crypto.randomUUID().slice(0, 8)}@noma.app`;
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

async function createTestBusiness(name, ownerUserId) {
  const { data: biz, error: bizErr } = await admin
    .from('businesses')
    .insert({ name, currency_code: 'PEN', timezone: 'America/Lima' })
    .select('id')
    .single();
  if (bizErr) throw bizErr;

  // Crear roles vía SQL admin endpoint? No, usamos RPC/tablas directamente como service_role
  // Nota: seed_business_defaults es interno; para test replicamos vía insert de roles o llamamos con postgres.
  return biz.id;
}

async function main() {
  const createdUserIds = [];
  const createdBizIds = [];
  const uploadedPaths = [];

  try {
    console.log('1. Creando usuarios temporales para pruebas RLS multiempresa...');
    const ownerA = await createTempUser('ownerA');
    const ownerB = await createTempUser('ownerB');
    const operatorA = await createTempUser('operatorA');
    const viewerA = await createTempUser('viewerA');
    const outsider = await createTempUser('outsider');
    createdUserIds.push(ownerA.id, ownerB.id, operatorA.id, viewerA.id, outsider.id);

    // Usar la empresa Noma real como referencia de roles? No, creamos 2 empresas de prueba A y B limpias
    const bizA = await createTestBusiness(`TestBizA-${Date.now()}`, ownerA.id);
    const bizB = await createTestBusiness(`TestBizB-${Date.now()}`, ownerB.id);
    createdBizIds.push(bizA, bizB);

    // Copiar permisos/roles a bizA y bizB consultando los de Noma o permissions global
    const { data: perms } = await admin.from('permissions').select('id, code');
    const permMap = new Map(perms.map((p) => [p.code, p.id]));

    async function setupRole(bizId, roleKey, roleName, permCodes) {
      const { data: role, error } = await admin
        .from('roles')
        .insert({ business_id: bizId, role_key: roleKey, name: roleName, is_system: true })
        .select('id')
        .single();
      if (error) throw error;
      if (permCodes.length > 0) {
        const rows = permCodes.map((c) => ({ role_id: role.id, permission_id: permMap.get(c) }));
        const { error: rpErr } = await admin.from('role_permissions').insert(rows);
        if (rpErr) throw rpErr;
      }
      return role.id;
    }

    const allCodes = perms.map((p) => p.code);
    const rOwnerA = await setupRole(bizA, 'owner', 'Propietario', allCodes);
    const rOperA = await setupRole(bizA, 'operator', 'Operador', [
      'dashboard.view',
      'products.read',
      'inventory.read',
      'customers.read',
      'customers.write',
      'orders.read',
      'orders.create',
      'orders.prepare',
      'sales.read',
      'notifications.read',
    ]);
    const rViewerA = await setupRole(bizA, 'viewer', 'Consulta', []);
    const rOwnerB = await setupRole(bizB, 'owner', 'Propietario', allCodes);

    async function attachMember(bizId, userId, roleId) {
      const { data: m, error: mErr } = await admin
        .from('memberships')
        .insert({ business_id: bizId, user_id: userId, status: 'active', joined_at: new Date().toISOString() })
        .select('id')
        .single();
      if (mErr) throw mErr;
      const { error: mrErr } = await admin
        .from('membership_roles')
        .insert({ membership_id: m.id, business_id: bizId, role_id: roleId });
      if (mrErr) throw mrErr;
    }

    await attachMember(bizA, ownerA.id, rOwnerA);
    await attachMember(bizA, operatorA.id, rOperA);
    await attachMember(bizA, viewerA.id, rViewerA);
    await attachMember(bizB, ownerB.id, rOwnerB);

    // Crear almacén y categoría en A y B
    const { data: whA } = await admin.from('warehouses').insert({ business_id: bizA, name: 'Almacen A', is_default: true }).select('id').single();
    const { data: whB } = await admin.from('warehouses').insert({ business_id: bizB, name: 'Almacen B', is_default: true }).select('id').single();
    const { data: catA } = await admin.from('categories').insert({ business_id: bizA, name: 'Cat A' }).select('id').single();
    const { data: catB } = await admin.from('categories').insert({ business_id: bizB, name: 'Cat B' }).select('id').single();

    const cOwnerA = await signInAs(ownerA);
    const cOwnerB = await signInAs(ownerB);
    const cOperA = await signInAs(operatorA);
    const cViewerA = await signInAs(viewerA);
    const cOutsider = await signInAs(outsider);

    console.log('2. Probando aislamiento multiempresa (A vs B)...');
    const { data: aReadB } = await cOwnerA.from('warehouses').select('id').eq('business_id', bizB);
    assert.equal(aReadB.length, 0, 'Propietario A no debe leer almacenes de empresa B');

    const { error: aWriteB } = await cOwnerA.from('categories').insert({ business_id: bizB, name: 'Intruso' });
    assert.ok(aWriteB, 'Propietario A no debe insertar categorías en empresa B');

    const { error: aRpcB } = await cOwnerA.rpc('upsert_warehouse', {
      p_business_id: bizB,
      p_name: 'Almacen Ilegal B',
    });
    assert.ok(aRpcB, 'Propietario A no debe ejecutar RPC sobre empresa B');

    const { data: bReadOwn } = await cOwnerB.from('categories').select('id').eq('id', catB.id);
    assert.equal(bReadOwn.length, 1, 'Propietario B sí debe leer su propia categoría');

    console.log('3. Probando restricción de roles (Operador, Consulta, Sin membresía)...');
    const { data: operReadCats } = await cOperA.from('categories').select('id').eq('id', catA.id);
    assert.equal(operReadCats.length, 1, 'Operador A debe leer catálogo');

    const { error: operInsertCat } = await cOperA.from('categories').insert({ business_id: bizA, name: 'No permitido' });
    assert.ok(operInsertCat, 'Operador A sin permiso taxonomy no debe crear categorías');

    const { data: operCapital } = await cOperA.from('capital_contributions').select('id').eq('business_id', bizA);
    assert.equal(operCapital.length, 0, 'Operador A no debe ver capital');

    const { error: operPermRpc } = await cOperA.rpc('admin_set_role_permissions', {
      p_business_id: bizA,
      p_role_id: rViewerA,
      p_permission_codes: ['products.read'],
    });
    assert.ok(operPermRpc, 'Operador A no debe modificar permisos');

    const { error: operCreateBiz } = await cOperA.rpc('create_business', { p_name: 'Empresa No Autorizada' });
    assert.ok(operCreateBiz, 'Operador no debe poder crear empresas nuevas');

    const { data: viewerCats } = await cViewerA.from('categories').select('id').eq('business_id', bizA);
    assert.equal(viewerCats.length, 0, 'Consulta por defecto (sin permisos) no debe leer categorías');

    const { data: outsiderBiz } = await cOutsider.from('businesses').select('id');
    assert.equal(outsiderBiz.length, 0, 'Usuario sin membresía no debe ver empresas');

    console.log('4. Probando inmutabilidad de tablas de libro mayor / auditoría...');
    const { error: directAuditIns } = await cOwnerA.from('audit_logs').insert({
      business_id: bizA,
      action: 'fake.action',
      entity_type: 'test',
    });
    assert.ok(directAuditIns, 'Cliente no debe insertar audit_logs directamente');

    const { error: directSaleIns } = await cOwnerA.from('sales').insert({
      business_id: bizA,
      sale_number: 'FAKE-1',
      order_id: crypto.randomUUID(),
      subtotal: 10,
      total: 10,
    });
    assert.ok(directSaleIns, 'Cliente no debe insertar sales directamente');

    console.log('5. Probando Storage privado por business_id y permiso...');
    const pathA = `${bizA}/products/test-${Date.now()}.webp`;
    const bytes = new Uint8Array([82, 73, 70, 70]);
    const { error: upOwnerA } = await cOwnerA.storage.from('business-files').upload(pathA, bytes, { contentType: 'image/webp' });
    assert.equal(upOwnerA, null, 'Propietario A debe poder subir archivo en carpeta de empresa A');
    uploadedPaths.push(pathA);

    const { error: upOwnerBToA } = await cOwnerB.storage.from('business-files').upload(`${bizA}/products/intruder.webp`, bytes, { contentType: 'image/webp' });
    assert.ok(upOwnerBToA, 'Propietario B no debe subir archivos a carpeta de empresa A');

    const { error: upOperAToProducts } = await cOperA.storage.from('business-files').upload(`${bizA}/products/oper.webp`, bytes, { contentType: 'image/webp' });
    assert.ok(upOperAToProducts, 'Operador sin products.write no debe subir imágenes de producto');

    const { data: signedByB } = await cOwnerB.storage.from('business-files').createSignedUrl(pathA, 60);
    assert.equal(signedByB, null, 'Propietario B no debe generar signed URL de archivo de empresa A');

    const { data: signedByA, error: signAErr } = await cOwnerA.storage.from('business-files').createSignedUrl(pathA, 60);
    assert.equal(signAErr, null);
    assert.ok(signedByA?.signedUrl, 'Propietario A debe generar signed URL de su propio archivo');

    console.log('OK: Todas las pruebas RLS, RBAC, inmutabilidad y Storage pasaron.');
    assert.ok(whA?.id && whB?.id);
  } finally {
    if (uploadedPaths.length > 0) {
      await admin.storage.from('business-files').remove(uploadedPaths);
    }
    for (const bizId of createdBizIds) {
      await admin.from('categories').delete().eq('business_id', bizId);
      await admin.from('warehouses').delete().eq('business_id', bizId);
      await admin.from('membership_roles').delete().eq('business_id', bizId);
      await admin.from('memberships').delete().eq('business_id', bizId);
      await admin.from('roles').delete().eq('business_id', bizId);
      await admin.from('businesses').delete().eq('id', bizId);
    }
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  }
}

main().catch((err) => {
  console.error('FALLO EN TEST RLS:', err);
  process.exit(1);
});
