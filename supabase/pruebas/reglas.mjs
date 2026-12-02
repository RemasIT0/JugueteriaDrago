// Pruebas de la base en un Postgres real (PGlite), con un entorno mínimo que imita Supabase. Uso: npm run test:db
// Aplica 0001…0008 en orden y verifica las reglas nuevas con un dueño (Admin) y un vendedor.
import fs from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const DIR = new URL('../migrations/', import.meta.url)
const db = new PGlite()

await db.exec(`
  create schema auth;
  create schema extensions;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', encrypted_password text, updated_at timestamptz);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create role anon; create role authenticated;
  -- pgcrypto no hace falta para estas pruebas: funciones de reemplazo con la misma firma.
  create function extensions.gen_salt(text) returns text language sql as $$ select 'sal' $$;
  create function extensions.crypt(text, text) returns text language sql as $$ select md5($1 || $2) $$;
`)
for (const f of fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()) {
  const sql = fs.readFileSync(new URL(f, DIR), 'utf8').replace(/create extension if not exists pgcrypto[^;]*;/i, '')
  try {
    await db.exec(sql)
    console.log('aplicada', f)
  } catch (e) {
    console.log('ERROR al aplicar', f, '→', e.message)
    process.exit(1)
  }
}

const OWNER = '11111111-1111-1111-1111-111111111111'
const SELLER = '22222222-2222-2222-2222-222222222222'
const REPO = '33333333-3333-3333-3333-333333333333'
await db.exec(`
  insert into auth.users (id, email, raw_user_meta_data) values ('${OWNER}', 'mariana@x', '{"username":"mariana","name":"Mariana Fernández"}');
  insert into auth.users (id, email, raw_user_meta_data) values ('${SELLER}', 'juan@x', '{"username":"juan","name":"Juan"}');
  update public.profiles set approved = true, active = true where id = '${SELLER}';
  insert into auth.users (id, email, raw_user_meta_data) values ('${REPO}', 'rosa@x', '{"username":"rosa","name":"Rosa"}');
  update public.profiles set approved = true, active = true, role = 'repositor' where id = '${REPO}';
  insert into public.categories (id, name, color) values ('cat_munecas', 'Muñecas', 'coral');
  insert into public.products (id, sku, name, category_id, price, cost, stock) values
    ('p1', '7790001', 'Muñeca Bailarina', 'cat_munecas', 10000, 6000, 10),
    ('p2', '7790002', 'Última unidad', 'cat_munecas', 5000, 3000, 1);
`)
const as = (uid) => db.query(`select set_config('test.uid', $1, false)`, [uid])
const call = async (sql, params = []) => {
  try {
    return { ok: true, rows: (await db.query(sql, params)).rows }
  } catch (e) {
    return { ok: false, error: e.message }
  }
}
const one = async (sql, params) => (await db.query(sql, params)).rows[0]
const results = []
const check = (name, ok, detail) => (results.push(ok), console.log(ok ? 'PASA ' : 'FALLA', name, '·', detail))

const roles = (await db.query('select username, role from profiles order by username')).rows
console.log('perfiles:', JSON.stringify(roles))

// 1. Cobro repetido con el mismo identificador
await as(OWNER)
const sale = (rid) => call(`select checkout($1::jsonb) r`, [JSON.stringify({ channel: 'mostrador', items: [{ productId: 'p1', qty: 2 }], customer: { name: 'Consumidor final', email: '', docType: '', doc: '' }, paymentMethod: 'efectivo', invoiceType: 'B', test: false, requestId: rid })])
const s1 = await sale('cobro-1')
const s2 = await sale('cobro-1')
const n = await one(`select count(*)::int n from sales where request_id = 'cobro-1'`)
const st = await one(`select stock from products where id = 'p1'`)
check('1. El mismo cobro dos veces registra 1 venta', s1.ok && s2.ok && s1.rows[0].r.id === s2.rows[0].r.id && n.n === 1 && st.stock === 8, `ventas=${n.n}, stock 10→${st.stock}, mismo id=${s1.rows[0]?.r.id === s2.rows[0]?.r.id}`)
const s3 = await sale('cobro-2')
check('1b. Otro cobro (otro identificador) sí es otra venta', s3.ok && s3.rows[0].r.id !== s1.rows[0].r.id, `stock ahora ${(await one(`select stock from products where id = 'p1'`)).stock}`)

// 2. Vendedor no cambia precios (llamando directo a la base)
await as(SELLER)
const v1 = await call(`select product_update('p1', '{"price": 1}'::jsonb)`)
check('2. Vendedor NO puede cambiar el precio', !v1.ok && /permiso/i.test(v1.error), v1.error ?? 'lo cambió')
await as(REPO)
const v2 = await call(`select product_update('p1', '{"name": "Muñeca Bailarina 30 cm", "price": 10000}'::jsonb)`)
check('2b. El repositor NO edita un juguete existente (solo da de alta)', !v2.ok && /permiso/i.test(v2.error), v2.error ?? 'lo editó')
await as(SELLER)
const v3 = await call(`select products_set_prices('[{"id":"p1","price":1}]'::jsonb, 'x')`)
check('2c. Vendedor NO puede hacer un aumento masivo', !v3.ok && /permiso/i.test(v3.error), v3.error ?? 'lo hizo')
await as(REPO)
const v4 = await call(`select product_update('p1', '{"cost": 1}'::jsonb)`)
const cost = await one(`select cost from products where id = 'p1'`)
await as(SELLER)
check('2d. El repositor no toca el costo', !v4.ok && Number(cost.cost) === 6000, `costo=${cost.cost}`)

// 3. Dueño cambia precio → historial; el vendedor lo ve sin costos
await as(OWNER)
const o1 = await call(`select product_update('p1', '{"price": 12500, "cost": 7000}'::jsonb)`)
const h = await call(`select list_price_changes('p1') r`)
check('3. El dueño cambia el precio y queda en el historial', o1.ok && h.ok && h.rows[0].r.length === 1 && Number(h.rows[0].r[0].newPrice) === 12500 && Number(h.rows[0].r[0].newCost) === 7000, JSON.stringify(h.rows?.[0]?.r?.[0] ?? h.error))
await as(SELLER)
const hv = await call(`select list_price_changes('p1') r`)
check('3b. El vendedor ve el historial sin costos', hv.ok && hv.rows[0].r[0].newCost === null && Number(hv.rows[0].r[0].newPrice) === 12500, JSON.stringify(hv.rows?.[0]?.r?.[0] ?? hv.error))
await as(OWNER)
const o2 = await call(`select products_set_prices('[{"id":"p1","price":13000}]'::jsonb, 'Aumento noviembre')`)
const h2 = await one(`select count(*)::int n, max(note) note from price_changes where product_id = 'p1'`)
check('3c. El aumento masivo también queda en el historial', o2.ok && h2.n === 2 && h2.note === 'Aumento noviembre', `registros=${h2.n}, nota=${h2.note}`)

