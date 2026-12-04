import { formatPrice } from './format'
import type { CashMethodTotal, PaymentMethod } from '@/types'
/**
 * Diferencia de caja a partir de la cual la nota es obligatoria (en pesos).
 * Es un umbral de seguridad para el cierre: un error de tipeo o un faltante real tienen que quedar explicados.
 * Se usa en la pantalla y en la capa de datos local; en la nube lo exige la migración 0010.
 */
export const CASH_NOTE_THRESHOLD = 1000

/** Mensaje si falta la explicación de una diferencia grande, o null si está bien. */
export function cashNoteProblem(difference: number, note: string) {
  return Math.abs(difference) > CASH_NOTE_THRESHOLD && !note.trim() ? `La diferencia es de más de $ ${CASH_NOTE_THRESHOLD.toLocaleString('es-AR')}: escribe en la nota qué pasó.` : null
}

/** "12.500,50", "12.500" o "12500.5" → número; vacío o inválido → NaN. Un punto cada tres cifras separa miles: "95.000" son 95 mil. */
export const money = (v: string) => {
  const t = v.trim().replace(/\$/g, '').replace(/\s/g, '')
  if (!t) return NaN
  const n = Number(t.includes(',') || /^-?\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t)
  return Number.isFinite(n) ? n : NaN
}
/** Lo cobrado, separado como se controla: el efectivo contra el cajón, las tarjetas contra la terminal y el resto contra cada cuenta. */
const GROUPS: { label: string; methods: PaymentMethod[] }[] = [
  { label: 'Efectivo', methods: ['efectivo'] },
  { label: 'Tarjetas', methods: ['debito', 'credito'] },
  { label: 'Transferencias y Mercado Pago', methods: ['transferencia', 'mercadopago'] },
]
export const methodGroups = (by: CashMethodTotal[]) =>
  GROUPS.map((g) => {
    const rows = by.filter((m) => g.methods.includes(m.method))
    return { label: g.label, rows, amount: rows.reduce((a, m) => a + Math.round(m.amount * 100), 0) / 100 }
  }).filter((g) => g.rows.length)

/** Total cobrado por todos los medios (neto de devoluciones). */
export const soldTotal = (by: CashMethodTotal[]) => by.reduce((a, m) => a + Math.round(m.amount * 100), 0) / 100

export const diffText = (d: number) => (Math.abs(d) < 0.005 ? 'Sin diferencia' : d > 0 ? `Sobran ${formatPrice(d)}` : `Faltan ${formatPrice(-d)}`)
export const diffTone = (d: number) => (Math.abs(d) < 0.005 ? 'text-turquesa-ink' : d > 0 ? 'text-sol-ink' : 'text-peligro')
