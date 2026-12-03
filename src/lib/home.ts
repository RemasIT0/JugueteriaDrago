import type { Role } from '@/types'
import { can } from './permissions'

/** Pantalla de inicio de cada rol: a dónde va al ingresar y cuando pide una página que no existe. */
export function homeFor(role: Role | undefined): string {
  if (role === 'vendedor') return '/vender'
  if (role === 'repositor') return '/carga'
  // El Admin que no maneja el local (hay un Dueño activo) arranca en lo suyo.
  return can(role, 'inventario.ver') ? '/inicio' : can(role, 'usuarios.gestionar') ? '/usuarios' : '/ayuda'
}
