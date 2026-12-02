import type { Product, StockAdjustmentRequest } from '@/types'
import { can } from '@/lib/permissions'
import { uid } from '@/lib/format'
import { audit } from './audit'
import { requirePermission } from './auth'
import { ApiError } from './http'
import { changeLocal, loadDb, type Tables } from './localDb'
import { currentUser } from './session'
import { cloud, rpc } from './supabase'

type Resolution = Exclude<StockAdjustmentRequest['status'], 'pendiente'>
const version = (db: Tables, productId: string) => db.movements.find((m) => m.productId === productId)?.id ?? ''

export const stockRequestsApi = {
  async list(): Promise<StockAdjustmentRequest[]> {
    if (cloud) return rpc('stock_requests_list')
    requirePermission('inventario.ver')
    const me = currentUser()
    return structuredClone((await loadDb()).stockRequests.filter((r) => can(me?.role, 'stock.ajustar') || r.authorId === me?.id))
  },

  async begin(product: Product) {
    if (cloud) return String(product.stockVersion ?? 0)
    return version(await loadDb(), product.id)
  },

  async create(product: Product, counted: number, reason: string, stockVersion: string, id: string): Promise<StockAdjustmentRequest> {
    if (cloud) return rpc('stock_request_create', { p: { id, productId: product.id, counted, observedStock: product.stock, reason, stockVersion } })
    requirePermission('productos.reponer')
    if (!Number.isInteger(counted) || counted < 0 || counted >= 2147483647 || reason.trim().length < 3)
      throw new ApiError(400, 'Indica unidades contadas y un motivo.')
    const me = currentUser()!
    const row = await changeLocal(['stockRequests'], (db) => {
      const existing = db.stockRequests.find((r) => r.id === id)
      if (existing) {
        if (existing.authorId !== me.id || existing.productId !== product.id) throw new ApiError(409, 'La solicitud ya existe')
        return existing
      }
      const current = db.products.find((p) => p.id === product.id)
      if (!current) throw new ApiError(404, 'El producto ya no existe')
      if (current.stock !== product.stock || version(db, current.id) !== stockVersion)
        throw new ApiError(409, 'El stock cambió durante el recuento. Actualiza y vuelve a contar.')
      const row: StockAdjustmentRequest = {
        id, productId: current.id, productName: current.name, authorId: me.id, authorName: me.name,
        counted, observedStock: current.stock, stockVersion, reason: reason.trim().slice(0, 300), status: 'pendiente', createdAt: new Date().toISOString(),
      }
      db.stockRequests.unshift(row)
      return row
    })
    await audit('Solicitud de ajuste', row.productName + ' · ' + row.reason)
    return row
  },

  async resolve(id: string, status: Resolution, note = ''): Promise<StockAdjustmentRequest> {
    if (cloud) return rpc('stock_request_resolve', { p_id: id, p_status: status, p_note: note })
    requirePermission('stock.ajustar')
    if (!['aprobada', 'rechazada', 'revisión'].includes(status) || (status !== 'aprobada' && note.trim().length < 3))
      throw new ApiError(400, 'Indica el motivo de la decisión.')
    const me = currentUser()!
    const result = await changeLocal(['stockRequests', 'products', 'movements'], (db) => {
      const row = db.stockRequests.find((r) => r.id === id)
      if (!row) throw new ApiError(404, 'La solicitud no existe')
      if (row.status === status) return { row, changed: false }
      if (row.status !== 'pendiente') throw new ApiError(409, 'La solicitud ya fue resuelta')
      const at = new Date().toISOString()
      if (status === 'aprobada') {
        const product = db.products.find((p) => p.id === row.productId)
        if (!product || product.stock !== row.observedStock || version(db, product.id) !== row.stockVersion)
          throw new ApiError(409, 'El stock cambió desde el recuento. Solicita una nueva revisión.')
        if (product.stock !== row.counted) {
          db.movements.unshift({ id: uid('mov'), productId: product.id, date: at, delta: row.counted - product.stock, reason: 'ajuste', userId: me.id, note: 'Solicitud ' + row.id + ' · ' + row.reason })
          product.stock = row.counted
          product.updatedAt = at
        }
      }
      Object.assign(row, { status, resolvedAt: at, resolvedBy: me.name, resolution: note.trim().slice(0, 300) || null })
      return { row, changed: true }
    })
    if (result.changed) await audit('Solicitud de ajuste ' + status, result.row.productName + ' · ' + result.row.reason)
    return result.row
  },
}
