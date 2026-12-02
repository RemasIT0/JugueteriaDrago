import type { IconType } from 'react-icons'
import { LuArrowLeftRight, LuBanknote, LuCalendarHeart, LuChartColumn, LuCloud, LuCreditCard, LuHistory, LuMessageCircleQuestion, LuPackageCheck, LuPackagePlus, LuPackageX, LuShoppingBag, LuTag, LuTarget, LuTrendingDown, LuTrendingUp, LuWallet } from 'react-icons/lu'
import type { BoardColor } from '@/types'

/** Ícono y casilla de cada pregunta del asistente. */
const LOOK: Record<string, [IconType, BoardColor]> = {
  conexion: [LuCloud, 'cielo'],
  'quien-bajo': [LuHistory, 'turquesa'],
  ajustes: [LuHistory, 'turquesa'],
  reponer: [LuPackageCheck, 'coral'],
  agotados: [LuPackageX, 'coral'],
  'ventas-hoy': [LuBanknote, 'hoja'],
  'mas-vendidos': [LuTrendingUp, 'hoja'],
  'menos-vendidos': [LuTrendingDown, 'lila'],
  temporada: [LuCalendarHeart, 'coral'],
  equilibrio: [LuTarget, 'sol'],
  'sin-costo': [LuTag, 'lila'],
  'margen-bajo': [LuChartColumn, 'cielo'],
  'pedidos-retirar': [LuShoppingBag, 'cielo'],
  'como-cuotas': [LuCreditCard, 'hoja'],
  'como-cambio': [LuArrowLeftRight, 'coral'],
  'como-caja': [LuWallet, 'lila'],
  'como-reponer': [LuPackageCheck, 'sol'],
  'como-danado': [LuPackageX, 'coral'],
  reclamos: [LuPackageX, 'cielo'],
  'como-nuevo': [LuPackagePlus, 'sol'],
}

export const look = (id: string) => {
  const [Icon, color] = LOOK[id] ?? [LuMessageCircleQuestion, 'sol' as BoardColor]
  return { Icon, color }
}
