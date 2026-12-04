/**
 * Catálogo (categorías, proveedores, temporadas), descuentos, configuración y ventas.
 * Mismo criterio que api.ts: permisos en la capa de datos, guardado inmediato y registro
 * en Actividad de lo sensible. Las ventas recalculan precios aquí: nunca se confía en el
 * precio que manda la pantalla.
 */
import { findCoupon, ivaContained, priceFor, round2 } from '@/lib/pricing'
import { quote } from '@/lib/cards'
import { matches, toSearchable } from '@/lib/search'
import { payDetail, paymentEntries, quotePayments } from '@/lib/payments'
import { cashNoteProblem } from '@/lib/cash'
import { localSaleSession } from './registers'
import { formatPrice, uid } from '@/lib/format'
import type { BoardColor, CashClosing, CashMethodTotal, CashStatus, Category, Discount, InvoiceType, PaymentMethod, PaymentPart, Product, Sale, SaleItem, Season, Settings, Supplier } from '@/types'
import { demoPayments } from '@/lib/demoTerminal'
import { audit } from './audit'
import { can } from '@/lib/permissions'
import { requirePermission } from './auth'
import { ApiError } from './http'
import { changeLocal, loadDb, save, type Tables } from './localDb'
import { currentUser } from './session'
import { cloud, rpc } from './supabase'

const norm = (s: string) => s.normalize('NFC').trim().toLocaleLowerCase('es')

// ── Categorías ─────────────────────────────────────────────────────────────────
export type CategoryInput = Omit<Category, 'id'>

export const categoriesApi = {
  async create(input: CategoryInput): Promise<Category> {
    if (cloud) return rpc('category_create', { p: input })
    requirePermission('categorias.crear')
    const db = await loadDb()
    const name = input.name.trim()
    if (name.length < 2) throw new ApiError(400, 'El nombre de la categoría es muy corto')
    if (db.categories.some((c) => norm(c.name) === norm(name))) throw new ApiError(409, `Ya existe la categoría «${name}»`)
    const cat: Category = { ...input, name, id: uid('cat') }
    db.categories.push(cat)
    await save('categories')
    await audit('Categoría creada', name)
    return structuredClone(cat)
  },
  async update(id: string, patch: Partial<CategoryInput>): Promise<Category> {
    if (cloud) return rpc('category_update', { p_id: id, p: patch })
    requirePermission('categorias.editar')
    const db = await loadDb()
    const cat = db.categories.find((c) => c.id === id)
    if (!cat) throw new ApiError(404, 'La categoría ya no existe')
    if (patch.name && db.categories.some((c) => c.id !== id && norm(c.name) === norm(patch.name!))) throw new ApiError(409, `Ya existe la categoría «${patch.name}»`)
    Object.assign(cat, patch, patch.name ? { name: patch.name.trim() } : {})
    await save('categories')
    await audit('Categoría editada', cat.name)
    return structuredClone(cat)
  },
}

/** Color libre para una categoría nueva: el menos usado del tablero. */
export function nextBoardColor(categories: Category[]): BoardColor {
  const colors: BoardColor[] = ['sol', 'coral', 'turquesa', 'lila', 'hoja', 'cielo']
  return colors.map((c) => [c, categories.filter((x) => x.color === c).length] as const).sort((a, b) => a[1] - b[1])[0][0]
}

// ── Proveedores ────────────────────────────────────────────────────────────────
export type SupplierInput = Omit<Supplier, 'id'>

export const suppliersApi = {
  async create(input: SupplierInput): Promise<Supplier> {
    if (cloud) return rpc('supplier_create', { p: input })
    requirePermission('proveedores.gestionar')
    const db = await loadDb()
    if (input.name.trim().length < 2) throw new ApiError(400, 'Escribe el nombre del proveedor')
    if (db.suppliers.some((s) => norm(s.name) === norm(input.name))) throw new ApiError(409, `Ya existe el proveedor «${input.name.trim()}»`)
    const sup: Supplier = { ...input, name: input.name.trim(), id: uid('sup') }
    db.suppliers.push(sup)
    await save('suppliers')
    await audit('Proveedor creado', sup.name)
    return structuredClone(sup)
  },
  async update(id: string, patch: Partial<SupplierInput>): Promise<Supplier> {
    if (cloud) return rpc('supplier_update', { p_id: id, p: patch })
    requirePermission('proveedores.gestionar')
    const db = await loadDb()
    const sup = db.suppliers.find((s) => s.id === id)
    if (!sup) throw new ApiError(404, 'El proveedor ya no existe')
    Object.assign(sup, patch)
    await save('suppliers')
    await audit('Proveedor editado', sup.name)
    return structuredClone(sup)
  },
}

// ── Temporadas ─────────────────────────────────────────────────────────────────
export const seasonsApi = {
  async list(): Promise<Season[]> {
    if (cloud) return rpc('list_seasons')
    return structuredClone((await loadDb()).seasons)
  },
  async save(season: Season): Promise<Season> {
    if (cloud) return rpc('season_save', { p: season })
    requirePermission('temporadas.gestionar')
    const db = await loadDb()
    if (season.name.trim().length < 2) throw new ApiError(400, 'Escribe el nombre de la temporada')
    const i = db.seasons.findIndex((s) => s.id === season.id)
    if (i >= 0) db.seasons[i] = season
    else db.seasons.push({ ...season, id: season.id || uid('temp') })
    await save('seasons')
    await audit(i >= 0 ? 'Temporada editada' : 'Temporada creada', season.name)
    return structuredClone(season)
  },
}

// ── Descuentos ─────────────────────────────────────────────────────────────────
export type DiscountInput = Omit<Discount, 'id' | 'createdAt'>

