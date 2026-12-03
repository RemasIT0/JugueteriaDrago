import { create } from 'zustand'
import type { CardPlan } from './cards'
import { payDetail, payProblem } from './payments'
import type { PaymentMethod, PaymentPart, SalePayment } from '@/types'

/** Cobro simulado para mostrar el sistema. Solo si se compila con VITE_DEMO_PAYMENTS=1: publicado no existe. */
export const demoPayments = import.meta.env.VITE_DEMO_PAYMENTS === '1'

/** Números de prueba públicos: no pertenecen a nadie. Cualquier otro se rechaza sin guardarlo. */
export const TEST_CARDS = [
  { label: 'Tarjeta aprobada', number: '4509953566233704', error: null },
  { label: 'Otra tarjeta aprobada', number: '5031755734530604', error: null },
  { label: 'Tarjeta sin fondos', number: '4000000000009995', error: 'Fondos insuficientes. Pide otra tarjeta u otro medio de pago.' },
] as const

export function testCard(number: string): { ok: true; last4: string } | { ok: false; error: string } {
  const card = TEST_CARDS.find((c) => c.number === number.replace(/\D/g, ''))
  if (!card) return { ok: false, error: 'Esta demostración solo acepta las tarjetas de prueba. No ingreses una tarjeta real.' }
  return card.error ? { ok: false, error: card.error } : { ok: true, last4: card.number.slice(-4) }
}

export interface Charge {
  method: PaymentMethod
  amount: number
  installments?: number
}
export interface Approved {
  reference: string
  last4?: string
}
export const useTerminal = create<{ charge: (Charge & { id: number; resolve: (r: Approved | null) => void }) | null }>(() => ({ charge: null }))

let seq = 0
/** Abre la terminal. Devuelve el número de operación simulado, o null si no se cobró. */
export const demoCharge = (c: Charge) =>
  new Promise<Approved | null>((resolve) =>
    useTerminal.setState({
      charge: { ...c, id: ++seq, resolve: (ref) => (useTerminal.setState({ charge: null }), resolve(ref)) },
    }),
  )

export const simRef = () => {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 100_000_000
  return `SIM-${String(n).padStart(8, '0')}`
}

/**
 * Consigue el pago antes de registrar la venta: simulado en la demostración, o con los datos que anotó quien cobra.
 * `approvals` recuerda lo ya aprobado en esta venta: si algo falla después, al reintentar no se cobra dos veces.
 */
export async function collectPayment(
  c: { pay: PaymentPart; parts?: PaymentPart[]; quoted?: SalePayment[]; cards: CardPlan[] },
  approvals: Map<string, Approved>,
): Promise<{ ok: true; pay: PaymentPart; parts?: PaymentPart[] } | { ok: false; error: string }> {
  const one = async (p: PaymentPart, amount: number): Promise<{ ok: true; part: PaymentPart } | { ok: false; error: string }> => {
    if (p.method === 'efectivo') return { ok: true, part: p }
    const hasCards = c.cards.some((x) => x.active && (p.method === 'credito' ? x.credit : x.debit))
    // En la demostración la terminal completa los dígitos y la autorización: antes solo hace falta la marca.
    const missing = payProblem(demoPayments ? { ...p, reference: 'SIM-', last4: '0000' } : p, hasCards)
    if (missing) return { ok: false, error: missing }
    if (!demoPayments) {
      const clean = payDetail(p)
      return clean.ok ? { ok: true, part: { ...p, ...clean.detail } } : clean
    }
    const key = `${p.method}|${amount}|${p.card ?? ''}|${p.installments ?? 1}`
    const done = approvals.get(key) ?? (await demoCharge({ method: p.method, amount, installments: p.installments }))
    if (!done) return { ok: false, error: 'El pago no se aprobó. La venta no se registró.' }
    approvals.set(key, done)
    return { ok: true, part: { ...p, ...done, verified: true } }
  }
  if (!c.parts) {
    const r = await one(c.pay, c.pay.amount)
    return r.ok ? { ok: true, pay: r.part } : r
  }
  const parts: PaymentPart[] = []
  for (const [i, p] of c.parts.entries()) {
    const r = await one(p, c.quoted?.[i]?.amount ?? p.amount)
    if (!r.ok) return r
    parts.push(r.part)
  }
  return { ok: true, pay: c.pay, parts }
}
