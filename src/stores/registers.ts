import { create } from 'zustand'
import { registersApi } from '@/services/registers'
import { currentUser } from '@/services/session'
import type { Register } from '@/types'

/** Caja en la que trabaja este equipo (cada computadora del local elige la suya). */
const DEVICE_KEY = 'dragotoy-caja-equipo'
const readDevice = () => {
  try {
    return localStorage.getItem(DEVICE_KEY)
  } catch {
    return null
  }
}

interface State {
  registers: Register[]
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** Caja elegida en este equipo. */
  deviceId: string | null
  load: () => Promise<void>
  choose: (id: string) => void
}

export const useRegisters = create<State>((set, get) => ({
  registers: [],
  status: 'idle',
  deviceId: readDevice(),
  async load() {
    if (get().status === 'idle') set({ status: 'loading' })
    try {
      const registers = await registersApi.list()
      // Si la caja de este equipo ya no se puede usar, se elige sola la única disponible (o ninguna).
      let deviceId = get().deviceId
      const usable = registers.filter((r) => r.active && r.canOperate)
      // La caja abierta a nombre de quien ingresó es la suya: se elige sola.
      const mine = usable.filter((r) => r.session && r.session.responsibleId === currentUser()?.id)
      if (mine.length && !mine.some((r) => r.id === deviceId)) deviceId = mine[0].id
      if (!usable.some((r) => r.id === deviceId)) deviceId = usable.length === 1 ? usable[0].id : (usable.find((r) => r.session)?.id ?? null)
      set({ registers, status: 'ready', deviceId })
    } catch {
      // Sin permiso de caja (o base sin la migración 0011): se trabaja como antes, sin cajas.
      set({ registers: [], status: 'error' })
    }
  },
  choose(id) {
    try {
      localStorage.setItem(DEVICE_KEY, id)
    } catch {
      /* sin almacenamiento: dura mientras la pantalla esté abierta */
    }
    set({ deviceId: id })
  },
}))

/** ¿La tienda trabaja con cajas? (hay al menos una activa) */
export const usesRegisters = (registers: Register[]) => registers.some((r) => r.active)
