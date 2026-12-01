import type { Role } from '@/types'

/**
 * Qué puede hacer cada rol. Se consulta en la interfaz (para no mostrar lo que no se puede usar)
 * y otra vez en la capa de datos (para que no alcance con ocultar un botón).
 */
const MATRIX = {
  'inventario.ver': ['dueno', 'vendedor'],
  'productos.crear': ['dueno', 'vendedor'],
  'productos.reponer': ['dueno', 'vendedor'],
  'productos.fotos': ['dueno', 'vendedor'],
  // Cambiar stock a mano o borrar puede ocultar faltantes: solo el dueño.
  'stock.ajustar': ['dueno'],
  'productos.eliminar': ['dueno'],
  'productos.importar': ['dueno'],
  // Regla del negocio: los precios los cambia solo el dueño (el precio inicial de un juguete nuevo lo pone quien lo carga).
  'precios.editar': ['dueno'],
  'proveedores.ver': ['dueno', 'vendedor'],
  'categorias.ver': ['dueno', 'vendedor'],
  // Crear categorías hace falta al cargar mercadería; editarlas cambia plantillas y márgenes.
  'categorias.crear': ['dueno', 'vendedor'],
  'categorias.editar': ['dueno'],
  'proveedores.gestionar': ['dueno'],
  'temporadas.ver': ['dueno', 'vendedor'],
  'temporadas.gestionar': ['dueno'],
  'descuentos.gestionar': ['dueno'],
  'costos.ver': ['dueno'],
  'ventas.ver': ['dueno'],
  // Cobrar en el mostrador y entregar pedidos es tarea diaria del vendedor (nunca ve costos).
  'ventas.crear': ['dueno', 'vendedor'],
  'ventas.devolver': ['dueno', 'vendedor'],
  'ventas.anular': ['dueno'],
  // Cerrar el turno lo hace quien atiende; el historial de cierres (con diferencias) lo ve el dueño.
  'caja.cerrar': ['dueno', 'vendedor'],
  'caja.historial': ['dueno'],
  // Crear, editar y autorizar cajas, y cerrar la de otro (reasignar).
  'cajas.gestionar': ['dueno'],
  'pedidos.gestionar': ['dueno', 'vendedor'],
  'facturacion.ver': ['dueno'],
  'ajustes.gestionar': ['dueno'],
  'reportes.ver': ['dueno'],
  'usuarios.gestionar': ['dueno'],
  'actividad.ver': ['dueno'],
  'respaldo.gestionar': ['dueno'],
} as const satisfies Record<string, readonly Role[]>

export type Permission = keyof typeof MATRIX

/** El Admin puede todo; el resto, lo que diga la matriz. */
export const can = (role: Role | undefined, p: Permission) => role === 'admin' || (!!role && (MATRIX[p] as readonly Role[]).includes(role))

export const ROLE_LABEL: Record<Role, string> = { admin: 'Admin', dueno: 'Dueño', vendedor: 'Vendedor' }

/** Roles que se pueden dar a otros usuarios. El de Admin no se asigna: es de la cuenta que creó el sistema. */
export const ASSIGNABLE_ROLES = ['dueno', 'vendedor'] as const satisfies readonly Role[]
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number]
