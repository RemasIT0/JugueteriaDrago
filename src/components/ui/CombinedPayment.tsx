import { CardFields } from './CardFields'
import { Button } from './Button'
import { Input, Select } from './Field'
import { CardPicker } from './PayExtras'
import { formatPrice } from '@/lib/format'
import { cents, paymentNames, quotePayments } from '@/lib/payments'
import { money } from '@/lib/cash'
import { demoPayments } from '@/lib/demoTerminal'
import type { CardPlan } from '@/lib/cards'
import type { PaymentMethod, PaymentPart } from '@/types'

export type PaymentRow = Omit<PaymentPart, 'amount'> & { value: string }

export const startCombined = (): PaymentRow[] => [
  { method: 'efectivo', value: '' },
  { method: 'transferencia', value: '' },
]

export const parsePaymentRows = (rows: PaymentRow[]): PaymentPart[] =>
  rows.map(({ value, ...part }) => ({ ...part, amount: value.trim() ? money(value) : 0 }))

export function CombinedPayment({ rows, onChange, base, cards, exchange = false, refund = false, demo = demoPayments && !refund }: {
  rows: PaymentRow[]
  onChange: (rows: PaymentRow[]) => void
  base: number
  cards: CardPlan[]
  exchange?: boolean
  /** Se le devuelve plata al cliente: no hay cobro que simular ni número que exigir. */
  refund?: boolean
  demo?: boolean
}) {
  const parts = parsePaymentRows(rows)
  const allocated = parts.reduce((sum, part) => sum + (Number.isFinite(part.amount) ? cents(part.amount) : 0), 0)
  const balance = cents(base) - allocated
  const quote = quotePayments(parts, base, cards, exchange)
  const set = (i: number, patch: Partial<PaymentRow>) => onChange(rows.map((r, index) => index === i ? { ...r, ...patch } : r))
  const next = (Object.keys(paymentNames) as PaymentMethod[]).find((method) => !rows.some((row) => row.method === method))

  return (
    <fieldset className="flex min-w-0 flex-col gap-3 rounded-2xl bg-sunken p-3">
      <legend className="px-1 text-sm font-black">Dividir pago</legend>
      {rows.map((row, i) => (
        <div key={i} className="flex min-w-0 flex-col gap-2 rounded-xl bg-surface p-2">
          <div className="grid min-w-0 grid-cols-2 gap-2">
            <Select aria-label={'Medio de pago ' + (i + 1)} value={row.method} onChange={(e) => set(i, { method: e.target.value as PaymentMethod, card: null, installments: 1, reference: '', bank: '', last4: '', verified: false })}>
              {Object.entries(paymentNames).map(([method, label]) => (
                <option key={method} value={method} disabled={rows.some((r, j) => j !== i && r.method === method)}>{label}</option>
              ))}
            </Select>
            <Input aria-label={'Importe de ' + paymentNames[row.method]} inputMode="decimal" placeholder="Importe" value={row.value} onChange={(e) => set(i, { value: e.target.value })} />
          </div>
          <CardPicker cards={cards} method={row.method} card={row.card ?? null} installments={row.installments ?? 1} base={Math.max(0, parts[i].amount || 0)} brandOnly={exchange} onChange={(v) => set(i, v)} />
          <CardFields
            method={row.method}
            amount={(quote.ok && quote.payments[i]?.amount) || parts[i].amount || 0}
            detail={row}
            reference={row.reference ?? ''}
            onDetail={(d) => set(i, { bank: d.bank, last4: d.last4 })}
            onReference={(reference) => set(i, { reference, verified: !!reference.trim() && !!row.verified })}
            label={paymentNames[row.method]}
            optional={refund}
            demo={demo}
          />
          {row.method !== 'efectivo' && !demo && row.reference?.trim() && <label className="flex items-center gap-2 text-xs font-bold">
            <input type="checkbox" checked={!!row.verified} onChange={(e) => set(i, { verified: e.target.checked })} />
            Verificado en la terminal o aplicación
          </label>}
          {rows.length > 2 && <Button variant="ghost" size="sm" onClick={() => onChange(rows.filter((_, j) => i !== j))}>Quitar {paymentNames[row.method]}</Button>}
        </div>
      ))}
      {next && <Button variant="secondary" size="sm" onClick={() => onChange([...rows, { method: next, value: '' }])}>Agregar medio</Button>}
      <div aria-live="polite" className="text-sm font-bold">
        <p>Total {formatPrice(quote.ok ? quote.total : base)} · Asignado {formatPrice((allocated / 100) + (quote.ok ? quote.surcharge : 0))}</p>
        <p>{balance < 0 ? 'Exceso ' : 'Saldo pendiente '}{formatPrice(Math.abs(balance) / 100)}</p>
        {!quote.ok && rows.every((r) => r.value.trim()) && <p className="text-peligro">{quote.error}</p>}
      </div>
    </fieldset>
  )
}