export const discountsApi = {
  async list(): Promise<Discount[]> {
    if (cloud) return rpc('list_discounts')
    requirePermission('inventario.ver')
    const db = await loadDb()
    return structuredClone(db.discounts.map((d) => d.kind === 'cupon' && !can(currentUser()?.role, 'descuentos.gestionar') ? { ...d, code: null } : d.kind === 'cupon' ? { ...d, uses: couponUses(db, d) } : d))
  },
  async create(input: DiscountInput): Promise<Discount> {
    if (cloud) return rpc('discount_create', { p: input })
    requirePermission('descuentos.gestionar')
    validateDiscount(input)
    if (input.endsAt && Date.parse(input.endsAt) < Date.now()) throw new ApiError(400, 'La fecha de fin ya pasó: la promoción nacería vencida')
    const db = await loadDb()
    if (input.kind === 'cupon' && db.discounts.some((d) => d.kind === 'cupon' && d.code?.toUpperCase() === input.code!.toUpperCase()))
      throw new ApiError(409, `Ya existe el cupón ${input.code}`)
    const d: Discount = { ...input, code: input.code?.toUpperCase() ?? null, id: uid('dto'), createdAt: new Date().toISOString() }
    db.discounts.unshift(d)
    await save('discounts')
    await audit('Descuento creado', `${d.name} (${d.percent}%)`)
    return structuredClone(d)
  },
  async update(id: string, patch: Partial<DiscountInput>): Promise<Discount> {
    if (cloud) return rpc('discount_update', { p_id: id, p: patch })
    requirePermission('descuentos.gestionar')
    const db = await loadDb()
    const d = db.discounts.find((x) => x.id === id)
    if (!d) throw new ApiError(404, 'El descuento ya no existe')
    validateDiscount({ ...d, ...patch })
    Object.assign(d, patch)
    await save('discounts')
    await audit(patch.active === false ? 'Descuento pausado' : patch.active === true ? 'Descuento activado' : 'Descuento editado', `${d.name} (${d.percent}%)`)
    return structuredClone(d)
  },
  async remove(id: string) {
    if (cloud) return rpc<void>('discount_delete', { p_id: id })
    requirePermission('descuentos.gestionar')
    const db = await loadDb()
    const d = db.discounts.find((x) => x.id === id)
    db.discounts = db.discounts.filter((x) => x.id !== id)
    await save('discounts')
    if (d) await audit('Descuento eliminado', d.name)
  },
  /** La tienda valida el cupón que escribe el cliente sin recibir la lista de códigos. */
  async checkCoupon(code: string): Promise<{ code: string; percent: number } | null> {
    if (cloud) return rpc('check_coupon', { p_code: code })
    const db = await loadDb()
    const c = findCoupon(code, db.discounts)
    return c && !(c.maxUses && couponUses(db, c) >= c.maxUses) ? { code: c.code!, percent: c.percent } : null
  },
}

/** Veces que se usó un cupón: cobros y reservas vigentes desde que se creó. */
const couponUses = (db: Tables, d: Discount) =>
  db.sales.filter((s) => s.couponCode?.toUpperCase() === d.code?.toUpperCase() && !s.creditFor && !s.test && (s.status === 'completada' || s.status === 'reservada') && s.at >= d.createdAt).length

function validateDiscount(d: DiscountInput) {
  if (!d.name.trim()) throw new ApiError(400, 'Ponle un nombre al descuento')
  if (!(d.percent > 0 && d.percent <= 90)) throw new ApiError(400, 'El porcentaje debe estar entre 1 y 90')
  if (d.kind === 'cupon' && !/^[A-Z0-9-]{3,20}$/i.test(d.code ?? '')) throw new ApiError(400, 'El código del cupón: 3 a 20 letras o números, sin espacios')
  if (d.kind === 'producto' && d.targetIds && d.targetIds.length === 0) throw new ApiError(400, 'Elige al menos un producto')
  if (d.maxUses != null && !(Number.isInteger(d.maxUses) && d.maxUses > 0)) throw new ApiError(400, 'Los usos del cupón tienen que ser un número entero mayor a 0')
  if (d.kind !== 'cupon' && !d.targetId) throw new ApiError(400, 'Elige a qué aplica el descuento')
  if (d.startsAt && d.endsAt && d.startsAt > d.endsAt) throw new ApiError(400, 'La fecha de fin es anterior a la de inicio')
}

// ── Configuración ──────────────────────────────────────────────────────────────
/** Base local: sin valor guardado, se cobra al reservar solo en la demostración. En la nube manda la base (0033). */
const localOnline = (s: Settings) => s.onlinePayments ?? demoPayments

export const settingsApi = {
  async get(): Promise<Settings> {
    // Sin sesión (tienda) solo se reciben los datos del emisor para el comprobante.
    if (cloud) return rpc(currentUser() ? 'get_settings' : 'public_settings')
    const s = (await loadDb()).settings[0]
    return { ...structuredClone(s), onlinePayments: localOnline(s) }
  },
  async update(patch: Partial<Settings>): Promise<Settings> {
    if (cloud) return rpc('settings_update', { p: patch })
    requirePermission('ajustes.gestionar')
    // El Admin se encarga del programa; lo que es plata lo decide el dueño (misma regla que la base).
    if (!can(currentUser()?.role, 'precios.editar') && Object.keys(patch).some((k) => k !== 'business' && k !== 'reservationDays')) throw new ApiError(403, 'Eso lo cambia el dueño.')
    if (patch.approvalLimit !== undefined && !(patch.approvalLimit >= 0 && patch.approvalLimit <= 1e9)) throw new ApiError(400, 'El monto tiene que ser un importe válido')
    const db = await loadDb()
    db.settings[0] = { ...db.settings[0], ...patch }
    await save('settings')
    await audit('Configuración actualizada', Object.keys(patch).join(', '))
    return structuredClone(db.settings[0])
  },
}

// ── Ventas ─────────────────────────────────────────────────────────────────────
export interface CheckoutInput {
  channel: Sale['channel']
  items: { productId: string; qty: number }[]
  couponCode?: string
  customer: Sale['customer']
  paymentMethod: PaymentMethod
  payments?: PaymentPart[]
  paymentReference?: string
  /** Con un solo medio: banco y últimos 4 dígitos de la tarjeta. */
  cardDetail?: { bank?: string; last4?: string }
  /** Factura A si el cliente da CUIT; B a consumidor final. */
  invoiceType: InvoiceType
  test: boolean
  /** Identificador del cobro: si llega dos veces (doble clic, reintento), se devuelve la venta ya hecha. */
  requestId?: string
  /** Tarjeta (débito o crédito) y cuotas: el recargo lo calcula el sistema con la lista de Tarjetas y cuotas. */
  card?: string | null
  installments?: number
  /** Caja donde se cobra (con varias cajas). */
  registerId?: string | null
  /** El total que vio quien cobra: si cambió un precio mientras tanto, la venta no se registra. */
  expectedTotal?: number
}
const localDetail = (method: PaymentMethod, reference?: string, detail?: { bank?: string; last4?: string }) => {
  const d = payDetail({ method, reference, ...detail })
  if (!d.ok) throw new ApiError(400, d.error)
  return d.detail
}
/** Medios con los que se paga un pedido en la tienda online. */
export const ONLINE_METHODS: PaymentMethod[] = ['debito', 'credito', 'mercadopago']
/** Pedido que ya se pagó en la tienda: solo falta entregarlo. */
export const isPrepaid = (s: Sale) => !!s.toDeliver
/** Pedido que todavía hay que entregar: reserva sin pagar o pagado online. */
export const awaitingPickup = (s: Sale) => s.status === 'reservada' || !!s.toDeliver
const PAYMENT_IDS: PaymentMethod[] = ['efectivo', 'debito', 'credito', 'transferencia', 'mercadopago']

/** Sin costos para quien no puede verlos (cliente de la tienda, vendedor). */
function safeSale(s: Sale): Sale {
  const copy = structuredClone(s)
  if (!can(currentUser()?.role, 'costos.ver')) copy.items = copy.items.map((i) => ({ ...i, unitCost: null }))
  return copy
}

