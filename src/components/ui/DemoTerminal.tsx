import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LuCreditCard, LuSmartphone } from 'react-icons/lu'
import { Button } from './Button'
import { Input } from './Field'
import { formatPrice } from '@/lib/format'
import { paymentNames } from '@/lib/payments'
import { simRef, TEST_CARDS, testCard, useTerminal } from '@/lib/demoTerminal'

export function DemoTerminal() {
  const charge = useTerminal((s) => s.charge)
  return charge && createPortal(<Terminal key={charge.id} charge={charge} />, document.body)
}

function Terminal({ charge }: { charge: NonNullable<ReturnType<typeof useTerminal.getState>['charge']> }) {
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [number, setNumber] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [waiting, setWaiting] = useState(false)
  const card = charge.method === 'debito' || charge.method === 'credito'

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    box.current?.querySelector<HTMLElement>('button, input')?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        charge.resolve(null)
      }
      if (e.key !== 'Tab' || !box.current) return
      const items = [...box.current.querySelectorAll<HTMLElement>('button, input')].filter((el) => !el.hasAttribute('disabled'))
      const [a, z] = [items[0], items[items.length - 1]]
      const to = e.shiftKey ? (document.activeElement === a ? z : null) : document.activeElement === z ? a : null
      if (to) {
        e.preventDefault()
        to.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(timer.current)
      window.removeEventListener('keydown', onKey)
      prev?.focus?.()
    }
  }, [charge])

  const run = (result: ReturnType<typeof testCard> | { ok: true; last4?: undefined }) => {
    setError(null)
    setWaiting(true)
    timer.current = setTimeout(() => {
      if (result.ok) return charge.resolve({ reference: simRef(), last4: result.last4 })
      setWaiting(false)
      setNumber('')
      setError(result.error)
    }, 1200)
  }

  return (
    <div className="fixed inset-0 z-[95] flex items-end justify-center bg-ink/50 sm:items-center sm:p-6">
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        className="flex max-h-[90dvh] w-full flex-col gap-4 overflow-y-auto rounded-t-3xl bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-ink shadow-lift sm:max-w-md sm:rounded-3xl sm:p-6"
      >
        <p className="rounded-xl bg-sol/25 px-3 py-2 text-sm font-black">Demostración: no se cobra dinero real.</p>
        <div>
          <h2 id={id} className="flex items-center gap-2 text-lg font-black">
            {card ? <LuCreditCard aria-hidden /> : <LuSmartphone aria-hidden />} Cobro con {paymentNames[charge.method]}
          </h2>
          <p className="num mt-1 text-3xl font-black">{formatPrice(charge.amount)}</p>
          {(charge.installments ?? 1) > 1 && <p className="text-sm font-bold text-ink-soft">{charge.installments} cuotas</p>}
        </div>

        {card ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              if (!waiting) run(testCard(number))
            }}
          >
            <div className="flex flex-col gap-2">
              {TEST_CARDS.map((c) => (
                <Button key={c.number} type="button" size="sm" variant="secondary" disabled={waiting} onClick={() => (setNumber(c.number), setError(null))}>
                  {c.label}
                </Button>
              ))}
            </div>
            <Input aria-label="Número de tarjeta de prueba" placeholder="Número de tarjeta de prueba" inputMode="numeric" autoComplete="off" maxLength={23} value={number} disabled={waiting} onChange={(e) => setNumber(e.target.value)} />
            <Button type="submit" disabled={waiting || !number.trim()}>{waiting ? 'Procesando…' : 'Pasar tarjeta'}</Button>
          </form>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-semibold text-ink-soft">{waiting ? 'Confirmando el pago…' : 'Esperando que el cliente pague. Elige qué pasa en la demostración.'}</p>
            <Button disabled={waiting} onClick={() => run({ ok: true })}>El cliente pagó</Button>
            <Button variant="secondary" disabled={waiting} onClick={() => run({ ok: false, error: 'El pago no llegó. Pide que lo intente otra vez o cambia el medio de pago.' })}>El pago no llegó</Button>
          </div>
        )}
        <p role="alert" className="text-sm font-bold text-peligro empty:hidden">{error}</p>
        <Button variant="ghost" onClick={() => charge.resolve(null)}>Cancelar cobro</Button>
      </div>
    </div>
  )
}
