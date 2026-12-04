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
await as(OWNER)
const op1x = await call(`select register_open($1, 5000, $2) r`, [c2, SELLER])
await as(SELLER)
const op1 = await call(`select register_open($1, 99999) r`, [c1])
await as(OWNER)
const op1b = await call(`select register_open($1, 0) r`, [c1])
check('9o. El vendedor asignado abre su caja y empieza en cero; no se abre a nombre de quien no está asignado', !op1x.ok && /no está habilitado/.test(op1x.error) && op1.ok && op1.rows[0].r.responsibleName === 'Juan' && Number(op1.rows[0].r.openingCash) === 0, op1.error ?? `fondo ${op1.rows[0].r.openingCash}`)
check('9d. Una caja abierta no se abre otra vez', op1.ok && !op1b.ok && /ya está abierta por Juan/.test(op1b.error), op1.error ?? op1b.error)
await as(SELLER)
const op2 = await call(`select register_open($1, 0) r`, [c2])
check('9e. El vendedor no abre una caja para la que no está autorizado', !op2.ok && /No estás habilitado/.test(op2.error), op2.error ?? 'la abrió')
const sid = op1.rows[0].r.id
const s9a = await sell({ registerId: c1 }, 'caja-1')
const s9b = await sell({ registerId: c1, paymentMethod: 'debito' }, 'caja-2')
const stamped = await one(`select count(*)::int n from sales where session_id = $1 and register_id = $2`, [sid, c1])
check('9f. Las ventas quedan en su caja y sesión', s9a.ok && s9b.ok && stamped.n === 2, s9a.error ?? s9b.error ?? `${stamped.n} ventas vinculadas`)
const blind = (await one(`select registers_list() r`)).r.find((x) => x.id === c1).session
check('9g. El vendedor ve el total de su turno: suma todos los medios, sin fondo', blind && blind.byMethod.reduce((a, m) => a + Number(m.amount), 0) === 2 * price && Number(blind.expectedCash) === price, JSON.stringify(blind))
await as(OWNER)
const seen = (await one(`select registers_list() r`)).r.find((x) => x.id === c1).session
check('9h. El dueño ve el esperado: solo efectivo (el débito va aparte)', Number(seen.expectedCash) === price, `esperado ${seen.expectedCash} (efectivo ${price}; débito aparte: ${JSON.stringify(seen.byMethod.map((m) => m.method + ' ' + m.amount))})`)
await as(SELLER)
const eg = await call(`select cash_movement_add($1, 'egreso', 1000, 'Pago de flete') r`, [sid])
await as(OWNER)
const afterEg = Number((await one(`select registers_list() r`)).r.find((x) => x.id === c1).session.expectedCash)
check('9i. Un egreso de $1.000 baja el esperado', eg.ok && afterEg === price - 1000, eg.error ?? `esperado ${afterEg}`)
await as(SELLER)
const exp9 = price - 1000
const cl2 = await call(`select register_close($1, $2, 0, '') r`, [sid, exp9 - 2000])
const cl1 = await call(`select register_close($1, $2, 0, '') r`, [sid, exp9])
const ex9 = await call(`select register_explain($1, 'Faltante: vuelto mal dado') r`, [sid])
const ex9b = await call(`select register_explain($1, 'Otra explicación') r`, [sid])
check('9j. Cierre a ciegas: queda el primer conteo, no se puede recontar, y la diferencia se explica después una vez', !cl1.ok && ex9.ok && !ex9b.ok && ex9.rows[0].r.note !== '' && cl2.ok && Number(cl2.rows[0].r.difference) === -2000 && Number(cl2.rows[0].r.expectedCash) === exp9, cl1.error ? `${cl1.error.slice(0, 40)}… · diferencia ${cl2.rows?.[0]?.r?.difference}` : 'cerró sin nota')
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
const req10 = await one(`select id, counted, observed_stock from stock_adjustment_requests where id like 'dmg%' and status = 'pendiente'`)
const before10 = (await one(`select stock from products where id = 'p3'`)).stock
await as(OWNER)
const ok10 = await call(`select stock_request_resolve($1, 'aprobada', '') r`, [req10?.id])
const st3 = (await one(`select stock from products where id = 'p3'`)).stock
const adj = await one(`select count(*)::int n from movements where product_id = 'p3' and reason = 'ajuste' and note like 'Llegó dañado%'`)
check('10a. El repositor informa 2 dañados: se apartan al momento, aprobar no los descuenta otra vez, y no decide qué se pide', rc1.ok && rc1.rows[0].r.request === 'sin definir' && before10 === 4 && rc1.rows[0].r.stockDiscounted && ok10.ok && st3 === 4 && adj.n === 1, rc1.error ?? `stock ${st3}, ajustes ${adj.n}`)
await as(REPO)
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
const blank14 = (await one(`select sales_for_return('') r`)).r
await as(OWNER)
const last14 = (await one(`select sales_for_return('') r`)).r
await as(REPO)
const firstReceipt14 = r14.rows[0].r
const partial14 = (await one('select purchases_list() r')).r.find((p) => p.id === cA.id)
const costAfter14 = Number((await one('select cost from products where id = $1', ['p3'])).cost)
const second14 = await call('select purchase_receive($1::jsonb) r', [JSON.stringify({requestId: 'rc-3', purchaseId: cA.id, reference: 'Remito 2', items: [{productId:'p3', arrived:1, damaged:0},{productId:'p1', arrived:5, damaged:0}]})])
const closed14 = (await one('select purchases_list() r')).r.find((p) => p.id === cA.id)
check('14f2. Dos remitos completan una sola orden y recepcionar aplica el costo', partial14.status === 'parcial' && partial14.items.find((i) => i.productId === 'p3').arrived === 19 && costAfter14 === 13000 && second14.ok && closed14.status === 'recibida' && closed14.receptions.length === 2 && firstReceipt14.purchaseId === cA.id, second14.error ?? closed14.status)
await as(SELLER)
check('14g. Cambio o devolución sin escribir: las últimas ventas las ve el dueño, no el vendedor', blank14.length === 0 && last14.length > 0 && last14.every((x) => x.id), `${last14.length} ventas`)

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

