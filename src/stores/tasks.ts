import { useEffect } from 'react'
import { create } from 'zustand'
import { toast } from '@/components/ui/Toaster'
import { can } from '@/lib/permissions'
import { onExternalChange } from '@/services/localDb'
import { stockRequestsApi } from '@/services/stockRequests'
import { teamRequestsApi } from '@/services/teamRequests'
import { useAuth } from './auth'

interface Task {
  id: string
  status: string
  title: string
  detail: string
  to: string
}

interface TasksState {
  /** De quién son las tareas cargadas (null: todavía ninguna). */
  userId: string | null
  tasks: Task[]
  load: () => Promise<void>
}

let running: Promise<void> | null = null

/** Pedidos entre compañeros que esperan a este usuario (o la respuesta que esperaba): van a la campana. */
const useTasksStore = create<TasksState>((set, get) => ({
  userId: null,
  tasks: [],
  load: () => {
    const user = useAuth.getState().user
    if (!user || !can(user.role, 'inventario.ver')) {
      set({ userId: null, tasks: [] })
      return Promise.resolve()
    }
    return (running ??= Promise.all([teamRequestsApi.list(), stockRequestsApi.list()])
      .then(([requests, adjustments]) => {
        if (useAuth.getState().user?.id !== user.id) return
        const tasks: Task[] = []
        for (const r of requests) {
          const mine = r.authorId === user.id
          const detail = `${r.subject} · ${r.resolution ?? r.reason}`
          if (r.kind === 'devolucion' && r.status === 'pendiente' && can(user.role, 'devoluciones.excepcion'))
            tasks.push({ id: r.id, status: r.status, title: `${r.authorName} pide autorizar una devolución`, detail, to: '/tareas' })
          else if (r.kind === 'devolucion' && mine && r.status === 'aprobada')
            tasks.push({ id: r.id, status: r.status, title: 'Devolución autorizada: continúala', detail, to: `/vender?autorizacion=${encodeURIComponent(r.id)}` })
          else if (r.kind === 'devolucion' && mine && r.status === 'rechazada' && r.resolvedAt && Date.parse(r.resolvedAt) > Date.now() - 86_400_000)
            tasks.push({ id: r.id, status: r.status, title: 'Devolución no autorizada', detail, to: '/tareas' })
          else if (r.kind === 'recuento' && r.status === 'pendiente' && can(user.role, 'productos.reponer'))
            tasks.push({ id: r.id, status: r.status, title: `${r.authorName} pide un recuento`, detail, to: '/tareas' })
        }
        for (const r of adjustments) {
          const to = `/?producto=${encodeURIComponent(r.productId)}`
          if (r.status === 'pendiente' && can(user.role, 'stock.ajustar')) tasks.push({ id: r.id, status: r.status, title: r.claimId ? 'Confirmar dañados' : 'Aprobar ajuste de stock', detail: `${r.productName} · ${r.reason}`, to })
          else if (r.status === 'revisión' && r.authorId === user.id) tasks.push({ id: r.id, status: r.status, title: 'Volver a contar', detail: `${r.productName} · ${r.resolution ?? r.reason}`, to })
        }
        // Lo que aparece mientras se trabaja se avisa al momento: del otro lado puede haber un cliente esperando.
        if (get().userId === user.id)
          for (const t of tasks) if (!get().tasks.some((x) => x.id === t.id && x.status === t.status)) toast({ tone: 'ok', text: `${t.title} · ${t.detail}` })
        set({ userId: user.id, tasks })
      })
      .catch(() => {})
      .finally(() => (running = null)))
  },
}))

const none: Task[] = []
export function useTasks() {
  const userId = useAuth((s) => s.user?.id)
  const { tasks, load, userId: owner } = useTasksStore()
  useEffect(() => {
    void load()
    const refresh = () => {
      if (!document.hidden) void load()
    }
    const timer = window.setInterval(refresh, 60_000)
    const stop = onExternalChange((t) => (t === 'teamRequests' || t === 'stockRequests') && void load())
    window.addEventListener('focus', refresh)
    return () => {
      stop()
      window.removeEventListener('focus', refresh)
      window.clearInterval(timer)
    }
  }, [load, userId])
  return owner === userId ? tasks : none
}
