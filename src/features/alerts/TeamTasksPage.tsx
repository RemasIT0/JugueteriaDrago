import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/Button'
import { toast } from '@/components/ui/Toaster'
import { askText } from '@/lib/ask'
import { formatDate, formatTime } from '@/lib/format'
import { useAuth, useCan } from '@/stores/auth'
import { useInventory } from '@/stores/inventory'
import { useOrders } from '@/stores/orders'
import { onExternalChange } from '@/services/localDb'
import { purchaseLabel, purchaseLate, purchaseOpen, purchaseRemaining, purchasesApi } from '@/services/purchases'
import { receptionsApi } from '@/services/receptions'
import { stockRequestsApi } from '@/services/stockRequests'
import { supplierClaimsApi } from '@/services/suppliers'
import { teamRequestsApi } from '@/services/teamRequests'
import { reservationLabel } from '@/services/commerce'
import type { Purchase, PendingReception, StockAdjustmentRequest, SupplierClaim, TeamRequest } from '@/types'

interface Item {
  id: string
  title: string
  detail: string
  at: string
  owner: string
  status: string
  action: boolean
  priority?: boolean
  to?: string
  request?: TeamRequest
}

interface Sources {
  purchases: Purchase[]
  missing: PendingReception[]
  adjustments: StockAdjustmentRequest[]
  claims: SupplierClaim[]
  requests: TeamRequest[]
}

const empty: Sources = { purchases: [], missing: [], adjustments: [], claims: [], requests: [] }
const stockLink = (id: string) => '/?producto=' + encodeURIComponent(id)
const supplierLink = (id: string | null) => id ? '/proveedores?proveedor=' + encodeURIComponent(id) : '/proveedores'

