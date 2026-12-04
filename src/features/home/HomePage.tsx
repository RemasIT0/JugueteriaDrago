import { motion } from 'framer-motion'
import { LuArrowRight as ArrowRight, LuCalendarHeart as CalendarHeart, LuCircleCheck as CircleCheck, LuScanBarcode as ScanBarcode, LuZap as Zap } from 'react-icons/lu'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { useAlerts } from '@/features/alerts/useAlerts'
import { ProductThumb } from '@/features/inventory/components/ProductThumb'
import { BOARD } from '@/lib/colors'
import { soldTotal } from '@/lib/cash'
import { formatPrice, stockLevel } from '@/lib/format'
import { commercialEvents, commercialTotals } from '@/lib/salesStats'
import { useAuth, useCan } from '@/stores/auth'
import { useIncoming } from '@/stores/incoming'
import { realMargin } from '@/lib/pricing'
import { useInventory } from '@/stores/inventory'
import { useSales } from '@/stores/sales'
import type { BoardColor } from '@/types'
import { onExternalChange } from '@/services/localDb'
import { receptionLabel, receptionsApi } from '@/services/receptions'
import { supplierClaimsApi } from '@/services/suppliers'
import { usesRegisters, useRegisters } from '@/stores/registers'

const greeting = () => {
  const h = new Date().getHours()
  return h < 13 ? 'Buen día' : h < 20 ? 'Buenas tardes' : 'Buenas noches'
}

/**
 * Inicio: el resumen del día. No repite el menú: muestra solo lo que pide atención hoy
 * (lo vendido, lo dañado o sin llegar, las cajas y qué reponer), cada cosa una sola vez.
 */
