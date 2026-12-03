import { LuChevronDown as ChevronDown, LuDownload as Download, LuPackageSearch as PackageSearch, LuSearch as Search, LuTrendingUp as TrendingUp, LuZap as Zap } from 'react-icons/lu'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useSessionState } from '@/hooks/useSessionState'
import { matches, toSearchable } from '@/lib/search'
import { downloadCsv, fileDate } from '@/lib/csv'
import { Link, useSearchParams } from 'react-router-dom'
import clsx from 'clsx'
import { Button, Kbd } from '@/components/ui/Button'
import { TableSkeleton } from '@/components/ui/Skeleton'
import { STOCK_LABEL, stockLevel } from '@/lib/format'
import { bestDiscount } from '@/lib/pricing'
import { useInventory } from '@/stores/inventory'
import type { StockLevel } from '@/types'
import { useHotkeys } from '@/hooks/useHotkeys'
import { InventoryTable, type Sort, type SortKey } from './components/InventoryTable'
import { ProductDrawer } from './components/ProductDrawer'
import { PriceIncreaseDrawer } from './components/PriceIncreaseDrawer'
import { InventoryTabs } from './InventoryTabs'
import { useCan } from '@/stores/auth'

/** Cuánto le queda respecto de su mínimo: 0 = agotado; menor = más urgente. */
const urgency = (p: { stock: number; minStock: number }) => (p.stock <= 0 ? -1 : p.stock / Math.max(1, p.minStock))