// 4. Reservas configurables
const bad = await call(`select settings_update('{"reservationDays": 0}'::jsonb)`)
check('4. No acepta 0 días de reserva', !bad.ok, bad.error ?? 'lo aceptó')
const good = await call(`select settings_update('{"reservationDays": 5}'::jsonb) r`)
check('4b. Guarda 5 días', good.ok && good.rows[0].r.reservationDays === 5, JSON.stringify(good.rows?.[0]?.r?.reservationDays ?? good.error))
await as('')
const res = await call(`select checkout($1::jsonb) r`, [JSON.stringify({ channel: 'tienda', items: [{ productId: 'p1', qty: 1 }], customer: { name: 'Lucía', email: '', docType: '', doc: '' }, paymentMethod: 'efectivo', invoiceType: 'B', test: false })])
const days = res.ok ? await one(`select round(extract(epoch from (expires_at - reserved_at)) / 86400) d from sales where id = $1`, [res.rows[0].r.id]) : null
check('4c. Una reserva de la tienda vence a los 5 días', res.ok && Number(days.d) === 5, res.error ?? `vence a los ${days.d} días`)
const pub = await one(`select public_settings() r`)
check('4d. La tienda recibe los días de reserva', pub.r.reservationDays === 5, String(pub.r.reservationDays))

// 5. Cambio o devolución repetido
await as(OWNER)
const ex = (rid) => call(`select exchange($1::jsonb) r`, [JSON.stringify({ saleId: s1.rows[0].r.id, returns: [{ productId: 'p1', qty: 1, restock: true }], items: [], paymentMethod: 'efectivo', reason: 'No le gustó', requestId: rid })])
const e1 = await ex('dev-1')
const e2 = await ex('dev-1')
const ncs = await one(`select count(*)::int n from sales where credit_for = $1`, [s1.rows[0].r.id])
check('5. La misma devolución dos veces genera 1 nota de crédito', e1.ok && e2.ok && ncs.n === 1, e1.error ?? e2.error ?? `notas=${ncs.n}`)

// 6. Última unidad (Caso 6, secuencial: la base bloquea la fila; la segunda venta ve stock 0)
const u1 = await call(`select checkout($1::jsonb)`, [JSON.stringify({ channel: 'mostrador', items: [{ productId: 'p2', qty: 1 }], customer: { name: 'A', email: '', docType: '', doc: '' }, paymentMethod: 'efectivo', invoiceType: 'B', test: false, requestId: 'pc-1' })])
const u2 = await call(`select checkout($1::jsonb)`, [JSON.stringify({ channel: 'mostrador', items: [{ productId: 'p2', qty: 1 }], customer: { name: 'B', email: '', docType: '', doc: '' }, paymentMethod: 'efectivo', invoiceType: 'B', test: false, requestId: 'pc-2' })])
const last = await one(`select stock from products where id = 'p2'`)
check('6. La última unidad no se vende dos veces', u1.ok && !u2.ok && last.stock === 0, `segunda: ${u2.error}; stock ${last.stock}`)

// 7. Tarjetas y cuotas (0009)
await db.exec(`update products set stock = 50 where id = 'p1'`)
const pay = (extra, rid) => call(`select checkout($1::jsonb) r`, [JSON.stringify({ channel: 'mostrador', items: [{ productId: 'p1', qty: 1 }], customer: { name: 'C', email: '', docType: '', doc: '' }, invoiceType: 'B', test: false, requestId: rid, ...extra })])
const base = Number((await one(`select price from products where id = 'p1'`)).price)
const c6 = await pay({ paymentMethod: 'credito', card: 'visa', installments: 6 }, 'cuotas-1')
check('7. Visa en 6 cuotas suma el recargo configurado (20 %)', c6.ok && Number(c6.rows[0].r.total) === base * 1.2 && Number(c6.rows[0].r.surcharge) === base * 0.2 && c6.rows[0].r.installments === 6 && c6.rows[0].r.card === 'visa', c6.error ?? `total ${c6.rows[0].r.total} sobre ${base}`)
const c5 = await pay({ paymentMethod: 'credito', card: 'visa', installments: 5 }, 'cuotas-2')
check('7b. Un plan que no existe se rechaza', !c5.ok && /5 cuotas/.test(c5.error), c5.error ?? 'lo aceptó')
const md = await pay({ paymentMethod: 'credito', card: 'maestro', installments: 1 }, 'cuotas-3')
check('7c. Maestro (solo débito) no se acepta como crédito', !md.ok && /no es tarjeta de crédito/.test(md.error), md.error ?? 'lo aceptó')
const ef = await pay({ paymentMethod: 'efectivo', installments: 3 }, 'cuotas-4')
check('7d. Efectivo no puede ir en cuotas', !ef.ok && /solo con tarjeta de crédito/.test(ef.error), ef.error ?? 'lo aceptó')
const deb = await pay({ paymentMethod: 'debito', card: 'maestro' }, 'cuotas-5')
check('7e. Débito con Maestro: sin recargo', deb.ok && Number(deb.rows[0].r.surcharge) === 0 && Number(deb.rows[0].r.total) === base, deb.error ?? `total ${deb.rows[0].r.total}`)
const cr1 = await pay({ paymentMethod: 'credito' }, 'cuotas-6')
check('7f. Crédito sin elegir tarjeta: 1 pago sin recargo (lo que usa el cambio de producto)', cr1.ok && Number(cr1.rows[0].r.surcharge) === 0, cr1.error ?? 'ok')
// Reserva en la tienda con 3 cuotas → al retirar paga en efectivo: el recargo se quita
await as('')
const rv = await call(`select checkout($1::jsonb) r`, [JSON.stringify({ channel: 'tienda', items: [{ productId: 'p1', qty: 1 }], customer: { name: 'Ana', email: '', docType: '', doc: '' }, paymentMethod: 'credito', card: 'naranja', installments: 3, invoiceType: 'B', test: false })])
check('7g. La tienda reserva con Naranja X en 3 cuotas (+10 %)', rv.ok && Number(rv.rows[0].r.total) === Math.round(base * 110) / 100, rv.error ?? `total ${rv.rows[0].r.total}`)
await as(OWNER)
const pick = await call(`select reservation_complete($1, 'efectivo') r`, [rv.rows[0].r.id])
check('7h. Al retirar en efectivo, el recargo se quita', pick.ok && Number(pick.rows[0].r.total) === base && Number(pick.rows[0].r.surcharge) === 0, pick.error ?? `total ${pick.rows[0].r.total}`)
const badCards = await call(`select settings_update('{"cards":[{"id":"visa","name":"Visa","credit":true,"debit":false,"active":true,"installments":[]}]}'::jsonb)`)
check('7i. No se guarda una tarjeta de crédito sin planes', !badCards.ok && /plan de cuotas/.test(badCards.error), badCards.error ?? 'la guardó')
await as(SELLER)
const sellerCards = await call(`select settings_update('{"cards":[]}'::jsonb)`)
check('7j. El vendedor no cambia las tarjetas ni los recargos', !sellerCards.ok && /permiso/.test(sellerCards.error), sellerCards.error ?? 'las cambió')

