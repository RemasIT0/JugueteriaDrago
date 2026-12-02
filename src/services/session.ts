import { setAdminFull } from '@/lib/permissions'
import type { PublicUser } from '@/types'

/** Usuario con sesión iniciada, accesible desde la capa de datos (auditoría y permisos). */
let user: PublicUser | null = null

export const currentUser = () => user
export const setCurrentUser = (u: PublicUser | null) => {
  user = u
  // Si la base todavía no tiene la 0017, no manda el dato: el Admin sigue como antes.
  setAdminFull(u?.fullAdmin !== false)
}
