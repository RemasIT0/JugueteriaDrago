import { AnimatePresence, motion } from 'framer-motion'
import { LuBell as Bell, LuBellRing as BellRing, LuCalendarClock as CalendarClock, LuCheckCheck as CheckCheck, LuPackageX as PackageX, LuShoppingBag as ShoppingBag, LuX as X } from 'react-icons/lu'
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import { Drawer } from '@/components/ui/Drawer'
import { useInventory } from '@/stores/inventory'
import { useAuth, useCan } from '@/stores/auth'
import { useGuide } from '@/stores/guide'
import { useAlerts, type Alert } from './useAlerts'

/** Pantallas de trabajo donde el aviso emergente nunca se abre solo. */
const QUIET_PATHS = ['/vender', '/caja', '/carga', '/pedidos', '/compras']
const shownKey = (userId: string) => `dragotoy-avisos-mostrados-${userId}`
function shownThisSession(userId: string) {
  try {
    return sessionStorage.getItem(shownKey(userId)) === '1'
  } catch {
    return false
  }
}
function markShown(userId: string) {
  try {
    sessionStorage.setItem(shownKey(userId), '1')
  } catch {
    /* sin almacenamiento: puede volver a aparecer, pero no tapa las pantallas de trabajo */
  }
}

/** Campana con contador + aviso emergente cuando hay algo nuevo para revisar. */
export function AlertsBell({ variant }: { variant: 'rail' | 'header' }) {
  const { alerts, unseen, markSeen } = useAlerts()
  const hasTasks = useCan('inventario.ver')
  const ready = useInventory((s) => s.status === 'ready')
  const [open, setOpen] = useState(false)
  const [popup, setPopup] = useState(false)
  // Mientras se recorre la guía de uso, el aviso emergente espera para no taparla.
  const guideOpen = useGuide((s) => s.open)
  const navigate = useNavigate()
  const path = useLocation().pathname
  const userId = useAuth((s) => s.user?.id ?? 'anon')
  // En Inicio los avisos ya están en la lista «Para revisar hoy»: el emergente sería repetido.
  const onHome = path === '/inicio'
  // Donde se atiende o se cuenta plata, el emergente no se abre solo: taparía el ticket o el arqueo.
  const busy = QUIET_PATHS.includes(path)

  // Aviso emergente: una sola vez por sesión y fuera de las pantallas de trabajo. Después, los avisos
  // nuevos solo actualizan el número y el movimiento de la campana (siguen a un toque).
  useEffect(() => {
    if (!ready || !unseen.length || variant !== 'rail' || busy || onHome || shownThisSession(userId)) {
      if (!unseen.length || busy) setPopup(false)
      return
    }
    const t = setTimeout(() => (markShown(userId), setPopup(true)), 900)
    return () => clearTimeout(t)
  }, [ready, unseen.length, variant, busy, onHome, userId])

  // Los avisos de stock (uno por producto) se agrupan: con catálogos grandes serían cientos de líneas.
  const unseenStock = unseen.filter((a) => a.productId)
  const unseenOther = unseen.filter((a) => !a.productId)
  const allStock = alerts.filter((a) => a.productId)
  const allOther = alerts.filter((a) => !a.productId)
  const grouped = (list: Alert[]) => list.length > GROUP_FROM
  const badge = unseenOther.length + (grouped(unseenStock) ? 1 : unseenStock.length)
  const goRestock = (list: Alert[]) => {
    markSeen(list)
    setOpen(false)
    setPopup(false)
    navigate('/?stock=bajo')
  }

  const go = (a: Alert) => {
    markSeen([a])
    setOpen(false)
    setPopup(false)
    navigate(a.to ?? (a.productId ? `/?producto=${a.productId}` : '/temporadas'))
  }
  const dismiss = () => {
    markSeen(unseen)
    setPopup(false)
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={clsx(
          'relative grid place-items-center rounded-xl transition-colors',
          variant === 'rail' ? 'size-10 text-rail-ink hover:bg-rail-hover hover:text-white' : 'size-10 text-rail-ink hover:bg-rail-hover',
        )}
        aria-label={badge ? `Avisos: ${badge} sin ver` : 'Avisos'}
      >
        <motion.span animate={unseen.length ? { rotate: [0, -14, 12, -8, 0] } : {}} transition={{ duration: 0.8, repeat: unseen.length ? Infinity : 0, repeatDelay: 4 }}>
          {unseen.length ? <BellRing className="size-5" /> : <Bell className="size-5" />}
        </motion.span>
        {badge > 0 && (
          <span className="num absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-coral px-1 text-2xs font-black text-on-fill ring-2 ring-rail">
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </button>

      <AnimatePresence>
        {popup && !guideOpen && !onHome && (
          <motion.div
            role="alertdialog"
            aria-label="Avisos para revisar"
            initial={{ opacity: 0, y: 30, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 380, damping: 26 }}
            className="fixed bottom-44 right-4 z-[55] w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-3xl bg-surface text-ink shadow-lift ring-2 ring-coral lg:bottom-24 lg:right-6"
          >
            <div className="flex items-center gap-3 bg-coral px-5 py-3 text-on-fill">
              <BellRing className="size-5" aria-hidden />
              <p className="flex-1 font-black">
                {badge} {badge === 1 ? 'aviso para revisar' : 'avisos para revisar'}
              </p>
              <button onClick={() => setPopup(false)} className="grid size-8 place-items-center rounded-lg hover:bg-black/10" aria-label="Cerrar sin marcar">
                <X className="size-4" />
              </button>
            </div>
            <ul className="max-h-64 divide-y divide-line overflow-y-auto">
              {unseenOther.slice(0, 5).map((a) => (
                <AlertRow key={a.id} alert={a} onClick={() => go(a)} />
              ))}
              {grouped(unseenStock) ? (
                <RestockRow list={unseenStock} onClick={() => goRestock(unseenStock)} />
              ) : (
                unseenStock.map((a) => <AlertRow key={a.id} alert={a} onClick={() => go(a)} />)
              )}
            </ul>
            {unseenOther.length > 5 && <p className="px-5 pb-1 pt-2 text-xs font-bold text-ink-soft">y {unseenOther.length - 5} más…</p>}
            <div className="flex gap-2 p-3">
              <button onClick={dismiss} className="flex h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-ink text-sm font-extrabold text-ground">
                <CheckCheck className="size-4" aria-hidden /> Entendido
              </button>
              <button onClick={() => (setPopup(false), setOpen(true))} className="h-10 rounded-xl bg-sunken px-4 text-sm font-extrabold">
                Ver todos
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <Drawer open={open} onClose={() => setOpen(false)} title="Avisos">
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5 pt-16 sm:p-6 sm:pt-16">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-2xl font-black">Avisos</h2>
            {unseen.length > 0 && (
              <button onClick={() => markSeen(unseen)} className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-extrabold text-turquesa-ink hover:bg-turquesa-wash">
                <CheckCheck className="size-4" aria-hidden /> Marcar todo como visto
              </button>
            )}
          </div>
          {hasTasks && <button type="button" className="rounded-2xl bg-turquesa-wash p-3 text-left text-sm font-black text-turquesa-ink" onClick={() => { setOpen(false); navigate('/tareas') }}>Abrir bandeja de trabajo</button>}
          {alerts.length === 0 ? (
            <p className="rounded-2xl bg-sunken px-4 py-10 text-center font-bold text-ink-soft">Todo en orden: nada para reponer.</p>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-2xl border-2 border-line">
              {allOther.map((a) => (
                <AlertRow key={a.id} alert={a} seen={!unseen.includes(a)} onClick={() => go(a)} />
              ))}
              {grouped(allStock) ? (
                <RestockRow list={allStock} seen={!unseenStock.length} onClick={() => goRestock(allStock)} />
              ) : (
                allStock.map((a) => <AlertRow key={a.id} alert={a} seen={!unseen.includes(a)} onClick={() => go(a)} />)
              )}
            </ul>
          )}
        </div>
      </Drawer>
    </>
  )
}

/** A partir de cuántos avisos de stock se muestran juntos en una sola línea. */
const GROUP_FROM = 3

/** Una línea para todos los juguetes por reponer: lleva al inventario filtrado por stock bajo. */
function RestockRow({ list, seen, onClick }: { list: Alert[]; seen?: boolean; onClick: () => void }) {
  const out = list.filter((a) => a.title.startsWith('Agotado')).length
  const names = list.slice(0, 2).map((a) => a.title.replace(/^(Agotado|Reponer): /, ''))
  return (
    <li>
      <button onClick={onClick} className={clsx('flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-sunken', seen && 'opacity-60')}>
        <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-peligro-wash text-peligro">
          <PackageX className="size-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-extrabold">
            Para reponer: {list.length} productos{out ? ` (${out} agotados)` : ''}
          </span>
          <span className="block truncate text-xs font-semibold text-ink-soft">
            {names.join(', ')}
            {list.length > 2 ? '… · Ver en el inventario' : ''}
          </span>
        </span>
      </button>
    </li>
  )
}

function AlertRow({ alert: a, seen, onClick }: { alert: Alert; seen?: boolean; onClick: () => void }) {
  const Icon = a.to ? ShoppingBag : a.seasonId ? CalendarClock : PackageX
  return (
    <li>
      <button onClick={onClick} className={clsx('flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-sunken', seen && 'opacity-60')}>
        <span className={clsx('mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg', a.tone === 'peligro' ? 'bg-peligro-wash text-peligro' : 'bg-sol-wash text-sol-ink')}>
          <Icon className="size-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-extrabold">{a.title}</span>
          <span className="num block text-xs font-semibold text-ink-soft">{a.detail}</span>
        </span>
        {!seen && <span className="mt-2 size-2 shrink-0 rounded-full bg-coral" aria-label="Sin ver" />}
      </button>
    </li>
  )
}
