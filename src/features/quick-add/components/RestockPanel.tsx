import { AnimatePresence, motion } from 'framer-motion'
import { LuCamera as Camera, LuPackagePlus as PackagePlus, LuSearch as Search, LuX as X } from 'react-icons/lu'
import { useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { StockPips } from '@/components/ui/Board'
import { toast } from '@/components/ui/Toaster'
import { uid } from '@/lib/format'
import { ProductThumb } from '@/features/inventory/components/ProductThumb'
import { categoryById, useInventory } from '@/stores/inventory'
import { useLote } from '@/stores/lote'
import type { Product } from '@/types'
import { useScannerDetection } from '../hooks/useScannerDetection'

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const QUICK = [1, 6, 12, 24]

interface Props {
  /** No está en el inventario: se pasa a «Producto nuevo» con lo escrito. */
  onCreate: (prefill: { sku?: string; name?: string }) => void
  onOpenCamera?: () => void
  undoRef: React.MutableRefObject<() => void>
  scanRef: React.MutableRefObject<(code: string) => void>
}

/** Reponer stock: escanear o buscar el juguete, escribir cuántos llegaron y sumar. */
export function RestockPanel({ onCreate, onOpenCamera, undoRef, scanRef }: Props) {
  const products = useInventory((s) => s.products)
  const categories = useInventory((s) => s.categories)
  const restock = useInventory((s) => s.restock)
  const undoEntry = useInventory((s) => s.undoEntry)
  const { record, undoLast } = useLote()
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<Product | null>(null)
  const [qty, setQty] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const qtyInput = useRef<HTMLInputElement>(null)

  const results = useMemo(() => {
    const q = norm(query.trim())
    if (!q) return []
    return products.filter((p) => p.sku === query.trim() || norm(`${p.name} ${p.sku} ${p.brand}`).includes(q)).slice(0, 6)
  }, [query, products])

  const pick = (p: Product) => {
    setPicked(p)
    setQty('')
    requestAnimationFrame(() => qtyInput.current?.focus())
  }
  const backToSearch = () => {
    setPicked(null)
    setQuery('')
    setQty('')
    requestAnimationFrame(() => search.current?.focus())
  }

  /** Un código escaneado: si existe se elige; si no, se ofrece crearlo. */
  const onScan = (code: string) => {
    const p = useInventory.getState().products.find((x) => x.sku === code)
    if (p) return pick(p)
    setPicked(null)
    setQuery(code)
  }
  scanRef.current = onScan
  useScannerDetection({ onScan })

  const submitSearch = () => {
    const exact = products.find((p) => p.sku === query.trim())
    if (exact) return pick(exact)
    if (results.length === 1) return pick(results[0])
  }

  const n = Number(qty)
  // Mismo tope que el alta: un error de tipeo (999999) no infla el stock.
  const qtyOk = Number.isInteger(n) && n > 0 && n <= 9999
  const save = () => {
    if (!picked || !qtyOk) return
    const p = picked
    void restock(p.id, n).catch(() => toast({ tone: 'error', text: `No se pudo reponer ${p.name}. Revisa la conexión.` }))
    record({ id: uid('e'), kind: 'reposicion', productId: p.id, sku: p.sku, name: p.name, categoryId: p.categoryId, qty: n, stock: p.stock + n, minStock: p.minStock, at: new Date().toISOString() })
    toast({ tone: 'ok', text: `+${n} ${p.name} · ahora hay ${p.stock + n}` })
    backToSearch()
  }

  undoRef.current = () => {
    const last = undoLast()
    if (!last) return
    undoEntry(last)
      .then(() => toast({ tone: 'ok', text: `Deshecho: ${last.name}` }))
      .catch((e) => {
        record(last)
        toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo deshacer.' })
      })
  }

  useEffect(() => {
    search.current?.focus()
  }, [])

  const looksLikeCode = /^\d{4,}$/.test(query.trim())

  return (
    <section aria-label="Reponer stock" className="flex flex-col gap-4 rounded-3xl bg-surface p-4 shadow-card sm:p-6">
      {!picked ? (
        <>
          <form onSubmit={(e) => (e.preventDefault(), submitSearch())} className="flex gap-2">
            <label className="relative flex-1">
              <span className="sr-only">Buscar producto</span>
              <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-ink-soft" aria-hidden />
              <input
                ref={search}
                id="rs-search"
                data-scan-target="true"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Escanea el código o escribe el nombre"
                className="h-14 w-full rounded-2xl border-2 border-line bg-surface pl-12 pr-4 text-lg font-bold focus:border-turquesa focus:shadow-focus focus:outline-none"
              />
            </label>
            {onOpenCamera && (
              <Button variant="secondary" size="lg" className="h-14 w-14 px-0" onClick={onOpenCamera} aria-label="Escanear con la cámara">
                <Camera size={22} strokeWidth={2.5} />
              </Button>
            )}
          </form>

          {query.trim() === '' ? (
            <p className="px-1 text-sm font-semibold text-ink-soft">Busca el juguete que llegó y suma las unidades. Si no está en el inventario, lo cargas como producto nuevo desde acá.</p>
          ) : (
            <ul className="flex flex-col gap-2" aria-label="Resultados">
              {results.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => pick(p)}
                    className="flex w-full items-center gap-3 rounded-2xl bg-sunken/70 px-3 py-2.5 text-left transition-colors hover:bg-sunken"
                  >
                    <ProductThumb category={categoryById(categories, p.categoryId)} imageUrl={p.photos[0]} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-extrabold">{p.name}</span>
                      <span className="num block truncate text-xs font-semibold text-ink-soft">{p.sku}</span>
                    </span>
                    <span className={clsx('num shrink-0 text-sm font-black', p.stock === 0 && 'text-peligro')}>{p.stock === 0 ? 'Agotado' : `Hay ${p.stock}`}</span>
                  </button>
                </li>
              ))}
              <li>
                <button
                  type="button"
                  onClick={() => onCreate(looksLikeCode ? { sku: query.trim() } : { name: query.trim() })}
                  className="flex w-full items-center gap-3 rounded-2xl border-2 border-dashed border-line px-3 py-3 text-left font-extrabold text-ink-soft transition-colors hover:border-turquesa hover:text-ink"
                >
                  <PackagePlus className="size-5 shrink-0 text-turquesa-ink" aria-hidden />
                  {results.length === 0 ? `No está en el inventario. Cargar «${query.trim()}» como producto nuevo` : `¿No es ninguno? Cargar «${query.trim()}» como producto nuevo`}
                </button>
              </li>
            </ul>
          )}
        </>
      ) : (
        <AnimatePresence mode="wait">
          <motion.form
            key={picked.id}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            onSubmit={(e) => (e.preventDefault(), save())}
            className="flex flex-col gap-4"
          >
            <div className="flex items-center gap-3">
              <ProductThumb category={categoryById(categories, picked.categoryId)} imageUrl={picked.photos[0]} size="xl" />
              <div className="min-w-0 flex-1">
                <h2 className="text-lg font-black">{picked.name}</h2>
                <p className="num text-sm font-semibold text-ink-soft">{picked.sku}</p>
                <div className="mt-1 flex items-center gap-2 text-sm font-bold">
                  <StockPips product={picked} withLabel />
                </div>
              </div>
              <button type="button" onClick={backToSearch} aria-label="Elegir otro producto" className="grid size-10 shrink-0 place-items-center rounded-xl text-ink-soft hover:bg-sunken hover:text-ink">
                <X className="size-5" aria-hidden />
              </button>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-extrabold">¿Cuántas unidades llegaron?{n > 9999 && <span className="ml-2 text-peligro">Como mucho 9.999 por carga</span>}</span>
              <input
                ref={qtyInput}
                id="rs-qty"
                inputMode="numeric"
                autoComplete="off"
                value={qty}
                onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))}
                placeholder="0"
                className="num h-14 rounded-2xl border-2 border-line bg-surface px-4 text-2xl font-black focus:border-turquesa focus:shadow-focus focus:outline-none"
              />
            </label>
            <div className="flex flex-wrap gap-2" aria-label="Cantidades rápidas">
              {QUICK.map((q) => (
                <button key={q} type="button" onClick={() => setQty(String((Number(qty) || 0) + q))} className="num h-10 rounded-xl bg-sunken px-4 text-sm font-black text-ink-soft hover:text-ink">
                  +{q}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" variant="primary" size="lg" className="min-w-[14rem] flex-1 sm:flex-none" disabled={!qtyOk}>
                {qtyOk ? `Sumar ${n} · quedan ${picked.stock + n}` : 'Sumar al stock'}
              </Button>
              <Button variant="ghost" onClick={backToSearch}>
                Otro producto
              </Button>
            </div>
          </motion.form>
        </AnimatePresence>
      )}
    </section>
  )
}
