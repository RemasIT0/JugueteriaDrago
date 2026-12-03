import { LuCamera as Camera, LuLoaderCircle as Loader2, LuPackagePlus as PackagePlus, LuSearch as Search, LuTrash2 as Trash, LuTriangleAlert as Alert } from 'react-icons/lu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Field'
import { toast } from '@/components/ui/Toaster'
import { uid } from '@/lib/format'
import { useSessionState } from '@/hooks/useSessionState'
import { ProductThumb } from '@/features/inventory/components/ProductThumb'
import { receptionLabel, receptionsApi } from '@/services/receptions'
import { categoryById, useInventory } from '@/stores/inventory'
import { useLote } from '@/stores/lote'
import type { PendingReception, SupplierClaim } from '@/types'
import { useScannerDetection } from '../hooks/useScannerDetection'
import { nextRowOnEnter, ProductPicker } from '@/features/suppliers/ProductPicker'
import { useCan } from '@/stores/auth'
import { confirmOutsidePurchase, useIncoming } from '@/stores/incoming'
import { purchaseLabel } from '@/services/purchases'
import { DamagePicker, damageOk, damageText, emptyDamage, type DamageValue } from '@/features/suppliers/DamagePicker'

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

interface Line {
  productId: string
  ok: string
  damaged: string
  pending: string
  /** Qué daño tienen: casillas («Faltan piezas»…) y un detalle opcional. */
  damage?: DamageValue
  settle: boolean
}
interface Draft {
  requestId: string
  supplierId: string
  reference: string
  note: string
  request: SupplierClaim['request']
  lines: Line[]
}
const fresh = (supplierId = ''): Draft => ({ requestId: uid('rcp'), supplierId, reference: '', note: '', request: 'cambio', lines: [] })
const num = (v: string) => (v.trim() === '' ? 0 : Number(v))
const okInt = (v: string) => {
  const n = num(v)
  return Number.isInteger(n) && n >= 0 && n <= 9999
}

interface Props {
  /** No está en el inventario: se pasa a «Producto nuevo» con lo escrito. */
  onCreate: (prefill: { sku?: string; name?: string }) => void
  onOpenCamera?: () => void
  undoRef: React.MutableRefObject<() => void>
  scanRef: React.MutableRefObject<(code: string) => void>
  /** Avisa que se confirmó una recepción (para refrescar la lista de al lado). */
  onReceived?: () => void
}

/**
 * Recibir mercadería: una entrega de un proveedor (con su remito). Se escanean o buscan los juguetes y, por cada uno,
 * cuántos llegaron bien (entran al stock), dañados (reclamo al proveedor, nunca al stock) y cuántos faltaron.
 * Al confirmar se guarda todo junto; recién ahí se muestra el resultado.
 */