export default function InventoryPage() {
  // Cambiar precios en masa es decisión del dueño (mismo permiso que editar precios).
  const canPrices = useCan('precios.editar')
  const canCosts = useCan('costos.ver')
  const suppliersList = useInventory((s) => s.suppliers)
  /** Planilla de lo que se ve (con los filtros aplicados). El costo solo para quien puede verlo. */
  const exportCsv = () => {
    const catName = new Map(categories.map((c) => [c.id, c.name]))
    const supName = new Map(suppliersList.map((x) => [x.id, x.name]))
    downloadCsv(`inventario-${fileDate()}.csv`, [
      ['Código', 'Producto', 'Marca', 'Categoría', 'Proveedor', 'Stock', 'Stock mínimo', 'Precio de venta', ...(canCosts ? ['Precio de compra'] : []), 'Edad mínima', 'Actualizado'],
      ...rows.map((p) => [
        p.sku, p.name, p.brand, catName.get(p.categoryId) ?? '', (p.supplierId && supName.get(p.supplierId)) || '', p.stock, p.minStock, p.price,
        ...(canCosts ? [p.cost] : []), p.ageMin, p.updatedAt.slice(0, 10),
      ]),
    ])
  }
  const [raising, setRaising] = useState(false)
  const { status, error, products, categories, seasons, discounts } = useInventory()
  // Los filtros se conservan al recargar o al volver de otra pantalla (en esta pestaña).
  const [query, setQuery] = useSessionState('inv-q', '')
  const [cat, setCat] = useSessionState<string | null>('inv-cat', null)
  const [level, setLevel] = useSessionState<StockLevel | null>('inv-level', null)
  // Por defecto, lo más urgente arriba: primero el stock bajo, luego el que está más cerca de su mínimo.
  const [sort, setSort] = useSessionState<Sort>('inv-sort', { key: 'urgencia', dir: 'asc' })
  const [season, setSeason] = useSessionState<string | null>('inv-season', null)
  const [promo, setPromo] = useSessionState('inv-promo', false)
  // Desde los avisos agrupados: /?stock=bajo abre el inventario con lo que hay que reponer.
  const [stockParams, setStockParams] = useSearchParams()
  useEffect(() => {
    if (stockParams.get('stock') !== 'bajo') return
    setLevel('bajo')
    setQuery('')
    setCat(null)
    setSeason(null)
    setPromo(false)
    const next = new URLSearchParams(stockParams)
    next.delete('stock')
    setStockParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stockParams])
  const [open, setOpen] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const [params, setParams] = useSearchParams()

  // Desde un aviso: /?producto=<id> abre su cajón.
  useEffect(() => {
    const id = params.get('producto')
    if (id && products.some((p) => p.id === id)) {
      setOpen(id)
      setParams({}, { replace: true })
    }
  }, [params, products, setParams])

  useHotkeys({ '/': () => search.current?.focus() })

  const counts = useMemo(() => {
    const byLevel: Record<StockLevel, number> = { bajo: 0, medio: 0, alto: 0 }
    products.forEach((p) => byLevel[stockLevel(p)]++)
    return byLevel
  }, [products])

  // Juguetes con una promoción vigente hoy (producto, categoría o temporada).
  const onPromo = useMemo(() => new Set(products.filter((p) => bestDiscount(p, discounts)).map((p) => p.id)), [products, discounts])

  // Texto de búsqueda por producto, calculado una vez (no en cada tecla).
  const haystack = useMemo(() => new Map(products.map((p) => [p.id, toSearchable(`${p.name} ${p.brand}`)])), [products])
  // La lista se actualiza sin frenar lo que se tipea (con 1.200 juguetes se nota).
  const deferredQuery = useDeferredValue(query)
  const rows = useMemo(() => {
    const q = deferredQuery.trim()
    const out = products.filter(
      (p) =>
        (!promo || onPromo.has(p.id)) &&
        (!cat || p.categoryId === cat) &&
        (!season || p.seasons.includes(season)) &&
        (!level || stockLevel(p) === level) &&
        (!q || p.sku.includes(q) || matches(haystack.get(p.id)!, q)),
    )
    const dir = sort.dir === 'asc' ? 1 : -1
    if (sort.key === 'urgencia') return out.sort((a, b) => urgency(a) - urgency(b) || a.name.localeCompare(b.name, 'es'))
    return out.sort((a, b) => {
      const key = sort.key as Exclude<SortKey, 'urgencia'>
      const x = a[key]
      const y = b[key]
      return (typeof x === 'string' ? x.localeCompare(y as string, 'es') : (x as number) - (y as number)) * dir
    })
  }, [products, haystack, deferredQuery, cat, level, season, sort, promo, onPromo])

  const onSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' ? 'asc' : 'desc' }))

  const clearFilters = () => (setQuery(''), setCat(null), setLevel(null), setSeason(null), setPromo(false))
  const filtered = !!(query || cat || level || season || promo)

  return (
    <div className="flex flex-col gap-5">
      <InventoryTabs />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Inventario</h1>
          <p className="num mt-1 text-sm font-semibold text-ink-soft">
            {status === 'ready' ? `${products.length} productos · ${counts.bajo} con stock bajo${onPromo.size ? ` · ${onPromo.size} en promoción` : ''}` : 'Cargando…'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
        <Button variant="secondary" className="h-12" onClick={exportCsv} disabled={!rows.length} title="Planilla para Excel con lo que se ve en la lista">
          <Download className="size-5" aria-hidden /> Exportar
        </Button>
        {canPrices && (
          <Button variant="secondary" className="h-12" onClick={() => setRaising(true)}>
            <TrendingUp className="size-5" aria-hidden /> Aumentar precios
          </Button>
        )}
        <Link
          to="/carga"
          className="inline-flex h-12 items-center gap-2 rounded-2xl bg-sol px-5 font-extrabold text-on-fill shadow-card transition-[filter,transform] hover:-translate-y-px hover:brightness-[1.04] active:scale-[0.97]"
        >
          <Zap className="size-5" strokeWidth={2.5} aria-hidden /> Cargar productos
        </Link>
        </div>
      </header>

      <div className="flex flex-col gap-3 rounded-3xl bg-surface p-3 shadow-card sm:p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <label className="relative flex-1">
            <span className="sr-only">Buscar</span>
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-ink-soft" aria-hidden />
            <input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Nombre, código o marca"
              className="h-12 w-full rounded-xl border-2 border-line bg-ground pl-11 pr-12 font-bold placeholder:font-semibold placeholder:text-ink-soft/80 focus:border-turquesa focus:shadow-focus focus:outline-none"
            />
            <Kbd className="absolute right-3.5 top-1/2 -translate-y-1/2 text-ink-soft">/</Kbd>
          </label>
        </div>
        <div role="group" aria-label="Filtros" className="grid grid-cols-2 gap-2 lg:flex lg:flex-wrap lg:items-center">
          <FilterSelect label="Tipo" value={cat} onChange={setCat} options={categories.map((c) => [c.id, c.name])} />
          {seasons.length > 0 && <FilterSelect label="Temporada" value={season} onChange={setSeason} options={seasons.map((t) => [t.id, t.name])} />}
          <FilterSelect label="Stock" value={level} onChange={(v) => setLevel(v as typeof level)} options={(['bajo', 'medio', 'alto'] as const).map((l) => [l, `${STOCK_LABEL[l]} (${counts[l]})`])} />
          {(onPromo.size > 0 || promo) && <FilterSelect label="Promoción" value={promo ? 'si' : null} onChange={(v) => setPromo(!!v)} options={[['si', `En promoción (${onPromo.size})`]]} />}
          {filtered && (
            <Button variant="ghost" className="h-11" onClick={clearFilters}>
              Quitar filtros
            </Button>
          )}
        </div>
      </div>

      <section className="overflow-hidden rounded-3xl bg-surface pt-3 shadow-card">
        {status === 'loading' || status === 'idle' ? (
          <TableSkeleton />
        ) : status === 'error' ? (
          <p className="px-6 py-14 text-center font-bold text-peligro">{error}</p>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
            <PackageSearch className="size-10 text-ink-soft" strokeWidth={1.8} aria-hidden />
            <p className="text-lg font-black">{filtered ? 'Nada coincide con estos filtros' : 'El inventario está vacío'}</p>
            <p className="max-w-sm text-sm font-semibold text-ink-soft">
              {filtered ? 'Prueba con otra categoría o borra la búsqueda.' : 'Carga el primer lote desde Cargar productos.'}
            </p>
            {filtered && (
              <Button variant="secondary" onClick={clearFilters}>
                Quitar filtros
              </Button>
            )}
          </div>
        ) : (
          <InventoryTable rows={rows} categories={categories} discounts={discounts} sort={sort} onSort={onSort} onOpen={setOpen} selectedId={open} />
        )}
      </section>

      <ProductDrawer productId={open} onClose={() => setOpen(null)} />
      <PriceIncreaseDrawer open={raising} onClose={() => setRaising(false)} />
    </div>
  )
}

/** Lista desplegable de un filtro: cerrada dice qué filtra; con algo elegido, muestra la elección resaltada. */
function FilterSelect({ label, value, onChange, options }: { label: string; value: string | null; onChange: (v: string | null) => void; options: (readonly [string, string])[] }) {
  return (
    <label className="relative min-w-0 lg:w-48">
      <span className="sr-only">Filtrar por {label.toLowerCase()}</span>
      <select
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
        className={clsx(
          'h-11 w-full cursor-pointer appearance-none truncate rounded-xl border-2 pl-3.5 pr-9 text-sm font-extrabold transition-colors focus:border-turquesa focus:shadow-focus focus:outline-none',
          value ? 'border-turquesa bg-turquesa-wash text-turquesa-ink' : 'border-line bg-ground text-ink',
        )}
      >
        <option value="" className="bg-surface text-ink">{value ? `${label}: ver todo` : label}</option>
        {options.map(([v, t]) => (
          <option key={v} value={v} className="bg-surface text-ink">
            {t}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink-soft" aria-hidden />
    </label>
  )
}
