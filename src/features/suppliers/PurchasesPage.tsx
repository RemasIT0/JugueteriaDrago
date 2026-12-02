import { LuLoaderCircle as Loader2, LuPlus as Plus, LuShoppingCart as Cart, LuTrash2 as Trash, LuTruck as Truck } from 'react-icons/lu'
import { useCallback, useEffect, useState } from 'react'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { Field, Input, Select } from '@/components/ui/Field'
import { SectionTabs } from '@/components/ui/SectionTabs'
import { Shimmer } from '@/components/ui/Skeleton'
import { toast } from '@/components/ui/Toaster'
import { askText } from '@/lib/ask'
import { money } from '@/lib/cash'
import { formatDate, formatPrice, uid } from '@/lib/format'
import { useSessionState } from '@/hooks/useSessionState'
import { onExternalChange } from '@/services/localDb'
import { purchaseLabel, purchaseOpen, purchaseRemaining, purchasesApi } from '@/services/purchases'
import { useCan } from '@/stores/auth'
import { useInventory } from '@/stores/inventory'
import type { Purchase } from '@/types'
import { nextRowOnEnter, ProductPicker } from './ProductPicker'

/** Proveedores | Compras (las compras son del dueño). */
export function SupplierTabs() {
  const canBuy = useCan('compras.gestionar')
  if (!canBuy) return null
  return (
    <SectionTabs
      label="Proveedores"
      tabs={[
        { to: '/proveedores', label: 'Proveedores', Icon: Truck },
        { to: '/compras', label: 'Compras', Icon: Cart },
      ]}
    />
  )
}

const TONE: Record<Purchase['status'], string> = {
  'en camino': 'bg-sol-wash text-sol-ink',
  parcial: 'bg-cielo-wash text-cielo-ink',
  recibida: 'bg-turquesa-wash text-turquesa-ink',
  cancelada: 'bg-sunken text-ink-soft',
}
const total = (c: Purchase) => c.items.reduce((a, i) => a + i.qty * (i.cost ?? 0), 0)

