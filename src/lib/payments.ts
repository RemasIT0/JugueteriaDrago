import { paymentDetail, quote, type CardPlan } from './cards'
import { formatPrice } from './format'
import type { PaymentMethod, PaymentPart, Sale, SalePayment } from '@/types'

export const paymentNames: Record<PaymentMethod, string> = {
  efectivo: 'Efectivo',
  debito: 'Débito',
  credito: 'Crédito',
  transferencia: 'Transferencia',
  mercadopago: 'Mercado Pago',
}

export const cents = (amount: number) => Math.round(amount * 100)

/** Deja solo lo que se puede guardar de un pago. Misma regla que pay_detail en la base (0027). */
export function payDetail(p: { method: PaymentMethod; reference?: string; bank?: string; last4?: string }): { ok: true; detail: Pick<PaymentPart, 'reference' | 'bank' | 'last4'> } | { ok: false; error: string } {
  const reference = p.reference?.trim().slice(0, 120) || undefined
  if (p.method !== 'debito' && p.method !== 'credito') return { ok: true, detail: { reference } }
  const bank = p.bank?.trim().slice(0, 40) || undefined
  const last4 = p.last4?.trim() || undefined
  if ((reference ?? '').replace(/\D/g, '').length >= 13 || /\d{5,}/.test((bank ?? '').replace(/[ .-]/g, '')))
    return { ok: false, error: 'No escribas el número completo de la tarjeta: solo los últimos 4 dígitos y el número de autorización.' }
  if (last4 && !/^\d{4}$/.test(last4)) return { ok: false, error: 'Escribe solo los últimos 4 dígitos de la tarjeta.' }
  return { ok: true, detail: { reference, bank, last4 } }
}

/** Qué falta para registrar un cobro que no es en efectivo, o null si está completo. */
export function payProblem(p: { method: PaymentMethod; card?: string | null; reference?: string; bank?: string; last4?: string }, hasCards = true): string | null {
  if (p.method === 'efectivo') return null
  const card = p.method === 'debito' || p.method === 'credito'
  const clean = payDetail(p)
  if (!clean.ok) return clean.error
  if (card && hasCards && !p.card) return `Elige la marca de la tarjeta de ${p.method === 'debito' ? 'débito' : 'crédito'}.`
  if (card && !clean.detail.last4) return 'Faltan los últimos 4 dígitos de la tarjeta.'
  if ((clean.detail.reference?.length ?? 0) < 4) return `Falta el número de ${card ? 'comprobante o autorización' : 'operación'} (al menos 4 caracteres). Está en el ticket de la terminal o en la aplicación.`
  return null
}

export function quotePayments(parts: PaymentPart[], base: number, cards: CardPlan[], refund = false) {
  if (parts.length < 2 || parts.length > 5 || new Set(parts.map((p) => p.method)).size !== parts.length)
    return { ok: false as const, error: 'Elige de dos a cinco medios distintos.' }
  const payments: SalePayment[] = []
  for (const part of parts) {
    if (!Object.hasOwn(paymentNames, part.method) || !Number.isFinite(part.amount) || part.amount <= 0 || Math.abs(part.amount - cents(part.amount) / 100) > 0.0000001)
      return { ok: false as const, error: 'Ingresa un importe válido, mayor a cero, por medio de pago.' }
    const clean = payDetail(part)
    if (!clean.ok) return clean
    const { reference } = clean.detail
    if (part.verified && part.method !== 'efectivo' && !reference)
      return { ok: false as const, error: 'Ingresa la referencia del pago verificado.' }
    const verified = part.method !== 'efectivo' && !!part.verified
    if (refund) {
      payments.push({ method: part.method, amount: part.amount, card: part.card, ...clean.detail, verified })
      continue
    }
    const row = quote(cards, part.method, part.card ?? null, part.installments ?? 1, part.amount)
    if (!row.ok) return row
    payments.push({ ...part, amount: row.total, installments: row.installments, surcharge: row.surcharge, ...clean.detail, verified })
  }
  const balance = cents(base) - parts.reduce((sum, p) => sum + cents(p.amount), 0)
  const surcharge = payments.reduce((sum, p) => sum + cents(p.surcharge ?? 0), 0)
  return { ok: true as const, payments, total: (cents(base) + surcharge) / 100, surcharge: surcharge / 100, balance }
}

export function paymentEntries(sale: Pick<Sale, 'paymentMethod' | 'payments' | 'total'>) {
  return (sale.payments ?? [{ method: sale.paymentMethod, amount: Math.abs(sale.total) }])
    .map((part) => ({ ...part, amount: sale.total < 0 ? -part.amount : part.amount }))
}

export function paymentSummary(sale: Pick<Sale, 'paymentMethod' | 'payments' | 'total'> & Partial<Pick<Sale, 'card' | 'installments' | 'surcharge'>>, cards?: CardPlan[]) {
  if (sale.payments !== undefined && sale.payments !== null) {
    if (!sale.payments.length) return 'Compensado en el cambio'
    return sale.payments.map((part) => {
      const label = paymentDetail(cards, { ...part, paymentMethod: part.method, total: part.amount }, paymentNames[part.method], formatPrice)
      return label + (part.bank ? ' · ' + part.bank : '') + (part.last4 ? ' · terminada en ' + part.last4 : '') + ' ' + formatPrice(part.amount) + (part.reference ? ' · Ref. ' + part.reference : '')
        + (part.method !== 'efectivo' ? (part.verified ? ' · Verificado por operador' : ' · Registrado') : '')
    }).join(' / ')
  }
  return paymentDetail(cards, sale, paymentNames[sale.paymentMethod], formatPrice)
}
