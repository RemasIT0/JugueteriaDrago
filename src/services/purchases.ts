/**
 * Compras: lo que el dueño encarga a un proveedor. Queda «en camino» y al repositor le llega como lista para recibir.
 * En la nube las reglas las garantiza la base (0016); en modo local se aplican las mismas aquí.
 */
import { can } from '@/lib/permissions'
import { uid } from '@/lib/format'
import { round2 } from '@/lib/pricing'
import type { Purchase, Reception } from '@/types'
import { audit } from './audit'
import { requirePermission } from './auth'
import { ApiError } from './http'
import { changeLocal, loadDb, type Tables } from './localDb'
import { auditReception, createReception, receptionLabel, receptionTables } from './receptions'
import { currentUser } from './session'
import { cloud, rpc } from './supabase'

export interface PurchaseInput {
  requestId: string
  supplierId: string
  note: string
  /** AAAA-MM-DD o null. */
  expectedOn: string | null
  items: { productId: string; qty: number; cost: number | null }[]
}
export interface PurchaseReceiveInput {
  requestId: string
  purchaseId: string
  reference: string
  note: string
  /** arrived: lo que llegó en total (incluye lo dañado). */
  items: { productId: string; arrived: number; damaged: number; damageNote: string }[]
  /** Llegó más de lo pedido y se acepta: la compra pasa a lo que realmente vino. */
  acceptExtra?: boolean
}

export const purchaseLabel = (n: number) => `C-${String(n).padStart(4, '0')}`
export const purchaseOpen = (c: Purchase) => c.status === 'en camino' || c.status === 'parcial'
export const purchaseRemaining = (i: Purchase['items'][number]) => Math.max(0, i.qty - (i.arrived ?? 0))

/** Se esperaba antes de hoy y todavía falta algo. */
export const purchaseLate = (c: Purchase) => purchaseOpen(c) && !!c.expectedOn && c.expectedOn < new Date().toLocaleDateString('sv-SE')
/** Lo comprado: abierta, lo pedido; cerrada, lo que llegó (las de antes de 0018 no lo anotaban: vale lo pedido). */
export const purchaseTotal = (c: Purchase) => {
  const received = c.items.some((i) => (i.arrived ?? 0) > 0)
  const byOrder = purchaseOpen(c) || (c.status === 'recibida' && !received)
  return c.items.reduce((a, i) => a + (byOrder ? i.qty : (i.arrived ?? 0)) * (i.cost ?? 0), 0)
}

function purchaseItems(db: Tables, items: PurchaseInput['items']): Purchase['items'] {
  if (!items.length) throw new ApiError(400, 'Agrega al menos un producto')
  return items.map((i, n) => {
    const p = db.products.find((x) => x.id === i.productId)
    if (!p) throw new ApiError(404, 'Un producto de la compra ya no existe')
    if (!Number.isInteger(i.qty) || i.qty < 1 || i.qty > 9999) throw new ApiError(400, 'Las cantidades van de 1 a 9.999')
    if (i.cost !== null && (!Number.isFinite(i.cost) || i.cost < 0 || i.cost >= 10_000_000_000)) throw new ApiError(400, 'El costo debe ser un importe válido')
    if (items.findIndex((x) => x.productId === i.productId) !== n) throw new ApiError(400, `«${p.name}» está dos veces`)
    return { productId: p.id, productName: p.name, sku: p.sku, qty: i.qty, cost: i.cost === null ? null : round2(i.cost), arrived: 0, damaged: 0 }
  })
}

const view = (c: Purchase, db: Tables): Purchase => {
  const costs = can(currentUser()?.role, 'costos.ver')
  return { ...structuredClone(c), items: c.items.map((i) => ({ ...i, cost: costs ? i.cost : null })),
    receptions: db.receptions.filter((r) => r.purchaseId === c.id).map(({ id, number, reference, at }) => ({ id, number, reference, at })) }
}

