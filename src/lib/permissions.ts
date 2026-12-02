import type { Role } from '@/types'

/**
 * Qué puede hacer cada rol. Se consulta en la interfaz (para no mostrar lo que no se puede usar)
 * y otra vez en la capa de datos (para que no alcance con ocultar un botón).
 */
const MATRIX = {
  'inventario.ver': ['dueno', 'vendedor', 'repositor'],
  // Cargar mercadería (stock y productos nuevos) es tarea del repositor; el vendedor no cambia el stock.
  'productos.crear': ['dueno', 'repositor'],
  'productos.reponer': ['dueno', 'repositor'],
  // Editar un juguete que ya existe (nombre, categoría, ficha, temporadas…): solo el dueño. El repositor da de alta, no edita.
  'productos.editar': ['dueno'],
  'productos.fotos': ['dueno', 'vendedor', 'repositor'],
  // Cambiar stock a mano o borrar puede ocultar faltantes: solo el dueño.
  'stock.ajustar': ['dueno'],
  'productos.eliminar': ['dueno'],
  'productos.importar': ['dueno'],
  // Regla del negocio: los precios los cambia solo el dueño (el precio inicial de un juguete nuevo lo pone quien lo carga).
  'precios.editar': ['dueno'],
  'proveedores.ver': ['dueno', 'vendedor', 'repositor'],
  'categorias.ver': ['dueno', 'vendedor', 'repositor'],
  // Crear categorías hace falta al cargar mercadería; editarlas cambia plantillas y márgenes.
  'categorias.crear': ['dueno', 'repositor'],
  'categorias.editar': ['dueno'],
  'proveedores.gestionar': ['dueno'],
  // Encargar mercadería: lo compra el dueño, lo recibe el repositor.
  'compras.gestionar': ['dueno'],
  'temporadas.ver': ['dueno', 'vendedor', 'repositor'],
  'temporadas.gestionar': ['dueno'],
  'descuentos.gestionar': ['dueno'],
  'costos.ver': ['dueno'],
  'ventas.ver': ['dueno'],
  // Cobrar en el mostrador y entregar pedidos es tarea diaria del vendedor (nunca ve costos).
  'ventas.crear': ['dueno', 'vendedor'],
  'ventas.devolver': ['dueno', 'vendedor'],
  'ventas.anular': ['dueno'],
  // Devoluciones fuera del plazo habitual (180 días): excepción que autoriza el dueño y queda registrada.
  'devoluciones.excepcion': ['dueno'],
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

/** El Admin se encarga del programa, no del local (misma lista que can() en la base, 0017). */
const ADMIN: readonly Permission[] = ['usuarios.gestionar', 'actividad.ver', 'ajustes.gestionar']
/** Sin ningún Dueño activo, el Admin conserva todo: nadie queda afuera. Lo fija la sesión (services/session). */
let adminFull = true
export const setAdminFull = (v: boolean) => {
  adminFull = v
}

/** El Admin, lo suyo (o todo si no hay Dueño); el resto, lo que diga la matriz. */
export const can = (role: Role | undefined, p: Permission) =>
  role === 'admin' ? adminFull || ADMIN.includes(p) : !!role && (MATRIX[p] as readonly Role[]).includes(role)

export const ROLE_LABEL: Record<Role, string> = { admin: 'Admin', dueno: 'Dueño', vendedor: 'Vendedor', repositor: 'Repositor' }

/** Roles que se pueden dar a otros usuarios. El de Admin no se asigna: es de la cuenta que creó el sistema. */
export const ASSIGNABLE_ROLES = ['dueno', 'vendedor', 'repositor'] as const satisfies readonly Role[]
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number]
