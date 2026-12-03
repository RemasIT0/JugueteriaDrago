import type { PaymentMethod } from '@/types'

/** Una tarjeta que acepta el local: si sirve para crédito y/o débito, y sus planes de cuotas con el recargo de cada uno. */
export interface CardPlan {
  id: string
  name: string
  credit: boolean
  debit: boolean
  active: boolean
  /** Cuotas en crédito: n = cantidad de cuotas, surcharge = recargo en % sobre el total. */
  installments: { n: number; surcharge: number }[]
}

/**
 * Tarjetas conocidas en Argentina con planes iniciales. Los recargos son un punto de partida:
 * la dueña los ajusta en Facturación → Tarjetas y cuotas según lo que le cobra su procesador de pagos.
 * Es la misma lista que la migración 0009 guarda en la base.
 */
export const DEFAULT_CARDS: CardPlan[] = [
  { id: 'visa', name: 'Visa', credit: true, debit: true, active: true, installments: [{ n: 1, surcharge: 0 }, { n: 3, surcharge: 10 }, { n: 6, surcharge: 20 }, { n: 12, surcharge: 40 }] },
  { id: 'mastercard', name: 'Mastercard', credit: true, debit: true, active: true, installments: [{ n: 1, surcharge: 0 }, { n: 3, surcharge: 10 }, { n: 6, surcharge: 20 }, { n: 12, surcharge: 40 }] },
  { id: 'amex', name: 'American Express', credit: true, debit: false, active: true, installments: [{ n: 1, surcharge: 0 }, { n: 3, surcharge: 12 }, { n: 6, surcharge: 24 }] },
  { id: 'cabal', name: 'Cabal', credit: true, debit: true, active: true, installments: [{ n: 1, surcharge: 0 }, { n: 3, surcharge: 10 }, { n: 6, surcharge: 20 }] },
  { id: 'naranja', name: 'Naranja X', credit: true, debit: false, active: true, installments: [{ n: 1, surcharge: 0 }, { n: 3, surcharge: 10 }, { n: 6, surcharge: 20 }, { n: 12, surcharge: 40 }] },
  { id: 'nativa', name: 'Nativa', credit: true, debit: false, active: true, installments: [{ n: 1, surcharge: 0 }, { n: 3, surcharge: 10 }, { n: 6, surcharge: 20 }] },
  { id: 'maestro', name: 'Maestro', credit: false, debit: true, active: true, installments: [] },
]

/** Bancos emisores que se sugieren al cobrar (se puede escribir otro). */
export const BANKS = ['Banco Nación', 'Banco Provincia', 'Banco Ciudad', 'BBVA', 'Brubank', 'Credicoop', 'Galicia', 'HSBC', 'ICBC', 'Macro', 'Mercado Pago', 'Naranja X', 'Patagonia', 'Santander', 'Supervielle', 'Ualá']

const round2 = (n: number) => Math.round(n * 100) / 100

export type Quote = { ok: true; surcharge: number; percent: number; total: number; perInstallment: number; installments: number } | { ok: false; error: string }

/**
 * Cuánto se cobra con un medio de pago, una tarjeta y una cantidad de cuotas, sobre un total ya con descuentos.
 * Misma regla que card_quote en la base (supabase/migrations/0009): la pantalla muestra lo mismo que se registra.
 */
export function quote(cards: CardPlan[], method: PaymentMethod, cardId: string | null | undefined, installments: number | null | undefined, base: number): Quote {
  const n = installments ?? 1
  const card = cardId ? cards.find((c) => c.id === cardId) : null
  if (cardId && (!card || !card.active)) return { ok: false, error: 'Esa tarjeta no está habilitada' }
  if (method !== 'credito' && method !== 'debito' && cardId) return { ok: false, error: 'La tarjeta solo va con débito o crédito' }
  if (method === 'debito' && card && !card.debit) return { ok: false, error: `${card.name} no es tarjeta de débito` }
  if (method === 'credito' && card && !card.credit) return { ok: false, error: `${card.name} no es tarjeta de crédito` }
  let percent = 0
  if (method === 'credito' && card) {
    const plan = card.installments.find((p) => p.n === n)
    if (!plan) return { ok: false, error: `${card.name} no tiene plan de ${n} cuotas` }
    percent = plan.surcharge
  } else if (n !== 1) return { ok: false, error: 'Las cuotas son solo con tarjeta de crédito' }
  const surcharge = round2(base * (percent / 100))
  const total = round2(base + surcharge)
  return { ok: true, surcharge, percent, total, perInstallment: round2(total / n), installments: n }
}

/** Revisa la lista que guarda la dueña (misma validación que la base). Devuelve el primer problema o null. */
export function cardsProblem(cards: CardPlan[]): string | null {
  const ids = new Set<string>()
  for (const c of cards) {
    if (!/^[a-z0-9-]{2,30}$/.test(c.id)) return 'Identificador de tarjeta inválido'
    if (ids.has(c.id)) return `La tarjeta ${c.name} está repetida`
    ids.add(c.id)
    if (!c.name.trim()) return 'Hay una tarjeta sin nombre'
    if (!c.credit && !c.debit) return `${c.name}: marca si es de crédito, de débito o ambas`
    if (c.credit && !c.installments.length) return `${c.name}: agrega al menos un plan de cuotas`
    const ns = new Set<number>()
    for (const p of c.installments) {
      if (!Number.isInteger(p.n) || p.n < 1 || p.n > 24) return `${c.name}: las cuotas van de 1 a 24`
      if (ns.has(p.n)) return `${c.name}: el plan de ${p.n} cuotas está repetido`
      ns.add(p.n)
      if (!(p.surcharge >= 0 && p.surcharge <= 300)) return `${c.name}: el recargo va de 0 % a 300 %`
    }
  }
  return null
}

/** «Crédito Visa · 6 cuotas de $ 2.000» para comprobantes y listados. */
export function paymentDetail(cards: CardPlan[] | undefined, s: { paymentMethod: PaymentMethod; card?: string | null; installments?: number | null; total: number }, label: string, fmt: (n: number) => string) {
  const card = s.card ? (cards?.find((c) => c.id === s.card)?.name ?? s.card) : null
  const n = s.installments ?? 1
  return [label, card, n > 1 ? `${n} cuotas de ${fmt(Math.round((s.total / n) * 100) / 100)}` : null].filter(Boolean).join(' · ')
}
