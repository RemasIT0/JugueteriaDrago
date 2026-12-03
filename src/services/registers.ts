/**
 * Varias cajas: caja física, empleados autorizados, sesión (apertura con un único responsable),
 * movimientos de efectivo y cierre con conteo a ciegas.
 * En la nube cada regla la garantiza la base (migración 0011); en modo local se aplican las mismas aquí.
 */
import { paymentEntries } from '@/lib/payments'
import { can } from '@/lib/permissions'
import { cashNoteProblem } from '@/lib/cash'
import { formatPrice, uid } from '@/lib/format'
import { round2 } from '@/lib/pricing'
import type { CashMethodTotal, PaymentMethod, Register, RegisterSession, SessionDetail } from '@/types'
import { audit } from './audit'
import { requirePermission } from './auth'
import { ApiError } from './http'
import { loadDb, save, type LocalSession, type Tables } from './localDb'
import { currentUser } from './session'
import { cloud, rpc } from './supabase'

type Db = Tables
const me = () => currentUser()
const isManager = () => can(me()?.role, 'cajas.gestionar')
const seesExpected = () => can(me()?.role, 'caja.historial')

function canOperate(db: Db, registerId: string) {
  return isManager() || !!db.registers.find((r) => r.id === registerId)?.userIds.includes(me()?.id ?? '')
}

/** Misma cuenta que session_json en la base: el efectivo esperado solo suma efectivo. */
function sessionJson(db: Db, s: LocalSession, withExpected: boolean): RegisterSession {
  const by = new Map<PaymentMethod, CashMethodTotal>()
  const add = (method: PaymentMethod, amount: number, kind: 'sales' | 'refunds' | 'voids') => {
    const m = by.get(method) ?? { method, amount: 0, sales: 0, refunds: 0, voids: 0 }
    m.amount = round2(m.amount + amount)
    m[kind]++
    by.set(method, m)
  }
  for (const x of db.sales) {
    if (x.test) continue
    // Cobrado en esta sesión: cuenta aunque después se anule desde otra (la plata entró acá).
    if (x.sessionId === s.id && (x.status === 'completada' || (x.status === 'anulada' && x.voidSessionId !== s.id)))
      for (const p of paymentEntries(x)) add(p.method, p.amount, x.creditFor ? 'refunds' : 'sales')
    // Anulada desde esta sesión una venta cobrada en otra: la plata salió de acá.
    else if (x.voidSessionId === s.id && x.sessionId !== s.id && x.status === 'anulada') for (const p of paymentEntries(x)) add(p.method, -p.amount, 'voids')
  }
  const moves = db.cashMovements.filter((m) => m.sessionId === s.id)
  const cashIn = round2(moves.filter((m) => m.kind === 'ingreso').reduce((a, m) => a + m.amount, 0))
  const cashOut = round2(moves.filter((m) => m.kind === 'egreso').reduce((a, m) => a + m.amount, 0))
  const computed = round2(s.openingCash + (by.get('efectivo')?.amount ?? 0) + cashIn - cashOut)
  return {
    id: s.id,
    registerId: s.registerId,
    responsibleId: s.responsibleId,
    responsibleName: s.responsibleName,
    openedAt: s.openedAt,
    openingCash: s.openingCash,
    closedAt: s.closedAt,
    closedByName: s.closedByName,
    // Cerrada: lo guardado al cerrar (una anulación posterior no cambia el historial).
    byMethod: s.closedAt && s.byMethod ? s.byMethod : [...by.values()].sort((a, b) => a.method.localeCompare(b.method)),
    cashIn,
    cashOut,
    expectedCash: withExpected || s.closedAt ? (s.expectedCash ?? computed) : null,
    countedCash: s.countedCash,
    difference: s.difference,
    keptCash: s.keptCash,
    note: s.note,
  }
}

/**
 * Sesión donde se registra una operación del mostrador (modo local, igual que sale_session en la base).
 * Sin cajas creadas devuelve null (todo como antes).
 */