// 8. Validaciones (0010)
await as(OWNER)
const zero = await call(`select product_create($1::jsonb)`, [JSON.stringify({ sku: '7790099000001', name: 'Juguete a cero', categoryId: 'cat_munecas', price: 0, cost: null, stock: 1 })])
check('8. No se crea un producto con precio $0', !zero.ok && /mayor a \$0/.test(zero.error), zero.error ?? 'lo creó')
const zeroUpd = await call(`select product_update('p1', '{"price": 0}'::jsonb)`)
check('8b. No se cambia un precio a $0', !zeroUpd.ok && /mayor a \$0/.test(zeroUpd.error), zeroUpd.error ?? 'lo cambió')
const zeroBulk = await call(`select products_set_prices('[{"id":"p1","price":0}]'::jsonb, 'x')`)
check('8c. El aumento masivo no deja precios en $0', !zeroBulk.ok && /\$0/.test(zeroBulk.error), zeroBulk.error ?? 'lo hizo')
const st8 = await one(`select (cash_status() ->> 'cashNet')::numeric n`)
const big = await call(`select cash_close(0, $1, 0, '')`, [Number(st8.n) - 5000])
check('8d. Cierre con faltante de $5.000 sin nota: rechazado', !big.ok && /escribe en la nota/.test(big.error), big.error ?? 'cerró')
const bigNote = await call(`select cash_close(0, $1, 0, 'Pagué el flete')`, [Number(st8.n) - 5000])
check('8e. Con nota, cierra y registra la diferencia', bigNote.ok && Number(bigNote.rows[0].cash_close.difference) === -5000, bigNote.error ?? `diferencia ${bigNote.rows[0].cash_close.difference}`)

// 9. Varias cajas (0011)
const sell = (extra, rid) => call(`select checkout($1::jsonb) r`, [JSON.stringify({ channel: 'mostrador', items: [{ productId: 'p1', qty: 1 }], customer: { name: 'C', email: '', docType: '', doc: '' }, invoiceType: 'B', test: false, paymentMethod: 'efectivo', requestId: rid, ...extra })])
await db.exec(`update products set stock = 50 where id = 'p1'`)
const price = Number((await one(`select price from products where id = 'p1'`)).price)
await as(SELLER)
const v9a = await call(`select register_save('{"name":"Caja vendedor"}'::jsonb)`)
check('9a. El vendedor no crea cajas', !v9a.ok && /permiso/.test(v9a.error), v9a.error ?? 'la creó')
await as(OWNER)
const c1 = (await one(`select register_save($1::jsonb) r`, [JSON.stringify({ name: 'Caja 1', userIds: [SELLER], openingFund: 5000 })])).r.id
const c2 = (await one(`select register_save('{"name":"Caja 2"}'::jsonb) r`)).r.id
const dup = await call(`select register_save('{"name":"caja 1"}'::jsonb)`)
check('9b. Dos cajas creadas; no se repite el nombre', !!c1 && !!c2 && !dup.ok, dup.error ?? 'repitió el nombre')
const noReg = await sell({}, 'caja-0')
check('9c. Con cajas creadas, el mostrador exige elegir caja', !noReg.ok && /Elige en qué caja/.test(noReg.error), noReg.error ?? 'vendió sin caja')
await as(SELLER)
// El vendedor intenta abrir con otro monto: la base usa el fondo fijado por el dueño.
const op1 = await call(`select register_open($1, 99999) r`, [c1])
await as(OWNER)
const op1b = await call(`select register_open($1, 0) r`, [c1])
check('9o. El vendedor abre con el fondo que fijó el dueño ($5.000), no con el que escribe', op1.ok && Number(op1.rows[0].r.openingCash) === 5000, op1.error ?? `fondo ${op1.rows[0].r.openingCash}`)
const fundOpen = await call(`select register_save($1::jsonb) r`, [JSON.stringify({ id: c1, name: 'Caja 1', userIds: [SELLER], openingFund: 1 })])
check('9p. Con la caja abierta no se cambia el fondo inicial', !fundOpen.ok && /abierta/.test(fundOpen.error), fundOpen.error ?? 'lo cambió')
check('9d. El vendedor abre Caja 1; nadie más puede abrirla a la vez', op1.ok && !op1b.ok && /ya está abierta por Juan/.test(op1b.error), op1.error ?? op1b.error)
await as(SELLER)
const op2 = await call(`select register_open($1, 0) r`, [c2])
check('9e. El vendedor no abre una caja para la que no está autorizado', !op2.ok && /No estás habilitado/.test(op2.error), op2.error ?? 'la abrió')
const sid = op1.rows[0].r.id
const s9a = await sell({ registerId: c1 }, 'caja-1')
const s9b = await sell({ registerId: c1, paymentMethod: 'debito' }, 'caja-2')
const stamped = await one(`select count(*)::int n from sales where session_id = $1 and register_id = $2`, [sid, c1])
check('9f. Las ventas quedan en su caja y sesión', s9a.ok && s9b.ok && stamped.n === 2, s9a.error ?? s9b.error ?? `${stamped.n} ventas vinculadas`)
const blind = (await one(`select registers_list() r`)).r.find((x) => x.id === c1).session
check('9g. El vendedor no ve el efectivo esperado (conteo a ciegas)', blind && blind.expectedCash === null, JSON.stringify(blind?.expectedCash))
await as(OWNER)
const seen = (await one(`select registers_list() r`)).r.find((x) => x.id === c1).session
check('9h. El dueño ve el esperado: fondo + solo efectivo (el débito no suma)', Number(seen.expectedCash) === 5000 + price, `esperado ${seen.expectedCash} (fondo 5000 + efectivo ${price}; débito aparte: ${JSON.stringify(seen.byMethod.map((m) => m.method + ' ' + m.amount))})`)
await as(SELLER)
const eg = await call(`select cash_movement_add($1, 'egreso', 1000, 'Pago de flete') r`, [sid])
await as(OWNER)
const afterEg = Number((await one(`select registers_list() r`)).r.find((x) => x.id === c1).session.expectedCash)
check('9i. Un egreso de $1.000 baja el esperado', eg.ok && afterEg === 5000 + price - 1000, eg.error ?? `esperado ${afterEg}`)
await as(SELLER)
const exp9 = 5000 + price - 1000
const cl1 = await call(`select register_close($1, $2, 0, '') r`, [sid, exp9 - 2000])
const cl2 = await call(`select register_close($1, $2, 0, 'Faltante: vuelto mal dado') r`, [sid, exp9 - 2000])
check('9j. Cierre a ciegas: sin nota se rechaza; con nota cierra y recién ahí muestra la diferencia', !cl1.ok && cl2.ok && Number(cl2.rows[0].r.difference) === -2000 && Number(cl2.rows[0].r.expectedCash) === exp9, cl1.error ? `${cl1.error.slice(0, 40)}… · diferencia ${cl2.rows?.[0]?.r?.difference}` : 'cerró sin nota')
const after = await sell({ registerId: c1 }, 'caja-3')
check('9k. Con la caja cerrada no se cobra en ella', !after.ok && /cerrada/.test(after.error), after.error ?? 'cobró')
await as(OWNER)
const del1 = await call(`select register_delete($1)`, [c1])
const del2 = await call(`select register_delete($1)`, [c2])
check('9l. Una caja con historial no se borra; una sin historial sí', !del1.ok && /historial/.test(del1.error) && del2.ok, del1.error ?? 'borró Caja 1')
const reopen = await call(`select register_open($1, 3000) r`, [c1])
const hist = (await one(`select register_history() r`)).r
check('9m. Reasignación: el dueño abre una nueva sesión y queda el historial del responsable anterior', reopen.ok && hist.some((h) => h.responsibleName === 'Juan' && Number(h.difference) === -2000), reopen.error ?? JSON.stringify(hist.map((h) => h.responsibleName)))
const legacy = await call(`select cash_close(0, 0, 0, '')`)
check('9n. El cierre clásico queda bloqueado cuando hay cajas', !legacy.ok && /trabaja con cajas/.test(legacy.error), legacy.error ?? 'cerró')

