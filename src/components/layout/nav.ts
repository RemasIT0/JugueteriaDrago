import { LuHouse, LuBadgePercent, LuCalendarHeart, LuScanBarcode, LuChartColumn, LuBoxes, LuHistory, LuSettings2, LuTruck, LuUsers, LuZap } from 'react-icons/lu'
import type { IconType } from 'react-icons'
import { can, type Permission } from '@/lib/permissions'
import type { BoardColor, Role } from '@/types'

export type NavItem = { to: string; label: string; /** Nombre corto para la barra inferior del celular. */ short?: string; icon: IconType; perm: Permission; color: BoardColor; group: string; admin?: boolean }

/**
 * Pantallas que viven dentro de otra sección del menú (se marca esa sección). Las rutas siguen existiendo
 * para no romper enlaces: Pedidos y Caja son pestañas de Mostrador; Categorías, una pestaña de Inventario.
 */
export const NAV_PARENT: Record<string, string> = { '/caja': '/vender', '/pedidos': '/vender', '/categorias': '/', '/facturacion': '/reportes', '/compras': '/proveedores' }

/**
 * El menú es un tablero: cada sección es una casilla de su color, unidas por un camino.
 * Grupos: Inicio · Mostrador · Mercadería · Gestión · Administración (Ayuda, avisos y cuenta van aparte).
 */
export const NAV: NavItem[] = [
  { to: '/inicio', label: 'Inicio', icon: LuHouse, perm: 'inventario.ver', color: 'sol', group: '' },
  { to: '/vender', label: 'Mostrador', short: 'Mostrador', icon: LuScanBarcode, perm: 'ventas.crear', color: 'hoja', group: 'Mostrador' },
  { to: '/', label: 'Inventario', icon: LuBoxes, perm: 'inventario.ver', color: 'turquesa', group: 'Mercadería' },
  { to: '/carga', label: 'Cargar stock', short: 'Cargar', icon: LuZap, perm: 'productos.reponer', color: 'sol', group: 'Mercadería' },
  { to: '/proveedores', label: 'Proveedores', icon: LuTruck, perm: 'proveedores.ver', color: 'cielo', group: 'Mercadería' },
  { to: '/temporadas', label: 'Temporadas', icon: LuCalendarHeart, perm: 'temporadas.gestionar', color: 'coral', group: 'Gestión' },
  { to: '/descuentos', label: 'Promociones', icon: LuBadgePercent, perm: 'descuentos.gestionar', color: 'coral', group: 'Gestión' },
  { to: '/reportes', label: 'Reportes', icon: LuChartColumn, perm: 'reportes.ver', color: 'cielo', group: 'Gestión' },
  { to: '/usuarios', label: 'Usuarios', icon: LuUsers, perm: 'usuarios.gestionar', color: 'lila', group: 'Administración', admin: true },
  { to: '/actividad', label: 'Actividad', icon: LuHistory, perm: 'actividad.ver', color: 'turquesa', group: 'Administración', admin: true },
  { to: '/configuracion', label: 'Configuración', icon: LuSettings2, perm: 'ajustes.gestionar', color: 'lila', group: 'Administración', admin: true },
]

/**
 * El menú de cada rol (los permisos reales los controla la base; esto ordena lo que cada uno usa a diario).
 * · Vendedor: Mostrador (vender, pedidos y caja) e Inventario (con categorías) para consultar precios y disponibilidad.
 * · Repositor: Cargar stock, Inventario y Proveedores.
 * · Dueño: todo lo que su permiso habilita.
 * · Admin: Usuarios, Actividad y Configuración (o todo, si todavía no hay un Dueño activo).
 */
export function navFor(role: Role | undefined): NavItem[] {
  const allowed = NAV.filter((n) => can(role, n.perm))
  const pick = (order: string[]) => order.map((to) => allowed.find((n) => n.to === to)).filter((n): n is NavItem => !!n)
  if (role === 'vendedor') return pick(['/vender', '/'])
  if (role === 'repositor') return pick(['/carga', '/', '/proveedores'])
  return allowed
}

/** Sección del menú que se marca en esta pantalla (la suya o, si no está en el menú, la que la contiene). */
export const navActive = (items: NavItem[], pathname: string) => (items.some((i) => i.to === pathname) ? pathname : (NAV_PARENT[pathname] ?? pathname))