/** Cobros en curso por identificador: el mismo cobro disparado dos veces espera al primero en vez de repetirse. */
const inFlight = new Map<string, Promise<unknown>>()
function once<T>(key: string | undefined, run: () => Promise<T>): Promise<T> {
  if (!key) return run()
  const running = inFlight.get(key) as Promise<T> | undefined
  if (running) return running
  const p = run().finally(() => inFlight.delete(key))
  inFlight.set(key, p)
  return p
}

export const salesApi = {
  async list(): Promise<Sale[]> {
    if (cloud) return rpc('list_sales')
    requirePermission('ventas.ver')
    return structuredClone((await loadDb()).sales)
  },

  /**
   * Cobra una venta: valida stock, recalcula precios y descuentos, descuenta stock,
   * deja movimientos "venta" y numera el comprobante. Todo o nada.
   */
  checkout(input: CheckoutInput): Promise<Sale> {
    if (cloud) return rpc('checkout', { p: input })
    return once(input.requestId, () => localCheckout(input))
  },
  /** Anula una venta: devuelve el stock y la conserva marcada como anulada (nunca se borra). */
  async void(id: string, reason: string, registerId: string | null = null): Promise<Sale> {
    // Con varias cajas la devolución sale de la caja abierta de quien anula; sin caja elegida, la base decide (sin cajas: como antes).
    if (cloud) return rpc('sale_void', { p_id: id, p_reason: reason, ...(registerId ? { p_register: registerId } : {}) })
    requirePermission('ventas.anular')
    if (!reason.trim()) throw new ApiError(400, 'Indica el motivo de la anulación')
    const { sale, fromOther } = await changeLocal(saleTables, (db) => {
      const sale = db.sales.find((s) => s.id === id)
      if (!sale) throw new ApiError(404, 'La venta ya no existe')
      if (sale.status === 'anulada') throw new ApiError(409, 'La venta ya estaba anulada')
      if (sale.status !== 'completada') throw new ApiError(409, 'Las reservas se cancelan desde Pedidos')
      if (sale.creditFor) throw new ApiError(409, 'Una nota de crédito no se anula')
      if (sale.payments && round2(sale.payments.reduce((sum, part) => sum + part.amount, 0)) < sale.total)
        throw new ApiError(409, 'Esta venta se compensó en un cambio. Usa Cambio o devolución e indica cómo se hará el reintegro completo.')
      if (db.sales.some((x) => x.creditFor === sale.id)) throw new ApiError(409, 'Esta venta ya tuvo devoluciones: devuelve el resto desde Vender → Cambio o devolución')
      // Misma regla que la base: con cajas, la devolución sale de una caja abierta y autorizada (las de prueba no mueven plata).
      const voidSess = sale.test ? null : localSaleSession(db, registerId)
      sale.status = 'anulada'
      sale.voidedAt = new Date().toISOString()
      sale.voidReason = reason.trim()
      sale.voidSessionId = voidSess?.id ?? null
      for (const i of sale.items) {
        const p = db.products.find((x) => x.id === i.productId)
        if (!p) continue
        p.stock += i.qty
        p.updatedAt = sale.voidedAt
        db.movements.unshift({ id: uid('mov'), productId: p.id, date: sale.voidedAt, delta: i.qty, reason: 'venta', userId: currentUser()?.id, note: `Anulación ${invoiceLabel(sale)}` })
      }
      const fromOther = voidSess && voidSess.id !== sale.sessionId ? ` · devuelto desde ${db.registers.find((r) => r.id === voidSess.registerId)?.name ?? 'otra caja'} (sesión de ${voidSess.responsibleName})` : ''
      return { sale, fromOther }
    })
    await audit('Venta anulada', `${invoiceLabel(sale)} · ${formatPrice(sale.total)} · Motivo: ${sale.voidReason}${fromOther}`)
    return structuredClone(sale)
  },
}


/** Cobro en la base local (modo sin servidor). Todo o nada. */
const saleTables = ['products', 'movements', 'sales'] as const