/** Compras: lo que se encargó a cada proveedor. «En camino» le aparece al repositor como entrega por recibir. */
export default function PurchasesPage() {
  const [list, setList] = useState<Purchase[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  const load = useCallback(() => {
    purchasesApi
      .list()
      .then((l) => (setList(l), setError(null)))
      .catch((e) => setError(e instanceof Error ? e.message : 'No se pudieron cargar las compras.'))
  }, [])
  useEffect(() => {
    load()
    return onExternalChange((t) => t === 'purchases' && load())
  }, [load])

  const cancel = async (c: Purchase) => {
    const reason = await askText({ title: `¿Cancelar la compra ${purchaseLabel(c.number)}?`, message: 'Deja de aparecerle al repositor. No cambia el stock.', label: 'Por qué', placeholder: 'Ej.: el proveedor no tiene stock', confirmLabel: 'Cancelar la compra', cancelLabel: 'Volver', maxLength: 200 })
    if (!reason) return
    try {
      await purchasesApi.cancel(c.id, reason)
      toast({ tone: 'ok', text: 'Compra cancelada' })
      load()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo cancelar.' })
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <SupplierTabs />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Compras</h1>
          <p className="mt-1 max-w-2xl text-sm font-semibold text-ink-soft">Registra lo que encargaste. Al repositor le aparece como entrega por recibir y lo que falte se calcula solo.</p>
        </div>
        {!creating && (
          <Button variant="accent" size="lg" onClick={() => setCreating(true)}>
            <Plus className="size-5" strokeWidth={2.5} aria-hidden /> Nueva compra
          </Button>
        )}
      </header>

      {creating && <PurchaseForm open={list?.filter(purchaseOpen) ?? []} onCancel={() => setCreating(false)} onSaved={() => (setCreating(false), load())} />}

      {error ? (
        <div role="alert" className="flex flex-col items-start gap-3 rounded-2xl bg-peligro-wash px-4 py-3 text-sm font-bold text-peligro">
          {error}
          <Button size="sm" variant="secondary" onClick={load}>
            Reintentar
          </Button>
        </div>
      ) : !list ? (
        <Shimmer className="h-40 rounded-3xl" />
      ) : list.length === 0 ? (
        !creating && <p className="rounded-3xl bg-surface px-6 py-12 text-center text-sm font-semibold text-ink-soft shadow-card">Todavía no registraste compras.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {list.map((c) => (
            <li key={c.id} className="flex flex-col gap-2 rounded-3xl bg-surface p-5 shadow-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-black">
                  {purchaseLabel(c.number)} · {c.supplierName}
                </p>
                <span className={clsx('rounded-full px-2.5 py-1 text-xs font-black capitalize', TONE[c.status])}>{c.status}</span>
              </div>
              <p className="text-sm font-semibold text-ink-soft">{c.items.map((i) => `${i.qty}× ${i.productName}`).join(' · ')}</p>
              {c.items.some((i) => i.arrived != null) && <ul className="text-xs font-semibold text-ink-soft">
                {c.items.map((i) => <li key={i.productId}>{i.productName} · {i.qty} pedidos · {i.arrived ?? 0} recibidos · {i.damaged ?? 0} dañados{purchaseOpen(c) && ' · ' + purchaseRemaining(i) + ' pendientes'}</li>)}
              </ul>}
              {!!c.receptions?.length && <p className="text-xs font-semibold text-ink-soft">Entregas: {c.receptions.map((r) => 'R-' + String(r.number).padStart(4, '0') + (r.reference ? ' · remito ' + r.reference : '')).join(' / ')}</p>}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="num text-xs font-semibold text-ink-soft">
                  {formatDate(c.at)} · {c.userName}
                  {c.closedAt && ` · cerrada el ${formatDate(c.closedAt)}`}
                  {c.note && ` · ${c.note}`}
                </p>
                <span className="flex items-center gap-2">
                  {purchaseOpen(c) && (
                    <Button size="sm" variant="ghost" onClick={() => void cancel(c)}>
                      {c.status === 'parcial' ? 'Cancelar saldo pendiente' : 'Cancelar compra'}
                    </Button>
                  )}
                  <span className="num text-lg font-black">{formatPrice(total(c))}</span>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

interface Row {
  productId: string
  qty: string
  cost: string
}
interface Draft {
  requestId: string
  supplierId: string
  note: string
  rows: Row[]
}
const fresh = (): Draft => ({ requestId: uid('cmp'), supplierId: '', note: '', rows: [] })

function PurchaseForm({ open, onCancel, onSaved }: { open: Purchase[]; onCancel: () => void; onSaved: () => void }) {
  const products = useInventory((s) => s.products)
  const suppliers = useInventory((s) => s.suppliers)
  const refreshProducts = useInventory((s) => s.refreshProducts)
  const [d, setD] = useSessionState<Draft>('dragotoy-compra', fresh())
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)

  /** Cantidad sugerida: llegar al doble del mínimo, sin contar lo que ya está en camino. */
  const suggested = (id: string) => {
    const p = products.find((x) => x.id === id)
    if (!p) return 0
    const coming = open.flatMap((c) => c.items).filter((i) => i.productId === id).reduce((a, i) => a + purchaseRemaining(i), 0)
    return Math.max(0, p.minStock * 2 - p.stock - coming)
  }
  const add = (ids: string[]) =>
    setD((x) => ({
      ...x,
      rows: [
        ...x.rows,
        ...ids
          .filter((id) => !x.rows.some((r) => r.productId === id))
          .map((id) => ({ productId: id, qty: suggested(id) ? String(suggested(id)) : '', cost: String(products.find((p) => p.id === id)?.cost ?? '').replace('.', ',') })),
      ],
    }))
  const setRow = (id: string, patch: Partial<Row>) => setD((x) => ({ ...x, rows: x.rows.map((r) => (r.productId === id ? { ...r, ...patch } : r)) }))
  const qtyOk = (r: Row) => Number(r.qty) >= 1 && Number(r.qty) <= 9999
  const costOk = (r: Row) => !r.cost.trim() || money(r.cost) >= 0
  const sum = d.rows.reduce((a, r) => a + (qtyOk(r) && costOk(r) ? Number(r.qty) * (r.cost.trim() ? money(r.cost) : 0) : 0), 0)
  const problem = !d.supplierId ? 'Elige a qué proveedor le compras.' : !d.rows.length ? 'Agrega al menos un juguete.' : d.rows.some((r) => !qtyOk(r)) ? 'Completa las cantidades marcadas en rojo.' : d.rows.some((r) => !costOk(r)) ? 'Completa los costos marcados en rojo (puede ser 0).' : null

  const submit = async () => {
    if (busy) return
    setTried(true)
    if (problem) return
    setBusy(true)
    try {
      const c = await purchasesApi.create({ requestId: d.requestId, supplierId: d.supplierId, note: d.note, items: d.rows.map((r) => ({ productId: r.productId, qty: Number(r.qty), cost: r.cost.trim() ? money(r.cost) : null })) })
      toast({ tone: 'ok', text: `Compra ${purchaseLabel(c.number)} registrada: el repositor ya la ve` })
      try { sessionStorage.removeItem('dragotoy-compra') } catch { /* El borrador solo vive en memoria. */ }
      void refreshProducts()
      onSaved()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo registrar la compra.' })
    } finally {
      setBusy(false)
    }
  }

  const cell = (bad: boolean) => clsx('num h-10 w-full rounded-lg border-2 bg-surface px-2 text-right font-black focus:border-turquesa focus:shadow-focus focus:outline-none', bad ? 'border-peligro' : 'border-line')
  return (
    <section aria-label="Nueva compra" className="flex flex-col gap-4 rounded-3xl bg-surface p-4 shadow-card sm:p-6">
      <Field label="Proveedor" htmlFor="pc-supplier">
        <Select id="pc-supplier" value={d.supplierId} onChange={(e) => setD((x) => ({ ...x, supplierId: e.target.value }))} className="h-11">
          <option value="">Elegir proveedor…</option>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Field>
      <ProductPicker supplierId={d.supplierId || undefined} exclude={d.rows.map((r) => r.productId)} onAdd={add} />
      {d.rows.length > 0 && (
        <div className="overflow-x-auto" onKeyDown={nextRowOnEnter}>
          <table className="w-full min-w-[28rem] text-sm" aria-label="Planilla de la compra">
            <thead>
              <tr className="text-left text-xs font-extrabold text-ink-soft">
                <th className="pb-2">Juguete</th>
                <th className="w-24 pb-2 text-right">Cantidad</th>
                <th className="w-32 pb-2 text-right">Costo c/u</th>
                <th className="w-32 pb-2 text-right">Subtotal</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {d.rows.map((r) => {
                const p = products.find((x) => x.id === r.productId)
                return (
                  <tr key={r.productId}>
                    <td className="py-1.5 pr-3">
                      <span className="font-extrabold">{p?.name ?? 'Producto eliminado'}</span>
                      <span className="num block text-xs font-semibold text-ink-soft">
                        hay {p?.stock ?? 0} · mín. {p?.minStock ?? 0}
                      </span>
                    </td>
                    <td className="px-1 py-1.5">
                      <input data-col="qty" inputMode="numeric" aria-label={`Cantidad de ${p?.name}`} value={r.qty} onChange={(e) => setRow(r.productId, { qty: e.target.value.replace(/\D/g, '') })} className={cell(tried && !qtyOk(r))} />
                    </td>
                    <td className="px-1 py-1.5">
                      <input data-col="cost" inputMode="decimal" aria-label={`Costo de ${p?.name}`} value={r.cost} onChange={(e) => setRow(r.productId, { cost: e.target.value })} className={cell(tried && !costOk(r))} />
                    </td>
                    <td className="num py-1.5 text-right font-bold">{qtyOk(r) && costOk(r) && r.cost.trim() ? formatPrice(Number(r.qty) * money(r.cost)) : '—'}</td>
                    <td className="py-1.5 text-right">
                      <button type="button" onClick={() => setD((x) => ({ ...x, rows: x.rows.filter((y) => y.productId !== r.productId) }))} aria-label={`Quitar ${p?.name}`} className="grid size-9 place-items-center rounded-lg text-ink-soft hover:bg-sunken hover:text-peligro">
                        <Trash className="size-4" aria-hidden />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <Field label="Nota (opcional)" htmlFor="pc-note">
        <Input id="pc-note" maxLength={200} value={d.note} onChange={(e) => setD((x) => ({ ...x, note: e.target.value }))} placeholder="Ej.: llega el viernes" />
      </Field>
      {tried && problem && (
        <p role="alert" className="rounded-xl bg-peligro-wash px-3 py-2 text-sm font-bold text-peligro">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" size="lg" disabled={busy} onClick={() => void submit()}>
          {busy && <Loader2 className="size-5 animate-spin" />} Registrar compra
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cerrar
        </Button>
        <span className="num ml-auto text-xl font-black">{formatPrice(sum)}</span>
      </div>
      <p className="text-xs font-semibold text-ink-soft">En la planilla, Enter baja a la fila siguiente y Tab cambia de columna. El costo se actualiza al recibir unidades aptas. Deja el importe vacío si todavía no lo conoces.</p>
    </section>
  )
}