// 10. Proveedores: reclamos por mercadería dañada y lo comprado
await as(OWNER)
await db.exec(`insert into suppliers (id, name) values ('sup_sur', 'Distribuidora Sur');
  insert into products (id, sku, name, category_id, supplier_id, price, cost, stock) values ('p3', '7790003', 'Auto a control', 'cat_munecas', 'sup_sur', 20000, 12000, 0);
  insert into movements (product_id, delta, reason, note) values ('p3', 6, 'alta', 'Carga de productos');
  update products set stock = 6 where id = 'p3';`)
await as(REPO)
const rc1 = await call(`select supplier_claim_create($1::jsonb) r`, [JSON.stringify({ supplierId: 'sup_sur', productId: 'p3', qty: 2, request: 'cambio', note: 'Caja rota', discountStock: true })])
const st3 = (await one(`select stock from products where id = 'p3'`)).stock
const adj = await one(`select count(*)::int n from movements where product_id = 'p3' and reason = 'ajuste' and note like 'Llegó dañado%'`)
check('10a. El repositor registra 2 dañados y se descuentan del stock con ajuste', rc1.ok && st3 === 4 && adj.n === 1, rc1.error ?? `stock ${st3}, ajustes ${adj.n}`)
const rc2 = await call(`select supplier_claim_create($1::jsonb) r`, [JSON.stringify({ supplierId: 'sup_sur', productId: 'p3', qty: 50, request: 'reembolso', discountStock: true })])
check('10b. No se descuenta más de lo que hay en stock', !rc2.ok && /Solo hay 4/.test(rc2.error), rc2.error ?? 'quedó negativo')
const rs1 = await call(`select supplier_claim_resolve($1, 'resuelto', 'Llegó el cambio') r`, [rc1.rows?.[0]?.r.id])
check('10c. El repositor no puede cerrar el reclamo', !rs1.ok && /permiso/.test(rs1.error), rs1.error ?? 'lo cerró')
await as(OWNER)
const rs2 = await call(`select supplier_claim_resolve($1, 'resuelto', 'Llegó el cambio') r`, [rc1.rows?.[0]?.r.id])
const rs3 = await call(`select supplier_claim_resolve($1, 'rechazado', '') r`, [rc1.rows?.[0]?.r.id])
check('10d. El dueño lo cierra una sola vez', rs2.ok && rs2.rows[0].r.status === 'resuelto' && !rs3.ok, rs2.error ?? rs3.error ?? 'lo cerró dos veces')
const pur = (await one(`select supplier_purchases('sup_sur') r`)).r
check('10e. Lo comprado al proveedor: 6 (alta inicial, sin recepciones), dañados 2, en stock 4', pur.length === 1 && Number(pur[0].received) + Number(pur[0].initial) === 6 && Number(pur[0].damaged) === 2 && pur[0].stock === 4, JSON.stringify(pur))

// 11. Rol Repositor: carga mercadería; el vendedor ya no cambia el stock
await as(SELLER)
const v11a = await call(`select product_restock('p3', 5) r`)
const v11b = await call(`select product_create($1::jsonb) r`, [JSON.stringify({ sku: '7790099', name: 'Trompo', categoryId: 'cat_munecas', price: 1000, stock: 3 })])
check('11a. El vendedor no repone ni da de alta productos', !v11a.ok && /permiso/.test(v11a.error) && !v11b.ok && /permiso/.test(v11b.error), v11a.error ?? v11b.error ?? 'pudo')
await as(REPO)
const before11 = (await one(`select stock from products where id = 'p3'`)).stock
const r11 = await call(`select product_restock('p3', 5) r`)
check('11b. El repositor repone stock', r11.ok && r11.rows[0].r.stock === before11 + 5, r11.error ?? `stock ${before11} → ${r11.rows[0].r.stock}`)
const r11c = await call(`select checkout($1::jsonb) r`, [JSON.stringify({ channel: 'mostrador', items: [{ productId: 'p3', qty: 1 }], customer: { name: 'Consumidor final', email: '', docType: '', doc: '' }, paymentMethod: 'efectivo', invoiceType: 'B', test: false, requestId: 'repo-1' })])
const r11d = await call(`select list_sales() r`)
check('11c. El repositor no vende ni ve ventas', !r11c.ok && /permiso/.test(r11c.error) && !r11d.ok, r11c.error ?? 'vendió')
await as(OWNER)
const r11e = await call(`select admin_set_role($1, 'repositor') r`, [SELLER])
const r11f = await call(`select admin_set_role($1, 'admin') r`, [SELLER])
check('11d. El dueño puede dar el rol Repositor (y no el de Admin)', r11e.ok && r11e.rows[0].r.role === 'repositor' && !r11f.ok, r11e.error ?? r11f.error ?? 'asignó admin')
await call(`select admin_set_role($1, 'vendedor')`, [SELLER])

