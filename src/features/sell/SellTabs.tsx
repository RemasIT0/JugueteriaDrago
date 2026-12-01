import { LuScanBarcode as ScanBarcode, LuShoppingBag as ShoppingBag, LuWallet as Wallet } from 'react-icons/lu'
import { NavLink } from 'react-router-dom'
import clsx from 'clsx'
import { OrdersBadge } from '@/features/orders/OrdersBadge'
import { useCan } from '@/stores/auth'

/**
 * El mostrador en una sola sección: vender, atender los pedidos online que vienen a retirar
 * y cerrar la caja, pasando de una a otra con estas pestañas.
 */
export function SellTabs() {
  const canSell = useCan('ventas.crear')
  const canOrders = useCan('pedidos.gestionar')
  const canCash = useCan('caja.cerrar')
  const tabs = [
    canSell && { to: '/vender', label: 'Vender', Icon: ScanBarcode },
    canOrders && { to: '/pedidos', label: 'Pedidos', Icon: ShoppingBag },
    canCash && { to: '/caja', label: 'Cierre de caja', Icon: Wallet },
  ].filter((t): t is { to: string; label: string; Icon: typeof ScanBarcode } => !!t)
  if (!canSell || tabs.length < 2) return null
  return (
    <nav aria-label="Mostrador" className="flex w-fit max-w-full overflow-x-auto rounded-2xl bg-sunken p-1">
      {tabs.map(({ to, label, Icon }) => (
        <NavLink
          key={to}
          to={to}
          className={({ isActive }) =>
            clsx('flex h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-extrabold transition-colors sm:px-4', isActive ? 'bg-surface text-ink shadow-card' : 'text-ink-soft hover:text-ink')
          }
        >
          <Icon className="size-4" strokeWidth={2.5} aria-hidden /> {label}
          {to === '/pedidos' && <OrdersBadge />}
        </NavLink>
      ))}
    </nav>
  )
}
