import { LuSearch as Search } from 'react-icons/lu'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Field'
import { matches, toSearchable } from '@/lib/search'
import { stockLevel } from '@/lib/format'
import { useInventory } from '@/stores/inventory'

/** Enter en una planilla: baja a la misma columna de la fila siguiente (Tab cambia de columna, como siempre). */
export function nextRowOnEnter(e: React.KeyboardEvent<HTMLElement>) {
  const el = e.target
  if (e.key !== 'Enter' || !(el instanceof HTMLInputElement) || !el.dataset.col) return
  e.preventDefault()
  const same = [...e.currentTarget.querySelectorAll<HTMLInputElement>(`input[data-col="${el.dataset.col}"]`)]
  const next = same[same.indexOf(el) + (e.shiftKey ? -1 : 1)]
  next?.focus()
  next?.select()
}

/** Elegir varios juguetes con casillas: buscador, filtros y «Agregar N». */
export function ProductPicker({ supplierId, exclude, onAdd }: { supplierId?: string; exclude: string[]; onAdd: (ids: string[]) => void }) {
  const products = useInventory((s) => s.products)
  const categories = useInventory((s) => s.categories)
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('')
  const [mine, setMine] = useState(false)
  const [low, setLow] = useState(false)
  const [picked, setPicked] = useState<string[]>([])

  const list = useMemo(() => {
    return products
      .filter((p) => !p.syncState && !exclude.includes(p.id))
      .filter((p) => (!cat || p.categoryId === cat) && (!mine || p.supplierId === supplierId) && (!low || stockLevel(p) === 'bajo'))
      .filter((p) => !q.trim() || matches(toSearchable(`${p.name} ${p.sku} ${p.brand}`), q))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))
  }, [products, exclude, q, cat, mine, low, supplierId])
  const shown = list.slice(0, 100)
  const allOn = shown.length > 0 && shown.every((p) => picked.includes(p.id))
  const toggle = (id: string) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]))

  return (
    <div className="flex flex-col gap-3 rounded-2xl border-2 border-line p-3" role="group" aria-label="Elegir juguetes">
      <div className="flex flex-wrap gap-2">
        <label className="relative min-w-[12rem] flex-1">
          <span className="sr-only">Buscar juguete</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-soft" aria-hidden />
          <input
            id="pp-q"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), shown.length === 1 && toggle(shown[0].id))}
            placeholder="Nombre, marca o código"
            className="h-10 w-full rounded-xl border-2 border-line bg-surface pl-9 pr-3 font-bold focus:border-turquesa focus:shadow-focus focus:outline-none"
          />
        </label>
        <Select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Categoría" className="h-10 w-auto">
          <option value="">Todas las categorías</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm font-bold">
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-4" checked={low} onChange={(e) => setLow(e.target.checked)} /> Solo stock bajo
        </label>
        {supplierId && (
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-4" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Solo de este proveedor
          </label>
        )}
        {shown.length > 0 && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4"
              checked={allOn}
              onChange={() => setPicked((l) => (allOn ? l.filter((id) => !shown.some((p) => p.id === id)) : [...new Set([...l, ...shown.map((p) => p.id)])]))}
            />
            Marcar los {shown.length} de la lista
          </label>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="py-4 text-center text-sm font-semibold text-ink-soft">Ningún juguete coincide.</p>
      ) : (
        <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl bg-sunken/60">
          {shown.map((p) => (
            <li key={p.id}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-sunken">
                <input type="checkbox" className="size-4 shrink-0" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} />
                <span className="min-w-0 flex-1 truncate text-sm font-extrabold">{p.name}</span>
                <span className="num shrink-0 text-xs font-semibold text-ink-soft">
                  hay {p.stock} · mín. {p.minStock}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {list.length > shown.length && <p className="text-xs font-semibold text-ink-soft">Se ven 100 de {list.length}: escribe para acotar.</p>}
      <Button type="button" variant="primary" className="w-fit" disabled={!picked.length} onClick={() => (onAdd(picked), setPicked([]), setQ(''))}>
        {picked.length ? `Agregar ${picked.length} a la planilla` : 'Agregar a la planilla'}
      </Button>
    </div>
  )
}
