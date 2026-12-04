import { motion, AnimatePresence } from 'framer-motion'
import clsx from 'clsx'
import { quote, type CardPlan } from '@/lib/cards'
import { money } from '@/lib/cash'
import { formatPrice } from '@/lib/format'
import type { PaymentMethod } from '@/types'
import { Input, Select } from './Field'

/** Estilos por lugar: el panel usa los colores del sistema; la tienda, los de su mundo oscuro. */
const SKINS = {
  panel: {
    label: 'text-xs font-extrabold text-ink-soft',
    pill: (on: boolean) => clsx('h-9 rounded-xl border-2 px-2.5 text-sm font-extrabold transition-colors', on ? 'border-ink bg-ink text-ground' : 'border-line text-ink-soft hover:text-ink'),
    plan: (on: boolean) => clsx('flex flex-col items-start rounded-xl border-2 px-3 py-2 text-left transition-colors', on ? 'border-turquesa bg-turquesa-wash' : 'border-line hover:border-ink-soft/40'),
    planMain: 'text-sm font-black',
    planSub: 'num text-xs font-bold text-ink-soft',
    hint: 'text-xs font-bold text-ink-soft',
  },
  store: {
    label: 'text-sm font-extrabold text-[rgb(var(--sw-sage))]',
    pill: (on: boolean) =>
      clsx('h-10 rounded-2xl border-2 px-3.5 text-sm font-extrabold transition-colors', on ? 'border-[rgb(var(--sw-ink))] bg-[rgb(var(--sw-ink))] text-[rgb(var(--sw-ground))]' : 'border-[rgb(var(--sw-line))] text-[rgb(var(--sw-sage))] hover:text-[rgb(var(--sw-ink))]'),
    plan: (on: boolean) =>
      clsx('flex flex-col items-start rounded-2xl border-2 px-3.5 py-2.5 text-left transition-colors', on ? 'border-[rgb(var(--sw-fire))] bg-[rgb(var(--sw-fire)/0.12)]' : 'border-[rgb(var(--sw-line))] hover:border-[rgb(var(--sw-sage)/0.6)]'),
    planMain: 'font-extrabold text-[rgb(var(--sw-ink))]',
    planSub: 'num text-xs font-bold text-[rgb(var(--sw-sage))]',
    hint: 'text-xs font-bold text-[rgb(var(--sw-sage))]',
  },
}

/**
 * Tarjeta y cuotas para débito o crédito. En crédito muestra cada plan con el valor de la cuota y el recargo
 * (lo mismo que después calcula y guarda la base). En débito la tarjeta es opcional y no hay recargo.
 */
