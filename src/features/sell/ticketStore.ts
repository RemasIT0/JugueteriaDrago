import type { InvoiceType, PaymentMethod } from '@/types'

/**
 * El ticket en curso se guarda en este equipo, por usuario: si se recarga la página o se corta la luz,
 * al volver a Vender sigue armado. Incluye el identificador del cobro: si la venta ya se había registrado
 * justo antes del corte, cobrar de nuevo devuelve esa misma venta en vez de registrar otra.
 * Precios y stock no se guardan: se recalculan con los datos actuales y la base los valida al cobrar.
 */
export interface SavedTicket {
  v: 1
  savedAt: number
  lines: { productId: string; qty: number }[]
  pay: PaymentMethod
  card: string | null
  installments: number
  invoice: InvoiceType
  name: string
  doc: string
  coupon: { code: string; percent: number } | null
  requestId: string | null
}

/** Un ticket olvidado de otro día no se recupera. */
const MAX_AGE = 12 * 3_600_000
const key = (userId: string) => `dragotoy-ticket-${userId}`
const PAYS: PaymentMethod[] = ['efectivo', 'debito', 'credito', 'transferencia', 'mercadopago']

export function loadTicket(userId: string): SavedTicket | null {
  try {
    const raw = localStorage.getItem(key(userId))
    if (!raw) return null
    const t = JSON.parse(raw) as SavedTicket
    const shapeOk =
      t?.v === 1 &&
      Array.isArray(t.lines) &&
      t.lines.every((l) => typeof l.productId === 'string' && Number.isInteger(l.qty) && l.qty > 0) &&
      PAYS.includes(t.pay) &&
      ['A', 'B', 'X'].includes(t.invoice)
    if (!shapeOk || Date.now() - t.savedAt > MAX_AGE || !t.lines.length) {
      clearTicket(userId)
      return null
    }
    return t
  } catch {
    return null
  }
}

export function saveTicket(userId: string, t: Omit<SavedTicket, 'v' | 'savedAt'>) {
  try {
    localStorage.setItem(key(userId), JSON.stringify({ ...t, v: 1, savedAt: Date.now() }))
  } catch {
    /* sin almacenamiento: el ticket no sobrevive a una recarga, pero la venta funciona igual */
  }
}

export function clearTicket(userId: string) {
  try {
    localStorage.removeItem(key(userId))
  } catch {
    /* nada que borrar */
  }
}