async function localCheckout(input: CheckoutInput): Promise<Sale> {
  if (input.channel === 'mostrador') requirePermission('ventas.crear')
  await expireLocalReservations()
  const { sale, created } = await changeLocal(saleTables, (db) => {
    const before = db.sales.length
    const sale = recordCheckout(db, input)
    return { sale, created: before !== db.sales.length }
  })
  if (created && sale.couponCode && sale.status === 'completada' && !sale.test) await audit('Cupón aplicado', `${sale.couponCode} (−${sale.couponPercent}%) · ${invoiceLabel(sale)} · ${formatPrice(sale.total)}`)
  if (created) await audit(sale.status === 'reservada' ? 'Reserva online' : 'Venta', invoiceLabel(sale) + ' · ' + formatPrice(sale.total))
  return safeSale(sale)
}
function recordCheckout(db: Tables, input: CheckoutInput): Sale {
  if (input.channel === 'mostrador') requirePermission('ventas.crear')
  const prev = input.requestId ? db.sales.find((s) => s.requestId === input.requestId) : null
  if (prev) return prev
  if (!PAYMENT_IDS.includes(input.paymentMethod)) throw new ApiError(400, 'Medio de pago inválido')
  if (!input.items.length) throw new ApiError(400, 'El carrito está vacío')
  if (!input.customer.name.trim()) throw new ApiError(400, 'Escribe el nombre de quien compra')
  if (input.invoiceType === 'A' && !/^\d{11}$/.test(input.customer.doc.replace(/\D/g, ''))) throw new ApiError(400, 'Para factura A hace falta un CUIT de 11 dígitos')
  const settings = db.settings[0]
  const now = Date.now()
  // En el mostrador, con varias cajas: caja abierta y autorizada (misma regla que la base).
  const sess = input.channel === 'mostrador' ? localSaleSession(db, input.registerId) : null

  if (new Set(input.items.map((line) => line.productId)).size !== input.items.length) throw new ApiError(400, 'El carrito tiene productos repetidos')
  const items: SaleItem[] = []
  for (const line of input.items) {
    const p = db.products.find((x) => x.id === line.productId)
    if (!p) throw new ApiError(404, 'Un producto del carrito ya no existe')
    if (p.pricePending) throw new ApiError(409, 'El producto tiene precio pendiente')
    if (!Number.isInteger(line.qty) || line.qty <= 0) throw new ApiError(400, 'Cantidad inválida')
    if (line.qty > p.stock) throw new ApiError(409, `Solo quedan ${p.stock} de «${p.name}»`)
    const price = priceFor(p, db.discounts, now)
    items.push({ productId: p.id, sku: p.sku, name: p.name, qty: line.qty, unitPrice: p.price, discountPercent: price.percent, unitFinal: price.final, unitCost: p.cost })
  }
  const subtotal = round2(items.reduce((a, i) => a + i.unitPrice * i.qty, 0))
  const afterPromos = round2(items.reduce((a, i) => a + i.unitFinal * i.qty, 0))
  const coupon = input.couponCode?.trim() ? findCoupon(input.couponCode, db.discounts, now) : null
  if (input.couponCode?.trim() && !coupon) throw new ApiError(400, 'El cupón no existe o ya venció')
  if (coupon?.maxUses && couponUses(db, coupon) >= coupon.maxUses) throw new ApiError(409, 'El cupón ya se usó todas las veces permitidas')
  const couponPercent = coupon?.percent ?? 0
  const base = round2(afterPromos * (1 - couponPercent / 100))
  const q = quote(settings.cards ?? [], input.paymentMethod, input.card || null, input.installments, base)
  if (!q.ok) throw new ApiError(400, q.error)
  const reserve = input.channel === 'tienda'
  if (input.payments && reserve) throw new ApiError(400, 'El pago se registra al retirar la reserva')
  const split = input.payments && quotePayments(input.payments, base, settings.cards ?? [])
  if (split && (!split.ok || split.balance !== 0)) throw new ApiError(400, split.ok ? 'Los importes no coinciden con el total' : split.error)
  const total = split ? split.total : q.total
  const online = reserve && localOnline(settings)
  if (online && (!ONLINE_METHODS.includes(input.paymentMethod) || !/^[A-Za-z]{2,4}-[0-9]{4,12}$/.test(input.paymentReference ?? ''))) throw new ApiError(402, 'El pedido se confirma con el pago.')
  if (input.expectedTotal !== undefined && round2(input.expectedTotal) !== total)
    throw new ApiError(409, `El total cambió a ${formatPrice(total)} porque se actualizó un precio o una promoción. La venta no se registró: revisa el ticket y vuelve a cobrar.`)

  // La tienda reserva (sin número de comprobante); el mostrador cobra y numera.
  const number = reserve && !online ? 0 : nextInvoiceNumber(db.sales, input.invoiceType)
  const reservedAt = new Date().toISOString()
  const sale: Sale = {
    id: uid('vta'),
    number,
    ...(reserve && {
      reservationCode: Math.max(0, ...db.sales.map((s) => s.reservationCode ?? 0)) + 1,
      reservedAt,
      // Un pedido pagado no vence solo.
      expiresAt: online ? null : new Date(Date.parse(reservedAt) + (settings.reservationDays ?? 3) * 86_400_000).toISOString(),
    }),
    invoiceType: input.invoiceType,
    at: new Date().toISOString(),
    channel: input.channel,
    customer: { ...input.customer, name: input.customer.name.trim(), email: input.customer.email.trim() },
    items,
    subtotal,
    couponCode: coupon?.code ?? null,
    couponPercent,
    discountTotal: round2(subtotal - base),
    total,
    card: input.card || null,
    installments: q.installments,
    surcharge: split ? split.surcharge : q.surcharge,
    payments: split ? split.payments : (online || !reserve) && input.paymentReference?.trim() ? [{ method: input.paymentMethod, amount: total, card: input.card || null, installments: q.installments, surcharge: q.surcharge, ...localDetail(input.paymentMethod, input.paymentReference, input.cardDetail) }] : null,
    iva: ivaContained(total, settings.ivaRate),
    paymentMethod: input.paymentMethod,
    status: reserve && !online ? 'reservada' : 'completada',
    ...(online && { toDeliver: true }),
    test: input.test,
    userId: currentUser()?.id ?? null,
    requestId: input.requestId ?? null,
    registerId: sess?.registerId ?? null,
    sessionId: sess?.id ?? null,
  }

  for (const i of items) {
    const p = db.products.find((x) => x.id === i.productId)!
    p.stock -= i.qty
    p.updatedAt = sale.at
    db.movements.unshift({ id: uid('mov'), productId: p.id, date: sale.at, delta: -i.qty, reason: 'venta', userId: sale.userId ?? undefined, note: `${invoiceLabel(sale)}${sale.test ? ' (prueba)' : ''}` })
  }
  db.sales.unshift(sale)
  return sale
}

const nextInvoiceNumber = (sales: Sale[], type: InvoiceType, credit = false) =>
  Math.max(0, ...sales.filter((s) => s.invoiceType === type && !!s.creditFor === credit).map((s) => s.number)) + 1

export const reservationLabel = (code: number) => `Reserva R-${String(code).padStart(4, '0')}`

/** «Factura B 0001-00000012»; una reserva todavía sin cobrar se nombra por su código. */
export const invoiceLabel = (s: Pick<Sale, 'invoiceType' | 'number'> & { reservationCode?: number | null; creditFor?: string | null }) =>
  !s.number && s.reservationCode
    ? reservationLabel(s.reservationCode)
    : `${s.creditFor ? `Nota de crédito ${s.invoiceType}` : s.invoiceType === 'X' ? 'Comprobante X' : `Factura ${s.invoiceType}`} 0001-${String(s.number).padStart(8, '0')}`

/** Una reserva vencida (pasó su fecha y sigue sin retirar). */
export const isExpired = (s: Sale, now = Date.now()) => s.status === 'reservada' && !!s.expiresAt && Date.parse(s.expiresAt) <= now

function cancelReservation(db: Tables, sale: Sale, reason: string, actorId?: string) {
  const at = new Date().toISOString()
  Object.assign(sale, { status: 'cancelada', voidedAt: at, voidReason: reason })
  for (const item of sale.items) {
    const p = db.products.find((x) => x.id === item.productId)
    if (!p) continue
    p.stock += item.qty
    p.updatedAt = at
    db.movements.unshift({ id: uid('mov'), productId: p.id, date: at, delta: item.qty, reason: 'venta', userId: actorId, note: reservationLabel(sale.reservationCode!) + ' · ' + reason })
  }
}

export async function expireLocalReservations(): Promise<number> {
  if (cloud || !(await loadDb()).sales.some((sale) => isExpired(sale))) return 0
  return changeLocal([...saleTables, 'audit'], (db) => {
    const due = db.sales.filter((sale) => isExpired(sale))
    for (const sale of due) {
      cancelReservation(db, sale, 'Venció sin retirar')
      db.audit.unshift({ id: uid('a'), at: sale.voidedAt!, userId: null, userName: 'Sistema', action: 'Reserva vencida', detail: reservationLabel(sale.reservationCode!) })
    }
    if (db.audit.length > 5000) db.audit.length = 5000
    return due.length
  })
}

