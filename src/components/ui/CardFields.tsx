import { useId } from 'react'
import { Field, Input } from './Field'
import { BANKS } from '@/lib/cards'
import { demoPayments } from '@/lib/demoTerminal'
import { formatPrice } from '@/lib/format'
import type { PaymentMethod } from '@/types'

export interface PayDetail {
  bank?: string
  last4?: string
}

/**
 * Datos del cobro que no son efectivo. Con tarjeta: banco, últimos 4 dígitos y autorización; con transferencia o
 * Mercado Pago, el número de operación. El importe ya se sabe. En la demostración lo demás lo completa la terminal.
 */
export function CardFields({ method, amount, detail, reference, onDetail, onReference, label, optional = false, demo = demoPayments }: {
  method: PaymentMethod
  amount: number
  detail: PayDetail
  reference: string
  onDetail: (d: PayDetail) => void
  onReference: (v: string) => void
  /** Distingue los campos cuando el pago se divide. */
  label: string
  /** Devolución de dinero: se anota si lo hay. */
  optional?: boolean
  demo?: boolean
}) {
  const id = useId()
  if (method === 'efectivo') return null
  const card = method === 'debito' || method === 'credito'
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="grid min-w-0 grid-cols-2 gap-2">
        {card && (
          <Field label="Banco (si tiene)" htmlFor={`${id}-b`} className={demo ? 'col-span-2' : undefined}>
            <Input id={`${id}-b`} aria-label={`Banco emisor de ${label}`} list={`${id}-l`} maxLength={40} autoComplete="off" value={detail.bank ?? ''} onChange={(e) => onDetail({ ...detail, bank: e.target.value })} />
            <datalist id={`${id}-l`}>{BANKS.map((b) => <option key={b} value={b} />)}</datalist>
          </Field>
        )}
        {card && !demo && (
          <Field label="Últimos 4 dígitos" htmlFor={`${id}-u`}>
            <Input
              id={`${id}-u`} aria-label={`Últimos 4 dígitos de ${label}`} className="num" inputMode="numeric" autoComplete="off" maxLength={4} placeholder="0000"
              value={detail.last4 ?? ''} onChange={(e) => onDetail({ ...detail, last4: e.target.value.replace(/\D/g, '').slice(0, 4) })}
            />
          </Field>
        )}
        {!demo && (
          <Field label={(card ? 'Comprobante o autorización' : 'Número de operación') + (optional ? ' (opcional)' : '')} htmlFor={`${id}-r`} className="col-span-2">
            <Input id={`${id}-r`} aria-label={`Referencia externa de ${label}`} autoComplete="off" maxLength={card ? 20 : 120} value={reference} onChange={(e) => onReference(e.target.value)} />
          </Field>
        )}
      </div>
      <p className="text-xs font-semibold text-ink-soft">
        {demo ? 'Al cobrar se abre la terminal de demostración y completa el resto.' : optional ? `Importe ${formatPrice(amount)}.` : `Cobra ${formatPrice(amount)} en la terminal o aplicación y copia los datos del comprobante.`}
      </p>
    </div>
  )
}