export default function HomePage() {
  const user = useAuth((s) => s.user)
  const canSell = useCan('ventas.crear')
  const canSales = useCan('ventas.ver')
  const canLoad = useCan('productos.crear')
  const canBuy = useCan('compras.gestionar')
  const products = useInventory((s) => s.products)
  const categories = useInventory((s) => s.categories)
  const sales = useSales((s) => s.sales)
  const { alerts } = useAlerts()
  const { incoming } = useIncoming()
  const canPrice = useCan('precios.editar')
  // Al recibir, el costo se actualiza y el precio no: quedan a la vista los que ya casi no dejan ganancia.
  const thin = canPrice
    ? products.flatMap((p) => {
        const margin = p.syncState || p.pricePending ? null : realMargin(p.price, p.cost)
        return margin !== null && margin < 15 ? [{ p, margin }] : []
      }).sort((a, b) => a.margin - b.margin)
    : []

  const dayStart = new Date(new Date().setHours(0, 0, 0, 0)).getTime()
  const today = commercialTotals(commercialEvents(sales), dayStart, Date.now() + 1)
  const low = products.filter((p) => !p.syncState && stockLevel(p) === 'bajo').sort((a, b) => a.stock / Math.max(1, a.minStock) - b.stock / Math.max(1, b.minStock))
  const seasons = alerts.filter((a) => a.seasonId)
  const date = new Date().toLocaleDateString('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-bold text-ink-soft first-letter:uppercase">{date}</p>
          <h1 className="mt-0.5 text-2xl font-black tracking-tight sm:text-3xl">
            {greeting()}
            {user?.name ? `, ${user.name.split(' ')[0]}` : ''}
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {canBuy && <Link to="/tareas" className="inline-flex h-11 items-center rounded-2xl border-2 border-line px-4 text-sm font-extrabold">Autorizaciones y tareas</Link>}
          {canBuy && <Link to="/compras" className="inline-flex h-11 items-center rounded-2xl border-2 border-line px-4 text-sm font-extrabold">Compras a proveedores</Link>}
          {canLoad && (
            <Link to="/carga" className="inline-flex h-11 items-center gap-2 rounded-2xl border-2 border-line px-4 text-sm font-extrabold transition-colors hover:border-ink-soft/40">
              <Zap className="size-4" aria-hidden /> Cargar mercadería
            </Link>
          )}
          {canSell && (
            <Link to="/vender" className="inline-flex h-11 items-center gap-2 rounded-2xl bg-ink px-5 text-sm font-black text-ground transition-transform hover:-translate-y-0.5">
              <ScanBarcode className="size-4" aria-hidden /> Nueva venta
            </Link>
          )}
        </div>
      </header>

      {canSales && (
        <motion.section
          aria-label="Ventas de hoy"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="grid gap-x-10 gap-y-4 rounded-3xl bg-rail p-6 text-white sm:grid-cols-[auto_1fr] sm:items-center sm:p-7"
        >
          <div>
            <p className="text-sm font-bold text-rail-ink">Ventas netas de hoy</p>
            <p className="num mt-1 text-4xl font-black tracking-tight sm:text-5xl">{formatPrice(today.net)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3 sm:justify-end">
            <Stat label="ventas" value={today.sales} />
            <Stat label="devoluciones" value={today.refunds} />
            <Stat label="unidades vendidas" value={today.units} />
            <Stat label="ticket promedio" value={today.sales ? formatPrice(today.average) : '—'} />
            <Link to="/reportes" className="inline-flex items-center gap-1.5 text-sm font-extrabold text-rail-ink hover:text-white">
              Ver reportes <ArrowRight className="size-4" aria-hidden />
            </Link>
          </div>
        </motion.section>
      )}

      {seasons.map((a) => (
        <Link key={a.id} to="/temporadas" className="flex items-center gap-3 rounded-2xl bg-sol-wash px-5 py-3.5 text-sol-ink transition-colors hover:bg-sol/30">
          <CalendarHeart className="size-5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 text-sm">
            <span className="font-black">{a.title}.</span> <span className="font-bold">{a.detail}.</span>
          </span>
          <ArrowRight className="size-4 shrink-0" aria-hidden />
        </Link>
      ))}

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-6">
          <ProblemsPanel />
          {thin.length > 0 && (
            <Panel title="Revisar precios" count={thin.length} color="sol" more={{ to: '/', label: 'Ir al inventario' }} empty="">
              {thin.slice(0, 5).map(({ p, margin }) => (
                <li key={p.id}>
                  <Link to={`/?producto=${p.id}`} className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-sunken/70">
                    <span className="min-w-0 flex-1 truncate text-sm font-extrabold">{p.name}</span>
                    <span className="num shrink-0 text-right text-xs font-bold text-ink-soft">
                      <span className={clsx('block text-sm font-black', margin < 0 ? 'text-peligro' : 'text-sol-ink')}>{margin < 0 ? 'Se vende a pérdida' : `Deja ${margin.toFixed(0)}%`}</span>
                      costo {formatPrice(p.cost ?? 0)} · precio {formatPrice(p.price)}
                    </span>
                  </Link>
                </li>
              ))}
            </Panel>
          )}
          <RegistersPanel />
        </div>

        <Panel title="Para reponer" count={low.length} color="coral" more={{ to: '/', label: 'Ir al inventario' }} empty="Todo el stock está por encima del mínimo.">
          {low.slice(0, 5).map((p) => (
            <li key={p.id}>
              <Link to={`/?producto=${p.id}`} className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-sunken/70">
                <ProductThumb category={categories.find((c) => c.id === p.categoryId)} imageUrl={p.photos[0]} />
                <span className="min-w-0 flex-1 truncate text-sm font-extrabold">{p.name}</span>
                <span className="shrink-0 text-right text-xs font-bold text-ink-soft">
                  <span className={clsx('num block text-sm font-black', p.stock === 0 ? 'text-peligro' : 'text-ink')}>{p.stock === 0 ? 'Agotado' : `Quedan ${p.stock}`}</span>
                  mínimo {p.minStock}
                  {!!incoming.get(p.id) && <span className="num block text-turquesa-ink">{incoming.get(p.id)} en camino</span>}
                </span>
              </Link>
            </li>
          ))}
        </Panel>
      </div>
    </div>
  )
}

/** Dañados y sin llegar (dueño): lo que informó el repositor y falta resolver con el proveedor. */
function ProblemsPanel() {
  const canSee = useCan('proveedores.gestionar')
  const [rows, setRows] = useState<{ key: string; kind: 'Dañado' | 'Sin llegar'; text: string; detail: string; supplierId: string | null; at: string }[]>([])
  useEffect(() => {
    if (!canSee) return
    const load = () =>
      Promise.all([supplierClaimsApi.list(), receptionsApi.pending()])
        .then(([claims, owed]) =>
          setRows(
            [
              ...claims.filter((c) => c.status === 'pendiente').map((c) => ({ key: c.id, kind: 'Dañado' as const, text: `${c.qty}× ${c.productName}`, detail: `${c.supplierName} · ${c.note}`, supplierId: c.supplierId, at: c.createdAt })),
              ...owed.map((o) => ({ key: `f${o.itemId}`, kind: 'Sin llegar' as const, text: `${o.qty}× ${o.productName}`, detail: `${o.supplierName} · ${receptionLabel(o.receptionNumber)}`, supplierId: o.supplierId, at: o.at })),
            ].sort((a, b) => b.at.localeCompare(a.at)),
          ),
        )
        .catch(() => setRows([]))
    void load()
    return onExternalChange((t) => (t === 'supplierClaims' || t === 'receptions') && void load())
  }, [canSee])
  if (!canSee) return null
  return (
    <Panel title="Dañados y sin llegar" count={rows.length} color="sol" more={{ to: '/proveedores', label: 'Ir a proveedores' }} empty="Todo lo que se recibió llegó completo y sano.">
      {rows.slice(0, 5).map((r) => (
        <li key={r.key}>
          <Link to={r.supplierId ? `/proveedores?proveedor=${r.supplierId}` : '/proveedores'} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-sunken/70">
            <span className={clsx('shrink-0 rounded-lg px-2 py-1 text-xs font-black', r.kind === 'Dañado' ? 'bg-peligro-wash text-peligro' : 'bg-sol-wash text-sol-ink')}>{r.kind}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-extrabold">{r.text}</span>
              <span className="block truncate text-xs font-semibold text-ink-soft">{r.detail}</span>
            </span>
          </Link>
        </li>
      ))}
    </Panel>
  )
}

const CASH_TABLES = new Set(['sales', 'registers', 'registerSessions', 'cashMovements'])

/** Estado de cajas (dueño): efectivo esperado en total y por caja, con acceso a sus movimientos. */
function RegistersPanel() {
  const canSee = useCan('caja.historial')
  const { registers, load } = useRegisters()
  useEffect(() => {
    if (!canSee) return
    void load()
    return onExternalChange((t) => CASH_TABLES.has(t) && void load())
  }, [canSee, load])
  if (!canSee || !usesRegisters(registers)) return null
  const active = registers.filter((r) => r.active)
  const totalSold = active.reduce((a, r) => a + soldTotal(r.session?.byMethod ?? []), 0)
  const openCount = active.filter((r) => r.session).length
  const hhmm = (iso: string) =>
    new Date(iso).toLocaleTimeString('es-AR', {
      hour: '2-digit',
      minute: '2-digit',
    })
  return (
    <Panel title="Estado de cajas" count={active.length} color="turquesa" more={{ to: '/caja', label: 'Ir a cajas' }} empty="">
      <li className="flex items-baseline justify-between gap-3 px-5 py-3">
        <span className="text-sm font-extrabold text-ink-soft">
          Vendido en cajas abiertas · {openCount} de {active.length} abierta
          {active.length === 1 ? '' : 's'}
        </span>
        <span className="num text-2xl font-black">{formatPrice(totalSold)}</span>
      </li>
      {active.map((r) => (
        <li key={r.id}>
          <Link to={r.session ? `/caja?caja=${r.id}` : '/caja'} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-sunken/70">
            <span className={clsx('shrink-0 rounded-lg px-2 py-1 text-xs font-black', r.session ? 'bg-turquesa-wash text-turquesa-ink' : 'bg-sunken text-ink-soft')}>
              {r.session ? 'Abierta' : 'Cerrada'}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-extrabold">{r.name}</span>
              <span className="block truncate text-xs font-semibold text-ink-soft">{r.session ? `${r.session.responsibleName} · desde las ${hhmm(r.session.openedAt)}` : 'Sin responsable'}</span>
            </span>
            {r.session && <span className="num shrink-0 text-sm font-black">{formatPrice(soldTotal(r.session.byMethod))}</span>}
          </Link>
        </li>
      ))}
    </Panel>
  )
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <p className="flex items-baseline gap-2">
      <span className="num text-2xl font-black">{value}</span>
      <span className="text-sm font-bold text-rail-ink">{label}</span>
    </p>
  )
}

function Panel({ title, count, color, more, empty, children }: { title: string; count: number; color: BoardColor; more: { to: string; label: string }; empty: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="overflow-hidden rounded-3xl bg-surface shadow-card">
      <header className="flex items-center gap-3 px-5 pb-3 pt-5">
        <span className={clsx('size-3 rounded-full', BOARD[color].fill)} aria-hidden />
        <h2 className="flex-1 text-lg font-black">
          {title} {count > 0 && <span className={clsx('num ml-1 rounded-full px-2 py-0.5 text-sm', BOARD[color].wash, BOARD[color].ink)}>{count}</span>}
        </h2>
        {count > 0 && (
          <Link to={more.to} className="inline-flex items-center gap-1 text-sm font-extrabold text-ink-soft hover:text-ink">
            {more.label} <ArrowRight className="size-4" aria-hidden />
          </Link>
        )}
      </header>
      {count === 0 ? (
        <p className="flex items-center gap-2 px-5 pb-6 pt-1 text-sm font-bold text-ink-soft">
          <CircleCheck className="size-5 text-turquesa-ink" aria-hidden /> {empty}
        </p>
      ) : (
        <ul className="divide-y divide-line border-t border-line">{children}</ul>
      )}
    </section>
  )
}