// 12. Mejoras de la etapa (M10, M5/M13, M14, M15) — preparadas, pendientes de ejecutar
await as(OWNER)
// M10: una anulación posterior no cambia el cierre y la devolución sale de la caja abierta
const m10 = (await one(`select register_save('{"name":"Caja M10"}'::jsonb) r`)).r.id
const m10s1 = (await one(`select register_open($1, 0) r`, [m10])).r.id
const m10sale = await sell({ registerId: m10 }, 'm10-venta')
const m10exp = Number((await one(`select registers_list() r`)).r.find((x) => x.id === m10).session.expectedCash)
await call(`select register_close($1, $2, 0, '') r`, [m10s1, m10exp])
const m10before = JSON.stringify((await one(`select register_history($1) r`, [m10])).r[0].byMethod)
const m10s2 = (await one(`select register_open($1, 0) r`, [m10])).r.id
const m10void = await call(`select sale_void($1, 'Prueba de anulación', $2) r`, [m10sale.rows?.[0]?.r.id, m10])
const m10after = JSON.stringify((await one(`select register_history($1) r`, [m10])).r.find((x) => x.id === m10s1).byMethod)
const m10det = (await one(`select session_detail($1) r`, [m10s2])).r
check('12a. Anular después del cierre no cambia el cierre y sale de la caja abierta', m10void.ok && m10before === m10after && m10det.sales.some((x) => x.voidedHere) && Number(m10det.expectedCash) === -price,
  m10void.error ?? `cierre igual: ${m10before === m10after}; esperado sesión nueva ${m10det.expectedCash}`)
await call(`select register_close($1, 0, 0, 'cierre de prueba') r`, [m10s2])
await call(`select register_save($1::jsonb) r`, [JSON.stringify({ id: m10, name: 'Caja M10', active: false })])

// M5/M13: recepción con dañados y faltantes, sin duplicar ante reintentos
await as(REPO)
const st0 = (await one(`select stock from products where id = 'p3'`)).stock
const recIn = { requestId: 'rec-1', supplierId: 'sup_sur', reference: '0001-123', note: '', request: 'cambio', items: [{ productId: 'p3', ok: 3, damaged: 1, pending: 2, damageNote: 'Caja rota', settlePending: false }] }
const rec1 = await call(`select reception_create($1::jsonb) r`, [JSON.stringify(recIn)])
const rec2 = await call(`select reception_create($1::jsonb) r`, [JSON.stringify(recIn)])
const st1 = (await one(`select stock from products where id = 'p3'`)).stock
const m10claim = await one(`select count(*)::int n from supplier_claims where reception_id = $1`, [rec1.rows?.[0]?.r.id])
check('12b. Recepción: 3 al stock, 1 dañado al reclamo, 2 pendientes; el reintento no duplica', rec1.ok && rec2.ok && rec1.rows[0].r.id === rec2.rows[0].r.id && st1 === st0 + 3 && m10claim.n === 1,
  rec1.error ?? `stock ${st0} → ${st1}, reclamos ${m10claim.n}`)
const rec3 = await call(`select reception_create($1::jsonb) r`, [JSON.stringify({ ...recIn, requestId: 'rec-2', reference: '', items: [{ productId: 'p3', ok: 2, damaged: 0, pending: 0, damageNote: '', settlePending: true }] })])
const m10owed = (await one(`select reception_pending('sup_sur') r`)).r
check('12c. Lo que llega después completa los faltantes', rec3.ok && m10owed.length === 0, rec3.error ?? JSON.stringify(m10owed))
const noNote = await call(`select reception_create($1::jsonb) r`, [JSON.stringify({ ...recIn, requestId: 'rec-3', items: [{ productId: 'p3', ok: 0, damaged: 1, pending: 0, damageNote: '', settlePending: false }] })])
check('12d. Un dañado sin detalle del daño no se guarda', !noNote.ok && /daño/.test(noNote.error), noNote.error ?? 'se guardó')

// M15: motivo obligatorio y plazo de 180 días
await as(SELLER)
const exNo = await call(`select exchange($1::jsonb) r`, [JSON.stringify({ saleId: s1.rows[0].r.id, returns: [{ productId: 'p1', qty: 1, restock: true }], items: [], paymentMethod: 'efectivo', reason: '' })])
check('12e. Devolución sin motivo: se rechaza', !exNo.ok && /motivo/.test(exNo.error), exNo.error ?? 'se hizo')

// M14: una promoción no nace vencida
await as(OWNER)
const dOld = await call(`select discount_create($1::jsonb) r`, [JSON.stringify({ name: 'Vieja', kind: 'cupon', code: 'VIEJA', percent: 10, targetId: null, startsAt: null, endsAt: '2020-01-01T00:00:00Z', active: true })])
check('12f. Promoción con fecha de fin pasada: se rechaza', !dOld.ok && /vencida/.test(dOld.error), dOld.error ?? 'se creó')

// 13. Resolver un reclamo: lo que manda el proveedor entra al stock una sola vez
await as(OWNER)
const rcl = (await one(`select supplier_claim_create($1::jsonb) r`, [JSON.stringify({ supplierId: 'sup_sur', productId: 'p3', qty: 2, request: 'cambio', note: 'Roto', discountStock: true })])).r.id
const s13 = (await one(`select stock from products where id = 'p3'`)).stock
const many = await call(`select supplier_claim_resolve($1, 'resuelto', '', 3) r`, [rcl])
const rej = await call(`select supplier_claim_resolve($1, 'rechazado', '', 1) r`, [rcl])
const fin = await call(`select supplier_claim_resolve($1, 'resuelto', 'Cambio', 2) r`, [rcl])
const twice = await call(`select supplier_claim_resolve($1, 'resuelto', 'Cambio', 2) r`, [rcl])
const s13b = (await one(`select stock from products where id = 'p3'`)).stock
check('13a. El cambio entra al stock una sola vez y no más de lo reclamado', !many.ok && !rej.ok && fin.ok && !twice.ok && s13b === s13 + 2, fin.error ?? `stock ${s13} → ${s13b}`)

