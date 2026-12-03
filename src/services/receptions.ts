/**
 * Recepción de mercadería: lo que llegó bien entra al stock, lo dañado queda como reclamo al proveedor
 * (nunca al stock vendible) y lo que faltó queda pendiente. En la nube lo garantiza la base (0014) en una
 * sola transacción; en modo local se aplican las mismas reglas aquí, sin guardar nada si algo falla.
 */
import { can } from '@/lib/permissions'
import { uid } from '@/lib/format'
import type { PendingReception, Reception, ReceptionItem, SupplierClaim } from '@/types'
import { audit } from './audit'
import { requirePermission } from './auth'
import { ApiError } from './http'
import { changeLocal, loadDb, save, type Tables } from './localDb'
import { currentUser } from './session'
import { cloud, rpc } from './supabase'

export interface ReceptionLineInput {
  productId: string
  ok: number
  damaged: number
  pending: number
  damageNote: string
  /** Lo que llega ahora completa faltantes anteriores de este proveedor y producto. */
  settlePending: boolean
}

export interface ReceptionInput {
  /** Identificador del borrador: si se envía dos veces, devuelve la recepción ya guardada. */
  requestId: string
  supplierId: string
  reference: string
  note: string
  request: SupplierClaim['request']
  items: ReceptionLineInput[]
}

export const receptionLabel = (n: number) => `R-${String(n).padStart(4, '0')}`
const int = (n: number) => Number.isInteger(n) && n >= 0 && n <= 9999

export const receptionTables = ['products', 'movements', 'supplierClaims', 'receptions'] as const

export function createReception(db: Tables, input: ReceptionInput, purchaseId?: string): Reception {
  const done = db.receptions.find((r) => r.requestId === input.requestId)
  if (done) return structuredClone(done)
  const sp = db.suppliers.find((s) => s.id === input.supplierId)
  if (!sp) throw new ApiError(400, 'Elige de qué proveedor es la entrega')
  if (input.request !== 'cambio' && input.request !== 'reembolso' && input.request !== 'sin definir') throw new ApiError(400, 'Elige si pides cambio o reembolso por lo dañado')
  if (!input.items.length) throw new ApiError(400, 'Agrega al menos un producto a la recepción')

  // Primero se valida todo; recién después se toca algo (todo o nada, como en la base).
  const lines = input.items.map((l) => {
    if (!int(l.ok) || !int(l.damaged) || !int(l.pending)) throw new ApiError(400, 'Las cantidades tienen que ser números enteros entre 0 y 9.999')
    if (l.ok + l.damaged + l.pending === 0) throw new ApiError(400, 'Cada producto necesita al menos una unidad (buena, dañada o faltante)')
    const p = db.products.find((x) => x.id === l.productId)
    if (!p) throw new ApiError(404, 'Un producto de la recepción ya no existe')
    if (l.damaged > 0 && l.damageNote.trim().length < 3) throw new ApiError(400, `Cuenta qué daño tiene «${p.name}»`)
    return { l, p }
  })

  const at = new Date().toISOString()
  const me = currentUser()
  const number = db.receptions.reduce((a, r) => Math.max(a, r.number), 0) + 1
  const label = receptionLabel(number)
  const reference = input.reference.trim().slice(0, 60)
  const rec: Reception & { requestId: string } = {
    id: uid('rec'), number, supplierId: sp.id, supplierName: sp.name, reference, note: input.note.trim().slice(0, 300),
    userName: me?.name ?? 'Usuario', at, items: [], requestId: input.requestId, purchaseId,
  }
  let nextItem = db.receptions.reduce((a, r) => Math.max(a, ...r.items.map((i) => i.id)), 0) + 1
  for (const { l, p } of lines) {
    if (l.ok > 0) {
      p.stock += l.ok
      p.updatedAt = at
      p.supplierId = p.supplierId ?? sp.id
      db.movements.unshift({ id: uid('mov'), productId: p.id, date: at, delta: l.ok, reason: 'ingreso', userId: me?.id, note: `Recepción ${label} · ${sp.name}${reference ? ` · remito ${reference}` : ''}` })
    }
    let claimId: string | null = null
    if (l.damaged > 0) {
      const c: SupplierClaim = {
        id: uid('rcl'), supplierId: sp.id, supplierName: sp.name, productId: p.id, productName: p.name, qty: l.damaged, unitCost: p.cost,
        request: can(me?.role, 'proveedores.gestionar') ? input.request : 'sin definir', note: `${l.damageNote.trim().slice(0, 300)} · recepción ${label}${reference ? ` (remito ${reference})` : ''}`,
        stockDiscounted: false, status: 'pendiente', resolution: '', createdAt: at, userName: me?.name ?? 'Usuario', resolvedAt: null, resolvedByName: null,
        receptionId: rec.id, creditSaleId: null,
      }
      db.supplierClaims.unshift(c)
      claimId = c.id
    }
    if (l.settlePending && l.ok + l.damaged > 0) {
      let left = l.ok + l.damaged
      const olds = db.receptions
        .filter((r) => r.supplierId === sp.id && !db.purchases.some((c) => c.id === r.purchaseId && c.status === 'parcial'))
        .sort((a, b) => a.at.localeCompare(b.at))
        .flatMap((r) => r.items.filter((i) => i.productId === p.id && i.pending > i.pendingSettled))
      for (const o of olds) {
        if (left <= 0) break
        const take = Math.min(left, o.pending - o.pendingSettled)
        o.pendingSettled += take
        o.pendingNote = `${o.pendingNote} · llegaron ${take} en ${label}`.trim()
        left -= take
      }
    }
    const item: ReceptionItem = {
      id: nextItem++, productId: p.id, productName: p.name, sku: p.sku, ok: l.ok, damaged: l.damaged, pending: l.pending,
      pendingSettled: 0, pendingNote: '', damageNote: l.damageNote.trim().slice(0, 300), claimId,
    }
    rec.items.push(item)
  }
  db.receptions.unshift(rec)
  return structuredClone(rec)
}