export function localSaleSession(db: Db, registerId: string | null | undefined): LocalSession | null {
  if (!registerId) {
    if (db.registers.some((r) => r.active)) throw new ApiError(409, 'Elige en qué caja cobras (arriba del ticket).')
    return null
  }
  if (!canOperate(db, registerId)) throw new ApiError(403, 'No estás habilitado para operar esta caja.')
  const s = db.registerSessions.find((x) => x.registerId === registerId && !x.closedAt)
  if (!s) throw new ApiError(409, 'Esa caja está cerrada: ábrela en Caja para cobrar.')
  if (s.responsibleId !== me()?.id) throw new ApiError(403, 'Esa caja es de otra persona: solo cobra su responsable. Usa una caja abierta a tu nombre.')
  return s
}

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })

export const registersApi = {
  async list(): Promise<Register[]> {
    if (cloud) return rpc('registers_list')
    requirePermission('caja.cerrar')
    const db = await loadDb()
    const mgr = isManager()
    const rows = db.registers
      .filter((r) => mgr || (r.active && canOperate(db, r.id) && !db.registerSessions.some((s) => s.registerId === r.id && !s.closedAt && s.responsibleId !== me()?.id && r.userIds.includes(s.responsibleId))))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      .map((r) => {
        const mine = canOperate(db, r.id)
        const open = mine ? db.registerSessions.find((s) => s.registerId === r.id && !s.closedAt && (mgr || s.responsibleId === me()?.id)) : undefined
        const last = !mgr ? undefined : db.registerSessions.filter((s) => s.registerId === r.id && s.closedAt).sort((a, b) => b.closedAt!.localeCompare(a.closedAt!))[0]
        return {
          id: r.id,
          name: r.name,
          active: r.active,
          openingFund: mine ? (r.openingFund ?? 0) : 0,
          userIds: mgr ? [...r.userIds] : [],
          canOperate: mine,
          hasHistory: db.registerSessions.some((s) => s.registerId === r.id) || db.sales.some((s) => s.registerId === r.id),
          session: open ? { ...sessionJson(db, open, seesExpected()), ...(seesExpected() ? {} : { byMethod: [] }) } : null,
          lastClosed: last ? { responsibleName: last.responsibleName, closedByName: last.closedByName, closedAt: last.closedAt!, keptCash: last.keptCash } : null,
        }
      })
    // Hay cajas pero ninguna suya: la pantalla se entera sin saber cuáles son.
    if (!rows.length && !mgr && db.registers.some((r) => r.active))
      return [{ id: 'ajena', name: '', active: true, openingFund: 0, userIds: [], canOperate: false, hasHistory: true, session: null, lastClosed: null }]
    return rows
  },

  async save(input: { id?: string; name: string; active: boolean; userIds: string[]; openingFund?: number }): Promise<void> {
    if (cloud) return void (await rpc('register_save', { p: input }))
    requirePermission('cajas.gestionar')
    const name = input.name.trim()
    if (name.length < 2 || name.length > 40) throw new ApiError(400, 'El nombre de la caja tiene que tener entre 2 y 40 letras')
    if (input.openingFund !== undefined && !(input.openingFund >= 0)) throw new ApiError(400, 'El fondo inicial no puede ser negativo')
    const db = await loadDb()
    if (db.registers.some((r) => r.name.toLowerCase() === name.toLowerCase() && r.id !== input.id)) throw new ApiError(409, `Ya hay una caja llamada «${name}»`)
    if (input.userIds.some((u) => !db.users.some((x) => x.id === u))) throw new ApiError(400, 'Un empleado elegido ya no existe')
    if (!input.id) {
      db.registers.push({ id: uid('cja'), name, active: input.active, userIds: [...input.userIds], openingFund: round2(input.openingFund ?? 0), createdAt: new Date().toISOString() })
      await audit('Caja creada', name)
    } else {
      const r = db.registers.find((x) => x.id === input.id)
      if (!r) throw new ApiError(404, 'La caja ya no existe')
      if (!input.active && db.registerSessions.some((s) => s.registerId === r.id && !s.closedAt)) throw new ApiError(409, 'Cierra la caja antes de desactivarla')
      const isOpen = db.registerSessions.some((s) => s.registerId === r.id && !s.closedAt)
      if (input.openingFund !== undefined && round2(input.openingFund) !== (r.openingFund ?? 0) && isOpen)
        throw new ApiError(409, 'La caja está abierta: el fondo inicial se cambia cuando esté cerrada')
      Object.assign(r, { name, active: input.active, userIds: [...input.userIds], openingFund: round2(input.openingFund ?? r.openingFund ?? 0) })
      await audit('Caja editada', name + (input.active ? '' : ' (desactivada)'))
    }
    await save('registers')
  },

  async remove(id: string): Promise<void> {
    if (cloud) return void (await rpc('register_delete', { p_id: id }))
    requirePermission('cajas.gestionar')
    const db = await loadDb()
    const r = db.registers.find((x) => x.id === id)
    if (!r) return
    if (db.registerSessions.some((s) => s.registerId === id) || db.sales.some((s) => s.registerId === id))
      throw new ApiError(409, 'La caja tiene historial: no se puede borrar. Desactívala.')
    db.registers = db.registers.filter((x) => x.id !== id)
    await save('registers')
    await audit('Caja eliminada', r.name)
  },

  /** Abre el vendedor asignado (a su nombre, con el fondo del dueño) o el dueño a nombre del asignado. Misma regla que register_open (0030). */
  async open(registerId: string, opening: number, responsibleId?: string): Promise<RegisterSession> {
    if (cloud) return rpc('register_open', { p_register: registerId, p_opening: opening, ...(responsibleId ? { p_responsible: responsibleId } : {}) })
    requirePermission('caja.cerrar')
    if (!(opening >= 0)) throw new ApiError(400, 'El fondo inicial no puede ser negativo')
    const db = await loadDb()
    const r = db.registers.find((x) => x.id === registerId)
    if (!r) throw new ApiError(404, 'La caja ya no existe')
    if (!r.active) throw new ApiError(409, 'La caja está desactivada')
    const assigned = db.users.filter((u) => u.active && r.userIds.includes(u.id))
    if (!isManager()) {
      if (!assigned.some((u) => u.id === me()?.id)) throw new ApiError(403, 'No estás habilitado para abrir esta caja.')
      responsibleId = me()?.id
      opening = r.openingFund ?? 0
    } else if (assigned.length && !assigned.some((u) => u.id === responsibleId)) {
      if (assigned.length > 1) throw new ApiError(400, 'Elige cuál de los vendedores asignados va a cobrar.')
      responsibleId = assigned[0].id
    }
    const resp = db.users.find((u) => u.id === (responsibleId ?? me()?.id))
    if (!resp?.active) throw new ApiError(400, 'Elige un responsable activo')
    if (resp.id !== me()?.id && !r.userIds.includes(resp.id)) throw new ApiError(400, `${resp.name} no está habilitado en esta caja.`)
    const o = db.registerSessions.find((s) => s.registerId === registerId && !s.closedAt)
    if (o && assigned.some((u) => u.id === resp.id) && !assigned.some((u) => u.id === o.responsibleId)) {
      if (db.sales.some((x) => x.sessionId === o.id || x.voidSessionId === o.id) || db.cashMovements.some((m) => m.sessionId === o.id))
        throw new ApiError(409, `${o.responsibleName} ya hizo operaciones en esta caja: tiene que cerrarla para que la abras tú.`)
      const from = o.responsibleName
      Object.assign(o, { responsibleId: resp.id, responsibleName: resp.name, openingCash: round2(opening), openedAt: new Date().toISOString() })
      await save('registerSessions')
      await audit('Apertura de caja', `${r.name} · pasa de ${from} a ${resp.name} · fondo ${formatPrice(o.openingCash)}`)
      return sessionJson(db, o, seesExpected())
    }
    if (o) throw new ApiError(409, `${r.name} ya está abierta por ${o.responsibleName} desde las ${hhmm(o.openedAt)}`)
    const s: LocalSession = {
      id: uid('ses'), registerId, responsibleId: resp.id, responsibleName: resp.name, openedAt: new Date().toISOString(),
      openingCash: round2(opening), closedAt: null, closedById: null, closedByName: null, expectedCash: null, countedCash: null, difference: null, keptCash: null, note: '',
    }
    db.registerSessions.unshift(s)
    await save('registerSessions')
    const prev = db.registerSessions.filter((x) => x.registerId === r.id && x.closedAt).sort((a, b) => b.closedAt!.localeCompare(a.closedAt!))[0]
    await audit('Apertura de caja', `${r.name} · responsable ${resp.name} · fondo ${formatPrice(s.openingCash)}${prev ? ` · recibe de ${prev.closedByName ?? prev.responsibleName} (dejó ${formatPrice(prev.keptCash ?? 0)})` : ''}`)
    return sessionJson(db, s, seesExpected())
  },

  async addMovement(sessionId: string, kind: 'ingreso' | 'egreso', amount: number, reason: string): Promise<RegisterSession> {
    if (cloud) return rpc('cash_movement_add', { p_session: sessionId, p_kind: kind, p_amount: amount, p_reason: reason })
    requirePermission('caja.cerrar')
    if (!(amount > 0)) throw new ApiError(400, 'El monto tiene que ser mayor a $0')
    if (!reason.trim()) throw new ApiError(400, 'Escribe el motivo del movimiento')
    const db = await loadDb()
    const s = db.registerSessions.find((x) => x.id === sessionId)
    if (!s) throw new ApiError(404, 'La sesión de caja ya no existe')
    if (s.closedAt) throw new ApiError(409, 'Esa caja ya se cerró')
    if (s.responsibleId !== me()?.id && !isManager()) throw new ApiError(403, 'Solo puedes registrar movimientos en tu caja.')
    if (kind === 'egreso' && !isManager()) {
      const limit = db.settings[0].approvalLimit ?? 50000
      const before = db.cashMovements.filter((m) => m.sessionId === s.id && m.kind === 'egreso' && m.userId === me()?.id).reduce((a, m) => a + m.amount, 0)
      if (round2(before + amount) > limit) throw new ApiError(403, `Los egresos de más de ${formatPrice(limit)} en el turno los registra el dueño.`)
    }
    if (kind === 'egreso' && round2(amount) > sessionJson(db, s, true).expectedCash!) throw new ApiError(409, 'No hay tanto efectivo en esta caja.')
    db.cashMovements.push({ id: uid('mov'), sessionId, kind, amount: round2(amount), reason: reason.trim(), userId: me()?.id ?? null, userName: me()?.name ?? 'Usuario', at: new Date().toISOString() })
    await save('cashMovements')
    await audit(kind === 'ingreso' ? 'Ingreso de caja' : 'Egreso de caja', `${db.registers.find((r) => r.id === s.registerId)?.name} · ${formatPrice(amount)} · ${reason.trim()}`)
    return sessionJson(db, s, seesExpected())
  },

  /** Cierre a ciegas: la respuesta recién trae el esperado y la diferencia. */
  async close(sessionId: string, counted: number, kept: number, note: string): Promise<RegisterSession> {
    if (cloud) return rpc('register_close', { p_session: sessionId, p_counted: counted, p_kept: kept, p_note: note })
    requirePermission('caja.cerrar')
    if (!(counted >= 0)) throw new ApiError(400, 'Escribe cuánto efectivo contaste')
    if (!(kept >= 0) || kept > counted) throw new ApiError(400, 'Lo que queda en caja tiene que estar entre 0 y lo contado')
    const db = await loadDb()
    const s = db.registerSessions.find((x) => x.id === sessionId)
    if (!s) throw new ApiError(404, 'La sesión de caja ya no existe')
    if (s.closedAt) throw new ApiError(409, 'Esa caja ya se cerró')
    if (s.responsibleId !== me()?.id && !isManager()) throw new ApiError(403, `Solo ${s.responsibleName} (responsable) o el dueño pueden cerrar esta caja.`)
    const sum = sessionJson(db, s, true)
    const expected = sum.expectedCash!
    // A ciegas se cierra con lo contado; la explicación va después (explain), así no se prueba hasta que coincida.
    const problem = seesExpected() && cashNoteProblem(round2(counted - expected), note)
    if (problem) throw new ApiError(400, problem)
    Object.assign(s, {
      closedAt: new Date().toISOString(), closedById: me()?.id ?? null, closedByName: me()?.name ?? 'Usuario',
      expectedCash: expected, countedCash: round2(counted), difference: round2(counted - expected), keptCash: round2(kept), note: note.trim(),
      byMethod: sum.byMethod,
    })
    await save('registerSessions')
    const d = s.difference!
    await audit('Cierre de caja', `${db.registers.find((r) => r.id === s.registerId)?.name} · responsable ${s.responsibleName} · esperado ${formatPrice(expected)} · contado ${formatPrice(s.countedCash!)} · ${d === 0 ? 'sin diferencia' : d > 0 ? `sobran ${formatPrice(d)}` : `faltan ${formatPrice(-d)}`}`)
    return sessionJson(db, s, true)
  },

  /** Explica la diferencia de un cierre a ciegas propio, una sola vez (0024). */
  async explain(sessionId: string, note: string): Promise<RegisterSession> {
    if (cloud) return rpc('register_explain', { p_session: sessionId, p_note: note })
    requirePermission('caja.cerrar')
    if (note.trim().length < 3) throw new ApiError(400, 'Escribe qué pasó')
    const db = await loadDb()
    const s = db.registerSessions.find((x) => x.id === sessionId)
    if (!s?.closedAt) throw new ApiError(404, 'Ese cierre no existe')
    if (s.closedById !== me()?.id) throw new ApiError(403, 'Lo explica quien cerró la caja.')
    if (s.note) throw new ApiError(409, 'Ese cierre ya tiene una nota')
    s.note = note.trim().slice(0, 200)
    await save('registerSessions')
    await audit('Diferencia de caja explicada', `${db.registers.find((r) => r.id === s.registerId)?.name} · ${s.note}`)
    return sessionJson(db, s, true)
  },

  async detail(sessionId: string): Promise<SessionDetail> {
    if (cloud) return rpc('session_detail', { p_session: sessionId })
    requirePermission('caja.cerrar')
    const db = await loadDb()
    const s = db.registerSessions.find((x) => x.id === sessionId)
    if (!s) throw new ApiError(404, 'La sesión de caja ya no existe')
    if (s.responsibleId !== me()?.id && !isManager()) throw new ApiError(403, 'Solo puedes ver tu caja.')
    const users = new Map(db.users.map((u) => [u.id, u.name]))
    // A ciegas: con los importes de cada venta se podría sumar lo esperado.
    const blind = !s.closedAt && !seesExpected()
    const { invoiceLabel } = await import('./commerce')
    return {
      ...sessionJson(db, s, seesExpected() || !!s.closedAt),
      ...(blind ? { byMethod: [] } : {}),
      registerName: db.registers.find((r) => r.id === s.registerId)?.name ?? 'Caja',
      movements: db.cashMovements.filter((m) => m.sessionId === s.id).map(({ kind, amount, reason, userName, at }) => ({ kind, amount, reason, userName, at })),
      sales: db.sales
        .filter((x) => !x.test && (x.sessionId === s.id || (x.voidSessionId === s.id && x.status === 'anulada')))
        .map((x) => ({ x, here: x.voidSessionId === s.id && x.sessionId !== s.id }))
        .sort((a, b) => (a.here ? a.x.voidedAt! : a.x.at).localeCompare(b.here ? b.x.voidedAt! : b.x.at))
        .map(({ x, here }) => ({ id: x.id, label: invoiceLabel(x), at: x.at, total: blind ? null : x.total, paymentMethod: x.paymentMethod, payments: blind ? null : x.payments, status: x.status, userName: users.get(x.userId ?? '') ?? 'Usuario', voidedHere: here, voidedAt: x.voidedAt ?? null })),
    }
  },

  async history(): Promise<RegisterSession[]> {
    if (cloud) return rpc('register_history', { p_register: null })
    requirePermission('caja.historial')
    const db = await loadDb()
    return db.registerSessions
      .filter((s) => s.closedAt)
      .sort((a, b) => b.closedAt!.localeCompare(a.closedAt!))
      .slice(0, 200)
      .map((s) => ({ ...sessionJson(db, s, true), registerName: db.registers.find((r) => r.id === s.registerId)?.name }))
  },
}
