import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { planSeasons } from '@/lib/forecast'
import { formatDate, stockLevel } from '@/lib/format'
import { purchaseLabel, purchaseLate, purchaseRemaining } from '@/services/purchases'
import { useAuth, useCan } from '@/stores/auth'
import { useIncoming } from '@/stores/incoming'
import { useTasks } from '@/stores/tasks'
import { useInventory } from '@/stores/inventory'
import { useSales } from '@/stores/sales'
import { usePendingOrders } from '@/stores/orders'
import { isExpired } from '@/services/commerce'

export interface Alert {
  /** Identidad estable del aviso. */
  id: string
  /** Si cambia (p. ej. el stock baja más), el aviso vuelve a aparecer aunque ya se haya visto. */
  signature: string
  tone: 'peligro' | 'sol'
  title: string
  detail: string
  productId?: string
  seasonId?: string
  /** Sección a la que lleva el aviso (si no es un producto o una temporada). */
  to?: string
}

// Lo visto se guarda por usuario en este navegador.
const listeners = new Set<() => void>()
const key = (userId: string) => `dragotoy-alertas-vistas-${userId}`
function readSeen(userId: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(key(userId)) ?? '{}')
  } catch {
    return {}
  }
}
let cache: { userId: string; raw: string | null; value: Record<string, string> } | null = null
function snapshot(userId: string) {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(key(userId))
  } catch {
    /* sin almacenamiento */
  }
  if (!cache || cache.userId !== userId || cache.raw !== raw) cache = { userId, raw, value: readSeen(userId) }
  return cache.value
}

/** Avisos vivos: productos en o bajo su mínimo, y reposición sugerida antes de cada temporada. */
export function useAlerts() {
  const userId = useAuth((s) => s.user?.id ?? 'anon')
  const products = useInventory((s) => s.products)
  const seasons = useInventory((s) => s.seasons)
  const sales = useSales((s) => s.sales)
  const pending = usePendingOrders()
  const { open, incoming } = useIncoming()
  const buys = useCan('compras.gestionar')
  const tasks = useTasks()

  const alerts = useMemo<Alert[]>(() => {
    const out: Alert[] = tasks.map((t) => ({ id: `tarea:${t.id}`, signature: t.status, tone: 'peligro', title: t.title, detail: t.detail, to: t.to }))
    // Pedidos online: los vencidos siguen separando stock; los demás esperan al cliente.
    const expired = pending.filter((o) => isExpired(o))
    if (expired.length)
      out.push({
        id: 'pedidos:vencidos',
        signature: expired.map((o) => o.id).join(','),
        tone: 'peligro',
        title: expired.length === 1 ? '1 pedido online vencido' : `${expired.length} pedidos online vencidos`,
        detail: 'El sistema libera su stock automáticamente.',
        to: '/pedidos',
      })
    const waiting = pending.length - expired.length
    if (waiting)
      out.push({
        id: 'pedidos:por-retirar',
        signature: pending.filter((o) => !isExpired(o)).map((o) => o.id).join(','),
        tone: 'sol',
        title: waiting === 1 ? '1 pedido online por retirar' : `${waiting} pedidos online por retirar`,
        detail: 'Prepáralos para cuando vengan al local',
        to: '/pedidos',
      })
    // Entregas: al repositor, las que van a llegar; al dueño, solo las atrasadas.
    for (const c of open) {
      const late = purchaseLate(c)
      if (buys && !late) continue
      const units = c.items.reduce((a, i) => a + purchaseRemaining(i), 0)
      out.push({
        id: `compra:${c.id}`,
        signature: `${units}:${late}`,
        tone: late ? 'peligro' : 'sol',
        title: `${late ? 'Entrega atrasada' : 'Entrega por llegar'}: ${c.supplierName}`,
        detail: `${purchaseLabel(c.number)} · ${units} u${c.expectedOn ? ` · ${late ? 'debía llegar' : 'llega'} el ${formatDate(c.expectedOn + 'T12:00')}` : ''}`,
        to: buys ? '/compras' : `/carga?compra=${encodeURIComponent(c.id)}`,
      })
    }
    for (const p of products) {
      if (p.syncState || stockLevel(p) !== 'bajo') continue
      out.push({
        id: `stock:${p.id}`,
        signature: String(p.stock),
        tone: 'peligro',
        title: p.stock <= 0 ? `Agotado: ${p.name}` : `Reponer: ${p.name}`,
        detail: (p.stock <= 0 ? `Sin unidades (mínimo ${p.minStock})` : `Quedan ${p.stock} u (mínimo ${p.minStock})`) + (incoming.get(p.id) ? ` · ${incoming.get(p.id)} en camino` : ''),
        productId: p.id,
      })
    }
    for (const plan of planSeasons(seasons, products, sales, new Date(), incoming)) {
      if (plan.days > plan.season.leadDays || !plan.items.length) continue
      const units = plan.items.reduce((a, i) => a + i.suggested, 0)
      out.push({
        id: `temp:${plan.season.id}:${plan.date.getFullYear()}`,
        signature: String(units),
        tone: 'sol',
        title: `${plan.season.name} en ${plan.days} días`,
        detail: `Conviene pedir ${units} u de ${plan.items.length} producto${plan.items.length > 1 ? 's' : ''}`,
        seasonId: plan.season.id,
      })
    }
    return out
  }, [products, seasons, sales, pending, open, incoming, buys, tasks])

  const seen = useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => snapshot(userId),
  )

  const unseen = alerts.filter((a) => seen[a.id] !== a.signature)

  const markSeen = useCallback(
    (list: Alert[]) => {
      const next = { ...readSeen(userId) }
      for (const a of list) next[a.id] = a.signature
      try {
        localStorage.setItem(key(userId), JSON.stringify(next))
      } catch {
        /* sin almacenamiento: se verán de nuevo al recargar */
      }
      listeners.forEach((l) => l())
    },
    [userId],
  )

  return { alerts, unseen, markSeen }
}
