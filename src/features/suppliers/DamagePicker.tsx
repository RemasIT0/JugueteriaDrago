import { LuCheck as Check } from 'react-icons/lu'
import clsx from 'clsx'

/** Los daños de siempre: se marcan con un toque en vez de escribirlos. */
export const DAMAGE_OPTIONS = ['Llegó roto o golpeado', 'Faltan piezas', 'Caja o empaque dañado', 'No funciona', 'Sucio o manchado'] as const

export interface DamageValue {
  /** Opciones marcadas. */
  marks: string[]
  /** Detalle libre (opcional si hay alguna marcada). */
  detail: string
}

export const emptyDamage = (): DamageValue => ({ marks: [], detail: '' })

/** Texto que se guarda en el reclamo: las marcas y, si hay, el detalle. Ej.: «Faltan piezas, No funciona · le falta la rueda». */
export const damageText = (d: DamageValue) => [d.marks.join(', '), d.detail.trim()].filter(Boolean).join(' · ')

/** Alcanza con una marca o con un detalle de al menos 3 letras (la base exige el mismo largo mínimo). */
export const damageOk = (d: DamageValue) => damageText(d).length >= 3

/**
 * Casillas de daño: «Llegó roto», «Faltan piezas», «Caja dañada»… y un detalle opcional.
 * Se usa al recibir mercadería, al registrar dañados en Proveedores y en las devoluciones.
 */
export function DamagePicker({ value, onChange, id, compact = false }: { value: DamageValue; onChange: (v: DamageValue) => void; id: string; compact?: boolean }) {
  const toggle = (m: string) => onChange({ ...value, marks: value.marks.includes(m) ? value.marks.filter((x) => x !== m) : [...value.marks, m] })
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label="Qué daño tiene" className="flex flex-wrap gap-1.5">
        {DAMAGE_OPTIONS.map((m) => {
          const on = value.marks.includes(m)
          return (
            <button
              key={m}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(m)}
              className={clsx(
                'flex items-center gap-1 rounded-full border-2 font-extrabold transition-colors',
                compact ? 'h-7 px-2.5 text-xs' : 'h-8 px-3 text-xs',
                on ? 'border-peligro bg-peligro text-on-fill' : 'border-line bg-surface text-ink-soft hover:text-ink',
              )}
            >
              {on && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
              {m}
            </button>
          )
        })}
      </div>
      <input
        id={id}
        maxLength={200}
        value={value.detail}
        onChange={(e) => onChange({ ...value, detail: e.target.value })}
        placeholder={value.marks.length ? 'Detalle (opcional): qué pieza falta, qué no anda…' : 'Marca una opción o escribe qué daño tiene'}
        aria-label="Detalle del daño"
        className={clsx('rounded-xl border-2 border-line bg-surface px-3 font-bold focus:border-turquesa focus:shadow-focus focus:outline-none', compact ? 'h-9 text-sm' : 'h-11')}
      />
    </div>
  )
}
