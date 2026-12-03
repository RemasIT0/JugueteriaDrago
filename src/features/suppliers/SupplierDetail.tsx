import { LuClipboardList as ClipboardList, LuLoaderCircle as Loader2, LuPackageX as PackageX } from 'react-icons/lu'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { Drawer } from '@/components/ui/Drawer'
import { Field, Input, Select } from '@/components/ui/Field'
import { Shimmer } from '@/components/ui/Skeleton'
import { toast } from '@/components/ui/Toaster'
import { askText } from '@/lib/ask'
import { formatDate, formatPrice } from '@/lib/format'
import { stockRequestsApi } from '@/services/stockRequests'
import { supplierClaimsApi } from '@/services/suppliers'
import { receptionLabel, receptionsApi } from '@/services/receptions'
import { openPrintable } from '@/lib/print'
import { useCan } from '@/stores/auth'
import { useIncoming } from '@/stores/incoming'
import { useInventory } from '@/stores/inventory'
import { ResolveClaimForm } from './ResolveClaimForm'
import { DamagePicker, damageOk, damageText, emptyDamage } from './DamagePicker'
import type { PendingReception, Reception, Supplier, SupplierClaim, SupplierPurchase } from '@/types'

const STATUS: Record<SupplierClaim['status'], { label: string; tone: string }> = {
  pendiente: { label: 'Pendiente', tone: 'bg-sol-wash text-sol-ink' },
  resuelto: { label: 'Resuelto', tone: 'bg-turquesa-wash text-turquesa-ink' },
  rechazado: { label: 'Rechazado', tone: 'bg-peligro-wash text-peligro' },
}