// Solo cobra el responsable (0028): la caja abierta pasa a nombre de quien opera en cada prueba.
const hand = (id) => db.query('update register_sessions set responsible_id = $1 where register_id = $2 and closed_at is null', [id, c1])
await hand(SELLER)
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
const cash19 = await call('select exchange($1::jsonb) r',[JSON.stringify({saleId:old19.id,returns:[{productId:'p3',qty:1,condition:'apto'}],items:[],paymentMethod:'efectivo',reason:'Excepción concedida',authorizationId:authId19,registerId:c1,requestId:'cash-other'})])
await hand(CASHIER)
const use19 = await call('select exchange($1::jsonb) r',[JSON.stringify({saleId:old19.id,returns:[{productId:'p3',qty:1,condition:'apto'}],items:[],paymentMethod:'transferencia',reason:'Excepción concedida',authorizationId:authId19,registerId:c1,requestId:'authorized-exchange'})])
await hand(SELLER)
const after19 = await call('select team_authorized_sale($1) r',[authId19])
check('19a. Recuento y autorización aparecen al solicitante sin duplicar ni ampliar permisos', resolveCount19.ok && !before19.ok && !deniedResolve19.ok && approved19.ok && duplicate19.rows[0].r.id === authId19 && seen19.some((r) => r.id === countId19 && r.status === 'resuelta'), deniedResolve19.error ?? 'ok')
check('19b. Autorización limitada a la venta y consumida en la misma operación', !cash19.ok && /responsable/.test(cash19.error) && allowed19.ok && allowed19.rows[0].r.authorizationId === authId19 && use19.ok && !after19.ok, use19.error ?? 'ok')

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

// 21. Compras y reemplazos (0023). SELLER es el dueño desde la sección 15.
await as(SELLER)
const rpc21 = async (fn, p) => { const r = await call(`select ${fn}($1::jsonb) r`, [JSON.stringify(p)]); return { ...r, r: r.rows?.[0]?.r } }
const total21 = async () => Number((await one(`select purchases_total(now() - interval '1 day', now() + interval '1 day') t`)).t)
const new21 = (id, items, extra = {}) => rpc21('purchase_create', { requestId: id, supplierId: buy.supplierId, items, ...extra })
const a21 = await new21('c21-a', [{ productId: 'p3', qty: 10, cost: 100 }], { expectedOn: '2030-01-15' })
const t21 = await total21()
const upd21 = await rpc21('purchase_update', { purchaseId: a21.r.id, note: 'corregida', expectedOn: '', items: [{ productId: 'p3', qty: 4, cost: 100 }, { productId: 'p1', qty: 2, cost: null }] })
const dup21 = await rpc21('purchase_update', { purchaseId: a21.r.id, items: [{ productId: 'p3', qty: 1 }, { productId: 'p3', qty: 1 }] })
await as(REPO)
const no21 = await rpc21('purchase_update', { purchaseId: a21.r.id, items: [{ productId: 'p3', qty: 1 }] })
check('21a. El dueño corrige una compra que no llegó; el repositor no, y un error no la deja a medias', a21.r.expectedOn === '2030-01-15' && upd21.ok && upd21.r.items.length === 2 && upd21.r.expectedOn === null && !dup21.ok && !no21.ok && (await one('select count(*)::int n from purchase_items where purchase_id = $1', [a21.r.id])).n === 2, no21.error)
const st21 = (await one(`select stock from products where id = 'p3'`)).stock
const inA21 = { requestId: 'r21-a', purchaseId: a21.r.id, items: [{ productId: 'p3', arrived: 5, damaged: 3, damageNote: 'Roto' }] }
const over21 = await rpc21('purchase_receive', inA21)
const ext21 = await rpc21('purchase_receive', { ...inA21, acceptExtra: true })
const again21 = await rpc21('purchase_receive', { ...inA21, acceptExtra: true })
const st21b = (await one(`select stock from products where id = 'p3'`)).stock
const pA21 = (await one('select qty, arrived from purchase_items where purchase_id = $1 and product_id = $2', [a21.r.id, 'p3']))
check('21b. Unidades de más solo si se aceptan; quedan en la misma compra y no se duplican', !over21.ok && ext21.ok && again21.r?.id === ext21.r.id && st21b === st21 + 2 && pA21.qty === 5 && pA21.arrived === 5, ext21.error ?? over21.error)
await as(SELLER)
const late21 = await rpc21('purchase_update', { purchaseId: a21.r.id, items: [{ productId: 'p3', qty: 1 }] })
const can21 = await call('select purchase_cancel($1, $2) r', [a21.r.id, 'No trae más'])
const t21b = await total21()
const b21 = await new21('c21-b', [{ productId: 'p3', qty: 7, cost: 100 }])
await call('select purchase_cancel($1, $2) r', [b21.r.id, 'Error'])
check('21c. Cancelar el saldo conserva lo recibido en el gasto; cancelar todo no suma', !late21.ok && can21.ok && can21.rows[0].r.status === 'recibida' && /llegaron de más/.test(can21.rows[0].r.note) && t21b === t21 - 1000 + 500 && (await total21()) === t21b, `${t21} → ${t21b}`)
const nc21 = await new21('c21-c', [{ productId: 'p3', qty: 1, cost: null }])
check('21c2. Una compra sin costos se puede registrar', nc21.ok, nc21.error ?? 'ok')
const cl21 = await one(`select id from supplier_claims where reception_id = $1`, [ext21.r.id])
await as(REPO)
const early21 = await call('select supplier_claim_receive($1, 1) r', [cl21.id])
const ask21x = await call(`select supplier_claim_request($1, 'cambio') r`, [cl21.id])
await as(SELLER)
const ask21 = await call(`select supplier_claim_request($1, 'cambio') r`, [cl21.id])
await as(REPO)
const s21 = (await one(`select stock from products where id = 'p3'`)).stock
const part21 = await call('select supplier_claim_receive($1, 2) r', [cl21.id])
const twice21 = await call('select supplier_claim_receive($1, 2) r', [cl21.id])
const rest21 = (await db.query(`select id, qty, status, request from supplier_claims where reception_id = $1 order by status`, [ext21.r.id])).rows
const s21b = (await one(`select stock from products where id = 'p3'`)).stock
check('21d. El dueño pide el cambio y el repositor lo recibe: lo que falta sigue pendiente', !early21.ok && !ask21x.ok && ask21.ok && part21.ok && !twice21.ok && s21b === s21 + 2 && rest21.length === 2 && rest21.some((x) => x.status === 'pendiente' && x.qty === 1) && rest21.some((x) => x.status === 'resuelto' && x.qty === 2), part21.error ?? JSON.stringify(rest21))
const g21 = await one(`select has_function_privilege('anon','public.purchase_update(jsonb)','execute') a, has_function_privilege('anon','public.supplier_claim_receive(text,int,int,text)','execute') b,
  has_function_privilege('authenticated','public.supplier_claim_close(text,text,text,int)','execute') c, has_function_privilege('authenticated','public.purchase_items_set(text,jsonb)','execute') d,
  has_function_privilege('anon','public.supplier_claim_request(text,text)','execute') e`)