// ── Pedidos de la tienda (reservas) ────────────────────────────────────────────
export const ordersApi = {
  /** Reservas pendientes y las resueltas en los últimos 60 días. */
  async list(): Promise<Sale[]> {
    if (cloud) return rpc('list_reservations')
    requirePermission('pedidos.gestionar')
    await expireLocalReservations()
    const from = Date.now() - 60 * 86_400_000
    return (await loadDb()).sales
      .filter((s) => s.reservationCode && (s.status === 'reservada' || Date.parse(s.reservedAt ?? s.at) > from))
      .sort((a, b) => Date.parse(b.reservedAt ?? b.at) - Date.parse(a.reservedAt ?? a.at))
      .map(safeSale)
  },

  /** Retiró y pagó: recién ahora es venta, recibe número de comprobante y cuenta en reportes con fecha de hoy. */
  async complete(id: string, paymentMethod: PaymentMethod, card: string | null = null, installments = 1, registerId: string | null = null, payments?: PaymentPart[], single?: PaymentPart): Promise<Sale> {
    if (cloud && payments) return rpc('reservation_complete_combined', { p_id: id, p_register: registerId, p_payments: payments })
    if (cloud) return rpc('reservation_complete', { p_id: id, p_payment: paymentMethod, p_card: card, p_installments: installments, ...(registerId ? { p_register: registerId } : {}), ...(single?.reference ? { p_reference: single.reference, p_detail: { bank: single.bank, last4: single.last4 } } : {}) })
    requirePermission('pedidos.gestionar')
    if (!PAYMENT_IDS.includes(paymentMethod)) throw new ApiError(400, 'Medio de pago inválido')
    const sale = await changeLocal(['sales'], (db) => {
      const sale = db.sales.find((s) => s.id === id)
      if (!sale) throw new ApiError(404, 'La reserva ya no existe')
      if (isPrepaid(sale)) throw new ApiError(409, 'Este pedido ya está pagado: solo hay que entregarlo.')
      if (isExpired(sale)) throw new ApiError(409, 'La reserva venció. Vuelve a consultar el stock.')
      if (sale.status !== 'reservada') throw new ApiError(409, 'Esta reserva ya se resolvió')
      const pickSess = localSaleSession(db, registerId)
      sale.registerId = pickSess?.registerId ?? null
      sale.sessionId = pickSess?.id ?? null
      // El medio de pago puede cambiar al retirar: el recargo se recalcula sobre el total sin recargo.
      const q = quote(db.settings[0].cards ?? [], paymentMethod, card, installments, round2(sale.total - (sale.surcharge ?? 0)))
      if (!q.ok) throw new ApiError(400, q.error)
      const split = payments && quotePayments(payments, round2(sale.total - (sale.surcharge ?? 0)), db.settings[0].cards ?? [])
      if (split && (!split.ok || split.balance !== 0)) throw new ApiError(400, split.ok ? 'Los importes no coinciden con el total' : split.error)
      sale.payments = split ? split.payments : single?.reference ? [{ method: paymentMethod, amount: q.total, card, installments: q.installments, surcharge: q.surcharge, ...localDetail(paymentMethod, single.reference, single) }] : null
      sale.card = card
      sale.installments = q.installments
      sale.surcharge = split ? split.surcharge : q.surcharge
      sale.total = split ? split.total : q.total
      sale.iva = ivaContained(sale.total, db.settings[0].ivaRate)
      sale.number = nextInvoiceNumber(db.sales, sale.invoiceType)
      sale.status = 'completada'
      sale.at = new Date().toISOString()
      sale.paymentMethod = paymentMethod
      sale.userId = currentUser()?.id ?? null
      return sale
    })
    await audit(sale.test ? 'Reserva de prueba retirada' : 'Reserva retirada', `${reservationLabel(sale.reservationCode!)} → ${invoiceLabel(sale)} · ${formatPrice(sale.total)}`)
    return safeSale(sale)
  },

  /** Entrega un pedido pagado online: no se cobra ni entra en ninguna caja. */
  async deliver(id: string): Promise<Sale> {
    if (cloud) return rpc('reservation_deliver', { p_id: id })
    requirePermission('pedidos.gestionar')
    const sale = await changeLocal(['sales'], (db) => {
      const sale = db.sales.find((s) => s.id === id)
      if (!sale) throw new ApiError(404, 'La reserva ya no existe')
      if (!isPrepaid(sale) || sale.status !== 'completada') throw new ApiError(409, 'Este pedido ya se resolvió')
      sale.toDeliver = false
      return sale
    })
    await audit('Pedido pagado online entregado', `${reservationLabel(sale.reservationCode!)} · ${invoiceLabel(sale)}`)
    return safeSale(sale)
  },

  /** Cancela la reserva (no vino, se arrepintió, venció): el stock vuelve y queda guardada como cancelada. */
  async cancel(id: string, reason: string): Promise<Sale> {
    if (cloud) return rpc('reservation_cancel', { p_id: id, p_reason: reason })
    requirePermission('pedidos.gestionar')
    if (!reason.trim()) throw new ApiError(400, 'Indica por qué se cancela')
    const sale = await changeLocal(saleTables, (db) => {
      const sale = db.sales.find((s) => s.id === id)
      if (!sale) throw new ApiError(404, 'La reserva ya no existe')
      const paid = isPrepaid(sale) && sale.status === 'completada'
      if (sale.status !== 'reservada' && !paid) throw new ApiError(409, 'Esta reserva ya se resolvió')
      if (paid && !can(currentUser()?.role, 'ventas.anular')) throw new ApiError(403, 'El pedido está pagado: lo cancela el dueño, porque hay que devolver la plata.')
      cancelReservation(db, sale, reason.trim(), currentUser()?.id)
      // Ya era venta: queda anulada (sale de los reportes) y hay que devolver la plata.
      if (paid) Object.assign(sale, { status: 'anulada', toDeliver: false })
      return sale
    })
    await audit('Reserva cancelada', `${reservationLabel(sale.reservationCode!)} · ${sale.customer.name} · Motivo: ${sale.voidReason}${sale.payments ? ` · Estaba pagado online: devolver ${formatPrice(sale.total)}` : ''}`)
    return safeSale(sale)
  },

  async extend(id: string, days: number, reason: string): Promise<Sale> {
    if (cloud) return rpc('reservation_extend', { p_id: id, p_days: days, p_reason: reason })
    requirePermission('ventas.anular')
    if (!Number.isInteger(days) || days < 1 || days > 30 || reason.trim().length < 3)
      throw new ApiError(400, 'Indica los días adicionales (1 a 30) y el motivo.')
    const sale = await changeLocal(['sales'], (db) => {
      const sale = db.sales.find((s) => s.id === id)
      if (!sale?.expiresAt || sale.status !== 'reservada' || isExpired(sale)) throw new ApiError(409, 'Solo se puede extender una reserva vigente.')
      sale.expiresAt = new Date(Date.parse(sale.expiresAt) + days * 86_400_000).toISOString()
      return sale
    })
    await audit('Reserva extendida', reservationLabel(sale.reservationCode!) + ' · ' + days + ' días · ' + reason.trim())
    return safeSale(sale)
  },

  /** Cancela de una vez todas las reservas vencidas. Devuelve cuántas liberó. */
  async releaseExpired(): Promise<number> {
    if (cloud) return rpc('reservation_release_expired')
    requirePermission('pedidos.gestionar')
    return expireLocalReservations()
  },
}

