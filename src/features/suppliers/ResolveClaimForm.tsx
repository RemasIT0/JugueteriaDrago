import { LuLoaderCircle as Loader2 } from 'react-icons/lu'
import { useState } from 'react'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { Field, Input } from '@/components/ui/Field'
import { toast } from '@/components/ui/Toaster'
import { money } from '@/lib/cash'
import { formatPrice } from '@/lib/format'
import { supplierClaimsApi } from '@/services/suppliers'
import { useInventory } from '@/stores/inventory'
import type { SupplierClaim } from '@/types'

type Outcome = 'cambio' | 'reembolso' | 'otro'
const OUTCOMES: [Outcome, string][] = [
  ['cambio', 'Mandaron productos nuevos'],
  ['reembolso', 'Devolvieron el dinero'],
  ['otro', 'Otro acuerdo'],
]
const PLACEHOLDER: Record<Outcome, string> = {
  cambio: 'Ej.: los trajo el lunes',
  reembolso: 'Ej.: nota de crédito N° 123',
  otro: 'Ej.: lo descuentan de la próxima compra',
}

/** «Resuelto»: cómo respondió el proveedor. Los productos nuevos entran al stock; el dinero queda anotado en el reclamo. */
export function ResolveClaimForm({ claim, onCancel, onDone }: { claim: SupplierClaim; onCancel: () => void; onDone: () => Promise<void> }) {
  // Puede resolverse distinto de lo que se pidió: se parte de lo pedido y se puede cambiar.
  const [outcome, setOutcome] = useState<Outcome>(claim.request === 'sin definir' ? 'cambio' : claim.request)
  const [units, setUnits] = useState(String(claim.qty))
  const [amount, setAmount] = useState(claim.unitCost ? String(claim.unitCost * claim.qty) : '')
  const [detail, setDetail] = useState('')
  const [busy, setBusy] = useState(false)
  const n = Number(units)
  const paid = money(amount)
  const valid = outcome === 'cambio' ? Number.isInteger(n) && n >= 1 && n <= claim.qty : outcome === 'reembolso' ? paid > 0 : detail.trim().length >= 3

  const submit = async () => {
    if (!valid || busy) return
    setBusy(true)
    const what = outcome === 'cambio' ? `Cambio: entraron ${n} al stock` : outcome === 'reembolso' ? `Reembolso de ${formatPrice(paid)}` : ''
    try {
      await supplierClaimsApi.resolve(claim.id, 'resuelto', [what, detail.trim()].filter(Boolean).join(' · '), outcome === 'cambio' ? n : 0)
      if (outcome === 'cambio') void useInventory.getState().refreshProducts()
      toast({ tone: 'ok', text: outcome === 'cambio' && n < claim.qty ? `+${n} al stock · faltan ${claim.qty - n}` : `Reclamo resuelto${outcome === 'cambio' ? ` · +${n} al stock` : ''}` })
      await onDone()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo resolver el reclamo.' })
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => (e.preventDefault(), void submit())} className="flex flex-col gap-3 rounded-2xl bg-sunken p-3">
      <p className="text-sm font-black">¿Cómo lo resolvió {claim.supplierName}?</p>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Cómo se resolvió">
        {OUTCOMES.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={outcome === id}
            onClick={() => setOutcome(id)}
            className={clsx('min-h-9 rounded-xl px-3 text-sm font-extrabold', outcome === id ? 'bg-ink text-surface' : 'bg-surface text-ink-soft hover:text-ink')}
          >
            {label}
          </button>
        ))}
      </div>
      {outcome === 'cambio' && (
        <Field label={`Cuántos llegaron (de ${claim.qty})`} htmlFor="rc-units" error={valid ? undefined : `Entre 1 y ${claim.qty}`} hint={valid && n < claim.qty ? `Entran al stock; los ${claim.qty - n} que faltan siguen pendientes` : 'Entran al stock para vender'}>
          <Input id="rc-units" inputMode="numeric" className="num" value={units} onChange={(e) => setUnits(e.target.value.replace(/\D/g, ''))} />
        </Field>
      )}
      {outcome === 'reembolso' && (
        <Field label="Cuánto devolvieron" htmlFor="rc-amount" error={amount && !valid ? 'Escribe un monto mayor a $0' : undefined} hint="Queda anotado en el reclamo; no mueve la caja">
          <Input id="rc-amount" inputMode="decimal" className="num" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="$ 0" />
        </Field>
      )}
      <Field label={outcome === 'otro' ? 'Qué acordaron' : 'Detalle (opcional)'} htmlFor="rc-detail">
        <Input id="rc-detail" maxLength={200} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder={PLACEHOLDER[outcome]} />
      </Field>
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancelar
        </Button>
        <Button type="submit" size="sm" variant="primary" className="flex-1" disabled={busy || !valid}>
          {busy && <Loader2 className="size-4 animate-spin" />} Marcar como resuelto
        </Button>
      </div>
    </form>
  )
}
