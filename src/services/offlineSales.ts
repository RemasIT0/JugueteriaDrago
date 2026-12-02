/**
 * Ventas sin conexión (solo en la versión en la nube): si se corta internet en el mostrador, la venta se guarda
 * en este equipo y se envía sola cuando vuelve la conexión. Cada venta lleva su identificador de cobro (requestId):
 * la base devuelve la ya registrada si llega dos veces, así un reintento nunca duplica una venta.
 * Si la base la rechaza (por ejemplo, la caja ya se cerró o no alcanza el stock), queda aparte para revisarla.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { CheckoutInput } from './commerce'
import { ApiError } from './http'

export interface QueuedSale {
  requestId: string
  userId: string
  /** Cuándo se cobró en el mostrador (la base registra la hora en que llega). */
  at: string
  input: CheckoutInput
  total: number
  /** Resumen para mostrar: «2× Muñeca, 1× Pelota». */
  summary: string
  /** Si la base la rechazó al enviarla: el motivo. */
  error?: string
}

interface State {
  queue: QueuedSale[]
  failed: QueuedSale[]
  syncing: boolean
  add: (s: QueuedSale) => void
  /** Envía las ventas pendientes de este usuario. send = la llamada real a la base (inyectada para no crear ciclos). */
  flush: (userId: string, send: (input: CheckoutInput) => Promise<unknown>) => Promise<{ sent: number; failed: number }>
  retry: (requestId: string) => void
  discard: (requestId: string) => void
}

/** ¿El error es un corte de conexión (y no un rechazo de la base)? */
export const isNetworkError = (e: unknown) => e instanceof ApiError && e.status === 0

export const useOfflineSales = create<State>()(
  persist(
    (set, get) => ({
      queue: [],
      failed: [],
      syncing: false,
      add: (s) => set((st) => ({ queue: st.queue.some((x) => x.requestId === s.requestId) ? st.queue : [...st.queue, s] })),
      async flush(userId, send) {
        if (get().syncing) return { sent: 0, failed: 0 }
        set({ syncing: true })
        let sent = 0
        let failed = 0
        try {
          // En orden: la primera que no sale por falta de conexión corta el envío (se reintenta después).
          for (const item of get().queue.filter((x) => x.userId === userId)) {
            try {
              await send(item.input)
              sent++
              set((st) => ({ queue: st.queue.filter((x) => x.requestId !== item.requestId) }))
            } catch (e) {
              if (isNetworkError(e)) break
              failed++
              const msg = e instanceof Error ? e.message : 'La base rechazó la venta'
              set((st) => ({ queue: st.queue.filter((x) => x.requestId !== item.requestId), failed: [...st.failed, { ...item, error: msg }] }))
            }
          }
        } finally {
          set({ syncing: false })
        }
        return { sent, failed }
      },
      retry: (id) =>
        set((st) => {
          const it = st.failed.find((x) => x.requestId === id)
          return it ? { failed: st.failed.filter((x) => x.requestId !== id), queue: [...st.queue, { ...it, error: undefined }] } : st
        }),
      discard: (id) => set((st) => ({ failed: st.failed.filter((x) => x.requestId !== id) })),
    }),
    { name: 'dragotoy-ventas-sin-conexion', partialize: (s) => ({ queue: s.queue, failed: s.failed }) },
  ),
)
