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

export function quotePayments(parts: PaymentPart[], base: number, cards: CardPlan[], refund = false) {
  if (parts.length < 2 || parts.length > 5 || new Set(parts.map((p) => p.method)).size !== parts.length)
    return { ok: false as const, error: 'Elige de dos a cinco medios distintos.' }
  const payments: SalePayment[] = []
  for (const part of parts) {
    if (!Object.hasOwn(paymentNames, part.method) || !Number.isFinite(part.amount) || part.amount <= 0 || Math.abs(part.amount - cents(part.amount) / 100) > 0.0000001)
      return { ok: false as const, error: 'Ingresa un importe válido, mayor a cero, por medio de pago.' }
    const reference = part.reference?.trim().slice(0, 120)
    if (part.verified && part.method !== 'efectivo' && !reference)
      return { ok: false as const, error: 'Ingresa la referencia del pago verificado.' }
    const verified = part.method !== 'efectivo' && !!part.verified
    if (refund) {
      payments.push({ method: part.method, amount: part.amount, reference, verified })
      continue
    }
    const row = quote(cards, part.method, part.card ?? null, part.installments ?? 1, part.amount)
    if (!row.ok) return row
    payments.push({ ...part, amount: row.total, installments: row.installments, surcharge: row.surcharge, reference, verified })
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
      return label + ' ' + formatPrice(part.amount) + (part.reference ? ' · Ref. ' + part.reference : '')
        + (part.method !== 'efectivo' ? (part.verified ? ' · Verificado por operador' : ' · Registrado') : '')
    }).join(' / ')
  }
  return paymentDetail(cards, sale, paymentNames[sale.paymentMethod], formatPrice)
}
