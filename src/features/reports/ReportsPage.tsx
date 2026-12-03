import type { SalePayment } from '@/types'
import { LuDownload as Download, LuTriangleAlert as AlertTriangle, LuArrowDownRight as ArrowDownRight, LuArrowUpRight as ArrowUpRight, LuCalendarRange as CalendarRange, LuWallet as Wallet, LuLoaderCircle as Loader2, LuPlus as Plus, LuReceiptText as Receipt, LuTable2 as Table2, LuTarget as Target, LuTrash2 as Trash2, LuTrendingDown as TrendingDown, LuTrendingUp as TrendingUp } from 'react-icons/lu'
import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { Field, Input } from '@/components/ui/Field'
import { Shimmer } from '@/components/ui/Skeleton'
import { ask } from '@/lib/ask'
import { toast } from '@/components/ui/Toaster'
import { BOARD } from '@/lib/colors'
import { formatPrice, uid } from '@/lib/format'
import { balance, breakEven, bucketCount, buckets, bucketsInRange, commercialEvents, commercialTotals, monthsIn, previousRange, productRanking, type Granularity } from '@/lib/salesStats'
import { useInventory } from '@/stores/inventory'
import { useSales } from '@/stores/sales'
import { useChartColors } from './useChartColors'
import { ReportTabs } from './ReportTabs'
import { purchasesApi } from '@/services/purchases'
import { downloadCsv, fileDate } from '@/lib/csv'
import { invoiceLabel } from '@/services/commerce'
import { paymentEntries, paymentNames, paymentSummary } from '@/lib/payments'

const G: { id: Granularity; label: string; hint: string }[] = [
  { id: 'dia', label: 'Día', hint: 'últimos 14 días' },
  { id: 'semana', label: 'Semana', hint: 'últimas 12 semanas' },
  { id: 'mes', label: 'Mes', hint: 'últimos 12 meses' },
  { id: 'anio', label: 'Año', hint: 'últimos 5 años' },
]

type Preset = 'recientes' | 'este-mes' | 'mes-pasado' | 'este-anio' | 'anio-pasado' | 'personalizado'
const PRESETS: { id: Preset; label: string }[] = [
  { id: 'este-mes', label: 'Este mes' },
  { id: 'mes-pasado', label: 'Mes pasado' },
  { id: 'este-anio', label: 'Este año' },
  { id: 'anio-pasado', label: 'Año pasado' },
  { id: 'personalizado', label: 'Elegir fechas' },
]
/** Más barras que esto no se leen: se agrupa por la siguiente unidad (día → semana → mes → año). */
const MAX_BARS = 40

const toInput = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const fromInput = (v: string) => {
  const [y, m, d] = v.split('-').map(Number)
  return y && m && d ? new Date(y, m - 1, d) : null
}
const dayFmt = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short', year: 'numeric' })
/** Texto del rango [from, to) mostrando el último día incluido. */
const rangeText = (from: Date, to: Date) => {
  const last = new Date(to.getFullYear(), to.getMonth(), to.getDate() - 1)
  return from.getTime() === last.getTime() ? dayFmt.format(from) : `${dayFmt.format(from)} al ${dayFmt.format(last)}`
}

/** Rango [from, to) de un atajo; null en "recientes" (cada agrupación usa sus últimos N períodos). */
function presetRange(p: Preset, now = new Date()): [Date, Date] | null {
  const y = now.getFullYear()
  const m = now.getMonth()
  if (p === 'este-mes') return [new Date(y, m, 1), new Date(y, m + 1, 1)]
  if (p === 'mes-pasado') return [new Date(y, m - 1, 1), new Date(y, m, 1)]
  if (p === 'este-anio') return [new Date(y, 0, 1), new Date(y + 1, 0, 1)]
  if (p === 'anio-pasado') return [new Date(y - 1, 0, 1), new Date(y, 0, 1)]
  return null
}

