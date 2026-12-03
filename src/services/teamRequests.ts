import type { TeamRequest, Sale } from '@/types'
import { can } from '@/lib/permissions'
import { uid } from '@/lib/format'
import { audit } from './audit'
import { requirePermission } from './auth'
import { ApiError } from './http'
import { changeLocal, loadDb } from './localDb'
import { currentUser } from './session'
import { cloud, rpc } from './supabase'

export const teamRequestsApi = {
  async list(): Promise<TeamRequest[]> {
    if (cloud) return rpc('team_requests_list')
    requirePermission('inventario.ver')
    const user = currentUser()
    const from = Date.now() - 60 * 86_400_000
    return structuredClone((await loadDb()).teamRequests.filter((r) =>
      (r.status === 'pendiente' || r.status === 'aprobada' || Date.parse(r.createdAt) >= from)
      && (r.authorId === user?.id || can(user?.role, 'devoluciones.excepcion') || (r.kind === 'recuento' && can(user?.role, 'productos.reponer')))))
  },

  async create(kind: TeamRequest['kind'], target: string, reason: string): Promise<TeamRequest> {
    if (cloud) return rpc('team_request_create', { p_kind: kind, p_target: target, p_reason: reason })
    requirePermission(kind === 'recuento' ? 'ventas.crear' : 'ventas.devolver')
    if (!['recuento', 'devolucion'].includes(kind) || reason.trim().length < 3) throw new ApiError(400, 'Indica un motivo.')
    const user = currentUser()!
    return changeLocal(['teamRequests'], (db) => {
      let id: string | undefined
      let subject: string | undefined
      if (kind === 'recuento') {
        const product = db.products.find((p) => p.id === target)
        id = product?.id
        subject = product?.name
      } else {
        // Desde la devolución se pide por la venta elegida; escribiendo el comprobante, solo fuera de plazo.
        const picked = db.sales.find((s) => s.id === target && s.status === 'completada' && !s.creditFor)
        const match = /^([ABX])-([0-9]{1,8})$/.exec(picked ? picked.invoiceType + '-' + picked.number : target.trim().toUpperCase())
        if (!match) throw new ApiError(400, 'Escribe el comprobante como B-12, A-34 o X-56.')
        const sale = picked ?? db.sales.find((s) => s.invoiceType === match[1] && s.number === Number(match[2]) && s.status === 'completada'
          && !s.creditFor && Date.parse(s.at) < Date.now() - 180 * 86_400_000)
        id = sale?.id
        subject = match[1] + '-' + match[2]
      }
      if (!id || !subject) throw new ApiError(404, 'No se encontró un producto o comprobante aplicable.')
      const existing = db.teamRequests.find((r) => r.kind === kind && r.targetId === id && r.authorId === user.id && (r.status === 'pendiente' || r.status === 'aprobada'))
      if (existing) return existing
      const row: TeamRequest = {
        id: uid('tarea'), kind, targetId: id, subject, reason: reason.trim().slice(0, 300),
        authorId: user.id, authorName: user.name, status: 'pendiente', createdAt: new Date().toISOString(),
      }
      db.teamRequests.unshift(row)
      return row
    })
  },

  async resolve(id: string, status: Exclude<TeamRequest['status'], 'pendiente'>, note: string): Promise<TeamRequest> {
    if (cloud) return rpc('team_request_resolve', { p_id: id, p_status: status, p_note: note })
    requirePermission('inventario.ver')
    const user = currentUser()!
    const result = await changeLocal(['teamRequests'], (db) => {
      const row = db.teamRequests.find((r) => r.id === id)
      if (!row) throw new ApiError(404, 'La solicitud no existe')
      requirePermission(row.kind === 'devolucion' ? 'devoluciones.excepcion' : 'productos.reponer')
      const valid = row.kind === 'devolucion' ? status === 'aprobada' || status === 'rechazada' : status === 'resuelta'
      if (!valid || note.trim().length < 3) throw new ApiError(400, 'Indica el resultado o el motivo.')
      if (row.status === status) return { row, changed: false }
      if (row.status !== 'pendiente') throw new ApiError(409, 'La solicitud ya fue resuelta')
      Object.assign(row, { status, resolution: note.trim().slice(0, 300), resolvedAt: new Date().toISOString(), resolvedBy: user.name })
      return { row, changed: true }
    })
    if (result.changed) await audit('Solicitud ' + status, result.row.subject + ' · ' + note)
    return result.row
  },

  async authorizedSale(id: string): Promise<Sale> {
    if (cloud) return rpc('team_authorized_sale', { p_id: id })
    requirePermission('ventas.devolver')
    const db = await loadDb()
    const row = db.teamRequests.find((r) => r.id === id && r.authorId === currentUser()?.id && r.kind === 'devolucion' && r.status === 'aprobada')
    const sale = db.sales.find((s) => s.id === row?.targetId && s.status === 'completada' && !s.creditFor)
    if (!sale) throw new ApiError(404, 'La autorización no está disponible.')
    const returned: Record<string, number> = {}
    for (const refund of db.sales.filter((s) => s.creditFor === sale.id)) {
      for (const item of refund.items) returned[item.productId] = (returned[item.productId] ?? 0) - item.qty
    }
    return { ...structuredClone(sale), items: sale.items.map((i) => ({ ...i, unitCost: null })), returned, outOfWindow: Date.parse(sale.at) < Date.now() - 180 * 86_400_000, authorizationId: id }
  },
}
