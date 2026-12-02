/**
 * Proveedores: lo que se les compra (por producto) y reclamos por juguetes que llegaron dañados.
 * En la nube las reglas las garantiza la base (migración 0012); en modo local se aplican las mismas aquí.
 */
import { can } from '@/lib/permissions'
import { uid } from '@/lib/format'
import type { SupplierClaim, SupplierPurchase } from '@/types'
import { audit } from './audit'
import { requirePermission } from './auth'
import { ApiError } from './http'
import { loadDb, save } from './localDb'
import { currentUser } from './session'
import { cloud, rpc } from './supabase'

export interface ClaimInput {
  supplierId: string
  productId: string
  qty: number
  request: SupplierClaim['request']
  note: string
  /** Descontar del stock las unidades dañadas (quedan fuera de la venta). */
  discountStock: boolean
}

const seesCost = () => can(currentUser()?.role, 'costos.ver')
const view = (c: SupplierClaim): SupplierClaim => ({ ...c, unitCost: seesCost() ? c.unitCost : null })

export const supplierClaimsApi = {
  async list(supplierId: string | null = null): Promise<SupplierClaim[]> {
    if (cloud) return rpc('supplier_claims_list', { p_supplier: supplierId })
    requirePermission('proveedores.ver')
    const db = await loadDb()
    return db.supplierClaims
      .filter((c) => !supplierId || c.supplierId === supplierId)
      .sort((a, b) => Number(b.status === 'pendiente') - Number(a.status === 'pendiente') || b.createdAt.localeCompare(a.createdAt))
      .map(view)
  },

  async create(input: ClaimInput): Promise<SupplierClaim> {
    if (cloud) return rpc('supplier_claim_create', { p: input })
    requirePermission('productos.reponer')
    const db = await loadDb()
    const sp = db.suppliers.find((s) => s.id === input.supplierId)
    if (!sp) throw new ApiError(404, 'El proveedor ya no existe')
    const pr = db.products.find((p) => p.id === input.productId)
    if (!pr) throw new ApiError(404, 'El producto ya no existe')
    if (!Number.isInteger(input.qty) || input.qty <= 0) throw new ApiError(400, 'La cantidad dañada tiene que ser un número entero mayor a 0')
    if (input.request !== 'reembolso' && input.request !== 'cambio') throw new ApiError(400, 'Elige si pides reembolso o cambio')
    const at = new Date().toISOString()
    if (input.discountStock) {
      if (pr.stock < input.qty) throw new ApiError(409, `Solo hay ${pr.stock} en stock de ${pr.name}: no se pueden descontar ${input.qty}`)
      pr.stock -= input.qty
      pr.updatedAt = at
      db.movements.unshift({ id: uid('mov'), productId: pr.id, date: at, delta: -input.qty, reason: 'ajuste', userId: currentUser()?.id, note: `Llegó dañado · reclamo a ${sp.name}` })
      await Promise.all([save('products'), save('movements')])
    }
    const c: SupplierClaim = {
      id: uid('rcl'), supplierId: sp.id, supplierName: sp.name, productId: pr.id, productName: pr.name, qty: input.qty, unitCost: pr.cost,
      request: input.request, note: input.note.trim().slice(0, 300), stockDiscounted: input.discountStock, status: 'pendiente', resolution: '',
      createdAt: at, userName: currentUser()?.name ?? 'Usuario', resolvedAt: null, resolvedByName: null,
    }
    db.supplierClaims.unshift(c)
    await save('supplierClaims')
    await audit('Reclamo a proveedor', `${sp.name} · ${c.qty}× ${pr.name} dañado · pide ${c.request}${c.stockDiscounted ? ' · descontado del stock' : ''}`)
    return view(c)
  },

  /** restock: unidades nuevas que mandó el proveedor; entran al stock en la misma operación (0015). */
  async resolve(id: string, status: 'resuelto' | 'rechazado', resolution: string, restock = 0): Promise<SupplierClaim> {
    if (cloud) return rpc('supplier_claim_resolve', { p_id: id, p_status: status, p_resolution: resolution, ...(restock ? { p_restock: restock } : {}) })
    requirePermission('proveedores.gestionar')
    const db = await loadDb()
    const c = db.supplierClaims.find((x) => x.id === id)
    if (!c) throw new ApiError(404, 'El reclamo ya no existe')
    if (c.status !== 'pendiente') throw new ApiError(409, 'Ese reclamo ya estaba cerrado')
    if (!Number.isInteger(restock) || restock < 0 || restock > c.qty || (restock > 0 && status !== 'resuelto')) throw new ApiError(400, `Pueden entrar al stock entre 0 y ${c.qty} unidades`)
    if (restock) {
      const p = db.products.find((x) => x.id === c.productId)
      if (!p) throw new ApiError(404, 'El producto ya no existe: no se puede sumar al stock')
      const at = new Date().toISOString()
      p.stock += restock
      p.updatedAt = at
      db.movements.unshift({ id: uid('mov'), productId: p.id, date: at, delta: restock, reason: 'ingreso', userId: currentUser()?.id, note: `Cambio de ${c.supplierName} por dañados` })
      await Promise.all([save('products'), save('movements')])
    }
    Object.assign(c, { status, resolution: resolution.trim().slice(0, 300), resolvedAt: new Date().toISOString(), resolvedByName: currentUser()?.name ?? 'Usuario' })
    await save('supplierClaims')
    await audit(`Reclamo ${status}`, `${c.supplierName} · ${c.qty}× ${c.productName}${c.resolution ? ` · ${c.resolution}` : ''}`)
    return view(c)
  },

  /**
   * Por producto del proveedor (asignado o recibido de él): unidades recibidas bien en sus recepciones,
   * alta inicial, faltantes pendientes, vendidas, en stock y dañadas. Misma cuenta que supplier_purchases (0014).
   */
  async purchases(supplierId: string): Promise<SupplierPurchase[]> {
    if (cloud) return rpc('supplier_purchases', { p_supplier: supplierId })
    requirePermission('proveedores.ver')
    const db = await loadDb()
    const mine = db.receptions.filter((r) => r.supplierId === supplierId)
    const items = (productId: string) => mine.flatMap((r) => r.items.filter((i) => i.productId === productId).map((i) => ({ i, at: r.at })))
    return db.products
      .filter((p) => p.supplierId === supplierId || mine.some((r) => r.items.some((i) => i.productId === p.id)))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      .map((p) => {
        const mv = db.movements.filter((m) => m.productId === p.id)
        const rec = items(p.id)
        return {
          productId: p.id, sku: p.sku, name: p.name, stock: p.stock, minStock: p.minStock, cost: seesCost() ? p.cost : null,
          received: rec.reduce((a, { i }) => a + i.ok, 0),
          initial: p.supplierId === supplierId ? mv.filter((m) => m.reason === 'alta').reduce((a, m) => a + m.delta, 0) : 0,
          pending: rec.reduce((a, { i }) => a + i.pending - i.pendingSettled, 0),
          sold: -mv.filter((m) => m.reason === 'venta').reduce((a, m) => a + m.delta, 0),
          damaged: db.supplierClaims.filter((c) => c.productId === p.id && c.supplierId === supplierId).reduce((a, c) => a + c.qty, 0),
          lastIn: rec.reduce<string | null>((a, { at }) => (!a || at > a ? at : a), null),
        }
      })
  },
}