/** Catálogo público para la tienda: solo lo necesario, sin costos ni proveedores. */
export async function publicCatalog(): Promise<{
  products: Pick<Product, 'id' | 'sku' | 'name' | 'categoryId' | 'price' | 'stock' | 'ageMin' | 'batteries' | 'brand' | 'photos' | 'seasons' | 'description' | 'features'>[]
  categories: Category[]
  seasons: Season[]
  discounts: Discount[]
}> {
  if (cloud) return rpc('public_catalog')
  await expireLocalReservations()
  const db = await loadDb()
  return {
    products: db.products
      .filter((p) => p.stock > 0 && !p.pricePending)
      .map(({ id, sku, name, categoryId, price, stock, ageMin, batteries, brand, photos, seasons, description, features }) => ({ id, sku, name, categoryId, price, stock, ageMin, batteries, brand, photos, seasons, description: description ?? '', features: features ?? [] })),
    categories: structuredClone(db.categories),
    seasons: structuredClone(db.seasons),
    discounts: db.discounts.filter((d) => d.kind !== 'cupon'),
  }
}

// ── Cambios y devoluciones ─────────────────────────────────────────────────────
export interface ExchangeInput {
  saleId: string
  /**
   * Lo que trae el cliente. condition: «apto» vuelve al stock; «danado» o «defectuoso» no (su costo es pérdida
   * o se reclama al proveedor con claim=true). restock se mantiene por compatibilidad (= condition === 'apto').
   */
  returns: { productId: string; qty: number; restock: boolean; condition?: ReturnCondition; claim?: boolean; supplierId?: string | null; damageNote?: string }[]
  /** Lo que se lleva a cambio (vacío = devolución de dinero). */
  items: { productId: string; qty: number }[]
  paymentMethod: PaymentMethod
  payments?: PaymentPart[]
  paymentReference?: string
  /** Con un solo medio: marca, banco y últimos 4 dígitos de la tarjeta. */
  card?: string | null
  cardDetail?: { bank?: string; last4?: string }
  reason?: string
  /** Identificador de la operación: repetida, devuelve lo ya registrado. */
  requestId?: string
  /** Caja donde se atiende (con varias cajas). */
  registerId?: string | null
  /** Venta de más de 180 días: el dueño la autoriza como excepción (queda registrado). */
  outOfWindow?: boolean
  authorizationId?: string
}

export type ReturnCondition = 'apto' | 'danado' | 'defectuoso'
/** Plazo habitual para cambios y devoluciones. */
export const RETURN_DAYS = 180

/** Unidades ya devueltas de cada producto de una venta. */
function returnedOf(sales: Sale[], saleId: string) {
  const out: Record<string, number> = {}
  for (const n of sales) if (n.creditFor === saleId) for (const i of n.items) out[i.productId] = (out[i.productId] ?? 0) - i.qty
  return out
}

export const returnsApi = {
  /** Ventas cobradas de los últimos 180 días por número, nombre o documento (máx. 10). */
  async search(q: string): Promise<Sale[]> {
    if (cloud) return rpc('sales_for_return', { p_q: q })
    requirePermission('ventas.devolver')
    const t = q.trim().toLowerCase()
    const digits = q.replace(/\D/g, '')
    // Un número de ticket puede ser de un solo dígito; un nombre necesita al menos 2 letras.
    // Sin escribir nada: las últimas ventas de toda la tienda.
    if (t && !digits && t.length < 2) return []
    // A ciegas: sin el dato del cliente no se listan las ventas (con sus importes se podría sumar lo esperado).
    const blind = !can(currentUser()?.role, 'caja.historial')
    if (blind && !digits && t.length < 3) return []
    const num = digits ? Number(digits.slice(-8)) : NaN
    const limit = Date.now() - RETURN_DAYS * 86_400_000
    const from = can(currentUser()?.role, 'devoluciones.excepcion') ? Date.now() - 3 * 365 * 86_400_000 : limit
    const db = await loadDb()
    return db.sales
      .filter((x) => x.status === 'completada' && !x.creditFor && Date.parse(x.at) > from)
      .filter((x) => (digits && (x.number === num || x.customer.doc === digits || x.reservationCode === Number(digits))) || (t.length >= 3 && x.items.some((i) => matches(toSearchable(i.name), t))) || (x.customer.name.toLowerCase().includes(t) && !(blind && x.customer.name.toLowerCase() === 'consumidor final')))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, 10)
      .map((x) => ({ ...safeSale(x), returned: returnedOf(db.sales, x.id), outOfWindow: Date.parse(x.at) < limit }))
  },

  /**
   * Devolución (nota de crédito con importes negativos) y, si se lleva algo, la venta nueva:
   * mismo medio de pago, así el neto es lo que paga o recibe. Todo o nada.
   */
  exchange(input: ExchangeInput): Promise<{ credit: Sale; sale: Sale | null }> {
    if (cloud) return rpc('exchange', { p: input })
    return once(input.requestId, () => localExchange(input))
  },

}

/** Cambio o devolución en la base local. */
async function localExchange(input: ExchangeInput): Promise<{ credit: Sale; sale: Sale | null }> {
  requirePermission('ventas.devolver')
  const result = await changeLocal([...saleTables, 'supplierClaims', 'teamRequests'], (db) => recordExchange(db, input))
  if (result.created) await audit(result.sale ? 'Cambio' : 'Devolución', invoiceLabel(result.credit) + ' · ' + input.reason)
  return { credit: safeSale(result.credit), sale: result.sale ? safeSale(result.sale) : null }
}

