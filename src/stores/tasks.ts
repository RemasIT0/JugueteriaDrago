import { useEffect } from 'react'
import { create } from 'zustand'
import { toast } from '@/components/ui/Toaster'
import { can } from '@/lib/permissions'
import { onExternalChange } from '@/services/localDb'
import { supplierClaimsApi } from '@/services/suppliers'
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
    return (running ??= Promise.all([teamRequestsApi.list(), stockRequestsApi.list(), can(user.role, 'productos.reponer') ? supplierClaimsApi.list() : []])
      .then(([requests, adjustments, claims]) => {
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
        const decides = can(user.role, 'proveedores.gestionar')
        const recent = (at?: string | null) => !!at && Date.parse(at) > Date.now() - 86_400_000
        for (const c of claims) {
          const to = c.supplierId ? `/proveedores?proveedor=${encodeURIComponent(c.supplierId)}` : '/proveedores'
          const what = `${c.qty}× ${c.productName} · ${c.supplierName}`
          if (decides && c.status === 'pendiente' && c.request === 'sin definir')
            tasks.push({ id: c.id, status: 'sin definir', title: 'En mal estado: elige cambio o reembolso', detail: `${what} · ${c.note} · ${c.userName}`, to })
          else if (!decides && c.status === 'pendiente' && c.request === 'cambio') tasks.push({ id: c.id, status: 'cambio', title: 'Cambio por llegar', detail: what, to: '/carga' })
          else if (decides && c.status === 'resuelto' && c.resolution.startsWith('Cambio:') && recent(c.resolvedAt) && c.resolvedByName !== user.name)
            tasks.push({ id: c.id, status: 'resuelto', title: 'Llegó el cambio', detail: `${what} · ya está en stock`, to })
        }
        for (const r of adjustments) {
          // Dañados: se avisan con su reclamo, donde se decide todo junto.
          if (r.claimId && r.status === 'pendiente' && claims.some((c) => c.id === r.claimId && c.status === 'pendiente' && c.request === 'sin definir')) continue
          if (r.claimId && r.status === 'rechazada' && r.authorId === user.id && recent(r.resolvedAt))
            tasks.push({ id: r.id, status: r.status, title: 'El dueño no confirmó el daño', detail: `${r.productName} · vuelven al stock · ${r.resolution ?? ''}`, to: `/?producto=${encodeURIComponent(r.productId)}` })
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
    const stop = onExternalChange((t) => (t === 'teamRequests' || t === 'stockRequests' || t === 'supplierClaims') && void load())
    window.addEventListener('focus', refresh)
    return () => {
      stop()
      window.removeEventListener('focus', refresh)
      window.clearInterval(timer)
    }
  }, [load, userId])
  return owner === userId ? tasks : none
}