// 14. Compras: el dueño encarga, el repositor recibe y lo que falta se calcula solo
await as(REPO)
const buy = { requestId: 'com-1', supplierId: 'sup_sur', note: '', items: [{ productId: 'p3', qty: 20, cost: 13000 }, { productId: 'p1', qty: 5, cost: 6000 }] }
const c0 = await call(`select purchase_create($1::jsonb) r`, [JSON.stringify(buy)])
check('14a. El repositor no registra compras', !c0.ok && /permiso/.test(c0.error), c0.error ?? 'la registró')
await as(OWNER)
const priorCost14 = Number((await one('select cost from products where id = $1', ['p3'])).cost)
const cA = (await one(`select purchase_create($1::jsonb) r`, [JSON.stringify(buy)])).r
const cB = (await one(`select purchase_create($1::jsonb) r`, [JSON.stringify(buy)])).r
const cost14 = Number((await one(`select cost from products where id = 'p3'`)).cost)
const tot14 = Number((await one(`select purchases_total(now() - interval '1 day', now() + interval '1 day') t`)).t)
check('14b. Compra sin duplicar; conserva el costo hasta recibir', cA.id === cB.id && cost14 === priorCost14 && tot14 === 290000, `costo ${cost14} · total ${tot14}`)
await as(SELLER)
const c1x = await call(`select purchases_list() r`)
check('14c. El vendedor no ve las compras', !c1x.ok, c1x.error ?? 'las vio')
await as(REPO)
const seen14 = (await one(`select purchases_list() r`)).r[0]
check('14d. El repositor ve la entrega en camino, sin costos', seen14.status === 'en camino' && seen14.items.every((x) => x.cost === null), JSON.stringify(seen14.items))
const st14 = (await one(`select stock from products where id = 'p3'`)).stock
const over = await call(`select purchase_receive($1::jsonb) r`, [JSON.stringify({ requestId: 'rc-0', purchaseId: cA.id, items: [{ productId: 'p3', arrived: 2, damaged: 3, damageNote: 'Roto' }] })])
const inP = { requestId: 'rc-1', purchaseId: cA.id, items: [{ productId: 'p3', arrived: 19, damaged: 2, damageNote: 'Roto' }] }
const r14 = await call(`select purchase_receive($1::jsonb) r`, [JSON.stringify(inP)])
const r14b = await call(`select purchase_receive($1::jsonb) r`, [JSON.stringify(inP)])
const r14c = await call(`select purchase_receive($1::jsonb) r`, [JSON.stringify({ ...inP, requestId: 'rc-2' })])
const st14b = (await one(`select stock from products where id = 'p3'`)).stock
const owed14 = (await one(`select reception_pending('sup_sur') r`)).r
const cl14 = await one(`select request, qty from supplier_claims where reception_id = $1`, [r14.rows?.[0]?.r.id])
check('14e. Llegan 19 de 20 (2 dañados): +17 al stock, falta 1, y lo no anotado falta entero', !over.ok && r14.ok && st14b === st14 + 17 && owed14.find((x) => x.productId === 'p3')?.qty === 1 && owed14.find((x) => x.productId === 'p1')?.qty === 5 && cl14.request === 'sin definir' && cl14.qty === 2, r14.error ?? `stock ${st14} → ${st14b} · ${JSON.stringify(owed14.map((x) => x.qty))}`)
check('14f. Recibir dos veces no duplica', r14b.ok && r14b.rows[0].r.id === r14.rows[0].r.id && !r14c.ok, r14c.error ?? 'duplicó')
await as(SELLER)
const last14 = (await one(`select sales_for_return('') r`)).r
await as(REPO)
const firstReceipt14 = r14.rows[0].r
const partial14 = (await one('select purchases_list() r')).r.find((p) => p.id === cA.id)
const costAfter14 = Number((await one('select cost from products where id = $1', ['p3'])).cost)
const second14 = await call('select purchase_receive($1::jsonb) r', [JSON.stringify({requestId: 'rc-3', purchaseId: cA.id, reference: 'Remito 2', items: [{productId:'p3', arrived:1, damaged:0},{productId:'p1', arrived:5, damaged:0}]})])
const closed14 = (await one('select purchases_list() r')).r.find((p) => p.id === cA.id)
check('14f2. Dos remitos completan una sola orden y recepcionar aplica el costo', partial14.status === 'parcial' && partial14.items.find((i) => i.productId === 'p3').arrived === 19 && costAfter14 === 13000 && second14.ok && closed14.status === 'recibida' && closed14.receptions.length === 2 && firstReceipt14.purchaseId === cA.id, second14.error ?? closed14.status)
await as(SELLER)
check('14g. Cambio o devolución sin escribir: últimas ventas de la tienda, sin costos', last14.length > 0 && last14.every((x) => x.items.every((i) => i.unitCost == null)), `${last14.length} ventas`)

// 15. El Admin se encarga del programa, no del local
await as(OWNER)
const full15 = await call(`select list_sales() r`)
check('15a. Sin ningún Dueño activo, el Admin conserva todo', full15.ok, full15.error ?? 'ok')
await call(`select admin_set_role($1, 'dueno')`, [SELLER])
const deny = []
for (const q of ['list_sales()', 'list_products()', 'registers_list()', 'purchases_list()', `product_restock('p3', 1)`]) deny.push((await call(`select ${q} r`)).ok)
const keep = []
for (const q of ['list_users()', 'list_audit(5)', 'get_settings()']) keep.push((await call(`select ${q} r`)).ok)
check('15b. Con un Dueño: el Admin ve usuarios, actividad y configuración, y nada del local', deny.every((x) => !x) && keep.every(Boolean), `local ${deny} · administración ${keep}`)
const last15 = await call(`select admin_set_active($1, false) r`, [SELLER])
const last15b = await call(`select admin_set_role($1, 'vendedor') r`, [SELLER])
check('15c. El Admin no puede quitar al último Dueño (para recuperar todo)', !last15.ok && !last15b.ok, last15.error ?? 'lo quitó')
const me15 = (await one(`select my_profile() r`)).r
await as(SELLER)
const own = []
for (const q of ['list_sales()', 'list_products()', 'registers_list()', 'purchases_list()', 'list_users()', 'get_settings()']) own.push((await call(`select ${q} r`)).ok)
check('15d. El Dueño tiene todo el local', own.every(Boolean) && me15.fullAdmin === false, `${own} · fullAdmin ${me15.fullAdmin}`)

