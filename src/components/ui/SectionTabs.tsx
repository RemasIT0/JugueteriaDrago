import type { IconType } from 'react-icons'
import type { ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import clsx from 'clsx'

export interface SectionTab {
  to: string
  label: string
  Icon: IconType
  /** Algo al lado del nombre (por ejemplo, cuántos pedidos esperan). */
  extra?: ReactNode
}

/**
 * Pestañas dentro de una sección del menú (Mostrador: Vender | Pedidos | Caja; Inventario: Productos | Categorías).
 * Cada pestaña es una ruta, así los enlaces de siempre siguen funcionando. Con una sola pestaña no se muestra nada.
 */
export function SectionTabs({ label, tabs }: { label: string; tabs: SectionTab[] }) {
  if (tabs.length < 2) return null
  return (
    <nav aria-label={label} className="flex w-fit max-w-full overflow-x-auto rounded-2xl bg-sunken p-1">
      {tabs.map(({ to, label: text, Icon, extra }) => (
        <NavLink
          key={to}
          to={to}
          end
          className={({ isActive }) =>
            clsx('flex h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-extrabold transition-colors sm:px-4', isActive ? 'bg-surface text-ink shadow-card' : 'text-ink-soft hover:text-ink')
          }
        >
          <Icon className="size-4" strokeWidth={2.5} aria-hidden /> {text}
          {extra}
        </NavLink>
      ))}
    </nav>
  )
}