export async function auditReception(rec: Reception) {
  const ok = rec.items.reduce((a, i) => a + i.ok, 0)
  const dmg = rec.items.reduce((a, i) => a + i.damaged, 0)
  const pen = rec.items.reduce((a, i) => a + i.pending, 0)
  await audit('Recepción de mercadería', `${receptionLabel(rec.number)} · ${rec.supplierName}${rec.reference ? ` · remito ${rec.reference}` : ''} · ${ok} u bien${dmg ? ` · ${dmg} dañadas (reclamo)` : ''}${pen ? ` · faltan ${pen}` : ''}`)
}

export const receptionsApi = {
  async create(input: ReceptionInput): Promise<Reception> {
    if (cloud) return rpc('reception_create', { p: input })
    requirePermission('productos.reponer')
    const { rec, created } = await changeLocal(receptionTables, (db) => {
      const before = db.receptions.length
      const rec = createReception(db, input)
      return { rec, created: db.receptions.length !== before }
    })
    if (created) await auditReception(rec)
    return rec
  },

  async list(supplierId: string | null = null, productId: string | null = null): Promise<Reception[]> {
    if (cloud) return rpc('receptions_list', { p_supplier: supplierId, p_product: productId })
    requirePermission('proveedores.ver')
    const db = await loadDb()
    return db.receptions
      .filter((r) => (!supplierId || r.supplierId === supplierId) && (!productId || r.items.some((i) => i.productId === productId)))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 100)
      .map((r) => {
        const { requestId, ...rest } = r
        void requestId // dato interno (reintentos), no se muestra
        return structuredClone(rest)
      })
  },

  async pending(supplierId: string | null = null): Promise<PendingReception[]> {
    if (cloud) return rpc('reception_pending', { p_supplier: supplierId })
    requirePermission('inventario.ver')
    const db = await loadDb()
    return db.receptions
      .filter((r) => !supplierId || r.supplierId === supplierId)
      .sort((a, b) => a.at.localeCompare(b.at))
      .flatMap((r) =>
        r.items
          .filter((i) => i.pending > i.pendingSettled)
          .map((i) => ({
            itemId: i.id, purchaseId: r.purchaseId, receptionId: r.id, receptionNumber: r.number, reference: r.reference, supplierId: r.supplierId, supplierName: r.supplierName,
            productId: i.productId, productName: i.productName, qty: i.pending - i.pendingSettled, at: r.at,
          })),
      )
  },

  /** Dar por perdido un faltante que ya no va a llegar (solo el dueño). */
  async cancelPending(itemId: number, note: string): Promise<void> {
    if (cloud) return void (await rpc('reception_pending_cancel', { p_item: itemId, p_note: note }))
    requirePermission('proveedores.gestionar')
    if (!note.trim()) throw new ApiError(400, 'Escribe por qué ya no llega')
    const db = await loadDb()
    const r = db.receptions.find((x) => x.items.some((i) => i.id === itemId))
    const i = r?.items.find((x) => x.id === itemId)
    if (!r || !i) throw new ApiError(404, 'Ese faltante ya no existe')
    if (db.purchases.some((c) => c.id === r.purchaseId && c.status === 'parcial')) throw new ApiError(409, 'Resuelve el faltante desde Compras.')
    if (i.pending <= i.pendingSettled) throw new ApiError(409, 'Ese faltante ya estaba resuelto')
    await audit('Faltante dado por perdido', `${receptionLabel(r.number)} · ${r.supplierName} · ${i.pending - i.pendingSettled}× ${i.productName} · ${note.trim()}`)
    i.pendingNote = `${i.pendingNote} · no llega: ${note.trim()}`.trim()
    i.pendingSettled = i.pending
    await save('receptions')
  },
}