export default function TeamTasksPage() {
  const user = useAuth((s) => s.user)
  const manages = useCan('stock.ajustar')
  const receives = useCan('productos.reponer')
  const sells = useCan('ventas.crear')
  const products = useInventory((s) => s.products)
  const discounts = useInventory((s) => s.discounts)
  const { orders, load: loadOrders } = useOrders()
  const [params] = useSearchParams()
  const [sources, setSources] = useState(empty)
  const [tab, setTab] = useState<'tareas' | 'avisos'>('tareas')
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    const queries = await Promise.allSettled([
      receives ? purchasesApi.list() : Promise.resolve([]),
      receives ? receptionsApi.pending() : Promise.resolve([]),
      stockRequestsApi.list(),
      receives ? supplierClaimsApi.list() : Promise.resolve([]),
      teamRequestsApi.list(),
    ] as const)
    const [purchase, pending, adjustments, claims, requests] = queries
    setSources({
      purchases: purchase.status === 'fulfilled' ? purchase.value : [],
      missing: pending.status === 'fulfilled' ? pending.value : [],
      adjustments: adjustments.status === 'fulfilled' ? adjustments.value : [],
      claims: claims.status === 'fulfilled' ? claims.value : [],
      requests: requests.status === 'fulfilled' ? requests.value : [],
    })
    setLoading(false)
    setError(queries.some((r) => r.status === 'rejected'))
  }, [receives])

  useEffect(() => {
    void load()
    if (sells) void loadOrders(true)
    const refresh = () => { if (!document.hidden) void load() }
    const timer = window.setInterval(refresh, 20_000)
    const stop = onExternalChange((table) => {
      if (['purchases', 'receptions', 'stockRequests', 'supplierClaims', 'teamRequests'].includes(table)) refresh()
    })
    window.addEventListener('focus', refresh)
    return () => { stop(); window.removeEventListener('focus', refresh); window.clearInterval(timer) }
  }, [load, sells, loadOrders])

  const reply = async (request: TeamRequest, status: 'aprobada' | 'rechazada' | 'resuelta') => {
    const note = await askText({
      title: status === 'resuelta' ? 'Responder al recuento' : status === 'aprobada' ? 'Autorizar devolución' : 'Rechazar autorización',
      label: status === 'resuelta' ? 'Resultado del recuento' : 'Motivo de la decisión',
      placeholder: status === 'resuelta' ? 'Ej.: Conté 2 unidades' : undefined,
      maxLength: 300,
    })
    if (note === null) return
    setBusy(true)
    try {
      await teamRequestsApi.resolve(request.id, status, note)
      toast({ tone: 'ok', text: 'Respuesta registrada.' })
      await load()
    } catch (e) { toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo guardar la respuesta.' }) }
    finally { setBusy(false) }
  }

  const items: Item[] = []
  if (manages) {
    for (const p of products.filter((p) => p.pricePending && !p.syncState)) items.push({
      id: 'price:' + p.id, title: 'Aprobar precio · ' + p.name, detail: p.stock + ' unidades recibidas', at: p.createdAt,
      owner: 'Dueño', status: 'Precio pendiente', action: true, to: stockLink(p.id),
    })
  }
  if (receives) {
    for (const c of sources.purchases.filter(purchaseOpen)) {
      const remaining = c.items.reduce((sum, i) => sum + purchaseRemaining(i), 0)
      items.push({ id: 'purchase:' + c.id, title: purchaseLabel(c.number) + ' · ' + c.supplierName,
        detail: remaining + ' unidades por recibir' + (c.expectedOn ? (purchaseLate(c) ? ' · debía llegar el ' : ' · llega el ') + formatDate(c.expectedOn + 'T12:00') : ''), at: c.at, owner: 'Reposición', status: c.status, action: true,
        priority: c.status === 'parcial' || purchaseLate(c), to: '/carga?compra=' + encodeURIComponent(c.id) })
    }
    if (manages) for (const c of sources.purchases) for (const r of c.receptions ?? []) {
      if (Date.parse(r.at) < Date.now() - 7 * 86_400_000) continue
      items.push({ id: 'received:' + r.id, title: 'Llegó mercadería · ' + c.supplierName, detail: purchaseLabel(c.number) + (c.note ? ' · ' + c.note : ''),
        at: r.at, owner: 'Reposición', status: c.status === 'parcial' ? 'Falta una parte' : 'Recibida', action: false, to: '/compras' })
    }
    for (const p of sources.missing.filter((p) => !sources.purchases.some((c) => c.id === p.purchaseId && purchaseOpen(c)))) items.push({
      id: 'missing:' + p.itemId, title: 'Faltante · ' + p.productName, detail: p.qty + ' unidades · ' + p.supplierName,
      at: p.at, owner: manages ? 'Dueño' : 'Reposición', status: 'Pendiente', action: true, to: supplierLink(p.supplierId),
    })
    for (const c of sources.claims.filter((c) => c.status === 'pendiente' && (manages || !!c.receptionId || c.request === 'cambio'))) items.push({
      id: 'claim:' + c.id, title: 'Reclamo · ' + c.productName, detail: c.qty + ' unidades · ' + c.supplierName, at: c.createdAt,
      owner: !manages && c.request === 'cambio' ? 'Reposición' : 'Dueño', status: c.request === 'sin definir' ? 'Falta decidir qué pedir' : 'Pide ' + c.request,
      action: manages || c.request === 'cambio', to: !manages && c.request === 'cambio' ? '/carga' : supplierLink(c.supplierId),
    })
  }
  for (const r of sources.adjustments) {
    const action = (manages && r.status === 'pendiente') || (r.authorId === user?.id && r.status === 'revisión')
    if (!action && r.authorId !== user?.id) continue
    items.push({ id: r.id, title: 'Ajuste · ' + r.productName, detail: r.resolution ?? r.reason,
      at: r.resolvedAt ?? r.createdAt, owner: r.status === 'revisión' ? r.authorName : 'Dueño', status: r.status, action,
      priority: action, to: stockLink(r.productId) })
  }
  for (const r of sources.requests) {
    const mine = r.authorId === user?.id
    const action = (r.status === 'pendiente' && (r.kind === 'devolucion' ? manages : receives))
      || (mine && r.kind === 'devolucion' && r.status === 'aprobada')
    items.push({ id: r.id, title: (r.kind === 'recuento' ? 'Recuento · ' : 'Autorización de devolución · ') + r.subject,
      detail: r.resolution ?? r.reason, at: r.resolvedAt ?? r.createdAt,
      owner: r.resolvedBy ?? (r.kind === 'recuento' ? 'Reposición' : 'Dueño'), status: r.status, action,
      priority: action && r.kind === 'devolucion', request: r,
      to: r.kind === 'recuento' ? stockLink(r.targetId) : mine && r.status === 'aprobada' ? '/vender?autorizacion=' + encodeURIComponent(r.id) : undefined,
    })
  }
  if (sells) {
    for (const order of orders.filter((o) => o.status === 'reservada' || (o.status === 'cancelada' && !!o.voidedAt && Date.parse(o.voidedAt) >= Date.now() - 7 * 86_400_000))) items.push({
      id: 'order:' + order.id, title: reservationLabel(order.reservationCode!),
      detail: order.status === 'reservada' ? order.customer.name + ' · por retirar' : (order.voidReason ?? 'Cancelada'),
      at: order.voidedAt ?? order.reservedAt ?? order.at, owner: 'Mostrador', status: order.status === 'reservada' ? 'Por retirar' : 'Cancelada',
      action: order.status === 'reservada', to: '/pedidos?pedido=' + encodeURIComponent(order.id),
    })
    for (const d of discounts.filter((d) => d.active && (!d.startsAt || Date.parse(d.startsAt) <= Date.now()) && (!d.endsAt || Date.parse(d.endsAt) > Date.now()))) items.push({
      id: 'promo:' + d.id, title: 'Promoción · ' + d.name, detail: d.percent + '% de descuento', at: d.startsAt ?? d.createdAt,
      owner: 'Dueño', status: 'Vigente', action: false, to: manages ? '/descuentos' : '/vender?promociones=1',
    })
  }

  const selected = params.get('solicitud')
  const visible = items.filter((i) => (i.action === (tab === 'tareas')) || i.id === selected)
    .sort((a, b) => Number(!!b.priority) - Number(!!a.priority) || b.at.localeCompare(a.at))

  return (
    <div className="flex flex-col gap-4">
      <header><h1 className="text-2xl font-black">Bandeja de trabajo</h1></header>
      <div className="flex gap-2">
        <Button size="sm" variant={tab === 'tareas' ? 'primary' : 'secondary'} onClick={() => setTab('tareas')}>Tareas ({items.filter((i) => i.action).length})</Button>
        <Button size="sm" variant={tab === 'avisos' ? 'primary' : 'secondary'} onClick={() => setTab('avisos')}>Avisos</Button>
      </div>
      {error && <p role="alert" className="font-bold text-peligro">Hay datos que no se pudieron cargar. <button type="button" className="underline" onClick={() => void load()}>Reintentar</button></p>}
      {!visible.length && <p className="rounded-2xl bg-surface p-5 text-sm font-bold">{loading ? 'Cargando…' : tab === 'tareas' ? 'No hay tareas para atender.' : 'No hay avisos recientes.'}</p>}
      <ul className="flex flex-col gap-2">
        {visible.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface p-4 shadow-card">
          <div>
            <p className="font-black">{item.title}</p>
            <p className="text-sm">{item.detail}</p>
            <p className="text-xs font-bold text-ink-soft">{formatDate(item.at)} {formatTime(item.at)} · {item.owner} · {item.status}{item.priority && ' · Prioridad alta'}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {item.to && <Link className="rounded-xl bg-sunken px-3 py-2 text-sm font-bold" to={item.to}>{item.request?.status === 'aprobada' ? 'Continuar devolución' : 'Abrir'}</Link>}
            {item.request?.status === 'pendiente' && item.action && (item.request.kind === 'devolucion' ? <>
              <Button size="sm" disabled={busy} onClick={() => void reply(item.request!, 'aprobada')}>Autorizar</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void reply(item.request!, 'rechazada')}>Rechazar</Button>
            </> : <Button size="sm" disabled={busy} onClick={() => void reply(item.request!, 'resuelta')}>Responder recuento</Button>)}
          </div>
        </li>)}
      </ul>
    </div>
  )
}
