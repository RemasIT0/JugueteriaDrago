/**
 * Compras: lo que el dueño encarga a un proveedor. Queda «en camino» y al repositor le llega como lista para recibir.
 * En la nube las reglas las garantiza la base (0016); en modo local se aplican las mismas aquí.
 */
import { can } from '@/lib/permissions'
import { formatPrice, uid } from '@/lib/format'
import { round2 } from '@/lib/pricing'
import type { Purchase, Reception } from '@/types'
import { audit } from './audit'
import { requirePermission } from './auth'
import { ApiError } from './http'
import { loadDb, save } from './localDb'
import { receptionsApi } from './receptions'
import { currentUser } from './session'
import { cloud, rpc } from './supabase'

export interface PurchaseInput {
  requestId: string
  supplierId: string
  note: string
  items: { productId: string; qty: number; cost: number }[]
}
export interface PurchaseReceiveInput {
  requestId: string
  purchaseId: string
  reference: string
  note: string
  /** arrived: lo que llegó en total (incluye lo dañado). */
  items: { productId: string; arrived: number; damaged: number; damageNote: string }[]
}

export const purchaseLabel = (n: number) => `C-${String(n).padStart(4, '0')}`
const view = (c: Purchase): Purchase => {
  const costs = can(currentUser()?.role, 'costos.ver')
  return { ...structuredClone(c), items: c.items.map((i) => ({ ...i, cost: costs ? i.cost : null })) }
}

export const purchasesApi = {
  async list(): Promise<Purchase[]> {
    if (cloud) return rpc('purchases_list')
    requirePermission('productos.reponer')
    const all = (await loadDb()).purchases
    return [...all].sort((a, b) => Number(b.status === 'en camino') - Number(a.status === 'en camino') || b.at.localeCompare(a.at)).map(view)
  },

  async total(from: number, to: number): Promise<number> {
    if (cloud) return Number(await rpc('purchases_total', { p_from: new Date(from).toISOString(), p_to: new Date(to).toISOString() }))
    requirePermission('costos.ver')
    return (await loadDb()).purchases
      .filter((c) => c.status !== 'cancelada' && Date.parse(c.at) >= from && Date.parse(c.at) < to)
      .reduce((a, c) => a + c.items.reduce((b, i) => b + i.qty * (i.cost ?? 0), 0), 0)
  },

  async create(input: PurchaseInput): Promise<Purchase> {
    if (cloud) return rpc('purchase_create', { p: input })
    requirePermission('compras.gestionar')
    const db = await loadDb()
    const done = db.purchases.find((c) => c.requestId === input.requestId)
    if (done) return view(done)
    const sp = db.suppliers.find((s) => s.id === input.supplierId)
    if (!sp) throw new ApiError(400, 'Elige a qué proveedor le compras')
    if (!input.items.length) throw new ApiError(400, 'Agrega al menos un producto')
    const lines = input.items.map((i, n) => {
      const p = db.products.find((x) => x.id === i.productId)
      if (!p) throw new ApiError(404, 'Un producto de la compra ya no existe')
      if (!Number.isInteger(i.qty) || i.qty < 1 || i.qty > 9999) throw new ApiError(400, 'Las cantidades van de 1 a 9.999')
      if (!(i.cost >= 0)) throw new ApiError(400, 'Escribe el costo de cada producto (puede ser 0)')
      if (input.items.findIndex((x) => x.productId === i.productId) !== n) throw new ApiError(400, `«${p.name}» está dos veces`)
      return { p, qty: i.qty, cost: round2(i.cost) }
    })
    const at = new Date().toISOString()
    const userName = currentUser()?.name ?? 'Usuario'
    const c: Purchase = {
      id: uid('com'), number: db.purchases.reduce((a, x) => Math.max(a, x.number), 0) + 1, supplierId: sp.id, supplierName: sp.name,
      note: input.note.trim().slice(0, 300), status: 'en camino', userName, at, closedAt: null, requestId: input.requestId,
      items: lines.map(({ p, qty, cost }) => ({ productId: p.id, productName: p.name, sku: p.sku, qty, cost })),
    }
    for (const { p, cost } of lines) {
      if (!cost || cost === p.cost) continue
      db.priceChanges.unshift({ productId: p.id, at, oldPrice: p.price, newPrice: p.price, oldCost: p.cost, newCost: cost, userName, note: `Compra ${purchaseLabel(c.number)}` })
      p.cost = cost
      p.updatedAt = at
    }
    db.purchases.unshift(c)
    await Promise.all([save('purchases'), save('products'), save('priceChanges')])
    await audit('Compra registrada', `${purchaseLabel(c.number)} · ${sp.name} · ${lines.reduce((a, l) => a + l.qty, 0)} u · ${formatPrice(lines.reduce((a, l) => a + l.qty * l.cost, 0))}`)
    return view(c)
  },

  async cancel(id: string, reason: string): Promise<void> {
    if (cloud) return void (await rpc('purchase_cancel', { p_id: id, p_reason: reason }))
    requirePermission('compras.gestionar')
    if (!reason.trim()) throw new ApiError(400, 'Escribe por qué se cancela')
    const c = (await loadDb()).purchases.find((x) => x.id === id)
    if (!c) throw new ApiError(404, 'La compra ya no existe')
    if (c.status !== 'en camino') throw new ApiError(409, 'Esa compra ya se cerró')
    Object.assign(c, { status: 'cancelada', closedAt: new Date().toISOString(), note: [c.note, `cancelada: ${reason.trim()}`].filter(Boolean).join(' · ').slice(0, 300) })
    await save('purchases')
    await audit('Compra cancelada', `${purchaseLabel(c.number)} · ${c.supplierName} · ${reason.trim()}`)
  },

  /** Lo bueno entra al stock, lo dañado se informa al dueño y lo que falta se calcula solo. */
  async receive(input: PurchaseReceiveInput): Promise<Reception> {
    if (cloud) return rpc('purchase_receive', { p: input })
    requirePermission('productos.reponer')
    const db = await loadDb()
    const done = db.receptions.find((r) => r.requestId === input.requestId)
    if (done) return structuredClone(done)
    const c = db.purchases.find((x) => x.id === input.purchaseId)
    if (!c) throw new ApiError(404, 'La compra ya no existe')
    if (c.status !== 'en camino') throw new ApiError(409, 'Esa compra ya se recibió o se canceló')
    if (!c.supplierId) throw new ApiError(409, 'El proveedor de esa compra ya no existe')
    if (input.items.some((i) => !c.items.some((x) => x.productId === i.productId))) throw new ApiError(400, 'Hay un producto que no está en esa compra')
    const items = c.items.map((i) => {
      const l = input.items.find((x) => x.productId === i.productId)
      const arrived = l?.arrived ?? 0
      const damaged = l?.damaged ?? 0
      if (damaged < 0 || damaged > arrived) throw new ApiError(400, `«${i.productName}»: los dañados no pueden ser más que los que llegaron`)
      return { productId: i.productId, ok: arrived - damaged, damaged, pending: Math.max(0, i.qty - arrived), damageNote: l?.damageNote ?? '', settlePending: false }
    })
    const rec = await receptionsApi.create({ requestId: input.requestId, supplierId: c.supplierId, reference: input.reference, note: input.note, request: 'sin definir', items })
    Object.assign(c, { status: 'recibida', closedAt: rec.at })
    await save('purchases')
    return rec
  },
}