function recordExchange(db: Tables, input: ExchangeInput) {
  if (input.requestId) {
    const all = db.sales
    const done = all.find((s) => s.requestId === input.requestId)
    if (done) {
      const sold = all.find((s) => s.requestId === `${input.requestId}:venta`)
      return { credit: done, sale: sold ?? null, created: false }
    }
  }
  if (!PAYMENT_IDS.includes(input.paymentMethod)) throw new ApiError(400, 'Medio de pago inválido')
  if (!input.returns.length) throw new ApiError(400, 'Elige qué devuelve el cliente')
  const o = db.sales.find((x) => x.id === input.saleId)
  if (!o) throw new ApiError(404, 'La venta original ya no existe')
  if (o.status !== 'completada' || o.creditFor) throw new ApiError(409, 'Solo se puede devolver de una venta cobrada')
  // Misma regla que la base: motivo obligatorio y, fuera de plazo, solo el dueño la autoriza.
  if (!input.reason?.trim()) throw new ApiError(400, 'Escribe el motivo de la devolución')
  const outOfWindow = Date.parse(o.at) < Date.now() - RETURN_DAYS * 86_400_000
  const authorization = db.teamRequests.find((r) => r.id === input.authorizationId && r.status === 'aprobada'
    && r.kind === 'devolucion' && r.targetId === o.id && r.authorId === currentUser()?.id)
  if (outOfWindow && !authorization && !(input.outOfWindow && can(currentUser()?.role, 'devoluciones.excepcion')))
    throw new ApiError(403, 'La venta tiene más de 180 días: solicita autorización al dueño.')
  if (new Set(input.returns.map((line) => line.productId)).size !== input.returns.length) throw new ApiError(400, 'Hay productos repetidos en la devolución')
  const returned = returnedOf(db.sales, o.id)
  const exSess = localSaleSession(db, input.registerId)
  const items: SaleItem[] = []
  for (const line of input.returns) {
    if (!Number.isInteger(line.qty) || line.qty <= 0) throw new ApiError(400, 'Cantidad inválida')
    const it = o.items.find((i) => i.productId === line.productId)
    if (!it) throw new ApiError(400, 'Ese producto no está en la venta original')
    const left = it.qty - (returned[it.productId] ?? 0)
    if (line.qty > left) throw new ApiError(409, `De «${it.name}» se pueden devolver ${left}`)
    const condition: ReturnCondition = line.condition ?? (line.restock ? 'apto' : 'danado')
    if (!['apto', 'danado', 'defectuoso'].includes(condition)) throw new ApiError(400, 'Estado del producto devuelto inválido')
    const damageNote = condition === 'apto' ? undefined : line.damageNote?.trim().slice(0, 300) || undefined
    items.push({ ...it, qty: -line.qty, restock: condition === 'apto', condition, damageNote, unitCost: condition === 'apto' ? it.unitCost : 0 })
  }
  // Reclamos al proveedor por lo devuelto dañado o defectuoso: se validan antes de guardar nada.
  const claims = input.returns
    .filter((l) => l.claim && (l.condition === 'danado' || l.condition === 'defectuoso'))
    .map((l) => {
      const p = db.products.find((x) => x.id === l.productId)
      const sp = db.suppliers.find((x) => x.id === (l.supplierId || p?.supplierId))
      if (!sp) throw new ApiError(400, `Elige a qué proveedor se le reclama «${p?.name ?? 'el producto'}»`)
      if ((l.damageNote ?? '').trim().length < 3) throw new ApiError(400, `Marca qué daño tiene «${p?.name ?? 'el producto'}» para reclamarlo`)
      return { l, p, sp }
    })
  const sub = round2(-items.reduce((a, i) => a + i.unitPrice * i.qty, 0))
  const tot = round2(round2(-items.reduce((a, i) => a + i.unitFinal * i.qty, 0)) * (1 - o.couponPercent / 100))
  const credit: Sale = {
    id: uid('nc'),
    number: nextInvoiceNumber(db.sales, o.invoiceType, true),
    invoiceType: o.invoiceType,
    at: new Date().toISOString(),
    channel: 'mostrador',
    customer: o.customer,
    items,
    subtotal: -sub,
    couponCode: o.couponCode,
    couponPercent: o.couponPercent,
    discountTotal: -round2(sub - tot),
    total: -tot,
    iva: -ivaContained(tot, db.settings[0].ivaRate),
    paymentMethod: input.paymentMethod,
    status: 'completada',
    test: o.test,
    userId: currentUser()?.id ?? null,
    creditFor: o.id,
    creditForLabel: invoiceLabel(o),
    voidReason: input.reason?.trim() || undefined,
    requestId: input.requestId ?? null,
    registerId: exSess?.registerId ?? null,
    sessionId: exSess?.id ?? null,
  }
  for (const i of items) {
    if (!i.restock) continue
    const p = db.products.find((x) => x.id === i.productId)
    if (!p) continue
    p.stock -= i.qty
    p.updatedAt = credit.at
    db.movements.unshift({ id: uid('mov'), productId: p.id, date: credit.at, delta: -i.qty, reason: 'venta', userId: credit.userId ?? undefined, note: `Devolución ${invoiceLabel(credit)}` })
  }
  db.sales.unshift(credit)
  for (const { l, p, sp } of claims)
    db.supplierClaims.unshift({
      id: uid('rcl'), supplierId: sp.id, supplierName: sp.name, productId: l.productId, productName: p?.name ?? l.productId, qty: l.qty, unitCost: p?.cost ?? null,
      request: can(currentUser()?.role, 'proveedores.gestionar') ? 'cambio' : 'sin definir', note: `${l.damageNote!.trim()} · devuelto por un cliente (${invoiceLabel(credit)}): ${input.reason!.trim()}`.slice(0, 300), stockDiscounted: false,
      status: 'pendiente', resolution: '', createdAt: credit.at, userName: currentUser()?.name ?? 'Usuario', resolvedAt: null, resolvedByName: null,
      receptionId: null, creditSaleId: credit.id,
    })
  const sale = input.items.length
    ? recordCheckout(db, { channel: 'mostrador', items: input.items, customer: o.customer, paymentMethod: input.paymentMethod, invoiceType: o.invoiceType, test: o.test, requestId: input.requestId && input.requestId + ':venta', registerId: input.registerId })
    : null
  const net = round2((sale?.total ?? 0) - tot)
  if (net < 0 && !o.test) {
    const back = input.payments ?? [{ method: input.paymentMethod, amount: -net }]
    const credits = db.sales.filter((s) => s.creditFor === o.id && s.id !== credit.id)
    /** Plata que salió con una nota de crédito: lo devuelto menos lo que se llevó a cambio. */
    const cashOut = (c: Sale) => Math.max(0, -c.total - (db.sales.find((s) => c.requestId && s.requestId === c.requestId + ':venta')?.total ?? 0))
    const sum = (list: Sale[]) => list.filter((s) => !s.refundAuthorized).reduce((a, s) => a + cashOut(s), 0)
    if (!authorization && !can(currentUser()?.role, 'devoluciones.excepcion')) {
      const limit = db.settings[0].approvalLimit ?? 50000
      if (round2(-net + sum(credits)) > limit) throw new ApiError(403, `Devolver más de ${formatPrice(limit)} de una venta necesita la autorización del dueño.`)
      // El mismo tope para todo el turno: varias devoluciones chicas no lo esquivan. Sin cajas, el día.
      const turn = db.sales.filter((s) => s.creditFor && !s.test && s.id !== credit.id && s.userId === currentUser()?.id && (exSess ? s.sessionId === exSess.id : s.at >= todayStart()))
      if (round2(-net + sum(turn)) > limit) throw new ApiError(403, `Con esta, las devoluciones del turno pasan de ${formatPrice(limit)}: necesita la autorización del dueño.`)
      // Por el mismo medio y hasta lo que se pagó con él. Una venta que salió de un cambio no dice con qué se pagó en realidad.
      const paid = (m: PaymentMethod) => round2(paymentEntries(o).filter((p) => p.method === m).reduce((a, p) => a + p.amount, 0)
        - credits.reduce((a, c) => a + (c.payments ? paymentEntries(c).filter((p) => p.method === m).reduce((b, p) => b + Math.abs(p.amount), 0) : c.paymentMethod === m ? cashOut(c) : 0), 0))
      if (o.requestId?.endsWith(':venta') || back.some((p) => p.amount > paid(p.method))) throw new ApiError(403, 'Devolver por un medio distinto al que se pagó necesita la autorización del dueño.')
    }
    if (exSess && exSess.responsibleId !== currentUser()?.id && !can(currentUser()?.role, 'cajas.gestionar') && back.some((p) => p.method === 'efectivo'))
      throw new ApiError(403, `El efectivo lo devuelve ${exSess.responsibleName}, responsable del turno, o el dueño.`)
  }
  if (input.payments || input.paymentReference?.trim()) {
    const split = input.payments && quotePayments(input.payments, Math.abs(net), [], true)
    if (split && (!split.ok || split.balance !== 0)) throw new ApiError(400, split.ok ? 'El reparto no coincide con la diferencia' : split.error)
    const parts = split ? split.payments : [{ method: input.paymentMethod, amount: Math.abs(net), card: input.card || null, ...localDetail(input.paymentMethod, input.paymentReference, input.cardDetail) }]
    credit.payments = net < 0 ? parts : []
    if (sale) sale.payments = net > 0 ? parts : []
  }
  if (authorization) credit.refundAuthorized = true
  if (authorization) Object.assign(authorization, { status: 'resuelta', resolvedAt: credit.at, resolution: (authorization.resolution ?? '') + ' · Utilizada en ' + invoiceLabel(credit) })
  return { credit, sale, created: true }
}