const make16 = await call('select checkout($1::jsonb) r', [JSON.stringify({channel:'tienda', items:[{productId:'p3',qty:1}], customer:{name:'Reserva ficticia',email:'',doc:''}, paymentMethod:'efectivo',invoiceType:'B',requestId:'expiry-test'})])
const reserve16 = make16.rows[0].r
const extension16 = await call('select reservation_extend($1, 2, $2) r', [reserve16.id, 'Cliente pidió más tiempo'])
await as(REPO)
const denied16 = await call('select reservation_extend($1, 2, $2) r', [reserve16.id, 'Cliente pidió más tiempo'])
await as(SELLER)
await db.query("update sales set expires_at = now() - interval '1 minute' where id = $1", [reserve16.id])
const deniedPickup16 = await call("select reservation_complete($1, 'efectivo', null, 1, $2) r", [reserve16.id, c1])
const beforeExpiry16 = (await one('select stock from products where id = $1', ['p3'])).stock
await call('select public_catalog()')
const secondExpiry16 = (await one('select expire_due_reservations() as n')).n
const afterExpiry16 = await one('select status, void_reason, (select stock from products where id = $2) as stock from sales where id = $1', [reserve16.id,'p3'])
check('16a. Prórroga del dueño y permiso del repositor', extension16.ok && Date.parse(extension16.rows[0].r.expiresAt) - Date.parse(reserve16.expiresAt) === 172800000 && !denied16.ok, denied16.error ?? 'ok')
check('16b. Vencimiento automático conserva historial y repone exactamente una vez', !deniedPickup16.ok && afterExpiry16.status === 'cancelada' && afterExpiry16.void_reason === 'Venció sin retirar' && afterExpiry16.stock === beforeExpiry16 + 1 && secondExpiry16 === 0, JSON.stringify(afterExpiry16))

const price17 = Number((await one('select price from products where id = $1', ['p3'])).price)
const stock17 = (await one('select stock from products where id = $1', ['p3'])).stock
const post17 = (id, payments) => call('select checkout($1::jsonb) r', [JSON.stringify({channel:'mostrador', items:[{productId:'p3',qty:1}], customer:{name:'Pago ficticio',email:'',doc:''}, paymentMethod:'efectivo',invoiceType:'B',requestId:id,registerId:c1,payments})])
const bad17 = await post17('mixed-bad', [{method:'efectivo',amount:1},{method:'transferencia',amount:2}])
const beforeCash17 = await one('select session_json(s,true) r from register_sessions s where register_id = $1 and closed_at is null',[c1])
const good17 = await post17('mixed-good', [{method:'efectivo',amount:4000},{method:'transferencia',amount:price17-4000,reference:'TR-FICTICIA'}])
const repeated17 = await post17('mixed-good', [{method:'efectivo',amount:4000},{method:'transferencia',amount:price17-4000}])
const afterCash17 = await one('select session_json(s,true) r from register_sessions s where register_id = $1 and closed_at is null',[c1])
check('17a. Pago insuficiente no escribe; pago combinado impacta efectivo y reintenta sin duplicar', !bad17.ok && good17.ok && good17.rows[0].r.id === repeated17.rows[0].r.id && good17.rows[0].r.payments.length === 2 && afterCash17.r.expectedCash - beforeCash17.r.expectedCash === 4000 && (await one('select stock from products where id = $1',['p3'])).stock === stock17 - 1, good17.error ?? String(afterCash17.r.expectedCash))
const ref17 = await call('select exchange($1::jsonb) r', [JSON.stringify({saleId:good17.rows[0].r.id,returns:[{productId:'p3',qty:1,condition:'apto'}],items:[],paymentMethod:'efectivo',payments:[{method:'efectivo',amount:4000},{method:'transferencia',amount:price17-4000}],reason:'Prueba',registerId:c1,requestId:'mixed-refund'})])
const refundCash17 = await one('select session_json(s,true) r from register_sessions s where register_id = $1 and closed_at is null',[c1])
check('17b. Devolución combinada revierte el efectivo y conserva ambos importes', ref17.ok && ref17.rows[0].r.credit.payments.length === 2 && refundCash17.r.expectedCash === beforeCash17.r.expectedCash, ref17.error ?? String(refundCash17.r.expectedCash))

await as(REPO)
const new18 = (name) => call('select product_create($1::jsonb) r',[JSON.stringify({internalCode:true,pricePending:true,sku:'',name,categoryId:'cat_munecas',price:0,stock:4})])
const first18 = (await new18('Nuevo sin código')).rows[0].r
const second18 = (await new18('Otro sin código')).rows[0].r
const submit18 = (id) => call('select stock_request_create($1::jsonb) r',[JSON.stringify({id,productId:first18.id,counted:2,observedStock:4,stockVersion:0,reason:'Recuento ficticio'})])
const create18 = await submit18('audit-stock-1')
const denied18 = await call("select stock_request_resolve('audit-stock-1','aprobada','')")
const public18 = (await one('select public_catalog() r')).r
await as(SELLER)
const blocked18 = await call('select checkout($1::jsonb)',[JSON.stringify({channel:'mostrador',items:[{productId:first18.id,qty:1}],customer:{name:'Ficticio',doc:''},invoiceType:'B',registerId:c1})])
const quote18 = await call('select product_update($1,$2::jsonb) r',[first18.id,JSON.stringify({price:1000})])
const accepted18 = await call("select stock_request_resolve('audit-stock-1','aprobada','') r")
const retry18 = await call("select stock_request_resolve('audit-stock-1','aprobada','') r")
const move18 = await one("select count(*)::int n from movements where product_id = $1 and reason = 'ajuste'",[first18.id])
check('18a. Códigos internos distintos y precio pendiente bloqueado en tienda y Mostrador', first18.internalCode && second18.internalCode && first18.sku !== second18.sku && first18.sku.length === 13 && !public18.products.some((p) => p.id === first18.id) && !blocked18.ok && /precio pendiente/i.test(blocked18.error), blocked18.error ?? first18.sku)
check('18b. Solo dueño aprueba precio y ajuste; repetir autorización no duplica', create18.ok && !denied18.ok && quote18.rows[0].r.pricePending === false && accepted18.ok && retry18.ok && move18.n === 1, JSON.stringify(move18))
await as(REPO)
const askAgain18 = await call('select stock_request_create($1::jsonb) r',[JSON.stringify({id:'audit-stock-2',productId:first18.id,counted:1,observedStock:2,stockVersion:1,reason:'Nuevo recuento'})])
await call('select product_restock($1,1)',[first18.id])
await as(SELLER)
const stale18 = await call("select stock_request_resolve('audit-stock-2','aprobada','') r")
check('18c. Se rechaza aprobar un recuento obsoleto', askAgain18.ok && !stale18.ok && /cambió/.test(stale18.error), stale18.error ?? 'sin error')

