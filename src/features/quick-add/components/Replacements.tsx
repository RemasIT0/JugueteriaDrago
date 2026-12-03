import { LuRefreshCw as Refresh } from 'react-icons/lu'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { toast } from '@/components/ui/Toaster'
import { onExternalChange } from '@/services/localDb'
import { supplierClaimsApi } from '@/services/suppliers'
import { useInventory } from '@/stores/inventory'
import type { SupplierClaim } from '@/types'

/** Cambios por dañados que el dueño le pidió al proveedor: cuando llegan, los recibe quien repone. */
export function Replacements() {
  const [list, setList] = useState<SupplierClaim[]>([])
  const [units, setUnits] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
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

  const receive = async (c: SupplierClaim) => {
    const n = Number(units[c.id] ?? c.qty)
    if (!Number.isInteger(n) || n < 1 || n > c.qty) return toast({ tone: 'error', text: `Entre 1 y ${c.qty} unidades` })
    setBusy(true)
    try {
      await supplierClaimsApi.receive(c.id, n)
      toast({ tone: 'ok', text: `+${n} ${c.productName}${n < c.qty ? ` · faltan ${c.qty - n}` : ''}` })
      void useInventory.getState().refreshProducts()
      load()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo recibir el reemplazo.' })
    } finally {
      setBusy(false)
    }
  }

  if (!list.length) return null
  return (
    <section aria-labelledby="rep-t" className="flex flex-col gap-3 rounded-3xl bg-surface p-4 shadow-card sm:p-5">
      <h2 id="rep-t" className="flex items-center gap-2 font-black">
        <Refresh className="size-5 text-sol-ink" aria-hidden /> Reemplazos por llegar
        <span className="num rounded-full bg-sol-wash px-2 py-0.5 text-sm text-sol-ink">{list.length}</span>
      </h2>
      <ul className="divide-y divide-line">
        {list.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0 flex-1">
              <span className="block font-extrabold">
                {c.qty}× {c.productName}
              </span>
              <span className="block text-xs font-semibold text-ink-soft">{c.supplierName} · cambio por dañados</span>
            </span>
            <input
              inputMode="numeric"
              aria-label={`Cuántos reemplazos llegaron de ${c.productName}`}
              value={units[c.id] ?? String(c.qty)}
              onChange={(e) => setUnits((u) => ({ ...u, [c.id]: e.target.value.replace(/\D/g, '') }))}
              className="num h-11 w-16 rounded-xl border-2 border-line bg-surface px-2 text-right font-black focus:border-turquesa focus:shadow-focus focus:outline-none"
            />
            <Button variant="secondary" disabled={busy} onClick={() => void receive(c)}>
              Recibir
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
