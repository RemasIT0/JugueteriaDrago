import { LuCamera as Camera, LuChevronRight as ChevronRight, LuLoaderCircle as Loader2, LuTruck as Truck } from 'react-icons/lu'
import { useCallback, useEffect, useState } from 'react'
import clsx from 'clsx'
import { useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/Button'
import { toast } from '@/components/ui/Toaster'
import { ask } from '@/lib/ask'
import { formatDate, uid } from '@/lib/format'
import { useSessionState } from '@/hooks/useSessionState'
import { onExternalChange } from '@/services/localDb'
import { purchaseLabel, purchaseLate, purchaseOpen, purchaseRemaining, purchasesApi } from '@/services/purchases'
import { receptionLabel } from '@/services/receptions'
import { useInventory } from '@/stores/inventory'
import { DamagePicker, damageOk, damageText, emptyDamage, type DamageValue } from '@/features/suppliers/DamagePicker'
import { nextRowOnEnter } from '@/features/suppliers/ProductPicker'
import { useIncomingStore } from '@/stores/incoming'
import type { Purchase } from '@/types'
import { useScannerDetection } from '../hooks/useScannerDetection'

interface ScanProps {
  scanRef: React.MutableRefObject<(code: string) => void>
  onOpenCamera?: () => void
}

/** Entregas que el dueño encargó y todavía no llegaron. Al elegir una se abre su lista para anotar lo que llegó. */
export function IncomingDeliveries({ onReceived, onOpenChange, ...scan }: ScanProps & { onReceived: () => void; onOpenChange: (open: boolean) => void }) {
  const [list, setList] = useState<Purchase[]>([])
  const [params, setParams] = useSearchParams()
  const [openId, setOpenId] = useState<string | null>(null)
  useEffect(() => {
    const id = params.get('compra')
    if (!id) return
    setOpenId(id)
    setParams({}, { replace: true })
  }, [params, setParams])
  const load = useCallback(() => {
    // Si la base todavía no tiene compras (falta la 0016), se trabaja sin entregas encargadas.
    void useIncomingStore.getState().load()
    purchasesApi
      .list()
      .then((l) => setList(l.filter(purchaseOpen)))
      .catch(() => setList([]))
  }, [])
  useEffect(() => {
    load()
    return onExternalChange((t) => t === 'purchases' && load())
  }, [load])

  const open = list.find((c) => c.id === openId)
  const isOpen = !!open
  useEffect(() => {
    onOpenChange(isOpen)
    return () => onOpenChange(false)
  }, [isOpen, onOpenChange])
  if (open) return <ReceiveSheet key={open.id} {...scan} purchase={open} onClose={() => setOpenId(null)} onDone={() => (setOpenId(null), load(), onReceived())} />
  if (!list.length) return null
  return (
    <section aria-labelledby="inc-t" className="flex flex-col gap-3 rounded-3xl bg-surface p-4 shadow-card sm:p-5">
      <h2 id="inc-t" className="flex items-center gap-2 font-black">
        <Truck className="size-5 text-sol-ink" aria-hidden /> Entregas por llegar
        <span className="num rounded-full bg-sol-wash px-2 py-0.5 text-sm text-sol-ink">{list.length}</span>
      </h2>
      <ul className="flex flex-col gap-2">
        {list.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => setOpenId(c.id)} className="flex w-full items-center gap-3 rounded-2xl bg-sunken/70 px-4 py-3 text-left hover:bg-sunken">
              <span className="min-w-0 flex-1">
                <span className="block font-extrabold">
                  {c.supplierName} · {purchaseLabel(c.number)}
                </span>
                <span className="block truncate text-xs font-semibold text-ink-soft">
                  Encargada el {formatDate(c.at)} · {c.items.length} producto{c.items.length === 1 ? '' : 's'}, {c.items.reduce((a, i) => a + purchaseRemaining(i), 0)} unidades pendientes
                  {c.expectedOn && <span className={clsx(purchaseLate(c) && 'font-black text-peligro')}> · {purchaseLate(c) ? 'debía llegar' : 'llega'} el {formatDate(c.expectedOn + 'T12:00')}</span>}
                  {c.note && ` · ${c.note}`}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1 text-sm font-black text-turquesa-ink">
                {c.status === 'parcial' ? 'Recibir lo pendiente' : 'Recibir'} <ChevronRight className="size-4" aria-hidden />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

interface Line {
  arrived: string
  isDamaged: boolean
  damaged: string
  damage: DamageValue
}
interface Draft {
  requestId: string
  reference: string
  note: string
  lines: Record<string, Line>
}
const emptyLine = (): Line => ({ arrived: '', isDamaged: false, damaged: '', damage: emptyDamage() })

/** La lista de la entrega: cuántos llegaron de cada uno, si hay dañados y por qué. Lo que falta se calcula solo. */
function ReceiveSheet({ purchase, onClose, onDone, scanRef, onOpenCamera }: ScanProps & { purchase: Purchase; onClose: () => void; onDone: () => void }) {
  const refreshProducts = useInventory((s) => s.refreshProducts)
  const draftKey = `dragotoy-entrega-${purchase.id}`
  const [d, setD] = useSessionState<Draft>(draftKey, { requestId: uid('ent'), reference: '', note: '', lines: {} })
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const line = (id: string) => d.lines[id] ?? emptyLine()
  const setLine = (id: string, patch: Partial<Line>) => setD((x) => ({ ...x, lines: { ...x.lines, [id]: { ...(x.lines[id] ?? emptyLine()), ...patch } } }))

  /** Cada lectura suma una unidad de ese juguete (lector o cámara). */
  const onScan = (code: string) => {
    const item = purchase.items.find((i) => i.sku === code)
    if (!item || purchaseRemaining(item) === 0) return toast({ tone: 'error', text: item ? `${item.productName} ya estaba completo en esta compra.` : `El código ${code} no está en esta compra.` })
    setD((x) => {
      const l = x.lines[item.productId] ?? emptyLine()
      return { ...x, lines: { ...x.lines, [item.productId]: { ...l, arrived: String(Number(l.arrived) + 1) } } }
    })
    document.getElementById(`inc-${item.productId}`)?.scrollIntoView({ block: 'nearest' })
  }
  scanRef.current = onScan
  useScannerDetection({ onScan })

  const rows = purchase.items.filter((i) => purchaseRemaining(i) > 0).map((i) => {
    const l = line(i.productId)
    const arrived = Number(l.arrived)
    const damaged = l.isDamaged ? Number(l.damaged) : 0
    const remaining = purchaseRemaining(i)
    const error = arrived > 9999
      ? 'Como máximo 9.999'
      : l.isDamaged && (damaged < 1 || damaged > arrived)
        ? `Dañados: entre 1 y ${arrived}`
        : l.isDamaged && !damageOk(l.damage)
          ? 'Di por qué está dañado'
          : null
    return { i, l, arrived, damaged, error, missing: Math.max(0, remaining - arrived), extra: Math.max(0, arrived - remaining) }
  })
  const bad = rows.filter((r) => r.error).length
  const sum = rows.reduce((a, r) => ({ ok: a.ok + r.arrived - r.damaged, dmg: a.dmg + r.damaged, miss: a.miss + r.missing, extra: a.extra + r.extra }), { ok: 0, dmg: 0, miss: 0, extra: 0 })

  const submit = async () => {
    if (busy) return
    setTried(true)
    if (bad || sum.ok + sum.dmg === 0) return
    const yes = await ask({
      title: `¿Confirmar la entrega de ${purchase.supplierName}?`,
      message: `Entran ${sum.ok} al stock${sum.dmg ? `, ${sum.dmg} dañados se informan al dueño` : ''}${sum.miss ? ` y faltan ${sum.miss}` : ''}.${sum.extra ? ` Llegaron ${sum.extra} más de lo pedido: se suman a la compra y el dueño lo ve.` : ''} No se puede deshacer.`,
      confirmLabel: 'Confirmar entrega',
      cancelLabel: 'Revisar',
    })
    if (!yes) return
    setBusy(true)
    try {
      const rec = await purchasesApi.receive({
        requestId: d.requestId,
        purchaseId: purchase.id,
        reference: d.reference,
        note: d.note,
        ...(sum.extra ? { acceptExtra: true } : {}),
        items: rows.map((r) => ({ productId: r.i.productId, arrived: r.arrived, damaged: r.damaged, damageNote: r.damaged ? damageText(r.l.damage) : '' })),
      })
      const recorded = rec.items.reduce((a, i) => ({ ok: a.ok + i.ok, dmg: a.dmg + i.damaged, miss: a.miss + i.pending }), { ok: 0, dmg: 0, miss: 0 })
      toast({ tone: 'ok', text: `${receptionLabel(rec.number)} guardada: ${recorded.ok} al stock${recorded.dmg ? ` · ${recorded.dmg} dañados informados` : ''}${sum.miss ? ` · faltan ${recorded.miss}` : ''}` })
      try { sessionStorage.removeItem(draftKey) } catch { /* El borrador solo vive en memoria. */ }
      void refreshProducts()
      onDone()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo guardar la entrega.' })
      setBusy(false)
    }
  }

  const input = (isBad: boolean) => clsx('num h-11 w-full rounded-xl border-2 bg-surface px-3 text-right text-lg font-black focus:border-turquesa focus:shadow-focus focus:outline-none', isBad ? 'border-peligro' : 'border-line')
  return (
    <section aria-label="Recibir entrega" className="flex flex-col gap-4 rounded-3xl bg-surface p-4 shadow-card sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-black">
            {purchase.supplierName} · {purchaseLabel(purchase.number)}
          </h2>
          <p className="text-sm font-semibold text-ink-soft">Cuenta lo que llegó de cada juguete o escanea cada unidad. Enter pasa al siguiente.</p>
        </div>
        <span className="flex gap-2">
          {onOpenCamera && (
            <Button size="sm" variant="secondary" onClick={onOpenCamera}>
              <Camera className="size-4" aria-hidden /> Cámara
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClose}>
            Volver
          </Button>
        </span>
      </header>
      <ul className="flex flex-col divide-y divide-line" onKeyDown={nextRowOnEnter}>
        {rows.map(({ i, l, missing, extra, error }) => (
          <li key={i.productId} className={clsx('flex flex-col gap-2 py-3', l.isDamaged && 'rounded-2xl bg-peligro-wash/50 px-3')}>
            <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,1fr)_7rem_9rem_6rem]">
              <div className="min-w-0">
                <p className="font-extrabold">{i.productName}</p>
                <p className="num text-xs font-semibold text-ink-soft">
                  {i.sku} · pedido <span className="font-black text-ink">{i.qty}</span> · recibidos {i.arrived ?? 0} · dañados {i.damaged ?? 0} · pendientes {purchaseRemaining(i)}
                </p>
              </div>
              <input
                id={`inc-${i.productId}`}
                data-col="arrived"
                inputMode="numeric"
                autoComplete="off"
                aria-label={`Cuántos llegaron de ${i.productName}`}
                placeholder="Llegaron"
                value={l.arrived}
                onChange={(e) => setLine(i.productId, { arrived: e.target.value.replace(/\D/g, '') })}
                className={clsx(input(tried && !!error), 'placeholder:text-xs')}
              />
              <label className="flex items-center gap-2 text-sm font-bold">
                <input type="checkbox" className="size-5" checked={l.isDamaged} onChange={(e) => setLine(i.productId, { isDamaged: e.target.checked, damaged: e.target.checked ? l.damaged || '1' : '' })} />
                Hay dañados
              </label>
              <span className={clsx('num text-right text-sm font-black', missing ? 'text-peligro' : extra ? 'text-sol-ink' : 'text-turquesa-ink')}>{missing ? `Faltan ${missing}` : extra ? `${extra} de más` : 'Completo'}</span>
            </div>
            {l.isDamaged && (
              <div className="grid gap-2 sm:grid-cols-[7rem_minmax(0,1fr)]">
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-extrabold text-ink-soft">Cuántos dañados</span>
                  <input id={`inc-dmg-${i.productId}`} inputMode="numeric" value={l.damaged} onChange={(e) => setLine(i.productId, { damaged: e.target.value.replace(/\D/g, '') })} className={input(false)} />
                </label>
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-extrabold text-ink-soft">Por qué</span>
                  <DamagePicker id={`inc-why-${i.productId}`} value={l.damage} onChange={(damage) => setLine(i.productId, { damage })} compact />
                </div>
              </div>
            )}
            {tried && error && <p className="text-xs font-extrabold text-peligro">{error}</p>}
          </li>
        ))}
      </ul>
      <div className="grid gap-2 sm:grid-cols-2">
        <input maxLength={60} value={d.reference} onChange={(e) => setD((x) => ({ ...x, reference: e.target.value }))} placeholder="Remito (opcional)" aria-label="Remito" className="h-11 rounded-xl border-2 border-line bg-surface px-3 font-bold focus:border-turquesa focus:shadow-focus focus:outline-none" />
        <input maxLength={300} value={d.note} onChange={(e) => setD((x) => ({ ...x, note: e.target.value }))} placeholder="Observaciones (opcional)" aria-label="Observaciones" className="h-11 rounded-xl border-2 border-line bg-surface px-3 font-bold focus:border-turquesa focus:shadow-focus focus:outline-none" />
      </div>
      {tried && sum.ok + sum.dmg === 0 && <p role="alert">Anota al menos una unidad recibida.</p>}
      {tried && bad > 0 && (
        <p role="alert" className="rounded-xl bg-peligro-wash px-3 py-2 text-sm font-bold text-peligro">
          Revisa {bad} producto{bad === 1 ? '' : 's'}.
        </p>
      )}
      <Button variant="primary" size="lg" className="w-full sm:w-fit" disabled={busy} onClick={() => void submit()}>
        {busy && <Loader2 className="size-5 animate-spin" />} Confirmar entrega
      </Button>
    </section>
  )
}
