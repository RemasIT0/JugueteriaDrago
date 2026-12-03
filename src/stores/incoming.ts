import { useEffect } from 'react'
import { create } from 'zustand'
import { ask } from '@/lib/ask'
import { can } from '@/lib/permissions'
import { onExternalChange } from '@/services/localDb'
import { purchaseLabel, purchaseOpen, purchaseRemaining, purchasesApi } from '@/services/purchases'
import { receptionsApi } from '@/services/receptions'
import { supplierClaimsApi } from '@/services/suppliers'
import type { Purchase } from '@/types'
import { useAuth } from './auth'

interface IncomingState {
  /** Compras que todavía tienen algo por llegar. */
  open: Purchase[]
  /** Unidades ya pedidas que no llegaron, por producto (compras abiertas y faltantes sueltos). */
  incoming: Map<string, number>
  load: () => Promise<void>
}

let running: Promise<void> | null = null

/** Lo que está en camino: la misma cuenta para sugerencias, avisos y para no cargar dos veces una entrega. */
export const useIncomingStore = create<IncomingState>((set) => ({
  open: [],
  incoming: new Map(),
  load: () =>
    (running ??= Promise.all([
      can(useAuth.getState().user?.role, 'productos.reponer') ? purchasesApi.list().catch(() => []) : [],
      can(useAuth.getState().user?.role, 'inventario.ver') ? receptionsApi.pending().catch(() => []) : [],
    ])
      .then(([buys, missing]) => {
        const open = buys.filter(purchaseOpen)
        const coming = [...missing.filter((i) => !open.some((c) => c.id === i.purchaseId)), ...open.flatMap((c) => c.items.map((i) => ({ productId: i.productId, qty: purchaseRemaining(i) })))]
        const incoming = new Map<string, number>()
        for (const x of coming) if (x.productId && x.qty > 0) incoming.set(x.productId, (incoming.get(x.productId) ?? 0) + x.qty)
        set({ open, incoming })
      })
      .finally(() => (running = null))),
}))

export function useIncoming() {
  const userId = useAuth((s) => s.user?.id)
  const state = useIncomingStore()
  const { load } = state
  useEffect(() => {
    void load()
    return onExternalChange((t) => (t === 'purchases' || t === 'receptions') && void load())
  }, [load, userId])
  return state
}

/** Si algo de esto está en una compra por llegar, se pregunta antes de sumarlo aparte (entraría dos veces). */
export async function confirmOutsidePurchase(productIds: string[], supplierId?: string) {
  await useIncomingStore.getState().load()
  const swaps = (await supplierClaimsApi.list().catch(() => [])).filter((c) => c.status === 'pendiente' && c.request === 'cambio' && !!c.productId && productIds.includes(c.productId) && (!supplierId || c.supplierId === supplierId))
  const hits = useIncomingStore.getState().open
    .filter((c) => !supplierId || c.supplierId === supplierId)
    .flatMap((c) => c.items.filter((i) => purchaseRemaining(i) > 0 && productIds.includes(i.productId)).map((i) => `${i.productName} (${purchaseLabel(c.number)}, faltan ${purchaseRemaining(i)})`))
    .concat(swaps.map((c) => `${c.productName} (cambio por dañados, ${c.qty})`))
  if (!hits.length) return true
  return ask({
    title: 'Esto está en una compra por llegar',
    message: `${hits.slice(0, 4).join(', ')}${hits.length > 4 ? ` y ${hits.length - 4} más` : ''}. Si es esa entrega, recíbela desde «Entregas por llegar»: cargada acá, la compra seguiría pendiente y se podría sumar dos veces.`,
    confirmLabel: 'Es otra entrega: cargar igual',
    cancelLabel: 'Volver',
  })
}