/** Lo que le compramos a un proveedor y los reclamos por juguetes que llegaron dañados. */
export function SupplierDetail({ supplier, onClose, onChanged }: { supplier: Supplier | null; onClose: () => void; onChanged: () => void }) {
  const canResolve = useCan('proveedores.gestionar')
  const canReport = useCan('productos.reponer')
  const [rows, setRows] = useState<SupplierPurchase[] | null>(null)
  const [claims, setClaims] = useState<SupplierClaim[] | null>(null)
  const [receptions, setReceptions] = useState<Reception[] | null>(null)
  const [owed, setOwed] = useState<PendingReception[]>([])
  const [form, setForm] = useState(false)
  /** Reclamo que se está resolviendo. */
  const [resolving, setResolving] = useState<string | null>(null)
  const settings = useInventory((s) => s.settings)
  const { open, incoming } = useIncoming()
  const id = supplier?.id ?? null

  const reload = useCallback(async () => {
    if (!id) return
    try {
      const [p, c, rc, pe] = await Promise.all([supplierClaimsApi.purchases(id), supplierClaimsApi.list(id), receptionsApi.list(id), receptionsApi.pending(id)])
      setRows(p)
      setClaims(c)
      setReceptions(rc)
      setOwed(pe)
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo cargar el proveedor.' })
    }
  }, [id])

  useEffect(() => {
    setRows(null)
    setClaims(null)
    setReceptions(null)
    setOwed([])
    setForm(false)
    setResolving(null)
    void reload()
  }, [reload])

  const request = async (c: SupplierClaim, r: 'cambio' | 'reembolso') => {
    try {
      await supplierClaimsApi.request(c.id, r)
      toast({ tone: 'ok', text: r === 'cambio' ? 'Cambio pedido: le aparece al repositor como entrega por llegar' : 'Reembolso pedido' })
      await reload()
      onChanged()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo actualizar el reclamo.' })
    }
  }

  /** El dueño revisó y no estaba dañado: las unidades apartadas vuelven al stock. */
  const notDamaged = async (c: SupplierClaim) => {
    try {
      const row = (await stockRequestsApi.list()).find((r) => r.claimId === c.id && r.status === 'pendiente')
      if (!row) return toast({ tone: 'error', text: 'Ese reclamo no tiene unidades por confirmar.' })
      const note = await askText({ title: '¿No están dañados?', message: `${c.qty}× ${c.productName} vuelven al stock y el reclamo se cierra.`, label: 'Motivo', confirmLabel: 'Devolver al stock', maxLength: 300 })
      if (!note) return
      await stockRequestsApi.resolve(row.id, 'rechazada', note)
      void useInventory.getState().refreshProducts()
      toast({ tone: 'ok', text: `+${c.qty} ${c.productName} al stock` })
      await reload()
      onChanged()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo actualizar el reclamo.' })
    }
  }

  const reject = async (c: SupplierClaim) => {
    const note = await askText({
      title: '¿El proveedor rechazó el reclamo?',
      message: `${c.qty}× ${c.productName}. Escribe un detalle para el registro (opcional).`,
      label: 'Detalle',
      placeholder: 'Ej.: dice que salieron bien de su depósito',
      confirmLabel: 'Marcar rechazado',
      maxLength: 300,
      optional: true,
    })
    if (note === null) return
    try {
      await supplierClaimsApi.resolve(c.id, 'rechazado', note)
      toast({ tone: 'ok', text: 'Reclamo marcado como rechazado' })
      await reload()
      onChanged()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo actualizar el reclamo.' })
    }
  }

  /** Faltante que ya no va a llegar: queda registrado como perdido (solo el dueño). */
  const cancelOwed = async (o: PendingReception) => {
    const note = await askText({
      title: `¿Dar por perdidos ${o.qty}× ${o.productName}?`,
      message: `Faltante de ${receptionLabel(o.receptionNumber)}. Deja de figurar como pendiente de recepción.`,
      label: 'Por qué ya no llega',
      placeholder: 'Ej.: el proveedor no lo tiene más',
      confirmLabel: 'Dar por perdido',
      maxLength: 200,
    })
    if (!note) return
    try {
      await receptionsApi.cancelPending(o.itemId, note)
      toast({ tone: 'ok', text: 'Faltante dado por perdido' })
      await reload()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo actualizar el faltante.' })
    }
  }

  /** Lista de compra: lo que está en o bajo su mínimo, descontando lo que ya está pedido y no llegó. */
  const toBuy = (rows ?? [])
    .map((p) => ({ p, qty: Math.max(0, Math.max(p.minStock * 2, p.minStock + 1) - p.stock - (incoming.get(p.productId) ?? 0)) }))
    .filter(({ p, qty }) => p.minStock > 0 && p.stock <= p.minStock && qty > 0)
  const printList = () => {
    if (!supplier) return
    const esc = (t: string) => t.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!)
    const body = toBuy.map(({ p, qty }) => `<tr><td>${esc(p.sku)}</td><td>${esc(p.name)}</td><td class="r">${p.stock}</td><td class="r">${p.minStock}</td><td class="r">${incoming.get(p.productId) || ''}</td><td class="r b">${qty}</td></tr>`).join('')
    const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Lista de compra · ${esc(supplier.name)}</title>
<style>body{font-family:system-ui,sans-serif;color:#24303A;margin:28px;font-size:13px}h1{font-size:18px;margin:0}small{color:#5A666F}
table{width:100%;border-collapse:collapse;margin-top:14px}th,td{padding:6px;border-bottom:1px solid #E9E3D6;text-align:left}.r{text-align:right}.b{font-weight:900}</style></head><body>
<h1>${esc(settings?.business.name || 'DragoToY')} · Lista de compra</h1><small>${esc(supplier.name)} · ${new Date().toLocaleDateString('es-AR')} · sugerido: llegar al doble del mínimo, sin contar lo que ya está pedido y no llegó</small>
<table><thead><tr><th>Código</th><th>Producto</th><th class="r">Hay</th><th class="r">Mínimo</th><th class="r">Pedido sin llegar</th><th class="r">Pedir</th></tr></thead><tbody>${body}</tbody></table>
<script>window.onload=()=>setTimeout(()=>window.print(),200)</script></body></html>`
    if (!openPrintable(html, 'width=720,height=820')) toast({ tone: 'error', text: 'El navegador bloqueó la ventana de impresión. Permite ventanas emergentes.' })
  }

  const pending = claims?.filter((c) => c.status === 'pendiente') ?? []
  const pendingValue = pending.reduce((a, c) => a + (c.unitCost ?? 0) * c.qty, 0)

  return (
    <Drawer open={!!supplier} onClose={onClose} title={supplier?.name ?? 'Proveedor'}>
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5 pt-16">
        <h2 className="text-xl font-black">{supplier?.name}</h2>

        <section className="flex flex-col gap-3" aria-labelledby="sd-claims">
          <div className="flex items-center justify-between gap-2">
            <h3 id="sd-claims" className="font-black">
              Dañados y reclamos
            </h3>
            {canReport && !form && (
              <Button size="sm" variant="primary" onClick={() => setForm(true)} disabled={!rows?.length}>
                <PackageX className="size-4" aria-hidden /> Registrar dañados
              </Button>
            )}
          </div>
          {form && rows && supplier && (
            <ClaimForm
              supplier={supplier}
              products={rows}
              onCancel={() => setForm(false)}
              onSaved={async () => {
                setForm(false)
                await reload()
                onChanged()
              }}
            />
          )}
          {pending.length > 0 && (
            <p className="rounded-2xl bg-sol-wash px-4 py-3 text-sm font-bold text-sol-ink">
              {pending.length} reclamo{pending.length === 1 ? '' : 's'} pendiente{pending.length === 1 ? '' : 's'}
              {pendingValue > 0 && <> · {formatPrice(pendingValue)} a costo</>}. Pídele al proveedor el reembolso o el cambio.
            </p>
          )}
          {!claims ? (
            <Shimmer className="h-16 rounded-2xl" />
          ) : claims.length === 0 ? (
            <p className="text-sm font-semibold text-ink-soft">No hay juguetes dañados registrados de este proveedor.</p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {claims.map((c) => (
                <li key={c.id} className="flex flex-col gap-1.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <span className="min-w-0">
                      <span className="font-extrabold">
                        {c.qty}× {c.productName}
                      </span>
                      <span className="block text-xs font-semibold text-ink-soft">
                        {formatDate(c.createdAt)} · {c.request === 'sin definir' ? 'informado, falta decidir qué pedir' : `pide ${c.request}`} · {c.userName}
                        {c.stockDiscounted && ' · descontado del stock'}
                        {c.note && ` · ${c.note}`}
                      </span>
                      {c.status !== 'pendiente' && (
                        <span className="block text-xs font-semibold text-ink-soft">
                          {c.resolvedByName} el {formatDate(c.resolvedAt!)}
                          {c.resolution && `: ${c.resolution}`}
                        </span>
                      )}
                    </span>
                    <span className={clsx('shrink-0 rounded-full px-2.5 py-1 text-xs font-black', STATUS[c.status].tone)}>{STATUS[c.status].label}</span>
                  </div>
                  {resolving === c.id && (
                    <ResolveClaimForm
                      claim={c}
                      onCancel={() => setResolving(null)}
                      onDone={async () => {
                        setResolving(null)
                        await reload()
                        onChanged()
                      }}
                    />
                  )}
                  {c.status === 'pendiente' && canResolve && resolving !== c.id && (
                    <div className="flex flex-wrap gap-2">
                      {c.request === 'sin definir' &&
                        (['cambio', 'reembolso'] as const).map((r) => (
                          <Button key={r} size="sm" variant="primary" onClick={() => void request(c, r)}>
                            Pedir {r}
                          </Button>
                        ))}
                      {c.request === 'sin definir' && c.stockDiscounted && !c.receptionId && (
                        <Button size="sm" variant="ghost" onClick={() => void notDamaged(c)}>
                          No está dañado
                        </Button>
                      )}
                      <Button size="sm" variant="secondary" onClick={() => setResolving(c.id)}>
                        Resuelto
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void reject(c)}>
                        Rechazado
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {owed.length > 0 && (
          <section className="flex flex-col gap-2" aria-labelledby="sd-owed">
            <h3 id="sd-owed" className="font-black">
              Pendiente de recepción
            </h3>
            <ul className="divide-y divide-line text-sm">
              {owed.map((o) => (
                <li key={o.itemId} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="font-extrabold">
                      {o.qty}× {o.productName}
                    </span>
                    <span className="block text-xs font-semibold text-ink-soft">
                      Faltó en {receptionLabel(o.receptionNumber)} del {formatDate(o.at)}
                      {o.reference && ` · remito ${o.reference}`}
                    </span>
                  </span>
                  {canResolve &&
                    (open.some((c) => c.id === o.purchaseId) ? (
                      <Link to="/compras" className="shrink-0 text-sm font-extrabold text-turquesa-ink underline">
                        Ver compra
                      </Link>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => void cancelOwed(o)}>
                        Ya no llega
                      </Button>
                    ))}
                </li>
              ))}
            </ul>
            <p className="text-xs font-semibold text-ink-soft">Cuando lleguen, recíbelos en Cargar stock y marca «lo que llega ahora los completa».</p>
          </section>
        )}

        <section className="flex flex-col gap-2" aria-labelledby="sd-buy">
          <div className="flex items-center justify-between gap-2">
            <h3 id="sd-buy" className="font-black">
              Compras por producto
            </h3>
            {toBuy.length > 0 && (
              <Button size="sm" variant="secondary" onClick={printList}>
                <ClipboardList className="size-4" aria-hidden /> Lista de compra ({toBuy.length})
              </Button>
            )}
          </div>
          {!rows ? (
            <Shimmer className="h-32 rounded-2xl" />
          ) : rows.length === 0 ? (
            <p className="text-sm font-semibold text-ink-soft">Todavía no hay productos ni recepciones de este proveedor. Al recibir una entrega en Cargar stock quedan registrados acá.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs font-extrabold text-ink-soft">
                    <th className="pb-2">Producto</th>
                    <th className="pb-2 text-right" title="Unidades que llegaron bien en sus entregas (más el alta inicial)">Recibidos</th>
                    <th className="pb-2 text-right">Faltan</th>
                    <th className="pb-2 text-right">Dañados</th>
                    <th className="pb-2 text-right">Vendidos</th>
                    <th className="pb-2 text-right">Stock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((p) => (
                    <tr key={p.productId}>
                      <td className="py-2">
                        <span className="font-extrabold">{p.name}</span>
                        <span className="block text-xs font-semibold text-ink-soft">
                          {p.lastIn ? `Última entrega ${formatDate(p.lastIn)}` : 'Sin entregas registradas'}
                          {p.initial > 0 && ` · alta con ${p.initial}`}
                          {p.cost !== null && ` · costo ${formatPrice(p.cost)}`}
                        </span>
                      </td>
                      <td className="num py-2 text-right font-bold">{p.received + p.initial}</td>
                      <td className={clsx('num py-2 text-right', p.pending > 0 ? 'font-black text-sol-ink' : 'text-ink-soft')}>{p.pending || '—'}</td>
                      <td className={clsx('num py-2 text-right font-black', p.damaged > 0 ? 'text-peligro' : 'text-ink-soft')}>{p.damaged || '—'}</td>
                      <td className="num py-2 text-right">{p.sold}</td>
                      <td className={clsx('num py-2 text-right', p.minStock > 0 && p.stock <= p.minStock && 'font-black text-peligro')}>{p.stock}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="flex flex-col gap-2" aria-labelledby="sd-rec">
          <h3 id="sd-rec" className="font-black">
            Recepciones
          </h3>
          {!receptions ? (
            <Shimmer className="h-16 rounded-2xl" />
          ) : receptions.length === 0 ? (
            <p className="text-sm font-semibold text-ink-soft">Todavía no se recibió ninguna entrega de este proveedor.</p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {receptions.map((r) => (
                <li key={r.id} className="py-2">
                  <p className="flex justify-between gap-3 font-extrabold">
                    <span>
                      {receptionLabel(r.number)}
                      {r.reference && ` · remito ${r.reference}`}
                    </span>
                    <span className="num text-xs font-bold text-ink-soft">{formatDate(r.at)}</span>
                  </p>
                  <p className="text-xs font-semibold text-ink-soft">
                    {r.items.map((i) => `${i.productName}: ${i.ok} bien${i.damaged ? `, ${i.damaged} dañados` : ''}${i.pending ? `, faltaron ${i.pending}` : ''}`).join(' · ')}
                  </p>
                  <p className="text-xs font-semibold text-ink-soft">
                    Recibió {r.userName}
                    {r.note && ` · ${r.note}`}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Drawer>
  )
}

function ClaimForm({ supplier, products, onCancel, onSaved }: { supplier: Supplier; products: SupplierPurchase[]; onCancel: () => void; onSaved: () => Promise<void> }) {
  const [productId, setProductId] = useState(products[0]?.productId ?? '')
  const [qty, setQty] = useState('1')
  const [request, setRequest] = useState<SupplierClaim['request']>('cambio')
  const adjusts = useCan('stock.ajustar')
  const decides = useCan('proveedores.gestionar')
  const [damage, setDamage] = useState(emptyDamage)
  const [discount, setDiscount] = useState(true)
  const [busy, setBusy] = useState(false)
  const product = products.find((p) => p.productId === productId)
  const n = Number(qty)
  const qtyOk = Number.isInteger(n) && n > 0
  const stockOk = !discount || !product || n <= product.stock

  const submit = async () => {
    if (!qtyOk || !stockOk || !productId || !damageOk(damage)) return
    setBusy(true)
    try {
      await supplierClaimsApi.create({ supplierId: supplier.id, productId, qty: n, request: decides ? request : 'sin definir', note: damageText(damage), discountStock: discount })
      if (discount) void useInventory.getState().refreshProducts()
      toast({ tone: 'ok', text: `Registrados ${n} dañados de ${product?.name}${discount && !adjusts ? ' · apartados; el dueño lo confirma' : ''}` })
      await onSaved()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo registrar.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => (e.preventDefault(), void submit())} className="flex flex-col gap-3 rounded-2xl border-2 border-line p-4">
      <Field label="Producto" htmlFor="cl-product">
        <Select id="cl-product" value={productId} onChange={(e) => setProductId(e.target.value)} className="h-11">
          {products.map((p) => (
            <option key={p.productId} value={p.productId}>
              {p.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3">
        <Field label="Cantidad" htmlFor="cl-qty" error={!qtyOk ? 'Número entero mayor a 0' : !stockOk ? `Hay ${product?.stock} en stock` : undefined}>
          <Input id="cl-qty" inputMode="numeric" className="num" value={qty} onChange={(e) => setQty(e.target.value)} />
        </Field>
        {decides && <div className="flex flex-col gap-1.5">
          <span className="text-sm font-extrabold">Qué pides</span>
          <div className="flex gap-2" role="radiogroup" aria-label="Qué pides al proveedor">
            {(['cambio', 'reembolso'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={request === k}
                onClick={() => setRequest(k)}
                className={clsx('h-11 flex-1 rounded-xl px-3 text-sm font-black', request === k ? 'bg-ink text-surface' : 'bg-sunken text-ink-soft')}
              >
                {k === 'cambio' ? 'Cambio' : 'Reembolso'}
              </button>
            ))}
          </div>
        </div>}
      </div>
      <Field label="Qué daño tiene" htmlFor="cl-note">
        <DamagePicker id="cl-note" value={damage} onChange={setDamage} />
      </Field>
      <label className="flex items-start gap-2 text-sm font-semibold">
        <input type="checkbox" checked={discount} onChange={(e) => setDiscount(e.target.checked)} className="mt-0.5 size-4" />
        <span>
          Sacarlos del stock para que no se vendan
          <span className="block text-xs text-ink-soft">{adjusts ? 'Queda como ajuste en el historial del producto.' : 'Se apartan ahora; el dueño lo confirma.'}</span>
        </span>
      </label>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" className="flex-1" disabled={busy || !qtyOk || !stockOk || !damageOk(damage)}>
          {busy && <Loader2 className="size-4 animate-spin" />} Registrar dañados
        </Button>
      </div>
    </form>
  )
}