export const purchasesApi = {
  async list(): Promise<Purchase[]> {
    if (cloud) return rpc('purchases_list')
    requirePermission('productos.reponer')
    const db = await loadDb()
    return [...db.purchases].sort((a, b) => Number(purchaseOpen(b)) - Number(purchaseOpen(a)) || b.at.localeCompare(a.at)).map((c) => view(c, db))
  },

  async total(from: number, to: number): Promise<number> {
    if (cloud) return Number(await rpc('purchases_total', { p_from: new Date(from).toISOString(), p_to: new Date(to).toISOString() }))
    requirePermission('costos.ver')
    return (await loadDb()).purchases
      .filter((c) => Date.parse(c.at) >= from && Date.parse(c.at) < to)
      .reduce((a, c) => a + purchaseTotal(c), 0)
  },

  async create(input: PurchaseInput): Promise<Purchase> {
    if (cloud) return rpc('purchase_create', { p: input })
    requirePermission('compras.gestionar')
    const result = await changeLocal(['purchases'], (db) => {
      const done = db.purchases.find((c) => c.requestId === input.requestId)
      if (done) return { purchase: view(done, db), created: false }
      const sp = db.suppliers.find((s) => s.id === input.supplierId)
      if (!sp) throw new ApiError(400, 'Elige a qué proveedor le compras')
      const items = purchaseItems(db, input.items)
    const at = new Date().toISOString()
    const userName = currentUser()?.name ?? 'Usuario'
    const c: Purchase = {
      id: uid('com'), number: db.purchases.reduce((a, x) => Math.max(a, x.number), 0) + 1, supplierId: sp.id, supplierName: sp.name,
      note: input.note.trim().slice(0, 300), status: 'en camino', userName, at, closedAt: null, expectedOn: input.expectedOn, requestId: input.requestId, items,
    }
    db.purchases.unshift(c)
    return { purchase: view(c, db), created: true }
    })
    const c = result.purchase
    if (result.created) await audit('Compra registrada', purchaseLabel(c.number) + ' · ' + c.supplierName)
    return c
  },

  /** Corregir una compra de la que todavía no llegó nada. */
  async update(id: string, input: Pick<PurchaseInput, 'note' | 'expectedOn' | 'items'>): Promise<Purchase> {
    if (cloud) return rpc('purchase_update', { p: { purchaseId: id, ...input } })
    requirePermission('compras.gestionar')
    const c = await changeLocal(['purchases'], (db) => {
      const c = db.purchases.find((x) => x.id === id)
      if (!c) throw new ApiError(404, 'La compra ya no existe')
      if (c.status !== 'en camino') throw new ApiError(409, 'Esa compra ya empezó a recibirse o se cerró: no se puede cambiar')
      Object.assign(c, { items: purchaseItems(db, input.items), note: input.note.trim().slice(0, 300), expectedOn: input.expectedOn })
      return view(c, db)
    })
    await audit('Compra modificada', purchaseLabel(c.number) + ' · ' + c.supplierName)
    return c
  },

  async cancel(id: string, reason: string): Promise<void> {
    if (cloud) return void (await rpc('purchase_cancel', { p_id: id, p_reason: reason }))
    requirePermission('compras.gestionar')
    if (!reason.trim()) throw new ApiError(400, 'Escribe por qué se cancela')
    const c = await changeLocal(['purchases', 'receptions'], (db) => {
      const c = db.purchases.find((x) => x.id === id)
      if (!c) throw new ApiError(404, 'La compra ya no existe')
      if (!purchaseOpen(c)) throw new ApiError(409, 'Esa compra ya se cerró')
      // Si ya llegó algo, lo recibido se sigue contando como comprado: solo se cierra el saldo.
      const some = c.items.some((i) => (i.arrived ?? 0) > 0)
      Object.assign(c, { status: some ? 'recibida' : 'cancelada', closedAt: new Date().toISOString(), note: [c.note, (some ? 'saldo cancelado: ' : 'cancelada: ') + reason.trim()].filter(Boolean).join(' · ').slice(0, 300) })
      for (const r of db.receptions.filter((r) => r.purchaseId === c.id)) {
        for (const item of r.items.filter((i) => i.pending > i.pendingSettled)) {
          item.pendingSettled = item.pending
          item.pendingNote = 'Saldo cancelado: ' + reason.trim()
        }
      }
      return c
    })
    await audit(c.status === 'recibida' ? 'Saldo de compra cancelado' : 'Compra cancelada', purchaseLabel(c.number) + ' · ' + reason.trim())
  },

  /** Lo bueno entra al stock, lo dañado se informa al dueño y lo que falta se calcula solo. */
  async receive(input: PurchaseReceiveInput): Promise<Reception> {
    if (cloud) return rpc('purchase_receive', { p: input })
    requirePermission('productos.reponer')
    const result = await changeLocal([...receptionTables, 'purchases', 'priceChanges'], (db) => {
      const done = db.receptions.find((r) => r.requestId === input.requestId)
      if (done) {
        if (done.purchaseId !== input.purchaseId) throw new ApiError(409, 'Ese identificador pertenece a otra recepción')
        return { reception: structuredClone(done), created: false }
      }
      const c = db.purchases.find((x) => x.id === input.purchaseId)
      if (!c) throw new ApiError(404, 'La compra ya no existe')
      if (!purchaseOpen(c)) throw new ApiError(409, 'Esa compra ya se recibió o se canceló')
      if (!c.supplierId) throw new ApiError(409, 'El proveedor de esa compra ya no existe')
      if (!input.requestId.trim() || input.requestId.length > 80) throw new ApiError(400, 'Identificador de recepción inválido')
      const delivered = new Map(input.items.map((line) => [line.productId, line]))
      if (delivered.size !== input.items.length || input.items.some((i) => !c.items.some((x) => x.productId === i.productId)))
        throw new ApiError(400, 'Hay un producto repetido o ajeno a esta compra')
      if (input.reference.trim() && db.receptions.some((r) => r.purchaseId === c.id && r.reference === input.reference.trim()))
        throw new ApiError(409, 'Ya se registró este remito para la compra')
      if (input.acceptExtra) {
        const extra: string[] = []
        for (const i of c.items) {
          const came = (i.arrived ?? 0) + (delivered.get(i.productId)?.arrived ?? 0)
          if (came <= i.qty) continue
          if (came > 9999) throw new ApiError(400, 'Las cantidades van de 1 a 9.999')
          extra.push(`${came - i.qty}× ${i.productName}`)
          i.qty = came
        }
        if (extra.length) c.note = [c.note, 'llegaron de más: ' + extra.join(', ')].filter(Boolean).join(' · ').slice(0, 300)
      }
      const items = c.items.flatMap((i) => {
        const line = delivered.get(i.productId)
        const arrived = line?.arrived ?? 0
        const damaged = line?.damaged ?? 0
        const remaining = purchaseRemaining(i)
        if (!Number.isInteger(arrived) || !Number.isInteger(damaged) || arrived < 0 || arrived > remaining || damaged < 0 || damaged > arrived)
          throw new ApiError(400, 'Revisa lo recibido y dañado de «' + i.productName + '». Pendientes: ' + remaining)
        return remaining ? [{ productId: i.productId, ok: arrived - damaged, damaged, pending: remaining - arrived, damageNote: line?.damageNote ?? '', settlePending: false }] : []
      })
      if (!items.some((i) => i.ok || i.damaged)) throw new ApiError(400, 'Anota al menos una unidad recibida')
      const rec = createReception(db, { requestId: input.requestId, supplierId: c.supplierId, reference: input.reference, note: input.note, request: 'sin definir', items }, c.id)
      for (const previous of db.receptions.filter((r) => r.purchaseId === c.id && r.id !== rec.id)) {
        for (const item of previous.items.filter((i) => i.pending > i.pendingSettled)) {
          item.pendingSettled = item.pending
          item.pendingNote = 'Saldo actualizado en ' + receptionLabel(rec.number)
        }
      }
      for (const line of items) {
        const item = c.items.find((i) => i.productId === line.productId)!
        item.arrived = (item.arrived ?? 0) + line.ok + line.damaged
        item.damaged = (item.damaged ?? 0) + line.damaged
        const product = db.products.find((p) => p.id === line.productId)!
        const claimId = rec.items.find((i) => i.productId === line.productId)?.claimId
        const claim = db.supplierClaims.find((x) => x.id === claimId)
        if (claim) claim.unitCost = item.cost
        if (!line.ok || item.cost === null || item.cost === product.cost) continue
        db.priceChanges.unshift({ productId: product.id, at: rec.at, oldPrice: product.price, newPrice: product.price, oldCost: product.cost, newCost: item.cost, userName: rec.userName, note: 'Recepción ' + receptionLabel(rec.number) })
        product.cost = item.cost
      }
      c.status = c.items.some((i) => purchaseRemaining(i) > 0) ? 'parcial' : 'recibida'
      c.closedAt = c.status === 'recibida' ? rec.at : null
      return { reception: rec, created: true }
    })
    if (result.created) await auditReception(result.reception)
    return result.reception
  },
}
