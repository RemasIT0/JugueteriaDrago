import { LuLoaderCircle as Loader2, LuPackageX as PackageX } from 'react-icons/lu'
import { useCallback, useEffect, useState } from 'react'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { Drawer } from '@/components/ui/Drawer'
import { Field, Input, Select } from '@/components/ui/Field'
import { Shimmer } from '@/components/ui/Skeleton'
import { toast } from '@/components/ui/Toaster'
import { askText } from '@/lib/ask'
import { formatDate, formatPrice } from '@/lib/format'
import { supplierClaimsApi } from '@/services/suppliers'
import { useCan } from '@/stores/auth'
import { useInventory } from '@/stores/inventory'
import type { Supplier, SupplierClaim, SupplierPurchase } from '@/types'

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
  const [form, setForm] = useState(false)
  const id = supplier?.id ?? null

  const reload = useCallback(async () => {
    if (!id) return
    try {
      const [p, c] = await Promise.all([supplierClaimsApi.purchases(id), supplierClaimsApi.list(id)])
      setRows(p)
      setClaims(c)
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo cargar el proveedor.' })
    }
  }, [id])

  useEffect(() => {
    setRows(null)
    setClaims(null)
    setForm(false)
    void reload()
  }, [reload])

  const resolve = async (c: SupplierClaim, status: 'resuelto' | 'rechazado') => {
    const note = await askText({
      title: status === 'resuelto' ? `¿Llegó el ${c.request}?` : '¿El proveedor rechazó el reclamo?',
      message: `${c.qty}× ${c.productName}. Escribe un detalle para el registro (opcional).`,
      label: 'Detalle',
      placeholder: status === 'resuelto' ? (c.request === 'cambio' ? 'Ej.: llegaron 2 nuevos el lunes' : 'Ej.: nota de crédito N° 123') : 'Ej.: dice que llegaron bien',
      confirmLabel: status === 'resuelto' ? 'Marcar resuelto' : 'Marcar rechazado',
      maxLength: 300,
      optional: true,
    })
    if (note === null) return
    try {
      await supplierClaimsApi.resolve(c.id, status, note)
      toast({ tone: 'ok', text: status === 'resuelto' ? 'Reclamo resuelto' : 'Reclamo marcado como rechazado' })
      await reload()
      onChanged()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo actualizar el reclamo.' })
    }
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
                        {formatDate(c.createdAt)} · pide {c.request} · {c.userName}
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
                  {c.status === 'pendiente' && canResolve && (
                    <div className="flex gap-2">
                      <Button size="sm" variant="secondary" onClick={() => void resolve(c, 'resuelto')}>
                        {c.request === 'cambio' ? 'Llegó el cambio' : 'Llegó el reembolso'}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void resolve(c, 'rechazado')}>
                        Rechazado
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-2" aria-labelledby="sd-buy">
          <h3 id="sd-buy" className="font-black">
            Lo que le compramos
          </h3>
          {!rows ? (
            <Shimmer className="h-32 rounded-2xl" />
          ) : rows.length === 0 ? (
            <p className="text-sm font-semibold text-ink-soft">Todavía no hay productos de este proveedor. Elígelo arriba en Cargar productos y quedan asociados.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs font-extrabold text-ink-soft">
                    <th className="pb-2">Producto</th>
                    <th className="pb-2 text-right">Recibidos</th>
                    <th className="pb-2 text-right">Vendidos</th>
                    <th className="pb-2 text-right">En stock</th>
                    <th className="pb-2 text-right">Dañados</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((p) => (
                    <tr key={p.productId}>
                      <td className="py-2">
                        <span className="font-extrabold">{p.name}</span>
                        <span className="block text-xs font-semibold text-ink-soft">
                          {p.lastIn ? `Última entrada ${formatDate(p.lastIn)}` : 'Sin entradas'}
                          {p.cost !== null && ` · costo ${formatPrice(p.cost)}`}
                        </span>
                      </td>
                      <td className="num py-2 text-right font-bold">{p.received}</td>
                      <td className="num py-2 text-right">{p.sold}</td>
                      <td className="num py-2 text-right">{p.stock}</td>
                      <td className={clsx('num py-2 text-right font-black', p.damaged > 0 ? 'text-peligro' : 'text-ink-soft')}>{p.damaged || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
  const [note, setNote] = useState('')
  const [discount, setDiscount] = useState(true)
  const [busy, setBusy] = useState(false)
  const product = products.find((p) => p.productId === productId)
  const n = Number(qty)
  const qtyOk = Number.isInteger(n) && n > 0
  const stockOk = !discount || !product || n <= product.stock

  const submit = async () => {
    if (!qtyOk || !stockOk || !productId) return
    setBusy(true)
    try {
      await supplierClaimsApi.create({ supplierId: supplier.id, productId, qty: n, request, note, discountStock: discount })
      if (discount) void useInventory.getState().refreshProducts()
      toast({ tone: 'ok', text: `Registrados ${n} dañados de ${product?.name}` })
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
        <div className="flex flex-col gap-1.5">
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
        </div>
      </div>
      <Field label="Qué tiene (opcional)" htmlFor="cl-note">
        <Input id="cl-note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ej.: caja aplastada, le falta una pieza" />
      </Field>
      <label className="flex items-start gap-2 text-sm font-semibold">
        <input type="checkbox" checked={discount} onChange={(e) => setDiscount(e.target.checked)} className="mt-0.5 size-4" />
        <span>
          Sacarlos del stock para que no se vendan
          <span className="block text-xs text-ink-soft">Queda como ajuste en el historial del producto.</span>
        </span>
      </label>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" className="flex-1" disabled={busy || !qtyOk || !stockOk}>
          {busy && <Loader2 className="size-4 animate-spin" />} Registrar dañados
        </Button>
      </div>
    </form>
  )
}
