import { LuScanBarcode as ScanBarcode, LuWallet as Wallet } from 'react-icons/lu'
import { NavLink } from 'react-router-dom'
import clsx from 'clsx'
import { useCan } from '@/stores/auth'

/** Vender y Cierre de caja son una sola sección del mostrador: se pasa de una a otra con estas pestañas. */
export function SellTabs() {
  const canSell = useCan('ventas.crear')
  const canCash = useCan('caja.cerrar')
  if (!canSell || !canCash) return null
  const tabs = [
    { to: '/vender', label: 'Vender', Icon: ScanBarcode },
    { to: '/caja', label: 'Cierre de caja', Icon: Wallet },
  ]
  return (
    <nav aria-label="Mostrador" className="flex w-fit max-w-full rounded-2xl bg-sunken p-1">
      {tabs.map(({ to, label, Icon }) => (
        <NavLink
          key={to}
          to={to}
          className={({ isActive }) =>
            clsx('flex h-10 shrink-0 items-center gap-2 rounded-xl px-4 text-sm font-extrabold transition-colors', isActive ? 'bg-surface text-ink shadow-card' : 'text-ink-soft hover:text-ink')
          }
        >
          <Icon className="size-4" strokeWidth={2.5} aria-hidden /> {label}
        </NavLink>
      ))}
    </nav>
  )
}
