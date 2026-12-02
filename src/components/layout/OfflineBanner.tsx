import { LuCloudOff as CloudOff, LuLoaderCircle as Loader2, LuTriangleAlert as Alert } from 'react-icons/lu'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { toast } from '@/components/ui/Toaster'
import { ask } from '@/lib/ask'
import { formatPrice, formatTime } from '@/lib/format'
import { salesApi } from '@/services/commerce'
import { useOfflineSales } from '@/services/offlineSales'
import { cloud } from '@/services/supabase'
import { useAuth } from '@/stores/auth'
import { useInventory } from '@/stores/inventory'
import { useSales } from '@/stores/sales'

/**
 * Conexión y ventas sin conexión (versión en la nube). Avisa cuando no hay internet, envía solas las ventas
 * guardadas en este equipo al volver la conexión (y cada 20 s mientras queden) y muestra las que la base rechazó.
 */
export function OfflineBanner() {
  const userId = useAuth((s) => s.user?.id)
  const { queue, failed, syncing, flush, retry, discard } = useOfflineSales()
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine))
  const mine = queue.filter((x) => x.userId === userId)

  const send = useCallback(async () => {
    if (!userId) return
    const { sent, failed: bad } = await flush(userId, (input) => salesApi.checkout(input))
    if (sent) {
      toast({ tone: 'ok', text: `${sent} venta${sent === 1 ? '' : 's'} sin conexión registrada${sent === 1 ? '' : 's'}` })
      void useInventory.getState().refreshProducts()
      if (useSales.getState().status === 'ready') void useSales.getState().load(true)
    }
    if (bad) toast({ tone: 'error', text: `${bad} venta${bad === 1 ? '' : 's'} sin conexión no se pudo registrar: revísala arriba` })
  }, [userId, flush])

  useEffect(() => {
    const up = () => (setOnline(true), void send())
    const down = () => setOnline(false)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    return () => (window.removeEventListener('online', up), window.removeEventListener('offline', down))
  }, [send])

  useEffect(() => {
    if (!mine.length) return
    void send()
    const t = setInterval(() => void send(), 20_000)
    return () => clearInterval(t)
  }, [mine.length, send])

  if (!cloud) return null
  const myFailed = failed.filter((x) => x.userId === userId)
  if (online && !mine.length && !myFailed.length) return null

  return (
    <div className="mb-4 flex flex-col gap-2" role="status">
      {(!online || mine.length > 0) && (
        <p className="flex flex-wrap items-center gap-2 rounded-2xl bg-sol-wash px-4 py-2.5 text-sm font-bold text-sol-ink">
          {syncing ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <CloudOff className="size-4" aria-hidden />}
          {!online ? 'Sin conexión: puedes seguir vendiendo, las ventas se guardan en este equipo.' : 'Volvió la conexión: enviando las ventas guardadas…'}
          {mine.length > 0 && (
            <span className="font-black">
              {mine.length} venta{mine.length === 1 ? '' : 's'} por enviar ({formatPrice(mine.reduce((a, x) => a + x.total, 0))})
            </span>
          )}
        </p>
      )}
      {myFailed.map((x) => (
        <div key={x.requestId} className="flex flex-wrap items-center gap-2 rounded-2xl bg-peligro-wash px-4 py-2.5 text-sm font-bold text-peligro">
          <Alert className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            Venta sin conexión de las {formatTime(x.at)} ({x.summary} · {formatPrice(x.total)}) no se registró: {x.error}
          </span>
          <Button size="sm" variant="secondary" onClick={() => (retry(x.requestId), void send())}>
            Reintentar
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              const ok = await ask({ title: '¿Descartar esta venta?', message: 'No queda registrada en el sistema. Hazlo solo si ya la cargaste de nuevo o si devolviste el dinero.', confirmLabel: 'Descartar', tone: 'danger' })
              if (ok) discard(x.requestId)
            }}
          >
            Descartar
          </Button>
        </div>
      ))}
    </div>
  )
}
