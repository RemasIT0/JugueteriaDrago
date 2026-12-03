import { LuChevronRight as ChevronRight, LuLoaderCircle as Loader2, LuTruck as Truck } from 'react-icons/lu'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Field, Input } from '@/components/ui/Field'
import { toast } from '@/components/ui/Toaster'
import { DamagePicker, damageOk, damageText, emptyDamage } from '@/features/suppliers/DamagePicker'
import { ask } from '@/lib/ask'
import { formatDate } from '@/lib/format'
import { onExternalChange } from '@/services/localDb'
import { supplierClaimsApi } from '@/services/suppliers'
import { useInventory } from '@/stores/inventory'
import type { SupplierClaim } from '@/types'

/** Cambios que el dueño le pidió al proveedor: llegan como un pedido y al stock entra solo lo que vino bien. */
export function Replacements() {
  const [list, setList] = useState<SupplierClaim[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const load = useCallback(() => {
    supplierClaimsApi
      .list()
      .then((l) => setList(l.filter((c) => c.status === 'pendiente' && c.request === 'cambio' && c.productId)))
      .catch(() => setList([]))
  }, [])
  useEffect(() => {
    load()
    return onExternalChange((t) => t === 'supplierClaims' && load())
  }, [load])

  if (!list.length) return null
  return (
    <section aria-labelledby="rep-t" className="flex flex-col gap-3 rounded-3xl bg-surface p-4 shadow-card sm:p-5">
      <h2 id="rep-t" className="flex items-center gap-2 font-black">
        <Truck className="size-5 text-sol-ink" aria-hidden /> Cambios por llegar
        <span className="num rounded-full bg-sol-wash px-2 py-0.5 text-sm text-sol-ink">{list.length}</span>
      </h2>
      <ul className="flex flex-col gap-2">
        {list.map((c) => (
          <li key={c.id}>
            {openId === c.id ? (
              <ReceiveForm claim={c} onClose={() => setOpenId(null)} onDone={() => (setOpenId(null), load())} />
            ) : (
              <button type="button" onClick={() => setOpenId(c.id)} className="flex w-full items-center gap-3 rounded-2xl bg-sunken/70 px-4 py-3 text-left hover:bg-sunken">
                <span className="min-w-0 flex-1">
                  <span className="block font-extrabold">
                    {c.supplierName} · {c.qty}× {c.productName}
                  </span>
                  <span className="block truncate text-xs font-semibold text-ink-soft">
                    Cambio por dañados del {formatDate(c.createdAt)}
                    {c.note && ` · ${c.note}`}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-sm font-black text-turquesa-ink">
                  Recibir <ChevronRight className="size-4" aria-hidden />
                </span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

function ReceiveForm({ claim: c, onClose, onDone }: { claim: SupplierClaim; onClose: () => void; onDone: () => void }) {
  const [good, setGood] = useState('')
  const [bad, setBad] = useState('')
  const [damage, setDamage] = useState(emptyDamage)
  const [busy, setBusy] = useState(false)
  const ok = Number(good)
  const ko = Number(bad)
  const total = ok + ko
  const error = total > c.qty ? `Se esperan ${c.qty}` : undefined
  const valid = total >= 1 && !error && (!ko || damageOk(damage))
  const missing = c.qty - total

  const submit = async () => {
    if (!valid || busy) return
    const parts = [ok && `entran ${ok} al stock`, ko && `${ko} en mal estado vuelven al dueño para que decida`, missing && `faltan ${missing}`].filter(Boolean).join(', ')
    if (!(await ask({ title: `¿Recibir el cambio de ${c.productName}?`, message: `Revisa: ${parts}.`, confirmLabel: 'Confirmar llegada' }))) return
    setBusy(true)
    try {
      await supplierClaimsApi.receive(c.id, ok, ko, damageText(damage))
      toast({ tone: 'ok', text: `${c.productName}: ${parts}` })
      void useInventory.getState().refreshProducts()
      onDone()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo recibir el cambio.' })
      setBusy(false)
    }
  }

  const id = `rep-${c.id}`
  return (
    <form onSubmit={(e) => (e.preventDefault(), void submit())} className="flex flex-col gap-3 rounded-2xl border-2 border-line p-4">
      <p className="font-extrabold">
        {c.supplierName} · se esperan {c.qty}× {c.productName}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Llegaron bien" htmlFor={`${id}-ok`} error={error} hint={!error && total > 0 && missing > 0 ? `Faltan ${missing}: siguen por llegar` : undefined}>
          <Input id={`${id}-ok`} autoFocus inputMode="numeric" className="num" value={good} onChange={(e) => setGood(e.target.value.replace(/\D/g, ''))} placeholder="0" />
        </Field>
        <Field label="Llegaron mal" htmlFor={`${id}-ko`}>
          <Input id={`${id}-ko`} inputMode="numeric" className="num" value={bad} onChange={(e) => setBad(e.target.value.replace(/\D/g, ''))} placeholder="0" />
        </Field>
      </div>
      {ko > 0 && (
        <Field label="Qué daño tienen" htmlFor={`${id}-dmg`}>
          <DamagePicker id={`${id}-dmg`} value={damage} onChange={setDamage} />
        </Field>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
          Volver
        </Button>
        <Button type="submit" variant="primary" className="flex-1" disabled={busy || !valid}>
          {busy && <Loader2 className="size-4 animate-spin" />} Confirmar llegada
        </Button>
      </div>
    </form>
  )
}