export function RestockPanel({ onCreate, onOpenCamera, undoRef, scanRef, onReceived }: Props) {
  const products = useInventory((s) => s.products)
  const categories = useInventory((s) => s.categories)
  const suppliers = useInventory((s) => s.suppliers)
  const refreshProducts = useInventory((s) => s.refreshProducts)
  const loteSupplier = useLote((s) => s.lote.supplierId)
  const [draft, setDraft] = useSessionState<Draft>('dragotoy-recepcion', fresh(loteSupplier ?? ''))
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Los avisos de cada renglón se muestran recién al intentar confirmar (no mientras se escribe).
  const [tried, setTried] = useState(false)
  const [picking, setPicking] = useState(false)
  // Qué pedirle al proveedor lo decide el dueño; el repositor solo informa.
  const canDecide = useCan('proveedores.gestionar')
  const [pending, setPending] = useState<PendingReception[]>([])
  const supplierPurchases = useIncoming().open.filter((c) => c.supplierId === draft.supplierId)
  const search = useRef<HTMLInputElement>(null)

  // Faltantes anteriores del proveedor elegido: se avisan en cada renglón para completarlos.
  useEffect(() => {
    if (!draft.supplierId) return setPending([])
    receptionsApi.pending(draft.supplierId).then(setPending).catch(() => setPending([]))
  }, [draft.supplierId])

  const results = useMemo(() => {
    const q = norm(query.trim())
    if (!q) return []
    return products.filter((p) => !p.syncState && (p.sku === query.trim() || norm(`${p.name} ${p.sku} ${p.brand}`).includes(q))).slice(0, 6)
  }, [query, products])

  const setLine = (productId: string, patch: Partial<Line>) => setDraft((d) => ({ ...d, lines: d.lines.map((l) => (l.productId === productId ? { ...l, ...patch } : l)) }))
  const focusQty = (productId: string) =>
    requestAnimationFrame(() => {
      const el = document.getElementById(`rcp-ok-${productId}`) as HTMLInputElement | null
      el?.focus()
      el?.select()
    })

  /** Agregar a la recepción: si ya estaba, suma una unidad buena (escanear cada unidad también sirve). */
  const add = (productId: string) => {
    setDraft((d) => {
      const has = d.lines.find((l) => l.productId === productId)
      const lines = has
        ? d.lines.map((l) => (l.productId === productId ? { ...l, ok: String(num(l.ok) + 1) } : l))
        : [...d.lines, { productId, ok: '1', damaged: '', pending: '', damage: emptyDamage(), settle: false }]
      // Recepción todavía sin proveedor: se propone el del producto.
      const p = products.find((x) => x.id === productId)
      return { ...d, supplierId: d.supplierId || p?.supplierId || '', lines }
    })
    setQuery('')
    setError(null)
    focusQty(productId)
  }

  /** Varios a la vez desde la lista con casillas: quedan en la planilla para escribir las cantidades. */
  const addMany = (ids: string[]) => {
    setDraft((d) => ({
      ...d,
      supplierId: d.supplierId || products.find((x) => x.id === ids[0])?.supplierId || '',
      lines: [...d.lines, ...ids.filter((id) => !d.lines.some((l) => l.productId === id)).map((productId) => ({ productId, ok: '', damaged: '', pending: '', damage: emptyDamage(), settle: false }))],
    }))
    setPicking(false)
    setError(null)
    focusQty(ids[0])
  }

  const onScan = (code: string) => {
    const p = useInventory.getState().products.find((x) => x.sku === code)
    if (p) return add(p.id)
    setQuery(code)
    search.current?.focus()
  }
  scanRef.current = onScan
  useScannerDetection({ onScan })
  // Una recepción confirmada no se deshace con Ctrl+Z: queda registrada (un error se corrige con un ajuste del dueño).
  undoRef.current = () => toast({ tone: 'error', text: 'Una recepción confirmada no se deshace. Si hubo un error, pídele al dueño un ajuste de stock.' })

  const submitSearch = () => {
    const exact = products.find((p) => p.sku === query.trim())
    if (exact) return add(exact.id)
    if (results.length === 1) return add(results[0].id)
  }

  useEffect(() => {
    search.current?.focus()
  }, [])

  // ── Validación (la misma regla la aplica la base) ──
  const rows = draft.lines.map((l) => ({ l, p: products.find((x) => x.id === l.productId) }))
  const lineError = (l: Line) =>
    !okInt(l.ok) || !okInt(l.damaged) || !okInt(l.pending)
      ? 'Cantidades enteras entre 0 y 9.999'
      : num(l.ok) + num(l.damaged) + num(l.pending) === 0
        ? 'Pon al menos una unidad'
        : num(l.damaged) > 0 && !damageOk(l.damage ?? emptyDamage())
          ? 'Marca qué daño tienen (o escríbelo)'
          : null
  const totals = draft.lines.reduce((a, l) => ({ ok: a.ok + num(l.ok), dmg: a.dmg + num(l.damaged), pen: a.pen + num(l.pending) }), { ok: 0, dmg: 0, pen: 0 })
  const blocker = !draft.lines.length
    ? null
    : !draft.supplierId
      ? 'Elige de qué proveedor es la entrega'
      : rows.some(({ p }) => !p)
        ? 'Un producto ya no existe: quítalo de la lista'
        : (draft.lines.map(lineError).find(Boolean) ?? null)

  const confirm = async () => {
    if (busy || !draft.lines.length) return
    if (blocker) return (setTried(true), setError(blocker))
    if (!(await confirmOutsidePurchase(draft.lines.filter((l) => num(l.ok) + num(l.damaged) > 0).map((l) => l.productId), draft.supplierId))) return
    setBusy(true)
    setError(null)
    try {
      const rec = await receptionsApi.create({
        requestId: draft.requestId,
        supplierId: draft.supplierId,
        reference: draft.reference,
        note: draft.note,
        request: canDecide ? draft.request : 'sin definir',
        items: draft.lines.map((l) => ({ productId: l.productId, ok: num(l.ok), damaged: num(l.damaged), pending: num(l.pending), damageNote: damageText(l.damage ?? emptyDamage()), settlePending: l.settle })),
      })
      // Recién confirmada se muestra el resultado y se empieza otra recepción del mismo proveedor.
      const ok = rec.items.reduce((a, i) => a + i.ok, 0)
      const dmg = rec.items.reduce((a, i) => a + i.damaged, 0)
      const pen = rec.items.reduce((a, i) => a + i.pending, 0)
      toast({ tone: 'ok', text: `${receptionLabel(rec.number)} guardada: ${ok} al stock${dmg ? ` · ${dmg} dañados al reclamo` : ''}${pen ? ` · faltan ${pen}` : ''}` })
      setDraft(fresh(draft.supplierId))
      setTried(false)
      void refreshProducts()
      onReceived?.()
      search.current?.focus()
    } catch (e) {
      // No se guardó nada: el borrador queda igual para corregir y volver a intentar (sin duplicar).
      setError(e instanceof Error ? e.message : 'No se pudo guardar la recepción. Revisa la conexión y vuelve a intentar.')
    } finally {
      setBusy(false)
    }
  }

  const looksLikeCode = /^\d{4,}$/.test(query.trim())
  // Entregas grandes: renglones más bajos (sin foto, casillas chicas) para ver más productos a la vez.
  const compact = draft.lines.length > 6
  const pendingOf = (productId: string) => pending.filter((x) => x.productId === productId).reduce((a, x) => a + x.qty, 0)

  return (
    <section aria-label="Recibir mercadería" className="flex flex-col gap-4 rounded-3xl bg-surface p-4 shadow-card sm:p-6">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-extrabold">Proveedor de la entrega</span>
          <Select id="rcp-supplier" value={draft.supplierId} onChange={(e) => setDraft((d) => ({ ...d, supplierId: e.target.value }))} className="h-11">
            <option value="">Elegir proveedor…</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-extrabold">Remito (opcional)</span>
          <input
            id="rcp-ref"
            maxLength={60}
            value={draft.reference}
            onChange={(e) => setDraft((d) => ({ ...d, reference: e.target.value }))}
            placeholder="Ej.: 0001-00012345"
            className="num h-11 rounded-xl border-2 border-line bg-surface px-3 font-bold focus:border-turquesa focus:shadow-focus focus:outline-none"
          />
        </label>
      </div>

      {supplierPurchases.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-sol-wash px-4 py-3 text-sm font-bold text-sol-ink">
          Hay una entrega encargada a este proveedor. Si es esa, recíbela desde su lista:
          {supplierPurchases.map((c) => (
            <Link key={c.id} to={`/carga?compra=${encodeURIComponent(c.id)}`} className="font-black underline">
              {purchaseLabel(c.number)}
            </Link>
          ))}
        </p>
      )}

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

      <Button variant="secondary" className="w-fit" onClick={() => setPicking((v) => !v)} aria-expanded={picking}>
        {picking ? 'Cerrar la lista' : 'Elegir varios de la lista'}
      </Button>
      {picking && <ProductPicker supplierId={draft.supplierId || undefined} exclude={draft.lines.map((l) => l.productId)} onAdd={addMany} />}

      {query.trim() !== '' && (
        <ul className="flex flex-col gap-2" aria-label="Resultados">
          {results.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => add(p.id)} className="flex w-full items-center gap-3 rounded-2xl bg-sunken/70 px-3 py-2.5 text-left transition-colors hover:bg-sunken">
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

      {draft.lines.length === 0 ? (
        query.trim() === '' && (
          <p className="px-1 text-sm font-semibold text-ink-soft">
            Elige el proveedor, escanea cada juguete que llegó y ajusta las cantidades. Si alguno vino dañado o faltó, anótalo en su renglón. Al final, confirma la recepción.
          </p>
        )
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Productos de la recepción" onKeyDown={nextRowOnEnter}>
          {rows.map(({ l, p }) => {
            const err = tried ? lineError(l) : null
            const owed = pendingOf(l.productId)
            return (
              <li key={l.productId} className={clsx('flex flex-col rounded-2xl', compact ? 'gap-1.5 p-2' : 'gap-2 p-3', num(l.damaged) > 0 ? 'bg-peligro-wash/50' : 'bg-sunken/60')}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  {!compact && <ProductThumb category={categoryById(categories, p?.categoryId ?? '')} imageUrl={p?.photos[0]} />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-extrabold">{p?.name ?? 'Producto eliminado'}</p>
                    <p className="num truncate text-xs font-semibold text-ink-soft">
                      {p?.sku} · hay {p?.stock ?? 0}
                      {num(l.ok) > 0 && ` → quedan ${(p?.stock ?? 0) + num(l.ok)}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDraft((d) => ({ ...d, lines: d.lines.filter((x) => x.productId !== l.productId) }))}
                    aria-label={`Quitar ${p?.name ?? 'producto'} de la recepción`}
                    className="grid size-9 shrink-0 place-items-center rounded-xl text-ink-soft hover:bg-surface hover:text-peligro"
                  >
                    <Trash className="size-4" aria-hidden />
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2 sm:w-72">
                  {(
                    [
                      ['ok', 'Llegaron bien', 'rcp-ok'],
                      ['damaged', 'Dañados', 'rcp-dmg'],
                      ['pending', 'Faltaron', 'rcp-pen'],
                    ] as const
                  ).map(([k, label, id]) => (
                    <label key={k} className="flex flex-col gap-1">
                      <span className="text-xs font-extrabold text-ink-soft">{label}</span>
                      <input
                        id={`${id}-${l.productId}`}
                        data-col={k}
                        inputMode="numeric"
                        autoComplete="off"
                        value={l[k]}
                        onChange={(e) => setLine(l.productId, { [k]: e.target.value.replace(/\D/g, '') } as Partial<Line>)}
                        placeholder="0"
                        className={clsx('num rounded-xl border-2 border-line bg-surface px-3 font-black focus:border-turquesa focus:shadow-focus focus:outline-none', compact ? 'h-9 text-base' : 'h-11 text-lg')}
                      />
                    </label>
                  ))}
                </div>
                </div>
                {num(l.damaged) > 0 && <DamagePicker id={`rcp-note-${l.productId}`} value={l.damage ?? emptyDamage()} onChange={(damage) => setLine(l.productId, { damage })} compact />}
                {owed > 0 && (
                  <label className="flex items-center gap-2 text-sm font-bold">
                    <input type="checkbox" checked={l.settle} onChange={(e) => setLine(l.productId, { settle: e.target.checked })} className="size-4" />
                    Faltaban {owed} de entregas anteriores: lo que llega ahora los completa
                  </label>
                )}
                {err && <p className="text-xs font-extrabold text-peligro">{err}</p>}
              </li>
            )
          })}
        </ul>
      )}

      {draft.lines.length > 0 && (
        <div className="flex flex-col gap-3 border-t-2 border-line pt-4">
          {totals.dmg > 0 && canDecide && (
            <div className="flex flex-wrap items-center gap-2 text-sm font-bold">
              <span>Por lo dañado pedimos</span>
              <div className="flex gap-2" role="radiogroup" aria-label="Qué pedimos al proveedor por lo dañado">
                {(['cambio', 'reembolso'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={draft.request === k}
                    onClick={() => setDraft((d) => ({ ...d, request: k }))}
                    className={clsx('h-9 rounded-xl px-3 text-sm font-black', draft.request === k ? 'bg-ink text-surface' : 'bg-sunken text-ink-soft')}
                  >
                    {k === 'cambio' ? 'Cambio' : 'Reembolso'}
                  </button>
                ))}
              </div>
            </div>
          )}
          <input
            id="rcp-note"
            maxLength={300}
            value={draft.note}
            onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
            placeholder="Observaciones de la entrega (opcional)"
            aria-label="Observaciones"
            className="h-11 rounded-xl border-2 border-line bg-surface px-3 font-bold focus:border-turquesa focus:shadow-focus focus:outline-none"
          />
          <p className="num text-sm font-bold text-ink-soft">
            {draft.lines.length} producto{draft.lines.length === 1 ? '' : 's'} · <span className="text-ink">{totals.ok} al stock</span>
            {totals.dmg > 0 && <span className="text-peligro"> · {totals.dmg} dañados al reclamo</span>}
            {totals.pen > 0 && <span> · faltan {totals.pen}</span>}
          </p>
          {(error || (tried && blocker)) && (
            <p role="alert" className="flex items-center gap-2 rounded-xl bg-peligro-wash px-3 py-2 text-sm font-bold text-peligro">
              <Alert className="size-4 shrink-0" aria-hidden /> {error ?? blocker}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" size="lg" className="min-w-[14rem] flex-1 sm:flex-none" disabled={busy} onClick={() => void confirm()}>
              {busy && <Loader2 className="size-5 animate-spin" />} Confirmar recepción
            </Button>
            <Button variant="ghost" onClick={() => (setDraft(fresh(draft.supplierId)), setError(null), setTried(false))} disabled={busy}>
              Vaciar
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
