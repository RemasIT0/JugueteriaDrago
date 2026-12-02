import { LuPackageCheck as PackageCheck } from 'react-icons/lu'
import { useCallback, useEffect, useState } from 'react'
import { formatDate, formatTime } from '@/lib/format'
import { onExternalChange } from '@/services/localDb'
import { receptionLabel, receptionsApi } from '@/services/receptions'
import type { Reception } from '@/types'

/** Las últimas recepciones confirmadas (en lugar de la pila de «deshacer»: una recepción queda registrada). */
export function RecentReceptions({ version }: { version: number }) {
  const [list, setList] = useState<Reception[] | null>(null)
  const load = useCallback(() => {
    receptionsApi
      .list()
      .then((l) => setList(l.slice(0, 6)))
      .catch(() => setList([]))
  }, [])
  useEffect(() => {
    load()
  }, [load, version])
  useEffect(() => onExternalChange((t) => t === 'receptions' && load()), [load])

  return (
    <section aria-label="Últimas recepciones" className="flex min-w-0 flex-col gap-3">
      <h2 className="px-1 text-sm font-black text-ink-soft">Últimas recepciones</h2>
      {!list?.length ? (
        <div className="grid place-items-center gap-2 rounded-3xl border-2 border-dashed border-line px-6 py-10 text-center">
          <PackageCheck className="size-8 text-ink-soft" strokeWidth={2} aria-hidden />
          <p className="text-sm font-bold text-ink-soft">{list ? 'Las recepciones que confirmes aparecen acá.' : 'Cargando…'}</p>
        </div>
      ) : (
        <ol className="flex flex-col gap-2.5">
          {list.map((r) => {
            const ok = r.items.reduce((a, i) => a + i.ok, 0)
            const dmg = r.items.reduce((a, i) => a + i.damaged, 0)
            const pen = r.items.reduce((a, i) => a + i.pending, 0)
            return (
              <li key={r.id} className="rounded-2xl bg-surface px-4 py-3 shadow-card">
                <p className="flex justify-between gap-2 text-sm font-black">
                  <span className="truncate">
                    {receptionLabel(r.number)} · {r.supplierName}
                  </span>
                  <span className="num shrink-0 text-xs font-bold text-ink-soft">
                    {formatDate(r.at)} {formatTime(r.at)}
                  </span>
                </p>
                <p className="num text-xs font-semibold text-ink-soft">
                  {r.items.length} producto{r.items.length === 1 ? '' : 's'} · {ok} al stock
                  {dmg > 0 && <span className="text-peligro"> · {dmg} dañados</span>}
                  {pen > 0 && ` · faltan ${pen}`}
                  {r.reference && ` · remito ${r.reference}`} · {r.userName}
                </p>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