export function CardPicker({
  cards,
  method,
  card,
  installments,
  base,
  onChange,
  skin = 'panel',
  required,
  brandOnly = false,
}: {
  cards: CardPlan[]
  method: PaymentMethod
  card: string | null
  installments: number
  base: number
  onChange: (v: { card: string | null; installments: number }) => void
  skin?: keyof typeof SKINS
  /** La tienda con pago online exige elegir la tarjeta. */
  required?: boolean
  /** Solo la marca, sin cuotas (cambios: la diferencia va en un pago). */
  brandOnly?: boolean
}) {
  const k = SKINS[skin]
  if (method !== 'credito' && method !== 'debito') return null
  const list = cards.filter((c) => c.active && (method === 'credito' ? c.credit : c.debit))
  const selected = list.find((c) => c.id === card)
  if (!list.length) return null

  return (
    <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col gap-2">
      <span className={k.label}>{method === 'credito' ? 'Tarjeta de crédito' : skin === 'store' && !required ? 'Tarjeta de débito (opcional)' : 'Tarjeta de débito'}</span>
      <div role="radiogroup" aria-label="Tarjeta" className="flex flex-wrap gap-1.5">
        {list.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={card === c.id}
            onClick={() => onChange({ card: c.id, installments: method === 'credito' && !brandOnly ? (c.installments.some((p) => p.n === installments) ? installments : (c.installments[0]?.n ?? 1)) : 1 })}
            className={k.pill(card === c.id)}
          >
            {c.name}
          </button>
        ))}
      </div>
      {/* En el mostrador, en una línea: así los datos del comprobante quedan a la vista. */}
      {skin === 'panel' && method === 'credito' && !brandOnly && selected && (
        <Select aria-label="Cuotas" value={installments} onChange={(e) => onChange({ card: selected.id, installments: Number(e.target.value) })}>
          {[...selected.installments].sort((a, b) => a.n - b.n).map((p) => {
            const q = quote(cards, method, selected.id, p.n, base)
            return q.ok && <option key={p.n} value={p.n}>{p.n === 1 ? '1 pago' : `${p.n} cuotas de ${formatPrice(q.perInstallment)}`} {p.surcharge ? `(+${p.surcharge}%)` : 'sin recargo'}</option>
          })}
        </Select>
      )}
      <AnimatePresence initial={false} mode="wait">
        {method === 'credito' && !brandOnly && (skin === 'store' || !selected) &&
          (selected ? (
            <motion.div
              key={selected.id}
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              <div role="radiogroup" aria-label="Cuotas" className="grid grid-cols-2 gap-1.5 pt-1 sm:grid-cols-3">
                {[...selected.installments]
                  .sort((a, b) => a.n - b.n)
                  .map((p) => {
                    const q = quote(cards, method, selected.id, p.n, base)
                    if (!q.ok) return null
                    return (
                      <button key={p.n} type="button" role="radio" aria-checked={installments === p.n} onClick={() => onChange({ card: selected.id, installments: p.n })} className={k.plan(installments === p.n)}>
                        <span className={k.planMain}>{p.n === 1 ? '1 pago' : `${p.n} cuotas de ${formatPrice(q.perInstallment)}`}</span>
                        <span className={k.planSub}>{p.surcharge ? `+${p.surcharge}% · total ${formatPrice(q.total)}` : 'sin recargo'}</span>
                      </button>
                    )
                  })}
              </div>
            </motion.div>
          ) : (
            <motion.p key="elige" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className={k.hint}>
              Elige la tarjeta para ver las cuotas.
            </motion.p>
          ))}
      </AnimatePresence>
    </motion.div>
  )
}

/** Billetes que tiene sentido ofrecer para un total: el justo y los redondeos hacia arriba más comunes. */
export function cashSuggestions(total: number) {
  const steps = [1000, 2000, 5000, 10000, 20000]
  const out = new Set<number>()
  for (const s of steps) {
    const v = Math.ceil(total / s) * s
    if (v > total) out.add(v)
  }
  return [...out].sort((a, b) => a - b).slice(0, 4)
}

/**
 * Efectivo: cuánto entregó el cliente y cuánto vuelto darle. Botones con los montos habituales
 * para no tener que escribir, y el vuelto bien grande.
 */
export function CashChange({ total, value, onChange }: { total: number; value: string; onChange: (v: string) => void }) {
  const paid = money(value)
  const has = value.trim() !== '' && Number.isFinite(paid)
  const change = has ? Math.round((paid - total) * 100) / 100 : null
  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-sunken p-3">
      <label className="flex items-center gap-3">
        <span className="shrink-0 text-sm font-black">Entregó</span>
        <Input inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} placeholder="$ cuánto te dio" className="num h-11 text-lg" aria-label="Efectivo que entregó el cliente" />
      </label>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={() => onChange(String(total))} className="h-8 rounded-lg bg-surface px-2.5 text-xs font-extrabold shadow-card hover:bg-turquesa-wash">
          Pago justo
        </button>
        {cashSuggestions(total).map((v) => (
          <button key={v} type="button" onClick={() => onChange(String(v))} className="num h-8 rounded-lg bg-surface px-2.5 text-xs font-extrabold shadow-card hover:bg-turquesa-wash">
            {formatPrice(v)}
          </button>
        ))}
      </div>
      <AnimatePresence initial={false}>
        {change !== null && (
          <motion.p
            key={change < 0 ? 'falta' : 'vuelto'}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            role="status"
            className={clsx('flex items-baseline justify-between rounded-xl px-3 py-2', change < 0 ? 'bg-peligro-wash text-peligro' : 'bg-turquesa-wash text-turquesa-ink')}
          >
            <span className="text-sm font-black">{change < 0 ? 'Falta' : change === 0 ? 'Justo, sin vuelto' : 'Vuelto'}</span>
            {change !== 0 && <span className="num text-2xl font-black">{formatPrice(Math.abs(change))}</span>}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  )
}
