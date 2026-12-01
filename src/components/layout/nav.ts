import { LuHouse, LuBadgePercent, LuShoppingBag, LuCalendarHeart, LuScanBarcode, LuChartColumn, LuBoxes, LuHistory, LuReceiptText, LuShapes, LuTruck, LuUsers, LuZap } from 'react-icons/lu'
import type { IconType } from 'react-icons'
import { can, type Permission } from '@/lib/permissions'
import type { BoardColor, Role } from '@/types'

export type NavItem = { to: string; label: string; /** Nombre corto para la barra inferior del celular. */ short?: string; icon: IconType; perm: Permission; color: BoardColor; group: string; admin?: boolean }

/** Pantallas que viven dentro de otra sección del menú (se marca esa sección). Cierre de caja es una pestaña de Vender. */
export const NAV_PARENT: Record<string, string> = { '/caja': '/vender', '/pedidos': '/vender' }

/** El menú es un tablero: cada sección es una casilla de su color, unidas por un camino. */
export const NAV: NavItem[] = [
  { to: '/inicio', label: 'Inicio', icon: LuHouse, perm: 'inventario.ver', color: 'sol', group: 'Tienda' },
  { to: '/', label: 'Inventario', icon: LuBoxes, perm: 'inventario.ver', color: 'turquesa', group: 'Tienda' },
  { to: '/vender', label: 'Vender', icon: LuScanBarcode, perm: 'ventas.crear', color: 'hoja', group: 'Tienda' },
  { to: '/pedidos', label: 'Pedidos online', short: 'Pedidos', icon: LuShoppingBag, perm: 'pedidos.gestionar', color: 'cielo', group: 'Tienda' },
  { to: '/carga', label: 'Cargar stock', short: 'Cargar', icon: LuZap, perm: 'productos.crear', color: 'sol', group: 'Tienda' },
  { to: '/temporadas', label: 'Temporadas', icon: LuCalendarHeart, perm: 'temporadas.ver', color: 'coral', group: 'Tienda' },
  { to: '/reportes', label: 'Reportes', icon: LuChartColumn, perm: 'reportes.ver', color: 'cielo', group: 'Negocio' },
  { to: '/facturacion', label: 'Facturación', icon: LuReceiptText, perm: 'facturacion.ver', color: 'hoja', group: 'Negocio' },
  { to: '/descuentos', label: 'Descuentos', icon: LuBadgePercent, perm: 'descuentos.gestionar', color: 'coral', group: 'Negocio' },
  { to: '/categorias', label: 'Categorías', icon: LuShapes, perm: 'categorias.ver', color: 'lila', group: 'Catálogo' },
  { to: '/proveedores', label: 'Proveedores', icon: LuTruck, perm: 'proveedores.ver', color: 'cielo', group: 'Catálogo' },
  { to: '/usuarios', label: 'Usuarios', icon: LuUsers, perm: 'usuarios.gestionar', color: 'lila', group: 'Administración', admin: true },
  { to: '/actividad', label: 'Actividad', icon: LuHistory, perm: 'actividad.ver', color: 'turquesa', group: 'Administración', admin: true },
]

/**
 * El menú de cada rol. El repositor ve Cargar stock y Proveedores. El vendedor trabaja en el mostrador: Vender va primero y no ve Inicio ni Pedidos
 * (los pedidos los atiende desde la pestaña «Pedidos» de Vender).
 */
export function navFor(role: Role | undefined): NavItem[] {
  const allowed = NAV.filter((n) => can(role, n.perm))
  // El repositor solo carga mercadería y ve proveedores (los avisos de faltantes le siguen llegando).
  if (role === 'repositor') return allowed.filter((n) => n.to === '/carga' || n.to === '/proveedores')
  if (role !== 'vendedor') return allowed
  const mine = allowed.filter((n) => n.to !== '/inicio' && n.to !== '/pedidos')
  return [...mine.filter((n) => n.to === '/vender'), ...mine.filter((n) => n.to !== '/vender')]
}

/** Sección del menú que se marca en esta pantalla (la suya o, si no está en el menú, la que la contiene). */
export const navActive = (items: NavItem[], pathname: string) => (items.some((i) => i.to === pathname) ? pathname : (NAV_PARENT[pathname] ?? pathname))
