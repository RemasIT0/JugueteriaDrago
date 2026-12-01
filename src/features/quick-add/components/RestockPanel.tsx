import { AnimatePresence, motion } from 'framer-motion'
import { LuCamera as Camera, LuPackagePlus as PackagePlus, LuSearch as Search, LuX as X } from 'react-icons/lu'
import { useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Field'
import { StockPips } from '@/components/ui/Board'
import { toast } from '@/components/ui/Toaster'
import { uid } from '@/lib/format'
import { ProductThumb } from '@/features/inventory/components/ProductThumb'
import { categoryById, useInventory } from '@/stores/inventory'
import { useLote } from '@/stores/lote'
import { supplierClaimsApi } from '@/services/suppliers'
import type { SupplierClaim } from '@/types'
import type { Product } from '@/types'
import { useScannerDetection } from '../hooks/useScannerDetection'

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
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
  const suppliers = useInventory((s) => s.suppliers)
  const { record, undoLast, lote } = useLote()
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<Product | null>(null)
  const [qty, setQty] = useState('')
  // ¿Llegó alguno dañado? Se suma solo lo bueno y lo dañado queda como reclamo al proveedor.
  const [dmgOn, setDmgOn] = useState(false)
  const [dmgQty, setDmgQty] = useState('')
  const [dmgNote, setDmgNote] = useState('')
  const [dmgReq, setDmgReq] = useState<SupplierClaim['request']>('cambio')
  const [dmgSupplier, setDmgSupplier] = useState('')
  const [busy, setBusy] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const qtyInput = useRef<HTMLInputElement>(null)

  const results = useMemo(() => {
    const q = norm(query.trim())
    if (!q) return []
    return products.filter((p) => p.sku === query.trim() || norm(`${p.name} ${p.sku} ${p.brand}`).includes(q)).slice(0, 6)
  }, [query, products])

  const resetDamage = () => {
    setDmgOn(false)
    setDmgQty('')
    setDmgNote('')
    setDmgReq('cambio')
  }
  const pick = (p: Product) => {
    setPicked(p)
    setQty('')
    resetDamage()
    setDmgSupplier(p.supplierId ?? lote.supplierId ?? '')
    requestAnimationFrame(() => qtyInput.current?.focus())
  }
  const backToSearch = () => {
    setPicked(null)
    setQuery('')
    setQty('')
    resetDamage()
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
  const d = dmgOn ? Number(dmgQty) : 0
  const dmgError = !dmgOn
    ? null
    : !(Number.isInteger(d) && d > 0)
      ? 'Escribe cuántos llegaron dañados'
      : qtyOk && d > n
        ? `No pueden ser más que las ${n} que llegaron`
        : !dmgSupplier
          ? 'Elige a qué proveedor se le reclama'
          : dmgNote.trim().length < 3
            ? 'Cuenta qué daño tienen (ej.: caja rota)'
            : null
  const good = qtyOk ? n - d : 0
  const ready = !!picked && qtyOk && !dmgError && !busy

  const save = async () => {
    if (!picked || !ready) return
    const p = picked
    const supplierName = suppliers.find((x) => x.id === dmgSupplier)?.name ?? 'el proveedor'
    if (good > 0) {
      void restock(p.id, good).catch(() => toast({ tone: 'error', text: `No se pudo reponer ${p.name}. Revisa la conexión.` }))
      record({ id: uid('e'), kind: 'reposicion', productId: p.id, sku: p.sku, name: p.name, categoryId: p.categoryId, qty: good, stock: p.stock + good, minStock: p.minStock, at: new Date().toISOString() })
    }
    if (d > 0) {
      setBusy(true)
      try {
        // Las dañadas nunca entraron al stock: no se descuentan, solo quedan para reclamar.
        await supplierClaimsApi.create({ supplierId: dmgSupplier, productId: p.id, qty: d, request: dmgReq, note: dmgNote, discountStock: false })
      } catch (e) {
        setBusy(false)
        toast({ tone: 'error', text: `${good > 0 ? `Se sumaron ${good}, pero no` : 'No'} se pudo registrar el reclamo: ${e instanceof Error ? e.message : 'error'}` })
        return
      }
      setBusy(false)
    }
    toast({
      tone: 'ok',
      text: d > 0 ? `${good > 0 ? `+${good} ${p.name} · ` : ''}${d} dañad${d === 1 ? 'o' : 'os'} anotad${d === 1 ? 'o' : 'os'} para pedir ${dmgReq} a ${supplierName}` : `+${n} ${p.name} · ahora hay ${p.stock + n}`,
    })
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
            onSubmit={(e) => (e.preventDefault(), void save())}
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

            <div className={clsx('flex flex-col gap-3 rounded-2xl p-3 transition-colors', dmgOn ? 'bg-peligro-wash/60' : 'bg-sunken/60')}>
              <label className="flex cursor-pointer items-center gap-2.5 text-sm font-extrabold">
                <input type="checkbox" id="rs-dmg" checked={dmgOn} onChange={(e) => setDmgOn(e.target.checked)} className="size-5 accent-[rgb(var(--peligro))]" />
                ¿Llegó alguno dañado?
              </label>
              {dmgOn && (
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3">
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-extrabold text-ink-soft">Cuántos</span>
                      <input
                        id="rs-dmg-qty"
                        inputMode="numeric"
                        value={dmgQty}
                        onChange={(e) => setDmgQty(e.target.value.replace(/\D/g, ''))}
                        placeholder="0"
                        className="num h-11 rounded-xl border-2 border-line bg-surface px-3 font-black focus:border-turquesa focus:shadow-focus focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-extrabold text-ink-soft">Qué daño tienen</span>
                      <input
                        id="rs-dmg-note"
                        maxLength={300}
                        value={dmgNote}
                        onChange={(e) => setDmgNote(e.target.value)}
                        placeholder="Ej.: caja aplastada, le falta una rueda"
                        className="h-11 rounded-xl border-2 border-line bg-surface px-3 font-bold focus:border-turquesa focus:shadow-focus focus:outline-none"
                      />
                    </label>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-extrabold text-ink-soft">Proveedor al que se reclama</span>
                      <Select id="rs-dmg-supplier" value={dmgSupplier} onChange={(e) => setDmgSupplier(e.target.value)} className="h-11">
                        <option value="">Elegir proveedor…</option>
                        {suppliers.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                      </Select>
                    </label>
                    <div className="flex flex-col gap-1.5">
                      <span className="text-xs font-extrabold text-ink-soft">Qué pedimos</span>
                      <div className="flex gap-2" role="radiogroup" aria-label="Qué pedimos al proveedor">
                        {(['cambio', 'reembolso'] as const).map((k) => (
                          <button
                            key={k}
                            type="button"
                            role="radio"
                            aria-checked={dmgReq === k}
                            onClick={() => setDmgReq(k)}
                            className={clsx('h-11 rounded-xl px-4 text-sm font-black', dmgReq === k ? 'bg-ink text-surface' : 'bg-surface text-ink-soft')}
                          >
                            {k === 'cambio' ? 'Cambio' : 'Reembolso'}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  {dmgError && <p className="text-xs font-extrabold text-peligro">{dmgError}</p>}
                  <p className="text-xs font-semibold text-ink-soft">Se suman al stock solo las que llegaron bien. Las dañadas quedan en el historial del proveedor para reclamar.</p>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" variant="primary" size="lg" className="min-w-[14rem] flex-1 sm:flex-none" disabled={!ready}>
                {!qtyOk ? 'Sumar al stock' : d > 0 && !dmgError ? (good > 0 ? `Sumar ${good} buenas · ${d} al reclamo` : `Anotar ${d} dañadas`) : `Sumar ${n} · quedan ${picked.stock + n}`}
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