// ── Cierre de caja ─────────────────────────────────────────────────────────────
/** Comienzo del día de hoy (hora local), para el primer turno si nunca se cerró la caja. */
const todayStart = () => {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString()
}

function localCashStatus(db: Awaited<ReturnType<typeof loadDb>>): CashStatus {
  const last = [...db.closings].sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt))[0]
  const from = last?.closedAt ?? todayStart()
  const to = new Date().toISOString()
  const inP = (t?: string) => !!t && t >= from && t < to
  const map = new Map<PaymentMethod, CashMethodTotal>()
  const row = (m: PaymentMethod) => map.get(m) ?? (map.set(m, { method: m, amount: 0, sales: 0, refunds: 0, voids: 0 }), map.get(m)!)
  let salesCount = 0
  let refundsCount = 0
  for (const x of db.sales) {
    if (x.test) continue
    if (x.status === 'completada' && inP(x.at)) {
      if (x.creditFor) refundsCount++
      else salesCount++
      for (const part of paymentEntries(x)) {
        const r = row(part.method)
        r.amount = round2(r.amount + part.amount)
        if (x.creditFor) r.refunds++
        else r.sales++
      }
    } else if (x.status === 'anulada' && inP(x.voidedAt) && x.at < from) {
      for (const part of paymentEntries(x)) {
        const r = row(part.method)
        r.amount = round2(r.amount - part.amount)
        r.voids++
      }
    }
  }
  const byMethod = [...map.values()].sort((a, b) => a.method.localeCompare(b.method))
  return { from, to, salesCount, refundsCount, openingCash: 0, byMethod, cashNet: map.get('efectivo')?.amount ?? 0, lastClosedBy: last?.userName ?? null }
}

export const cashApi = {
  /** Turno abierto: lo que entró y salió por medio de pago desde el último cierre. */
  async status(): Promise<CashStatus> {
    if (cloud) return rpc('cash_status')
    requirePermission('caja.cerrar')
    return localCashStatus(await loadDb())
  },

  /** Cierra el turno: lo esperado, lo contado y la diferencia. */
  async close(counted: number, note: string): Promise<CashClosing> {
    if (cloud) return rpc('cash_close', { p_opening: 0, p_counted: counted, p_kept: 0, p_note: note })
    requirePermission('caja.cerrar')
    if (!(counted >= 0)) throw new ApiError(400, 'Escribe cuánto efectivo contaste')
    const db = await loadDb()
    if (db.registers.some((r) => r.active)) throw new ApiError(409, 'La tienda trabaja con cajas: cierra cada caja desde Mostrador → Caja (actualiza la página).')
    const st = localCashStatus(db)
    const full = can(currentUser()?.role, 'caja.historial')
    const expected = round2(st.cashNet ?? 0)
    const noteProblem = full && cashNoteProblem(round2(counted - expected), note)
    if (noteProblem) throw new ApiError(400, noteProblem)
    const c: CashClosing = {
      id: uid('caja'),
      openedAt: st.from,
      closedAt: st.to,
      userId: currentUser()?.id ?? null,
      userName: currentUser()?.name ?? 'Usuario',
      openingCash: 0,
      byMethod: st.byMethod,
      salesCount: st.salesCount ?? 0,
      refundsCount: st.refundsCount ?? 0,
      expectedCash: expected,
      countedCash: round2(counted),
      difference: round2(counted - expected),
      keptCash: 0,
      note: note.trim(),
    }
    db.closings.unshift(c)
    await save('closings')
    const d = c.difference
    await audit('Cierre de caja', `Esperado ${formatPrice(c.expectedCash)} · contado ${formatPrice(c.countedCash)} · ${d === 0 ? 'sin diferencia' : d > 0 ? `sobran ${formatPrice(d)}` : `faltan ${formatPrice(-d)}`}`)
    return structuredClone(c)
  },

  /** Explica la diferencia de un cierre a ciegas propio, una sola vez (0025). */
  async explain(id: string, note: string): Promise<CashClosing> {
    if (cloud) return rpc('cash_explain', { p_id: id, p_note: note })
    requirePermission('caja.cerrar')
    if (note.trim().length < 3) throw new ApiError(400, 'Escribe qué pasó')
    const c = (await loadDb()).closings.find((x) => x.id === id)
    if (!c) throw new ApiError(404, 'Ese cierre no existe')
    if (c.userId !== currentUser()?.id) throw new ApiError(403, 'Lo explica quien cerró la caja.')
    if (c.note) throw new ApiError(409, 'Ese cierre ya tiene una nota')
    c.note = note.trim().slice(0, 200)
    await save('closings')
    await audit('Diferencia de caja explicada', c.note)
    return structuredClone(c)
  },

  async list(): Promise<CashClosing[]> {
    if (cloud) return rpc('list_cash_closings')
    requirePermission('caja.historial')
    return structuredClone((await loadDb()).closings.slice(0, 200))
  },
}