check('21e. Funciones nuevas cerradas al público y las internas a todos', Object.values(g21).every((x) => x === false), JSON.stringify(g21))

// 22. Controles por rol (0024): devoluciones, egresos, conteo a ciegas, reposición y cuentas
const audit22 = (await one(`select detail from audit where detail like '%autorizada por%' order by at desc limit 1`)).detail
const boss22 = (await one(`select name from profiles where id = $1`, [SELLER])).name
check('22a. La actividad nombra a quien autorizó la devolución', audit22.includes('autorizada por ' + boss22), audit22)
await as(SELLER)
const reg22 = (await call(`select register_save($1::jsonb) r`, [JSON.stringify({ name: 'Caja 22', active: true, userIds: [CASHIER], openingFund: 1000 })]))
const c22 = (await one(`select id from registers where name = 'Caja 22'`)).id
const ses22 = (await call(`select register_open($1, 1000, $2) r`, [c22, CASHIER])).rows[0].r
await as(CASHIER)
await db.query(`update products set stock = 50 where id = 'p3'`)
const pay22 = (rid, payments) => call('select checkout($1::jsonb) r', [JSON.stringify({ channel: 'mostrador', items: [{ productId: 'p3', qty: 1 }], customer: { name: 'C', doc: '' }, invoiceType: 'B', registerId: c22, paymentMethod: payments, requestId: rid })])
const back22 = (saleId, method, extra = {}) => call('select exchange($1::jsonb) r', [JSON.stringify({ saleId, returns: [{ productId: 'p3', qty: 1, condition: 'apto' }], items: [], paymentMethod: method, reason: 'No le gustó', registerId: c22, ...extra })])
const a22 = (await pay22('s22-a', 'transferencia')).rows[0].r
const swap22 = await back22(a22.id, 'efectivo', { requestId: 'r22-a' })
const same22 = await back22(a22.id, 'transferencia', { requestId: 'r22-b' })
check('22b. Pagado por transferencia no se devuelve en efectivo sin autorización; por el mismo medio sí', !swap22.ok && /autorización/.test(swap22.error) && same22.ok, swap22.error ?? same22.error ?? 'ok')
const b22 = (await pay22('s22-b', 'transferencia')).rows[0].r
const rq22 = await call("select team_request_create('devolucion', $1, 'Pide efectivo') r", [b22.id])
await as(SELLER)
await call("select team_request_resolve($1, 'aprobada', 'Dale') r", [rq22.rows?.[0]?.r.id])
await as(CASHIER)
const au22 = await call('select team_authorized_sale($1) r', [rq22.rows?.[0]?.r.id])
const done22 = await back22(b22.id, 'efectivo', { requestId: 'r22-c', authorizationId: rq22.rows?.[0]?.r.id })
check('22c. Con autorización sí, y una venta reciente no figura fuera de plazo', rq22.ok && au22.ok && au22.rows[0].r.outOfWindow === false && done22.ok, rq22.error ?? au22.error ?? done22.error ?? 'ok')
await as(SELLER)
const lim22 = await call(`select settings_update('{"approvalLimit": 5000}'::jsonb) r`)
await as(CASHIER)
const d22 = (await pay22('s22-d', 'efectivo')).rows[0].r
const high22 = await back22(d22.id, 'efectivo', { requestId: 'r22-d' })
await call(`select cash_movement_add($1, 'ingreso', 10000, 'Cambio') r`, [ses22.id])
const eg22a = await call(`select cash_movement_add($1, 'egreso', 4000, 'Flete') r`, [ses22.id])
const eg22b = await call(`select cash_movement_add($1, 'egreso', 2000, 'Flete') r`, [ses22.id])
check('22d. Devoluciones y egresos que superan el monto quedan para el dueño (los egresos se suman en el turno)', lim22.ok && Number(d22.total) > 5000 && !high22.ok && /más de/.test(high22.error) && eg22a.ok && !eg22b.ok && /dueño/.test(eg22b.error), high22.error ?? eg22a.error ?? eg22b.error ?? 'ok')
const det22 = (await one('select session_detail($1) r', [ses22.id])).r
check('22e. El responsable ve los importes de su turno por medio y por venta', det22.expectedCash !== null && det22.byMethod.every((m) => m.amount !== null) && det22.sales.length > 0 && det22.sales.every((x) => x.total !== null), JSON.stringify(det22.byMethod))
await as(REPO)
const un22_0 = await call(`select product_undo_restock('p3', 30) r`)
const un22_1 = await call(`select product_restock('p3', 2) r`)
const un22_2 = await call(`select product_undo_restock('p3', 2) r`)
const un22_3 = await call(`select product_undo_restock('p3', 2) r`)
check('22f. Solo se deshace una reposición propia y una sola vez', !un22_0.ok && un22_1.ok && un22_2.ok && !un22_3.ok, un22_0.error ?? un22_3.error ?? 'deshizo')
const p22 = (await one(`select stock, stock_version v from products where id = 'p3'`))
await call('select stock_request_create($1::jsonb) r', [JSON.stringify({ id: 'cnt-22', productId: 'p3', counted: p22.stock - 3, observedStock: p22.stock, stockVersion: Number(p22.v), reason: 'Recuento' })])
await as(CASHIER)
await pay22('s22-e', 'efectivo')
await as(SELLER)
const ap22 = await call("select stock_request_resolve('cnt-22', 'aprobada', '') r")
check('22g. Una venta durante la espera no anula el recuento: se aplica la diferencia', ap22.ok && (await one(`select stock from products where id = 'p3'`)).stock === p22.stock - 4, ap22.error ?? 'ok')
await as(OWNER)
const full22 = (await one('select admin_is_full() f')).f
const adm = [await call(`select admin_set_role($1, 'dueno') r`, [REPO]), await call(`select admin_set_role($1, 'vendedor') r`, [SELLER]), await call(`select admin_set_active($1, false) r`, [SELLER]), await call(`select admin_approve_user($1, 'dueno') r`, [REPO])]
const cfg22 = [await call(`select settings_update('{"approvalLimit": 9}'::jsonb) r`), await call(`select settings_update('{"reservationDays": 4}'::jsonb) r`)]
check('22h. El Admin no crea ni cambia dueños ni toca la plata; sí los datos de la tienda', full22 === false && adm.every((x) => !x.ok && /dueño/.test(x.error)) && !cfg22[0].ok && cfg22[1].ok, [...adm, ...cfg22].map((x) => x.error ?? 'ok').join(' | '))