const CASHIER = '44444444-4444-4444-4444-444444444444'
await db.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,'cajero@x','{\"username\":\"cajero2\",\"name\":\"Cajero QA\"}')",[CASHIER])
await db.query("update profiles set approved = true, active = true, role = 'vendedor' where id = $1",[CASHIER])
const old19 = (await post17('old-returnable', [{method:'efectivo',amount:4000},{method:'transferencia',amount:price17-4000}])).rows[0].r
await db.query("update sales set at = now() - interval '200 days' where id = $1",[old19.id])
await as(CASHIER)
const count19 = await call("select team_request_create('recuento','p3','No encuentro el juguete') r")
const ticket19 = 'B-' + old19.number
const auth19 = await call("select team_request_create('devolucion',$1,'Cliente en el local') r",[ticket19])
const duplicate19 = await call("select team_request_create('devolucion',$1,'Cliente en el local') r",[ticket19])
const authId19 = auth19.rows[0].r.id
const countId19 = count19.rows[0].r.id
const before19 = await call('select team_authorized_sale($1) r',[authId19])
await as(REPO)
const resolveCount19 = await call("select team_request_resolve($1,'resuelta','Conté 3 unidades') r",[countId19])
const deniedResolve19 = await call("select team_request_resolve($1,'aprobada','Autorizo') r",[authId19])
await as(SELLER)
const approved19 = await call("select team_request_resolve($1,'aprobada','Autorizo una operación') r",[authId19])
await as(CASHIER)
const seen19 = (await one('select team_requests_list() r')).r
const allowed19 = await call('select team_authorized_sale($1) r',[authId19])
await db.query("insert into register_users(register_id,user_id) values ($1,$2) on conflict do nothing",[c1,CASHIER])
const use19 = await call('select exchange($1::jsonb) r',[JSON.stringify({saleId:old19.id,returns:[{productId:'p3',qty:1,condition:'apto'}],items:[],paymentMethod:'efectivo',reason:'Excepción concedida',authorizationId:authId19,registerId:c1,requestId:'authorized-exchange'})])
const after19 = await call('select team_authorized_sale($1) r',[authId19])
check('19a. Recuento y autorización aparecen al solicitante sin duplicar ni ampliar permisos', resolveCount19.ok && !before19.ok && !deniedResolve19.ok && approved19.ok && duplicate19.rows[0].r.id === authId19 && seen19.some((r) => r.id === countId19 && r.status === 'resuelta'), deniedResolve19.error ?? 'ok')
check('19b. Autorización limitada a la venta y consumida en la misma operación', allowed19.ok && allowed19.rows[0].r.authorizationId === authId19 && use19.ok && !after19.ok, use19.error ?? 'ok')

await as(SELLER)
const mixed20 = (await call('select checkout($1::jsonb) r',[JSON.stringify({channel:'tienda',items:[{productId:'p3',qty:1}],customer:{name:'Retiro ficticio',doc:''},paymentMethod:'efectivo',invoiceType:'B',requestId:'mixed-pickup'})])).rows[0].r
const collected20 = await call('select reservation_complete_combined($1,$2,$3::jsonb) r',[mixed20.id,c1,JSON.stringify([{method:'efectivo',amount:4000},{method:'transferencia',amount:price17-4000}])])
const beforeVoid20 = await one('select session_json(s,true) r from register_sessions s where register_id = $1 and closed_at is null',[c1])
const void20 = await call('select sale_void($1,$2,$3) r',[mixed20.id,'Anulación de prueba',c1])
const afterVoid20 = await one('select session_json(s,true) r from register_sessions s where register_id = $1 and closed_at is null',[c1])
check('20a. Retiro y anulación de pago combinado mantienen el arqueo por medio', collected20.ok && collected20.rows[0].r.payments.length === 2 && void20.ok && beforeVoid20.r.expectedCash - afterVoid20.r.expectedCash === 4000, void20.error ?? 'ok')
const source20 = (await post17('return-rollback', [{method:'efectivo',amount:4000},{method:'transferencia',amount:price17-4000}])).rows[0].r
const countBefore20 = (await one('select stock from products where id = $1',['p3'])).stock
const fail20 = await call('select exchange($1::jsonb) r',[JSON.stringify({saleId:source20.id,returns:[{productId:'p3',qty:1,condition:'apto'}],items:[{productId:'inexistente',qty:1}],paymentMethod:'efectivo',reason:'Prueba atómica',registerId:c1,requestId:'return-rollback-failure'})])
check('20b. Si falla el reemplazo, no queda devolución ni stock aplicado', !fail20.ok && (await one('select stock from products where id = $1',['p3'])).stock === countBefore20 && (await one('select count(*)::int n from sales where credit_for = $1',[source20.id])).n === 0, fail20.error ?? 'se guardó')
const zero20 = (await call('select purchase_create($1::jsonb) r',[JSON.stringify({requestId:'purchase-zero',supplierId:buy.supplierId,items:[{productId:'p3',qty:1,cost:0}]})]))
if (zero20.ok) {
  const received20 = await call('select purchase_receive($1::jsonb) r',[JSON.stringify({requestId:'purchase-zero-delivery',purchaseId:zero20.rows[0].r.id,items:[{productId:'p3',arrived:1,damaged:0}]})])
  check('20c. Costo cero se conserva como valor conocido', received20.ok && Number((await one('select cost from products where id = $1',['p3'])).cost) === 0, received20.error ?? 'ok')
} else check('20c. Costo cero se conserva como valor conocido', false, zero20.error)
const grants20 = await one("select has_function_privilege('anon','public.team_requests_list()','execute') as anon_tasks, has_function_privilege('anon','public.stock_requests_list()','execute') as anon_stock, has_function_privilege('anon','public.reservation_extend(text,int,text)','execute') as anon_extend")
check('20d. Los nuevos datos y operaciones privadas se mantienen fuera del rol anónimo', Object.values(grants20).every((value) => value === false), JSON.stringify(grants20))

console.log(`\n${results.filter(Boolean).length}/${results.length} pruebas pasan`)
process.exit(results.every(Boolean) ? 0 : 1)
