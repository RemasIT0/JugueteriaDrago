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
import { loadDb, save, type Tables } from './localDb'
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
/** Cierra un reclamo pendiente (los permisos los revisa quien la llama). Un cambio incompleto deja pendiente lo que falta. */
async function closeClaim(db: Tables, id: string, status: 'resuelto' | 'rechazado', resolution: string, restock: number): Promise<SupplierClaim> {
  const c = db.supplierClaims.find((x) => x.id === id)
  if (!c) throw new ApiError(404, 'El reclamo ya no existe')
  if (c.status !== 'pendiente') throw new ApiError(409, 'Ese reclamo ya estaba cerrado')
  if (!Number.isInteger(restock) || restock < 0 || restock > c.qty || (restock > 0 && status !== 'resuelto')) throw new ApiError(400, `Pueden entrar al stock entre 0 y ${c.qty} unidades`)
  const at = new Date().toISOString()
  if (restock) {
    const p = db.products.find((x) => x.id === c.productId)
    if (!p) throw new ApiError(404, 'El producto ya no existe: no se puede sumar al stock')
    p.stock += restock
    p.updatedAt = at
    db.movements.unshift({ id: uid('mov'), productId: p.id, date: at, delta: restock, reason: 'ingreso', userId: currentUser()?.id, note: `Cambio de ${c.supplierName} por dañados` })
    if (restock < c.qty) {
      db.supplierClaims.unshift({ ...c, id: uid('rcl'), qty: c.qty - restock, request: 'cambio' })
      c.qty = restock
    }
  }
  Object.assign(c, { status, resolution: resolution.trim().slice(0, 300), resolvedAt: at, resolvedByName: currentUser()?.name ?? 'Usuario' })
  // Cerrar el reclamo confirma el daño: la solicitud enlazada no queda pendiente.
  const asked = db.stockRequests.find((r) => r.claimId === c.id && r.status === 'pendiente')
  if (asked) {
    Object.assign(asked, { status: 'aprobada', resolvedAt: at, resolvedBy: c.resolvedByName, resolution: 'Reclamo cerrado' })
    await save('stockRequests')
  }
  await Promise.all([save('supplierClaims'), ...(restock ? [save('products'), save('movements')] : [])])
  await audit(`Reclamo ${status}`, `${c.supplierName} · ${c.qty}× ${c.productName}${c.resolution ? ` · ${c.resolution}` : ''}`)
  return view(c)
}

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
    if (!['reembolso', 'cambio', 'sin definir'].includes(input.request)) throw new ApiError(400, 'Elige si pides reembolso o cambio')
    const role = currentUser()?.role
    const adjusts = can(role, 'stock.ajustar')
    const at = new Date().toISOString()
    if (input.discountStock) {
      if (pr.stock < input.qty) throw new ApiError(409, `Solo hay ${pr.stock} en stock de ${pr.name}: no se pueden descontar ${input.qty}`)
    }
    const claimId = uid('rcl')
    if (input.discountStock && !adjusts) {
      // Quien no ajusta stock necesita la confirmación del dueño: si la rechaza, las unidades vuelven.
      db.stockRequests.unshift({
        id: uid('dmg'), productId: pr.id, productName: pr.name, authorId: currentUser()!.id, authorName: currentUser()!.name, counted: pr.stock - input.qty, observedStock: pr.stock,
        claimId, stockVersion: '', reason: `Dañados · reclamo a ${sp.name} · ${input.note.trim()}`.slice(0, 300), status: 'pendiente', createdAt: at,
      })
      await save('stockRequests')
    }
    if (input.discountStock) {
      pr.stock -= input.qty
      pr.updatedAt = at
      db.movements.unshift({ id: uid('mov'), productId: pr.id, date: at, delta: -input.qty, reason: 'ajuste', userId: currentUser()?.id, note: `Llegó dañado · reclamo a ${sp.name}` })
      await Promise.all([save('products'), save('movements')])
    }
    const c: SupplierClaim = {
      id: claimId, supplierId: sp.id, supplierName: sp.name, productId: pr.id, productName: pr.name, qty: input.qty, unitCost: pr.cost,
      request: can(role, 'proveedores.gestionar') ? input.request : 'sin definir', note: input.note.trim().slice(0, 300), stockDiscounted: input.discountStock, status: 'pendiente', resolution: '',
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
    return closeClaim(await loadDb(), id, status, resolution, restock)
  },

  /** Qué se le pide al proveedor por algo que informó el repositor (0023). */
  async request(id: string, request: 'cambio' | 'reembolso'): Promise<SupplierClaim> {
    if (cloud) return rpc('supplier_claim_request', { p_id: id, p_request: request })
    requirePermission('proveedores.gestionar')
    const db = await loadDb()
    const c = db.supplierClaims.find((x) => x.id === id)
    if (!c) throw new ApiError(404, 'El reclamo ya no existe')
    if (c.status !== 'pendiente') throw new ApiError(409, 'Ese reclamo ya estaba cerrado')
    c.request = request
    // Elegir qué pedir confirma el daño.
    const asked = db.stockRequests.find((r) => r.claimId === c.id && r.status === 'pendiente')
    if (asked) {
      Object.assign(asked, { status: 'aprobada', resolvedAt: new Date().toISOString(), resolvedBy: currentUser()?.name ?? 'Usuario', resolution: `Pide ${request}` })
      await save('stockRequests')
    }
    await save('supplierClaims')
    await audit('Reclamo a proveedor', `${c.supplierName} · ${c.qty}× ${c.productName} · pide ${request}`)
    return view(c)
  },

  /** El repositor recibe los reemplazos de un cambio: los que llegaron bien entran al stock; los que llegaron mal vuelven al dueño (0026). */
  async receive(id: string, units: number, damaged = 0, damageNote = ''): Promise<SupplierClaim> {
    if (cloud) return rpc('supplier_claim_receive', { p_id: id, p_units: units, ...(damaged ? { p_damaged: damaged, p_damage_note: damageNote } : {}) })
    requirePermission('productos.reponer')
    const db = await loadDb()
    const c = db.supplierClaims.find((x) => x.id === id)
    if (!(units >= 0) || !(damaged >= 0) || !(units + damaged >= 1)) throw new ApiError(400, 'Anota al menos una unidad')
    if (!c) throw new ApiError(404, 'El reclamo ya no existe')
    if (c.status !== 'pendiente') throw new ApiError(409, 'Ese reclamo ya estaba cerrado')
    if (c.request !== 'cambio') throw new ApiError(409, 'Ese reclamo no espera un cambio')
    if (units + damaged > c.qty) throw new ApiError(400, `Pueden llegar entre 1 y ${c.qty} unidades`)
    if (damaged) {
      if (damageNote.trim().length < 3) throw new ApiError(400, 'Marca qué daño tiene el reemplazo')
      const note = `El cambio también llegó mal: ${damageNote.trim()}`.slice(0, 300)
      if (damaged === c.qty) Object.assign(c, { request: 'sin definir', note })
      else {
        // Lo que llegó mal va en un reclamo aparte para que el dueño vuelva a decidir.
        db.supplierClaims.unshift({ ...c, id: uid('rcl'), qty: damaged, request: 'sin definir', note, createdAt: new Date().toISOString(), userName: currentUser()?.name ?? 'Usuario' })
        c.qty -= damaged
      }
      await save('supplierClaims')
      await audit('Reemplazo en mal estado', `${c.supplierName} · ${damaged}× ${c.productName} · ${damageNote.trim()}`)
    }
    if (!units) return view(c)
    return closeClaim(db, id, 'resuelto', `Cambio: entraron ${units} al stock`, units)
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