// 23. Controles, segunda parte (0025)
const dmg23 = async (qty) => {
  await as(REPO)
  const c = await call(`select supplier_claim_create($1::jsonb) r`, [JSON.stringify({ supplierId: 'sup_sur', productId: 'p3', qty, note: 'Caja rota', discountStock: true })])
  return { claim: c.rows[0].r.id, req: (await one(`select id from stock_adjustment_requests where claim_id = $1`, [c.rows[0].r.id])).id }
}
const stock23 = async () => (await one(`select stock from products where id = 'p3'`)).stock
const s23 = await stock23()
const d23a = await dmg23(2)
const mid23 = await stock23()
await as(SELLER)
const rev23 = await call(`select stock_request_resolve($1, 'revisión', 'Mirar de nuevo') r`, [d23a.req])
const no23 = await call(`select stock_request_resolve($1, 'rechazada', 'Están sanos') r`, [d23a.req])
const no23b = await call(`select stock_request_resolve($1, 'rechazada', 'Están sanos') r`, [d23a.req])
const cl23 = await one(`select status, stock_discounted d from supplier_claims where id = $1`, [d23a.claim])
check('23a. Rechazar los dañados devuelve las unidades una vez y cierra el reclamo', mid23 === s23 - 2 && !rev23.ok && no23.ok && no23b.ok && (await stock23()) === s23 && cl23.status === 'rechazado' && !cl23.d, `${s23} → ${mid23} → ${await stock23()}`)
const d23b = await dmg23(3)
await as(SELLER)
const cls23 = await call(`select supplier_claim_resolve($1, 'resuelto', 'Cambiados', 3) r`, [d23b.claim])
const rq23 = await one(`select status from stock_adjustment_requests where id = $1`, [d23b.req])
const late23 = await call(`select stock_request_resolve($1, 'rechazada', 'Tarde') r`, [d23b.req])
check('23b. Recibir el cambio confirma los dañados: el stock queda igual, sin inflarse', cls23.ok && rq23.status === 'aprobada' && !late23.ok && (await stock23()) === s23, cls23.error ?? `${rq23.status} ${await stock23()}`)
await as(SELLER)
await call(`select settings_update('{"approvalLimit": 30000}'::jsonb) r`)
await call(`select register_close($1, 0, 0, 'Cierre de prueba') r`, [ses22.id])
const ses23 = (await call(`select register_open($1, 1000, $2) r`, [c22, CASHIER])).rows[0].r
await as(CASHIER)
const v23 = []
for (const k of ['a', 'b', 'c']) v23.push((await pay22('s23-' + k, 'transferencia')).rows[0].r)
const price23 = Number(v23[0].total)
await as(SELLER)
await call(`select settings_update($1::jsonb) r`, [JSON.stringify({ approvalLimit: price23 * 1.5 })])
await as(CASHIER)
const r23a = await back22(v23[0].id, 'transferencia', { requestId: 'r23-a' })
const r23b = await back22(v23[1].id, 'transferencia', { requestId: 'r23-b' })
check('23c. Varias devoluciones chicas no esquivan el límite: se suman en el turno', r23a.ok && !r23b.ok && /del turno/.test(r23b.error), r23a.error ?? r23b.error ?? 'pasó')
const rq23c = await call("select team_request_create('devolucion', $1, 'Otra más') r", [v23[1].id])
await as(SELLER)
await call("select team_request_resolve($1, 'aprobada', 'Dale') r", [rq23c.rows[0].r.id])
await as(CASHIER)
const r23d = await back22(v23[1].id, 'transferencia', { requestId: 'r23-d', authorizationId: rq23c.rows[0].r.id })
const swap23 = await back22(v23[2].id, 'transferencia', { requestId: 'r23-e', items: [{ productId: 'p3', qty: 1 }] })
const out23 = await one(`select sum(credit_cash_out(c))::numeric n from sales c where session_id = $1 and credit_for is not null and not refund_authorized`, [ses23.id])
check('23d. Lo autorizado y lo cambiado por otro juguete no gastan el límite', r23d.ok && swap23.ok && Number(out23.n) === price23, r23d.error ?? swap23.error ?? String(out23.n))
await as(SELLER)
const cp23 = await call(`select discount_create($1::jsonb) r`, [JSON.stringify({ name: 'Uno solo', kind: 'cupon', code: 'UNOSOLO', percent: 10, maxUses: 1 })])
const bad23 = await call(`select discount_create($1::jsonb) r`, [JSON.stringify({ name: 'Malo', kind: 'cupon', code: 'MALO1', percent: 10, maxUses: 0 })])
await as(CASHIER)
const buy23 = (rid) => call('select checkout($1::jsonb) r', [JSON.stringify({ channel: 'mostrador', items: [{ productId: 'p3', qty: 1 }], customer: { name: 'C', doc: '' }, invoiceType: 'B', registerId: c22, paymentMethod: 'efectivo', couponCode: 'unosolo', requestId: rid })])
const u23 = [await buy23('s23-u1'), await buy23('s23-u1'), await buy23('s23-u2')]
const chk23 = (await one(`select check_coupon('UNOSOLO') r`)).r
const au23 = await one(`select user_name, count(*) over () n from audit where action = 'Cupón aplicado' and detail like 'UNOSOLO%'`)
check('23e. El cupón respeta su tope de usos (repetir la misma venta no gasta otro) y queda quién lo aplicó', cp23.ok && cp23.rows[0].r.maxUses === 1 && !bad23.ok && u23[0].ok && u23[1].ok && !u23[2].ok && chk23 === null && au23.user_name === 'Cajero QA' && Number(au23.n) === 1, u23[2].error ?? JSON.stringify(au23))
const cs23 = (await one('select cash_status() r')).r
const anon23 = await call(`select has_function_privilege('authenticated','public.cash_status_full()','execute') a, has_function_privilege('anon','public.cash_explain(text,text)','execute') b, has_function_privilege('authenticated','public.coupon_uses(public.discounts)','execute') c`)
const list23 = [(await one(`select sales_for_return('') r`)).r, (await one(`select sales_for_return('consumidor') r`)).r, (await one(`select sales_for_return($1) r`, [String(v23[2].number)])).r]
check('23f. Sin cajas también se ven los totales, y las ventas se buscan con el número del ticket', cs23.cashNet !== null && Number(cs23.openingCash) === 0 && !list23[0].length && list23[2].some((x) => x.id === v23[2].id) && list23[2].every((x) => x.items.every((i) => i.unitCost == null)) && Object.values(anon23.rows[0]).every((x) => x === false), JSON.stringify(anon23.rows))
await as(REPO)
const p23 = await one(`select stock, stock_version v from products where id = 'p3'`)
const count23 = (id, c) => call('select stock_request_create($1::jsonb) r', [JSON.stringify({ id, productId: 'p3', counted: c, observedStock: p23.stock, stockVersion: Number(p23.v), reason: 'Recuento' })])
await count23('cnt-23a', p23.stock - 1)
await as(SELLER)
await call("select stock_request_resolve('cnt-23a', 'revisión', 'Contá de nuevo') r")
await as(REPO)
await count23('cnt-23b', p23.stock)
check('23g. Volver a contar cierra el pedido de revisión', (await one(`select status from stock_adjustment_requests where id = 'cnt-23a'`)).status === 'rechazada')
await as(OWNER)
const pw23 = await call(`select admin_set_password($1, 'nueva2026x')`, [SELLER])
await db.query(`update audit set at = at - interval '10 days' where user_id = $1`, [SELLER])
await db.query(`update profiles set last_login_at = null where id = $1`, [SELLER])
const pw23b = await call(`select admin_set_password($1, 'nueva2026x')`, [SELLER])
check('23h. El Admin no cambia la contraseña de un dueño activo; sí la recupera tras 3 días sin uso', !pw23.ok && /3 días/.test(pw23.error) && !/3 días/.test(pw23b.error ?? ''), pw23.error ?? pw23b.error ?? 'ok')

