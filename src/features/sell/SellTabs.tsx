import { LuScanBarcode as ScanBarcode, LuShoppingBag as ShoppingBag, LuWallet as Wallet } from 'react-icons/lu'
import { SectionTabs, type SectionTab } from '@/components/ui/SectionTabs'
import { OrdersBadge } from '@/features/orders/OrdersBadge'
import { useCan } from '@/stores/auth'

/**
 * Mostrador: vender, atender los pedidos online que vienen a retirar y la caja (apertura, movimientos y cierre),
 * pasando de una a otra con estas pestañas. El ticket en curso se guarda solo: cambiar de pestaña no lo pierde.
 */
export function SellTabs() {
  const canSell = useCan('ventas.crear')
  const canOrders = useCan('pedidos.gestionar')
  const canCash = useCan('caja.cerrar')
  if (!canSell) return null
  const tabs: SectionTab[] = [
    { to: '/vender', label: 'Vender', Icon: ScanBarcode },
    ...(canOrders ? [{ to: '/pedidos', label: 'Pedidos', Icon: ShoppingBag, extra: <OrdersBadge /> }] : []),
    ...(canCash ? [{ to: '/caja', label: 'Caja', Icon: Wallet }] : []),
  ]
  return <SectionTabs label="Mostrador" tabs={tabs} />
}
