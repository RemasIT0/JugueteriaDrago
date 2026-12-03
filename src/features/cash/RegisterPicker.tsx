import { LuLoaderCircle as Loader2, LuLockOpen as Unlock, LuStore as StoreIcon } from 'react-icons/lu'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { toast } from '@/components/ui/Toaster'
import { formatPrice } from '@/lib/format'
import { onExternalChange } from '@/services/localDb'
import { registersApi } from '@/services/registers'
import { useAuth, useCan } from '@/stores/auth'
import { usesRegisters, useRegisters } from '@/stores/registers'
import type { Register } from '@/types'

const time = (iso: string) => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })
const CASH_TABLES = new Set(['sales', 'registers', 'registerSessions', 'cashMovements'])

/**
 * En qué caja cobra este equipo (solo si la tienda trabaja con cajas). Devuelve la caja elegida
 * para que la pantalla la mande al cobrar.
 */
export function useDeviceRegister(): { enabled: boolean; register: Register | null; /** Abierta a nombre de quien está usando el sistema: solo el responsable cobra. */ open: boolean } {
  const { registers, deviceId, load } = useRegisters()
  const meId = useAuth((s) => s.user?.id)
  useEffect(() => {
    void load()
    // Si otra persona abre o cierra una caja, este equipo se entera.
    return onExternalChange((t) => CASH_TABLES.has(t) && void load())
  }, [load, meId])
  const enabled = usesRegisters(registers)
  const register = registers.find((r) => r.id === deviceId) ?? null
  return { enabled, register, open: !!register?.session && register.session.responsibleId === meId }
}

/**
 * Caja de este equipo: abierta o cerrada, responsable y desde qué hora. Si está cerrada se abre acá mismo
 * con el fondo fijado por el dueño, sin salir de la venta (el ticket en curso no se pierde).
 */
export function RegisterPicker({ className, view }: { className?: string; /** chip: solo si está abierta, en una línea corta. alert: solo si falta abrirla o elegirla. */ view?: 'chip' | 'alert' }) {
  const { registers, deviceId, choose, load } = useRegisters()
  const { enabled, register, open } = useDeviceRegister()
  const [busy, setBusy] = useState(false)
  const meId = useAuth((s) => s.user?.id)
  const canManage = useCan('cajas.gestionar')
  if (!enabled || (view === 'chip' && !open) || (view === 'alert' && open)) return null
  const own = registers.filter((r) => r.active && r.canOperate)
  // El vendedor con su caja abierta no ve otras.
  const usable = !canManage && open ? own.filter((r) => r.session) : own
  if (!usable.length)
    return (
      <p role="status" className={clsx('flex items-center gap-2 rounded-2xl bg-peligro-wash px-3 py-2 text-sm font-bold text-peligro', className)}>
        <StoreIcon className="size-4 shrink-0" aria-hidden /> No tienes una caja habilitada. Pídele al dueño que te asigne una para cobrar.
      </p>
    )

  const openNow = async () => {
    if (!register) return
    setBusy(true)
    try {
      await registersApi.open(register.id, register.openingFund ?? 0, meId)
      await load()
      toast({ tone: 'ok', text: `${register.name} abierta con ${formatPrice(register.openingFund ?? 0)} de fondo` })
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo abrir la caja.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={clsx('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl px-3 py-2 text-sm', open ? 'bg-turquesa-wash text-turquesa-ink' : 'bg-peligro-wash text-peligro', className)}>
      <StoreIcon className="size-4 shrink-0" aria-hidden />
      <label className="flex items-center gap-1.5 font-extrabold">
        <span className="sr-only">Caja de este equipo</span>
        <select value={deviceId ?? ''} onChange={(e) => choose(e.target.value)} className="rounded-lg bg-transparent font-black focus:outline-none" aria-label="Caja de este equipo">
          {!register && <option value="">Elegir caja…</option>}
          {usable.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      <span className="font-bold" title={open ? `Responsable ${register!.session!.responsibleName} desde las ${time(register!.session!.openedAt)}` : undefined}>
        {!register
          ? 'Elige en qué caja cobras'
          : register.session && !open
          ? `A nombre de ${register.session.responsibleName}: solo cobra su responsable. ${canManage ? 'Para cobrar, abre otra caja a tu nombre.' : 'Pídele al dueño que te abra una.'}`
          : view === 'chip'
          ? 'Abierta'
          : open
            ? `Abierta · responsable ${register.session!.responsibleName} desde las ${time(register.session!.openedAt)}`
            : canManage ? `Cerrada${register.lastClosed?.keptCash != null ? ` · ${register.lastClosed.closedByName ?? register.lastClosed.responsibleName} dejó ${formatPrice(register.lastClosed.keptCash)}` : ''}` : 'Cerrada. Ábrela para empezar a cobrar.'}
      </span>
      {register && !register.session && (!canManage || !register.userIds.length) && (
        <button
          type="button"
          onClick={() => void openNow()}
          disabled={busy}
          className="ml-auto flex h-8 items-center gap-1.5 rounded-lg bg-peligro px-3 font-black text-on-fill disabled:opacity-60"
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Unlock className="size-4" aria-hidden />} Abrir con {formatPrice(register.openingFund ?? 0)}
        </button>
      )}
      {register && (open || canManage) && (
        <Link to={open ? `/caja?caja=${register.id}` : '/caja'} className={clsx('font-black underline underline-offset-2', ((open && view !== 'chip') || (!open && !!register.userIds.length)) && 'ml-auto')}>
          {view === 'chip' ? 'Ver caja' : open ? 'Cerrar caja' : register.session ? 'Ir a cajas' : register.userIds.length ? 'Abrir para el vendedor' : 'Ver caja'}
        </Link>
      )}
    </div>
  )
}