// 24. Cambios por mercadería en mal estado (0026)
const s24 = await stock23()
const d24 = await dmg23(4)
await as(SELLER)
const ask24 = await call(`select supplier_claim_request($1, 'cambio') r`, [d24.claim])
const ok24 = await one('select status from stock_adjustment_requests where id = $1', [d24.req])
check('24a. Elegir cambio confirma el daño sin aprobarlo aparte', ask24.ok && ok24.status === 'aprobada' && (await stock23()) === s24 - 4, ask24.error ?? ok24.status)
await as(REPO)
const no24 = await call(`select supplier_claim_receive($1, 2, 1, '') r`, [d24.claim])
const part24 = await call(`select supplier_claim_receive($1, 2, 1, 'Faltan piezas') r`, [d24.claim])
const rows24 = (await db.query(`select id, qty, status, request, note from supplier_claims where product_id = 'p3' and status = 'pendiente' and (note like 'El cambio también llegó mal%' or (request = 'cambio' and note = 'Caja rota'))`)).rows
check('24b. Solo entra lo que llegó bien; lo dañado vuelve al dueño y lo que falta sigue por llegar', !no24.ok && part24.ok && (await stock23()) === s24 - 2 && rows24.length === 2 && rows24.some((x) => x.request === 'sin definir' && x.qty === 1) && rows24.some((x) => x.request === 'cambio' && x.qty === 1), part24.error ?? JSON.stringify(rows24))
const last24 = rows24.find((x) => x.request === 'cambio').id
const over24 = await call(`select supplier_claim_receive($1, 1, 1, 'Roto') r`, [last24])
const bad24 = await call(`select supplier_claim_receive($1, 0, 1, 'Roto') r`, [last24])
const again24 = await call(`select supplier_claim_receive($1, 1) r`, [last24])
check('24c. Si todo llegó mal no entra nada y no se puede recibir hasta que el dueño decida', !over24.ok && bad24.ok && bad24.rows[0].r.request === 'sin definir' && !again24.ok && (await stock23()) === s24 - 2, bad24.error ?? again24.error ?? 'recibió')
const rc24 = await call('select reception_create($1::jsonb) r', [JSON.stringify({ requestId: 'rcp-24', supplierId: 'sup_sur', request: 'reembolso', items: [{ productId: 'p3', ok: 0, damaged: 1, pending: 0, damageNote: 'Roto' }] })])
const rq24 = rc24.ok && (await one('select request from supplier_claims where reception_id = $1', [rc24.rows[0].r.id]))
check('24d. Lo dañado que recibe el repositor lo decide el dueño', rc24.ok && rq24.request === 'sin definir', rc24.error ?? rq24.request)