const compact = new Intl.NumberFormat('es-AR', { notation: 'compact', maximumFractionDigits: 1 })
const pct = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(0)}%`

export default function ReportsPage() {
  const { status, products, settings } = useInventory()
  const { sales, load, status: salesStatus } = useSales()
  const [preset, setPreset] = useState<Preset>('este-mes')
  const [customFrom, setCustomFrom] = useState(() => toInput(new Date(new Date().getFullYear(), new Date().getMonth(), 1)))
  const [customTo, setCustomTo] = useState(() => toInput(new Date()))
  const [table, setTable] = useState(false)
  const c = useChartColors()

  useEffect(() => {
    void load(true)
  }, [load])

  // Rango elegido: un atajo o fechas a mano ("hasta" incluye ese día completo).
  const range = useMemo<[Date, Date] | null>(() => {
    if (preset !== 'personalizado') return presetRange(preset)
    const from = fromInput(customFrom)
    const toDay = fromInput(customTo)
    if (!from || !toDay || from > toDay) return null
    return [from, new Date(toDay.getFullYear(), toDay.getMonth(), toDay.getDate() + 1)]
  }, [preset, customFrom, customTo])
  const customError =
    preset === 'personalizado' && !range ? (!fromInput(customFrom) || !fromInput(customTo) ? 'Completa las dos fechas' : '«Desde» es posterior a «Hasta»') : null
  const allowed = (x: Granularity) => !range || bucketCount(x, range[0], range[1]) <= MAX_BARS
  // La agrupación sale sola del período: la más fina que entra en el gráfico.
  const gEff: Granularity = G.map((x) => x.id).find(allowed) ?? 'anio'

  const done = useMemo(() => commercialEvents(sales), [sales])
  const series = useMemo(() => (range ? bucketsInRange(done, gEff, range[0], range[1]) : buckets(done, gEff)), [done, gEff, range])
  const rangeFrom = range ? range[0].getTime() : new Date(series[0]?.key ?? Date.now()).getTime()
  // El final no pasa de hoy: un mes en curso no carga gastos fijos de días que no pasaron.
  const rangeTo = Math.min(range ? range[1].getTime() : Infinity, Date.now() + 1)
  const totals = commercialTotals(done, rangeFrom, rangeTo)
  const ranking = useMemo(() => productRanking(done, products, rangeFrom, rangeTo), [done, products, rangeFrom, rangeTo])
  const profit = useMemo(() => {
    const from = new Date(rangeFrom)
    const shownTo = range ? range[1] : new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1)
    const [pFrom, pTo] = previousRange(from, shownTo)
    const cur = balance(done, settings, rangeFrom, rangeTo, monthsIn(rangeFrom, rangeTo))
    // El anterior se compara con el mismo tramo transcurrido (ej.: 1 al 15 de este mes vs. 1 al 15 del mes pasado).
    // Si el período ya terminó, se compara completo contra el anterior completo.
    const finished = shownTo.getTime() <= rangeTo
    const prevTo = finished ? pTo.getTime() : Math.min(pTo.getTime(), pFrom.getTime() + (rangeTo - rangeFrom))
    const prev = balance(done, settings, pFrom.getTime(), prevTo, monthsIn(pFrom.getTime(), prevTo))
    return { cur, prev, label: rangeText(from, shownTo), prevLabel: rangeText(pFrom, pTo) }
  }, [done, settings, rangeFrom, rangeTo, range])
  // Lo comprado a proveedores (no se resta de la ganancia: esa ya descuenta el costo de lo vendido).
  const [bought, setBought] = useState<number | null>(null)
  const toMinute = Math.floor(rangeTo / 60_000) * 60_000 + 60_000
  useEffect(() => {
    let alive = true
    purchasesApi
      .total(rangeFrom, toMinute)
      .then((n) => alive && setBought(n))
      .catch(() => alive && setBought(null))
    return () => {
      alive = false
    }
  }, [rangeFrom, toMinute])
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime()
  const month = useMemo(() => balance(done, settings, monthStart, Date.now() + 1, 1), [done, settings, monthStart])
  const be = useMemo(() => breakEven(done, products, settings), [done, products, settings])

  // Planillas del período elegido (las mismas ventas que muestran los gráficos).
  const inRange = (s: { at: string }) => {
    const t = new Date(s.at).getTime()
    return t >= rangeFrom && t < rangeTo
  }
  const cardName = (id?: string | null) => (id ? (settings?.cards?.find((c) => c.id === id)?.name ?? id) : '')
  const fromParts = (x: { payments?: SalePayment[] | null }, get: (p: SalePayment) => string | undefined) => (x.payments ?? []).map(get).filter(Boolean).join(' / ')
  const byPay = Object.values(
    done.filter(inRange).flatMap((x) => paymentEntries(x).map((p) => ({ ...p, brand: cardName(('card' in p && p.card) || (x.payments ? null : x.card)) })))
      .reduce<Record<string, { label: string; count: number; amount: number }>>((acc, p) => {
        const label = paymentNames[p.method] + (p.brand ? ` ${p.brand}` : '')
        const row = (acc[label] ??= { label, count: 0, amount: 0 })
        row.count++
        row.amount = Math.round((row.amount + p.amount) * 100) / 100
        return acc
      }, {}),
  ).sort((a, b) => b.amount - a.amount)
  const exportSales = () => {
    const list = done.filter(inRange).sort((a, b) => a.at.localeCompare(b.at))
    downloadCsv(`ventas-${fileDate()}.csv`, [
      ['Fecha', 'Hora', 'Comprobante', 'Operación', 'Canal', 'Cliente', 'Documento', 'Medio de pago', 'Tarjeta', 'Banco', 'Últimos 4', 'Operación', 'Cuotas', 'Artículos', 'Subtotal', 'Descuentos', 'Recargo', 'Total', 'IVA contenido'],
      ...list.map((x) => [
        new Date(x.at).toLocaleDateString('es-AR'), new Date(x.at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }), invoiceLabel(x),
        x.reversal ? 'Anulación' : x.creditFor ? 'Devolución' : 'Venta', x.channel === 'tienda' ? 'Tienda online' : 'Mostrador', x.customer.name, x.customer.doc, paymentSummary(x, settings?.cards),
        fromParts(x, (p) => cardName(p.card)) || cardName(x.card), fromParts(x, (p) => p.bank), fromParts(x, (p) => p.last4), fromParts(x, (p) => p.reference), x.installments ?? 1,
        x.items.map((i) => `${i.qty}× ${i.name}`).join(', '), x.subtotal, x.discountTotal, x.surcharge ?? 0, x.total, x.iva,
      ]),
    ])
  }
  const exportProducts = () => {
    const map = new Map<string, { name: string; units: number; revenue: number }>()
    for (const x of done.filter(inRange))
      for (const i of x.items) {
        const r = map.get(i.productId) ?? { name: i.name, units: 0, revenue: 0 }
        r.units += i.qty
        r.revenue += i.unitFinal * i.qty * (1 - x.couponPercent / 100)
        map.set(i.productId, r)
      }
    const sku = new Map(products.map((p) => [p.id, p.sku]))
    downloadCsv(`productos-vendidos-${fileDate()}.csv`, [
      ['Código', 'Producto', 'Unidades', 'Facturado'],
      ...[...map.entries()].sort((a, b) => b[1].units - a[1].units).map(([id, r]) => [sku.get(id) ?? '', r.name, r.units, Math.round(r.revenue * 100) / 100]),
    ])
  }

  if (status !== 'ready' || salesStatus === 'loading')
    return (
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Shimmer className="h-80 rounded-3xl" />
        <Shimmer className="h-80 rounded-3xl" />
      </div>
    )

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Reportes</h1>
        </div>
        {/* Filtros en una sola fila, arriba de los gráficos. */}
        <div className="flex flex-wrap items-center gap-2">
          <details className="relative">
            <summary className="flex h-11 cursor-pointer list-none items-center gap-2 rounded-2xl bg-sunken px-4 text-sm font-extrabold text-ink-soft hover:text-ink [&::-webkit-details-marker]:hidden">
              <Download className="size-4" aria-hidden /> Exportar
            </summary>
            <div className="absolute right-0 z-20 mt-2 flex w-60 flex-col gap-1 rounded-2xl bg-surface p-2 shadow-lift ring-1 ring-line">
              <button onClick={exportSales} className="rounded-xl px-3 py-2 text-left text-sm font-extrabold hover:bg-sunken">
                Ventas del período
                <span className="block text-xs font-semibold text-ink-soft">Una fila por comprobante (Excel)</span>
              </button>
              <button onClick={exportProducts} className="rounded-xl px-3 py-2 text-left text-sm font-extrabold hover:bg-sunken">
                Productos vendidos
                <span className="block text-xs font-semibold text-ink-soft">Unidades y facturado por juguete</span>
              </button>
            </div>
          </details>
        </div>
      </header>

      <section aria-label="Período" className="flex flex-col gap-3 rounded-3xl bg-surface p-4 shadow-card sm:flex-row sm:flex-wrap sm:items-center">
        <span className="flex items-center gap-2 text-sm font-black">
          <CalendarRange className="size-5 text-cielo-ink" aria-hidden /> Período
        </span>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={preset === p.id}
              onClick={() => setPreset(p.id)}
              className={clsx('h-9 rounded-full px-3.5 text-sm font-extrabold transition-colors', preset === p.id ? 'bg-ink text-ground' : 'bg-sunken text-ink-soft hover:text-ink')}
            >
              {p.label}
            </button>
          ))}
        </div>
        {preset === 'personalizado' && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs font-extrabold text-ink-soft">
              Desde
              <Input type="date" value={customFrom} max={customTo || undefined} onChange={(e) => setCustomFrom(e.target.value)} className="h-10 w-auto" aria-invalid={!!customError} />
            </label>
            <label className="flex items-center gap-2 text-xs font-extrabold text-ink-soft">
              Hasta
              <Input type="date" value={customTo} min={customFrom || undefined} onChange={(e) => setCustomTo(e.target.value)} className="h-10 w-auto" aria-invalid={!!customError} />
            </label>
            {customError && (
              <span role="alert" className="text-xs font-extrabold text-peligro">
                {customError}
              </span>
            )}
          </div>
        )}
        <span className="num text-sm font-bold text-ink-soft sm:ml-auto">{range ? profit.label : G.find((x) => x.id === gEff)!.hint}</span>
      </section>

      {/* Lo importante, en tres números */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Ventas netas" value={formatPrice(totals.net)} sub="Ventas brutas menos devoluciones y anulaciones" />
        <Stat label="Ventas brutas" value={formatPrice(totals.gross)} sub={totals.sales + " ventas · " + totals.units + " unidades"} />
        <Stat label="Devoluciones" value={formatPrice(totals.returned)} sub={totals.refunds + " devoluciones · " + formatPrice(totals.voided) + " en anulaciones"} />
        <Stat label="Ticket promedio" value={formatPrice(totals.average)} sub="Ventas brutas divididas por la cantidad de ventas" />
        <Stat label="Costo de mercadería vendida" value={formatPrice(profit.cur.cogs)} />
        <Stat label="Margen bruto" value={formatPrice(profit.cur.margin)} sub="Sobre unidades vendidas con costo registrado" />
        <Stat label="Compras encargadas" value={bought === null ? "—" : formatPrice(bought)} sub="Importes registrados en las órdenes" />
        <Stat label="Resultado económico estimado" value={formatPrice(profit.cur.result)} sub="Margen bruto menos gastos fijos estimados" />
      </section>
      {profit.cur.salesWithoutCost > 0 && <p role="status" className="rounded-xl bg-sol-wash p-3 text-sm font-bold text-sol-ink">{formatPrice(profit.cur.salesWithoutCost)} en ventas sin costo registrado. El margen excluye esas unidades.</p>}

      <section className="flex flex-col gap-3 rounded-3xl bg-surface p-5 shadow-card sm:p-6" aria-labelledby="rp-medios">
        <div>
          <h2 id="rp-medios" className="font-black">Cobros por medio de pago</h2>
          <p className="text-sm font-semibold text-ink-soft">Con devoluciones y anulaciones descontadas. Las tarjetas se separan por marca.</p>
        </div>
        {byPay.length === 0 ? (
          <Empty text="Todavía no hay cobros en este rango." />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs font-extrabold text-ink-soft">
                <th className="pb-2 font-extrabold">Medio</th>
                <th className="pb-2 text-right font-extrabold">Operaciones</th>
                <th className="pb-2 text-right font-extrabold">Importe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {byPay.map((r) => (
                <tr key={r.label}>
                  <td className="py-2.5 font-extrabold">{r.label}</td>
                  <td className="num py-2.5 text-right">{r.count}</td>
                  <td className={clsx('num py-2.5 text-right font-black', r.amount < 0 && 'text-peligro')}>{formatPrice(r.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="flex flex-col gap-4 rounded-3xl bg-surface p-5 shadow-card sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-black">Ventas por {G.find((x) => x.id === gEff)!.label.toLowerCase()}</h2>
          <button onClick={() => setTable((t) => !t)} className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-extrabold text-ink-soft hover:bg-sunken hover:text-ink" aria-pressed={table}>
            <Table2 className="size-4" aria-hidden /> {table ? 'Ver gráfico' : 'Ver tabla'}
          </button>
        </div>
        {totals.sales + totals.refunds + totals.voids === 0 ? (
          <Empty text="Todavía no hay operaciones en este rango." />
        ) : table ? (
          <PeriodTable rows={series} />
        ) : (
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="22%">
                <CartesianGrid vertical={false} stroke={c.grid} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: c.axis, fontSize: 12, fontWeight: 700 }} interval="preserveStartEnd" />
                <YAxis tickLine={false} axisLine={false} width={56} tick={{ fill: c.axis, fontSize: 12, fontWeight: 700 }} tickFormatter={(v: number) => `$${compact.format(v)}`} />
                <Tooltip cursor={{ fill: c.grid, opacity: 0.5 }} content={<PeriodTooltip />} />
                <Bar dataKey="total" name="Ventas" fill={c.series} radius={[4, 4, 0, 0]} maxBarSize={44} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <Ranking title="Los más vendidos" icon={TrendingUp} rows={ranking.top} empty="Sin ventas en el período." />

      {/* Lo específico queda plegado: no abruma a quien solo quiere ver cómo va el negocio. */}
      <details className="group flex flex-col gap-5">
        <summary className="flex cursor-pointer list-none items-center justify-center gap-2 rounded-2xl bg-sunken px-4 py-3 text-sm font-extrabold text-ink-soft hover:text-ink [&::-webkit-details-marker]:hidden">
          <span className="group-open:hidden">Ver más detalles: ganancias y gastos, menos vendidos, punto de equilibrio y stock</span>
          <span className="hidden group-open:inline">Ocultar detalles</span>
        </summary>
        <div className="mt-5 flex flex-col gap-5">
          <ProfitCard {...profit} />
          <BreakEvenCard be={be} month={month} />
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
            <Ranking title="Menos vendidos" icon={TrendingDown} rows={ranking.bottom} empty="Sin productos." muted />
            <StockValue />
          </div>
        </div>
      </details>
    </div>
  )
}

function Stat({ label, value, change, sub }: { label: string; value: string; change?: number | null; sub?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-3xl bg-surface p-5 shadow-card">
      <p className="text-xs font-extrabold text-ink-soft">{label}</p>
      <p className="num text-2xl font-black tracking-tight">{value}</p>
      {change !== undefined && change !== null ? (
        <p className={clsx('num flex items-center gap-1 text-xs font-extrabold', change >= 0 ? 'text-turquesa-ink' : 'text-peligro')}>
          {change >= 0 ? <ArrowUpRight className="size-3.5" aria-hidden /> : <ArrowDownRight className="size-3.5" aria-hidden />}
          {pct(change)} vs. período anterior
        </p>
      ) : (
        sub && <p className="num text-xs font-semibold text-ink-soft">{sub}</p>
      )}
    </div>
  )
}

function PeriodTooltip({ active, payload }: { active?: boolean; payload?: { payload: ReturnType<typeof buckets>[number] }[] }) {
  if (!active || !payload?.length) return null
  const b = payload[0].payload
  return (
    <div className="rounded-xl bg-ink px-3 py-2 text-xs font-bold text-ground shadow-lift">
      <p className="font-black">{b.label}</p>
      <p className="num">{formatPrice(b.total)}</p>
      <p className="num opacity-80">
        {b.share.toFixed(1)}% del rango · {b.units} u · {b.count} ventas
      </p>
      {b.change !== null && <p className="num opacity-80">{pct(b.change)} vs. anterior</p>}
    </div>
  )
}

function PeriodTable({ rows }: { rows: ReturnType<typeof buckets> }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[32rem] text-sm">
        <thead>
          <tr className="text-left text-xs font-extrabold text-ink-soft">
            <th className="py-2">Período</th>
            <th className="py-2 text-right">Ventas</th>
            <th className="py-2 text-right">% del rango</th>
            <th className="py-2 text-right">vs. anterior</th>
            <th className="py-2 text-right">Unidades</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="py-2 font-bold">{r.label}</td>
              <td className="num py-2 text-right">{formatPrice(r.total)}</td>
              <td className="num py-2 text-right">{r.share.toFixed(1)}%</td>
              <td className={clsx('num py-2 text-right', r.change === null ? 'text-ink-soft' : r.change >= 0 ? 'text-turquesa-ink' : 'text-peligro')}>{r.change === null ? '—' : pct(r.change)}</td>
              <td className="num py-2 text-right">{r.units}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Ranking({ title, icon: Icon, rows, empty, muted }: { title: string; icon: typeof TrendingUp; rows: { id: string; name: string; units: number; revenue: number }[]; empty: string; muted?: boolean }) {
  const max = Math.max(1, ...rows.map((r) => r.units))
  return (
    <section className="flex flex-col gap-3 rounded-3xl bg-surface p-5 shadow-card sm:p-6">
      <h2 className="flex items-center gap-2 font-black">
        <Icon className={clsx('size-5', muted ? 'text-peligro' : 'text-turquesa-ink')} aria-hidden /> {title}
      </h2>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-sm font-bold text-ink-soft">{empty}</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {rows.map((r, i) => (
            <li key={r.id} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
              <span className="num text-sm font-black text-ink-soft">{i + 1}</span>
              <span className="truncate text-sm font-extrabold">{r.name}</span>
              <span className="num text-sm font-black">{r.units} u</span>
              <span />
              <span className="h-2.5 overflow-hidden rounded-full bg-sunken">
                <span className={clsx('block h-full rounded-full', muted ? 'bg-peligro/70' : 'bg-turquesa')} style={{ width: `${Math.max(r.units ? 4 : 0, (r.units / max) * 100)}%` }} />
              </span>
              <span className="num text-xs font-semibold text-ink-soft">{formatPrice(r.revenue)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

/** Ideas de gastos fijos para cargar con un toque. */
const FIXED_COST_IDEAS = ['Alquiler', 'Sueldos', 'Luz', 'Internet', 'Agua', 'Impuestos', 'Contador']

function BreakEvenCard({ be, month }: { be: ReturnType<typeof breakEven>; month: ReturnType<typeof balance> }) {
  const { settings, updateSettings } = useInventory()
  const c = useChartColors()
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  const costs = settings?.fixedCosts ?? []
  const monthName = new Date().toLocaleDateString('es-AR', { month: 'long' })
  const ivaRate = (settings?.ivaRate ?? 21) / 100
  // «De cada $100 que cobras»: cuánto es IVA, cuánto paga la mercadería y cuánto te queda.
  const per100 = be.ratio !== null ? { iva: 100 - 100 / (1 + ivaRate), keep: (be.ratio * 100) / (1 + ivaRate), goods: ((1 - be.ratio) * 100) / (1 + ivaRate) } : null
  const daysLeft = be.daysLeft
  const perDay = be.remainingSales !== null ? be.remainingSales / daysLeft : null
  const reached = (be.progress ?? 0) >= 1
  // En esta tarjeta los montos van redondeados: para una meta del mes los centavos no aportan.
  const money = (n: number) => formatPrice(Math.round(n)).replace(/,00$/, '')
  const lowMargin = be.ratio !== null && be.ratio < 0.1
  const losers = be.belowCost.slice(0, 3)
  // El objetivo se dibuja si entra razonablemente en el gráfico; si no, se avisa.
  const maxSold = Math.max(0, ...be.daily.map((d) => d.acumulado ?? 0))
  const targetFits = be.target !== null && be.target <= Math.max(maxSold, 1) * 8
  const parsed = Number(amount.replace(/\./g, '').replace(',', '.'))
  const nameErr = tried && !name.trim() ? 'Escribe qué gasto es.' : undefined
  const amountErr = tried && !(parsed > 0) ? 'Escribe cuánto pagas por mes (solo números).' : undefined
  // Atajos para los gastos más comunes que todavía no se cargaron.
  const suggestions = FIXED_COST_IDEAS.filter((idea) => !costs.some((c) => c.name.toLocaleLowerCase('es') === idea.toLocaleLowerCase('es')))
  const pick = (idea: string) => {
    setName(idea)
    setTried(false)
    document.getElementById('fc-amount')?.focus()
  }

  const addCost = async () => {
    const n = parsed
    setTried(true)
    if (!name.trim() || !(n > 0)) return
    setBusy(true)
    try {
      await updateSettings({ fixedCosts: [...costs, { id: uid('gf'), name: name.trim(), amount: n }] })
      setName('')
      setAmount('')
      setTried(false)
      toast({ tone: 'ok', text: `Gasto «${name.trim()}» agregado` })
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo guardar.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="grid grid-cols-1 gap-5 rounded-3xl bg-surface p-5 shadow-card sm:p-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-black">
            <Target className="size-5 text-coral-ink" aria-hidden /> ¿Cuánto me falta vender este mes?
          </h2>
        </div>

        {be.target === null ? (
          <Empty
            text={
              be.fixed === 0
                ? 'Primero carga tus gastos fijos del mes en el recuadro de al lado. Con eso te digo cuánto tienes que vender.'
                : be.ratio !== null && be.ratio <= 0
                  ? 'Con tus precios actuales no te queda ganancia: lo que te cuesta la mercadería es más de lo que cobras sin IVA. Revisa los precios de venta y de compra de tus productos.'
                  : 'Me falta saber cuánto te cuestan los productos. Carga el precio de compra en Cargar productos o tocando cada producto en Inventario.'
            }
          />
        ) : (
          <>
            {/* Tarjeta principal: la respuesta en un número */}
            <div className="flex flex-col gap-4 rounded-3xl border-2 border-line bg-sunken p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-black uppercase tracking-wider text-ink-soft">{reached ? 'Gastos del mes cubiertos' : 'Te falta vender'}</p>
                  {reached ? (
                    <p className="text-3xl font-black leading-tight text-turquesa-ink">¡Listo!</p>
                  ) : (
                    <p className="flex flex-wrap items-baseline gap-x-2">
                      <span className="num text-4xl font-black leading-tight text-turquesa-ink sm:text-5xl">{money(be.remainingSales ?? 0)}</span>
                      {be.remainingUnits !== null && <span className="num text-lg font-black">≈ {be.remainingUnits.toLocaleString('es-AR')} juguetes</span>}
                    </p>
                  )}
                  <p className="mt-1 max-w-md text-sm font-semibold text-ink-soft">
                    {reached
                      ? 'Ya pagaste los gastos fijos de este mes: desde ahora, cada venta es ganancia.'
                      : `Cuando lo vendas, cubriste los gastos fijos de ${monthName}. Desde ahí, cada venta es ganancia. Son unos ${money(perDay ?? 0)} por día.`}
                  </p>
                </div>
                <span className={clsx('num shrink-0 rounded-full px-4 py-2 text-sm font-black', reached ? 'bg-turquesa text-on-fill' : 'bg-turquesa-wash text-turquesa-ink')}>
                  {Math.min(100, (be.progress ?? 0) * 100).toFixed(0)}% cubierto
                </span>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-surface" role="progressbar" aria-label="Avance hacia los gastos del mes" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(100, (be.progress ?? 0) * 100))}>
                <div className="h-full rounded-full bg-turquesa" style={{ width: `${Math.min(100, (be.progress ?? 0) * 100)}%` }} />
              </div>
            </div>

            {/* Tres datos clave */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-2xl bg-sunken p-4">
                <p className="text-xs font-black uppercase tracking-wider text-ink-soft">Ganas por cada $100</p>
                <p className="num mt-1 text-2xl font-black">{per100 ? money(per100.keep) : '—'}</p>
                <p className="text-xs font-semibold text-ink-soft">lo demás es IVA y mercadería</p>
              </div>
              <div className="rounded-2xl bg-sunken p-4">
                <p className="text-xs font-black uppercase tracking-wider text-ink-soft">Gastos fijos del mes</p>
                <p className="num mt-1 text-2xl font-black">{money(be.fixed)}</p>
                <p className="text-xs font-semibold text-ink-soft">alquiler, sueldos, servicios…</p>
              </div>
              <div className={clsx('rounded-2xl p-4', be.monthProfit >= 0 ? 'bg-turquesa-wash text-turquesa-ink' : 'bg-peligro-wash text-peligro')}>
                <p className="text-xs font-black uppercase tracking-wider">Ya ganaste este mes</p>
                <p className="num mt-1 text-2xl font-black">{money(be.monthProfit)}</p>
                <p className="text-xs font-semibold opacity-80">después de pagar la mercadería</p>
              </div>
            </div>

            {/* El detalle, para quien lo quiera ver */}
            <details className="group rounded-2xl border-2 border-line">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-2xl px-4 py-3 text-sm font-black hover:bg-sunken">
                ¿Cómo se calcula?
                <span className="text-ink-soft transition-transform group-open:rotate-180" aria-hidden>
                  ▾
                </span>
              </summary>
              <div className="flex flex-col gap-4 px-4 pb-4">
              <div className="grid grid-cols-1 items-stretch gap-2 sm:grid-cols-[1fr_auto_1fr_auto_1fr]">
                <div className="rounded-xl bg-sunken p-3">
                  <p className="text-xs font-extrabold text-ink-soft">Tus gastos fijos</p>
                  <p className="num whitespace-nowrap text-lg font-black">{money(be.fixed)}</p>
                  <p className="text-xs font-semibold text-ink-soft">lo que pagas por mes</p>
                </div>
                <span className="grid place-items-center text-2xl font-black text-ink-soft" aria-hidden>−</span>
                <div className="rounded-xl bg-sunken p-3">
                  <p className="text-xs font-extrabold text-ink-soft">Ya ganaste</p>
                  <p className={clsx('num whitespace-nowrap text-lg font-black', be.monthProfit < 0 && 'text-peligro')}>{money(be.monthProfit)}</p>
                  <p className="text-xs font-semibold text-ink-soft">con lo vendido este mes</p>
                </div>
                <span className="grid place-items-center text-2xl font-black text-ink-soft" aria-hidden>=</span>
                <div className="rounded-xl bg-ink p-3 text-ground">
                  <p className="text-xs font-extrabold opacity-80">Te falta ganar</p>
                  <p className="num whitespace-nowrap text-lg font-black">{money(be.remainingProfit)}</p>
                  <p className="text-xs font-semibold opacity-80">para no perder plata</p>
                </div>
              </div>

              {per100 && per100.keep > 0 && (
                <div className="flex flex-col gap-2">
                  <p className="text-sm font-bold">
                    Pero de cada <span className="num font-black">$100</span> que cobras, solo te quedan <span className="num font-black text-turquesa-ink">${Math.round(per100.keep)}</span> de ganancia:
                  </p>
                  <div className="flex h-9 overflow-hidden rounded-xl text-xs font-black" aria-hidden>
                    <div className="grid place-items-center bg-line text-ink-soft" style={{ width: `${per100.iva}%` }}>
                      <span>
                        <span className="hidden sm:inline">IVA </span>${Math.round(per100.iva)}
                      </span>
                    </div>
                    <div className="grid place-items-center bg-cielo-wash text-cielo-ink" style={{ width: `${per100.goods}%` }}>
                      <span>
                        <span className="hidden sm:inline">Mercadería </span>${Math.round(per100.goods)}
                      </span>
                    </div>
                    <div className="grid min-w-[2.75rem] place-items-center bg-turquesa text-on-fill sm:min-w-[4.5rem]" style={{ width: `${per100.keep}%` }}>
                      <span>
                        <span className="hidden sm:inline">Te queda </span>${Math.round(per100.keep)}
                      </span>
                    </div>
                  </div>
                  {/* En el celular las etiquetas no entran en la barra: van debajo */}
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-bold sm:hidden" aria-hidden>
                    <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-line" />IVA</span>
                    <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-cielo-wash ring-1 ring-cielo-ink/40" />Mercadería</span>
                    <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-turquesa" />Te queda</span>
                  </div>
                  <p className="text-sm font-semibold text-ink-soft">
                    Por eso, para ganar los <span className="num font-black text-ink">{money(be.remainingProfit)}</span> que faltan, tienes que vender{' '}
                    <span className="num font-black text-ink">{money(be.remainingSales ?? 0)}</span>.
                    <span className="sr-only">
                      {' '}De cada $100 cobrados: ${Math.round(per100.iva)} son IVA, ${Math.round(per100.goods)} pagan la mercadería y ${Math.round(per100.keep)} te quedan.
                    </span>
                  </p>
                  <p className="text-xs font-semibold text-ink-soft">
                    {be.source === 'ventas' ? 'Calculado con tus ventas de los últimos 90 días.' : 'Estimado con los precios y costos de tus productos (todavía no hay ventas suficientes).'}
                  </p>
                </div>
              )}
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-black">Cómo vienes en el mes</p>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={be.daily} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                    <CartesianGrid vertical={false} stroke={c.grid} />
                    <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fill: c.axis, fontSize: 12, fontWeight: 700 }} />
                    <YAxis
                      tickLine={false}
                      axisLine={false}
                      width={56}
                      domain={targetFits ? [0, (max: number) => Math.max(max, be.target ?? 0) * 1.08] : [0, 'auto']}
                      tick={{ fill: c.axis, fontSize: 12, fontWeight: 700 }}
                      tickFormatter={(v: number) => `$${compact.format(v)}`}
                    />
                    <Tooltip
                      cursor={{ stroke: c.axis, strokeDasharray: '3 3' }}
                      formatter={(v: number) => [money(v), 'Vendido hasta ese día']}
                      labelFormatter={(d) => `Día ${d}`}
                      contentStyle={{ background: c.ink, border: 'none', borderRadius: 12, color: c.surface, fontWeight: 700 }}
                      itemStyle={{ color: c.surface }}
                      labelStyle={{ color: c.surface }}
                    />
                    {targetFits && <ReferenceLine y={be.target} stroke={c.target} strokeDasharray="6 4" strokeWidth={2} label={{ value: 'Meta', position: 'insideTopRight', fill: c.target, fontSize: 12, fontWeight: 800 }} />}
                    <Line type="monotone" dataKey="acumulado" stroke={c.series} strokeWidth={2} dot={false} activeDot={{ r: 5, strokeWidth: 2, stroke: c.surface }} connectNulls={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <p className="text-xs font-semibold text-ink-soft">
                {targetFits ? 'La línea sube con cada venta; cuando cruza la línea punteada «Meta», cubriste los gastos.' : `La línea sube con cada venta. La meta (${money(be.target)}) está muy por encima, por eso no se ve en el gráfico.`}
              </p>
                </div>
              </div>
            </details>
          </>
        )}

        {lowMargin && per100 && (
          <div role="note" className="flex flex-col gap-2 rounded-2xl border-2 border-sol/60 bg-sol-wash p-4 text-sol-ink">
            <p className="flex items-center gap-2 font-black">
              <AlertTriangle className="size-4 shrink-0" aria-hidden />
              {(be.ratio ?? 0) <= 0 ? 'Con tus precios estás perdiendo plata en cada venta' : `Tus ventas dejan muy poca ganancia: $${per100.keep.toLocaleString('es-AR', { maximumFractionDigits: 1 })} de cada $100`}
            </p>
            <p className="text-sm font-semibold">Revisa:</p>
            <ul className="list-disc pl-5 text-sm font-semibold">
              <li>que los precios de venta no sean muy bajos para lo que cuesta la mercadería,</li>
              <li>que el precio de compra de los productos esté bien cargado.</li>
            </ul>
          </div>
        )}

        {losers.length > 0 && (
          <div role="note" className="flex flex-col gap-2 rounded-2xl border-2 border-coral/50 bg-coral-wash p-4 text-coral-ink">
            <p className="flex items-center gap-2 font-black">
              <AlertTriangle className="size-4 shrink-0" aria-hidden /> Vendiste algo por menos de lo que te costó
            </p>
            <p className="text-sm font-semibold">
              {be.monthLoss > 0 ? `Este mes perdiste ${money(be.monthLoss)} con eso. Ya está restado de lo que ganaste.` : 'Ya está restado de lo que ganaste esos meses.'} Si fue un error, anula esa
              venta en Facturación.
            </p>
            <div className="flex flex-col gap-1 rounded-xl bg-surface/70 p-3 text-ink">
              {losers.map((l) => (
                <p key={l.name} className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-bold">
                    {l.name} <span className="num font-semibold text-ink-soft">· {l.qty} u</span>
                  </span>
                  <span className="num shrink-0 font-black text-peligro">−{money(l.loss)}</span>
                </p>
              ))}
            </div>
          </div>
        )}

        {/* Los números del mes, con nombres comunes; plegados para no abrumar */}
        <details className="group rounded-2xl bg-sunken">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-2xl px-4 py-3 text-sm font-black hover:bg-line/50">
            Ver los números del mes
            <span className="text-ink-soft transition-transform group-open:rotate-180" aria-hidden>
              ▾
            </span>
          </summary>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-3 px-4 pb-4 text-sm sm:grid-cols-2">
            {(
              [
                ['Cobraste', month.gross, 'Todo lo que entró por ventas, con IVA.'],
                ['De eso, IVA', month.iva, 'Es del Estado, no es tuyo.'],
                ['Cobraste sin IVA', month.net, 'Lo que es tuyo de verdad.'],
                ['Te costó la mercadería', month.cogs, 'Lo que pagaste por lo que vendiste.'],
                ['Ganancia de las ventas', month.margin, 'Sin IVA y menos la mercadería.'],
                ['Ganancia final del mes', month.result, 'Después de pagar los gastos fijos.'],
              ] as const
            ).map(([k, v, hint]) => (
              <div key={k}>
                <dt className="text-xs font-extrabold text-ink-soft">{k}</dt>
                <dd className={clsx('num font-black', k === 'Ganancia final del mes' && (v >= 0 ? 'text-turquesa-ink' : 'text-peligro'))}>{formatPrice(v)}</dd>
                <p className="text-xs font-semibold text-ink-soft">{hint}</p>
              </div>
            ))}
          </dl>
        </details>
        {month.netWithoutCost > 0 && (
          <p className="text-xs font-bold text-sol-ink">
            Hay {formatPrice(month.netWithoutCost)} vendidos (sin IVA) de productos que no tienen cargado el precio de compra: no se puede saber cuánto ganaste con ellos, así que no se cuentan.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-4 rounded-2xl border-2 border-line p-4 sm:p-5">
        <div>
          <h3 className="flex items-center gap-2 font-black">
            <Receipt className="size-5 text-coral-ink" aria-hidden /> Gastos fijos del mes
          </h3>
        </div>

        {costs.length === 0 ? (
          <p className="rounded-xl border-2 border-dashed border-line px-4 py-4 text-center text-sm font-semibold text-ink-soft">
            Todavía no cargaste gastos. Empieza tocando uno de abajo o escribe el tuyo.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <ul className="divide-y divide-line rounded-xl bg-sunken" aria-label="Gastos cargados">
              {costs.map((fc) => (
                <li key={fc.id} className="flex items-center gap-3 px-3.5 py-2.5 text-sm">
                  <span className="min-w-0 flex-1 truncate font-bold">{fc.name}</span>
                  <span className="num shrink-0 font-black">{formatPrice(fc.amount)}</span>
                  <button
                    onClick={async () =>
                      (await ask({ title: `¿Quitar «${fc.name}» de los gastos fijos?`, message: 'Deja de contarse para calcular cuánto te falta vender.', confirmLabel: 'Quitar', tone: 'danger' })) &&
                      void updateSettings({ fixedCosts: costs.filter((x) => x.id !== fc.id) })
                    }
                    className="grid size-8 shrink-0 place-items-center rounded-lg text-ink-soft hover:bg-peligro-wash hover:text-peligro"
                    aria-label={`Quitar ${fc.name}`}
                  >
                    <Trash2 className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex items-end justify-between gap-3 rounded-xl bg-ink px-4 py-3 text-ground">
              <div>
                <p className="text-xs font-extrabold opacity-80">Total por mes</p>
                <p className="num text-2xl font-black leading-tight">{formatPrice(be.fixed)}</p>
              </div>
              <p className="num pb-1 text-right text-xs font-bold opacity-80">≈ {formatPrice(be.fixed / 30)} por día</p>
            </div>
          </div>
        )}

        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void addCost()
          }}
          className="flex flex-col gap-3 border-t-2 border-line pt-4"
        >
          <p className="text-sm font-black">Agregar un gasto</p>
          {suggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Gastos comunes">
              {suggestions.map((idea) => (
                <button
                  key={idea}
                  type="button"
                  onClick={() => pick(idea)}
                  aria-pressed={name === idea}
                  className={clsx(
                    'h-8 rounded-full px-3 text-xs font-extrabold transition-colors',
                    name === idea ? 'bg-ink text-ground' : 'bg-sunken text-ink-soft hover:text-ink',
                  )}
                >
                  + {idea}
                </button>
              ))}
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_10rem] xl:grid-cols-1 2xl:grid-cols-[minmax(0,1fr)_10rem]">
            <Field label="¿Qué gasto es?" htmlFor="fc-name" error={nameErr}>
              <Input id="fc-name" placeholder="Ej.: Alquiler del local" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!nameErr} className="h-11" />
            </Field>
            <Field label="¿Cuánto por mes?" htmlFor="fc-amount" error={amountErr}>
              <div className="relative">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-black text-ink-soft" aria-hidden>
                  $
                </span>
                <Input id="fc-amount" placeholder="150.000" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={!!amountErr} className="num h-11 pl-8" />
              </div>
            </Field>
          </div>
          <Button type="submit" variant="primary" disabled={busy} className="w-full">
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />} Agregar gasto
          </Button>
        </form>
      </div>
    </section>
  )
}

type BalanceT = ReturnType<typeof balance>

/** Ganancias del rango elegido, al lado del período anterior para comparar. */
function ProfitCard({ cur, prev, label, prevLabel }: { cur: BalanceT; prev: BalanceT; label: string; prevLabel: string }) {
  const rows: [string, keyof BalanceT, 'suma' | 'resta' | 'resultado'][] = [
    ['Ventas con IVA', 'gross', 'suma'],
    ['IVA contenido', 'iva', 'resta'],
    ['Ventas netas', 'net', 'suma'],
    ['Costo de lo vendido', 'cogs', 'resta'],
    ['Ganancia (margen bruto)', 'margin', 'resultado'],
    ['Gastos fijos prorrateados', 'fixed', 'resta'],
    ['Resultado final', 'result', 'resultado'],
  ]
  return (
    <section className="flex flex-col gap-4 rounded-3xl bg-surface p-5 shadow-card sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 font-black">
          <Wallet className="size-5 text-hoja-ink" aria-hidden /> Ganancias del período
        </h2>
        <p className="num text-sm font-bold text-ink-soft">{label}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[34rem] text-sm">
          <thead>
            <tr className="text-left text-xs font-extrabold text-ink-soft">
              <th className="py-2">Concepto</th>
              <th className="py-2 text-right">Este período</th>
              <th className="py-2 text-right">
                Anterior <span className="num block font-semibold">{prevLabel}</span>
              </th>
              <th className="py-2 text-right">Variación</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map(([name, key, kind]) => {
              const a = cur[key] as number
              const b = prev[key] as number
              const d = b !== 0 ? ((a - b) / Math.abs(b)) * 100 : null
              // En los costos, subir es malo; en ventas y ganancias, subir es bueno.
              const good = d === null ? null : kind === 'resta' ? d <= 0 : d >= 0
              return (
                <tr key={key}>
                  <td className={clsx('py-2', kind === 'resultado' ? 'font-black' : 'font-bold')}>{kind === 'resta' ? `− ${name}` : name}</td>
                  <td className={clsx('num py-2 text-right', kind === 'resultado' && clsx('font-black', a >= 0 ? 'text-turquesa-ink' : 'text-peligro'))}>{formatPrice(a)}</td>
                  <td className="num py-2 text-right text-ink-soft">{formatPrice(b)}</td>
                  <td className={clsx('num py-2 text-right text-xs font-extrabold', good === null ? 'text-ink-soft' : good ? 'text-turquesa-ink' : 'text-peligro')}>{d === null ? '—' : pct(d)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs font-semibold text-ink-soft">
        Los gastos fijos mensuales se reparten por los días del período que ya pasaron. El período anterior se compara con el mismo tramo de días.
        {cur.netWithoutCost > 0 && <span className="font-bold text-sol-ink"> {formatPrice(cur.netWithoutCost)} de ventas netas son de productos sin precio de compra: no entran en la ganancia.</span>}
      </p>
    </section>
  )
}

function StockValue() {
  const { categories, products } = useInventory()
  const rows = categories
    .map((cat) => {
      const own = products.filter((p) => p.categoryId === cat.id)
      return { cat, units: own.reduce((a, p) => a + p.stock, 0), value: own.reduce((a, p) => a + p.stock * p.price, 0), cost: own.reduce((a, p) => a + p.stock * (p.cost ?? 0), 0) }
    })
    .sort((a, b) => b.value - a.value)
  const total = rows.reduce((a, r) => a + r.value, 0)
  const max = Math.max(1, ...rows.map((r) => r.value))
  return (
    <section className="flex flex-col gap-4 rounded-3xl bg-surface p-5 shadow-card sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-black">Stock valorizado por categoría</h2>
        <p className="num text-sm font-bold text-ink-soft">{formatPrice(total)} a precio de venta</p>
      </div>
      <ul className="flex flex-col gap-3.5">
        {rows.map(({ cat, units, value, cost }) => (
          <li key={cat.id} className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-3 sm:grid-cols-[9rem_minmax(0,1fr)_7.5rem]">
            <span className="truncate text-sm font-extrabold">{cat.name}</span>
            <div className="h-6 overflow-hidden rounded-lg bg-sunken">
              <div className={clsx('h-full rounded-lg', BOARD[cat.color].fill)} style={{ width: `${(value / max) * 100}%` }} />
            </div>
            <span className="num col-start-2 text-xs font-bold text-ink-soft sm:col-start-auto sm:text-right sm:text-sm sm:text-ink">
              {formatPrice(value)} · {total ? ((value / total) * 100).toFixed(0) : 0}%
              <span className="block text-2xs text-ink-soft">
                {units} u{cost > 0 && ` · costo ${formatPrice(cost)}`}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Empty({ text }: { text: string }) {
  return <p className="rounded-2xl bg-sunken px-5 py-10 text-center text-sm font-bold text-ink-soft">{text}</p>
}