// 27. Caja simple y datos de la tarjeta (0027)
await as(SELLER)
const c27 = (await one(`select register_save($1::jsonb) r`, [JSON.stringify({ name: 'Caja 27', userIds: [CASHIER], openingFund: 1000 })])).r.id
await as(SELLER)
const s27 = (await call(`select register_open($1, 1000, $2) r`, [c27, CASHIER])).rows?.[0]?.r
await db.query(`update products set stock = 50 where id = 'p3'`)
await as(CASHIER)
const pay27 = (rid, x) => call('select checkout($1::jsonb) r', [JSON.stringify({ channel: 'mostrador', items: [{ productId: 'p3', qty: 1 }], customer: { name: 'C', doc: '' }, invoiceType: 'B', registerId: c27, requestId: rid, ...x })])
const cr27 = await pay27('s27-a', { paymentMethod: 'credito', card: 'visa', installments: 3, paymentReference: '004471', cardDetail: { bank: 'Galicia', last4: '3704', cvv: '123', number: '4509953566233704' } })
const p27 = cr27.rows?.[0]?.r.payments?.[0]
check('27a. Crédito guarda marca, banco, últimos 4, cuotas y autorización, y nada más', cr27.ok && p27.card === 'visa' && p27.bank === 'Galicia' && p27.last4 === '3704' && p27.reference === '004471' && p27.installments === 3 && Number(p27.amount) === Number(cr27.rows[0].r.total) && !JSON.stringify(p27).includes('4509') && !('cvv' in p27), cr27.error ?? JSON.stringify(p27))
const pan27 = await pay27('s27-b', { paymentMethod: 'debito', card: 'visa', paymentReference: '4509 9535 6623 3704', cardDetail: { last4: '3704' } })
const l27 = await pay27('s27-c', { paymentMethod: 'debito', card: 'visa', paymentReference: '1234', cardDetail: { last4: '45099535' } })
const t27 = await pay27('s27-d', { paymentMethod: 'transferencia', paymentReference: '1234567890123456', cardDetail: { last4: '9999' } })
check('27b. Rechaza números de tarjeta completos; una transferencia conserva su operación y no datos de tarjeta', !pan27.ok && /número completo/.test(pan27.error) && !l27.ok && t27.ok && t27.rows[0].r.payments[0].last4 === undefined, pan27.error ?? l27.error ?? JSON.stringify(t27))
const total27 = Number(t27.rows[0].r.total)
const mix27 = await pay27('s27-e', { paymentMethod: 'efectivo', payments: [{ method: 'efectivo', amount: 1 }, { method: 'debito', amount: total27 - 1, card: 'visa', bank: 'BBVA', last4: '1111', reference: '7788' }] })
check('27c. El pago dividido guarda los datos en su parte', mix27.ok && mix27.rows[0].r.payments.length === 2 && mix27.rows[0].r.payments[1].last4 === '1111' && mix27.rows[0].r.payments[1].reference === '7788', mix27.error ?? JSON.stringify(mix27.rows[0].r.payments))
await as('')
const rv27 = await call(`select checkout($1::jsonb) r`, [JSON.stringify({ channel: 'tienda', items: [{ productId: 'p3', qty: 1 }], customer: { name: 'Ana', email: '', docType: '', doc: '' }, paymentMethod: 'efectivo', invoiceType: 'B', test: false, requestId: 'rv27-ficticia' })])
await as(CASHIER)
const rc27 = await call(`select reservation_complete($1, 'debito', 'visa', 1, $2, '5566', '{"last4":"2222"}'::jsonb) r`, [rv27.rows?.[0]?.r.id, c27])
check('27d. El retiro con un solo medio guarda la operación', rc27.ok && rc27.rows[0].r.payments[0].reference === '5566' && rc27.rows[0].r.payments[0].last4 === '2222', rv27.error ?? rc27.error)
const cl27 = await call(`select register_close($1, 1, 0, '') r`, [s27?.id])
const cl27b = await call(`select register_close($1, 1001, 1000, '') r`, [s27?.id])
const m27 = Object.fromEntries((cl27.rows?.[0]?.r.byMethod ?? []).map((m) => [m.method, m.sales]))
check('27e. El cajero cierra con su conteo: solo el efectivo se arquea, los medios quedan separados y no se cierra dos veces', cl27.ok && Number(cl27.rows[0].r.difference) === 0 && m27.credito === 1 && m27.debito === 2 && m27.transferencia === 1 && m27.efectivo === 1 && !cl27b.ok, cl27.error ?? JSON.stringify(m27))
await as(SELLER)
const none27 = (await one(`select register_save('{"name":"Caja 27b"}'::jsonb) r`)).r.id
await as(CASHIER)
const see27 = (await one('select registers_list() r')).r
check('27f. El vendedor ve solo sus cajas; de las demás ni el nombre', see27.every((x) => x.canOperate && x.lastClosed === null && x.userIds.length === 0) && see27.some((x) => x.id === c27) && !see27.some((x) => x.id === none27), JSON.stringify(see27.map((x) => x.name)))

// 28. Solo cobra el responsable del turno (0028)
await as(SELLER)
const s28 = (await call(`select register_open($1, 0, $2) r`, [c27, CASHIER])).rows?.[0]?.r
const own28 = await pay27('s28-a', { paymentMethod: 'efectivo' })
const boss28 = (await one(`select register_save('{"name":"Caja 28"}'::jsonb) r`)).r.id
const os28 = (await call(`select register_open($1, 0) r`, [boss28])).rows?.[0]?.r
const mine28 = await pay27('s28-b', { paymentMethod: 'efectivo', registerId: boss28 })
const vd28 = await call(`select sale_void($1, 'Prueba', $2) r`, [mine28.rows?.[0]?.r.id, c27])
const mv28 = await call(`select cash_movement_add($1, 'ingreso', 500, 'Cambio chico') r`, [s28?.id])
await as(CASHIER)
const no28 = await pay27('s28-c', { paymentMethod: 'efectivo', registerId: boss28 })
const ok28 = await pay27('s28-d', { paymentMethod: 'efectivo' })
await as(SELLER)
const cl28 = await call(`select register_close($1, $2, 0, '') r`, [s28?.id, 500 + Number(ok28.rows?.[0]?.r.total)])
check('28a. El dueño no cobra ni anula en la caja del vendedor; sí en la suya', !own28.ok && /solo cobra su responsable/.test(own28.error) && mine28.ok && !vd28.ok && /solo cobra su responsable/.test(vd28.error), own28.error ?? mine28.error ?? vd28.error)
check('28b. El vendedor cobra en su caja y no en la del dueño; el dueño anota movimientos y la cierra, sin diferencia', !no28.ok && ok28.ok && mv28.ok && cl28.ok && Number(cl28.rows[0].r.difference) === 0, no28.error ?? ok28.error ?? mv28.error ?? cl28.error)

// 29. Cada vendedor ve solo su caja (0029)
const SECOND = '55555555-5555-5555-5555-555555555555'
await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'cajero3@x','{"username":"cajero3","name":"Otro QA"}')`, [SECOND])
await db.query("update profiles set approved = true, active = true, role = 'vendedor' where id = $1", [SECOND])
await as(SELLER)
await call('select register_save($1::jsonb) r', [JSON.stringify({ id: c27, name: 'Caja 27', active: true, userIds: [CASHIER, SECOND], openingFund: 1000 })])
const s29 = (await call(`select register_open($1, 1000, $2) r`, [c27, CASHIER])).rows?.[0]?.r
await as(SECOND)
const list29 = (await one('select registers_list() r')).r
const det29 = await call('select session_detail($1) r', [s29?.id])
const mov29 = await call(`select cash_movement_add($1, 'ingreso', 10, 'Prueba') r`, [s29?.id])
const pay29 = await pay27('s29', { paymentMethod: 'efectivo' })
check('29a. Habilitado en la misma caja, otro vendedor no la ve ni la usa mientras no está a su nombre', list29.length === 1 && list29[0].id === 'ajena' && !JSON.stringify(list29).includes('Caja') && !det29.ok && !mov29.ok && !pay29.ok && /otra persona/.test(pay29.error), det29.error ?? mov29.error ?? JSON.stringify(list29))
await as(CASHIER)
const own29 = (await one('select registers_list() r')).r.find((x) => x.id === c27)
const det29b = await call('select session_detail($1) r', [s29?.id])
await as(SELLER)
const all29 = (await one('select registers_list() r')).r
check('29b. El responsable ve la suya y el dueño ve todas', own29?.session?.id === s29?.id && det29b.ok && all29.some((x) => x.id === c27) && all29.some((x) => x.id === none27), det29b.error ?? String(all29.length))

// 30. La caja es del vendedor asignado (0030)
const c30 = (await one(`select register_save($1::jsonb) r`, [JSON.stringify({ name: 'Caja 30', userIds: [], openingFund: 700 })])).r.id
const o30 = (await call('select register_open($1, 0) r', [c30])).rows?.[0]?.r
await call('select register_save($1::jsonb) r', [JSON.stringify({ id: c30, name: 'Caja 30', active: true, userIds: [SECOND] })])
await as(SECOND)
const l30 = (await one('select registers_list() r')).r.find((x) => x.id === c30)
const t30 = await call('select register_open($1, 99999) r', [c30])
const p30 = await pay27('s30-a', { paymentMethod: 'efectivo', registerId: c30 })
check('30a. Una caja que quedó a nombre del dueño pasa al vendedor asignado al abrirla, y cobra', l30?.canOperate && l30.session === null && t30.ok && t30.rows[0].r.id === o30?.id && Number(t30.rows[0].r.openingCash) === 0 && p30.ok, t30.error ?? p30.error ?? JSON.stringify(l30))
await call('select register_close($1, 0, 0, $2) r', [o30?.id, ''])
await as(SELLER)
const me30 = (await one('select auth.uid() u')).u
const f30 = await call('select register_open($1, 700, $2) r', [c30, me30])
check('30b. Con un vendedor asignado, la caja que abre el dueño queda a nombre del vendedor', f30.ok && f30.rows[0].r.responsibleId === SECOND, f30.error ?? f30.rows[0].r.responsibleName)
const z30 = (await one(`select register_save('{"name":"Caja 30z"}'::jsonb) r`)).r.id
await call('select register_open($1, 0) r', [z30])
const sz30 = await pay27('s30-b', { paymentMethod: 'efectivo', registerId: z30 })
await call('select register_save($1::jsonb) r', [JSON.stringify({ id: z30, name: 'Caja 30z', active: true, userIds: [CASHIER] })])
await as(CASHIER)
const nz30 = await call('select register_open($1, 0) r', [z30])
check('30c. Si el dueño ya vendió en ella, primero la cierra: sus ventas no pasan al vendedor', sz30.ok && !nz30.ok && /tiene que cerrarla/.test(nz30.error), sz30.error ?? nz30.error ?? 'pasó')

// 31. Caja segura (0031)
await as(SELLER)
const c31 = (await one(`select register_save('{"name":"Caja 31"}'::jsonb) r`)).r.id
const o31 = (await call('select register_open($1, 0) r', [c31])).rows?.[0]?.r
const bad31 = await pay27('s31-a', { paymentMethod: 'efectivo', registerId: c31, expectedTotal: 1 })
const free31 = await pay27('s31-b', { paymentMethod: 'efectivo', registerId: c31 })
const total31 = Number(free31.rows?.[0]?.r.total)
const good31 = await pay27('s31-c', { paymentMethod: 'efectivo', registerId: c31, expectedTotal: total31 })
check('31a. Si el total cambió no se registra; con el total que se vio, sí', !bad31.ok && /El total cambió/.test(bad31.error) && free31.ok && good31.ok, bad31.error ?? 'pasó')
const have31 = total31 * 2
const over31 = await call(`select cash_movement_add($1, 'egreso', $2, 'Retiro') r`, [o31?.id, have31 + 1])
const all31 = await call(`select cash_movement_add($1, 'egreso', $2, 'Retiro') r`, [o31?.id, have31])
check('31b. No sale más efectivo del que hay en la caja', !over31.ok && /No hay tanto efectivo/.test(over31.error) && all31.ok, over31.error ?? 'pasó')
const name31 = free31.rows?.[0]?.r.items[0].name
const q31 = name31.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(' ').reverse().join(' ')
const find31 = (await one('select sales_for_return($1) r', [q31])).r
const none31 = (await one('select sales_for_return($1) r', ['zzzz'])).r
check('31c. La venta se encuentra por el nombre del juguete, sin tildes y en otro orden', find31.some((x) => x.id === free31.rows[0].r.id) && none31.length === 0, q31 + ' → ' + find31.length)

// 33. Pago al reservar (0033)
const web33 = (id, extra = {}) => call('select checkout($1::jsonb) r', [JSON.stringify({ channel: 'tienda', items: [{ productId: 'p3', qty: 1 }], customer: { name: 'Cliente ficticio', email: '', docType: '', doc: '' }, paymentMethod: 'mercadopago', invoiceType: 'B', test: false, requestId: id, ...extra })])
await db.query("update products set stock = stock + 10 where id = 'p3'")
const off33 = await web33('w33-off', { paymentReference: 'DT-12345678' })
check('33a. Apagado: la tienda reserva como siempre, con vencimiento y sin pago', off33.ok && !!off33.rows[0].r.expiresAt && !off33.rows[0].r.payments, off33.error ?? 'ok')
await db.query('update settings set online_payments = true where id = 1')
await as('')
const stock33 = async () => Number((await one("select stock from products where id = 'p3'")).stock)
const s33 = await stock33()
const tries33 = [await web33('w33-a'), await web33('w33-b', { paymentReference: 'DT-12345678', paymentMethod: 'efectivo' }), await web33('w33-c', { paymentReference: ' ' })]
check('33b. Encendido: sin pago no hay pedido ni se aparta stock', tries33.every((x) => !x.ok && /se confirma con el pago/.test(x.error)) && (await stock33()) === s33, tries33.map((x) => x.error ?? 'pasó').join(' / '))
const ok33 = await web33('w33-d', { paymentReference: 'DT-12345678' })
const r33 = ok33.rows?.[0]?.r
const again33 = await web33('w33-d', { paymentReference: 'DT-12345678' })
check('33c. Con el pago se crea una sola vez: ya es venta numerada, sin vencimiento y por entregar', ok33.ok && r33.status === 'completada' && r33.number > 0 && r33.toDeliver === true && r33.sessionId === null && r33.expiresAt === null && r33.payments[0].reference === 'DT-12345678' && Number(r33.payments[0].amount) === Number(r33.total) && again33.rows?.[0]?.r.id === r33.id && (await stock33()) === s33 - 1, ok33.error ?? JSON.stringify(r33.payments))
await db.query('select expire_due_reservations()')
await as(SELLER)
const again33b = [await call("select reservation_complete($1, 'efectivo', null, 1, $2) r", [r33.id, c31]), await call('select reservation_complete_combined($1,$2,$3::jsonb) r', [r33.id, c31, '[]'])]
check('33d. Un pedido pagado no se cobra otra vez', again33b.every((x) => !x.ok), again33b.map((x) => x.error ?? 'pasó').join(' / '))
await as(CASHIER)
const void33 = await call('select reservation_cancel($1, $2) r', [r33.id, 'No vino'])
const give33 = await call('select reservation_deliver($1) r', [r33.id])
const d33 = give33.rows?.[0]?.r
const twice33 = await call('select reservation_deliver($1) r', [r33.id])
check('33e. El vendedor lo entrega sin caja y no puede cancelarlo', !void33.ok && /devolver la plata/.test(void33.error) && give33.ok && d33.status === 'completada' && d33.toDeliver === false && d33.number === r33.number && d33.sessionId === null && d33.payments[0].method === 'mercadopago' && !twice33.ok, void33.error + ' / ' + (give33.error ?? d33.status))
const two33 = (await web33('w33-e', { paymentReference: 'DT-22345678' })).rows[0].r
await as(SELLER)
const left33 = await stock33()
const back33 = await call('select reservation_cancel($1, $2) r', [two33.id, 'Se arrepintió'])
const log33 = await one("select detail from audit where action = 'Reserva cancelada' order by at desc limit 1").catch((e) => ({ detail: e.message }))
check('33f. El dueño lo cancela: se anula, vuelve el stock y queda anotado que hay que devolver', back33.ok && back33.rows[0].r.status === 'anulada' && (await stock33()) === left33 + 1 && /devolver/.test(log33.detail), back33.error ?? log33.detail)
await db.query('update settings set online_payments = false where id = 1')

console.log(`\n${results.filter(Boolean).length}/${results.length} pruebas pasan`)
process.exit(results.every(Boolean) ? 0 : 1)
