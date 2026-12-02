import { motion, useInView, useReducedMotion } from 'framer-motion'
import { LuCheck as Check, LuMousePointer2 as Pointer, LuPause as Pause, LuPlay as Play, LuSearch as Search } from 'react-icons/lu'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { BOARD } from '@/lib/colors'
import type { BoardColor } from '@/types'
import { SCENES, type Block, type Scene } from './scenes'

const at = (v: string | string[] | undefined, step: number) => (Array.isArray(v) ? v[Math.min(step, v.length - 1)] : (v ?? ''))
const isOn = (a: number[] | undefined, step: number) => (a?.length ? a[Math.min(step, a.length - 1)] : undefined)
const BARS = [38, 62, 45, 80, 55, 96, 70]

function Piece({ b, step, focus, color }: { b: Block; step: number; focus: boolean; color: BoardColor }) {
  const visible = b.kind === 'check' || !b.from || step >= b.from
  const text = at(b.text, step)
  const value = at(b.value, step)
  const active = isOn(b.active, step)
  const tone = BOARD[b.color ?? color]
  const ring = focus && 'ring-2 ring-ink'
  const box = 'rounded-md text-2xs font-extrabold leading-none'
  let body
  if (b.kind === 'input')
    body = (
      <span className={clsx(box, 'flex h-6 items-center gap-1 border border-line bg-ground px-1.5', ring)}>
        <Search className="size-2.5 shrink-0 text-ink-soft" />
        <span className={clsx('truncate', !Array.isArray(b.text) || step === 0 ? 'text-ink-soft' : 'text-ink')}>{text}</span>
        {focus && <span className="h-3 w-px animate-pulse bg-ink" />}
      </span>
    )
  else if (b.kind === 'btn') body = <span className={clsx(box, 'grid h-7 place-items-center truncate px-2', b.color ? clsx(tone.fill, 'text-on-fill') : 'bg-ink text-ground', ring)}>{text}</span>
  else if (b.kind === 'stat')
    body = (
      <span className={clsx('flex flex-col gap-1 rounded-md p-1.5', tone.wash, tone.ink, ring)}>
        <span className="truncate text-2xs font-bold leading-none">{text}</span>
        <span className="num truncate text-sm font-black leading-none">{value}</span>
      </span>
    )
  else if (b.kind === 'bars')
    body = (
      <span className={clsx('flex h-14 items-end gap-1 rounded-md bg-sunken p-1.5', ring)}>
        {BARS.map((h, i) => (
          <motion.span key={i} className={clsx('flex-1 rounded-sm', tone.fill)} animate={{ height: `${focus ? h : h * 0.55}%` }} transition={{ delay: i * 0.04, duration: 0.45, ease: [0.16, 1, 0.3, 1] }} />
        ))}
      </span>
    )
  else if (b.kind === 'tabs')
    body = (
      <span className={clsx('flex gap-0.5 rounded-md bg-sunken p-0.5', ring)}>
        {b.items!.map((x, i) => (
          <span key={x} className={clsx(box, 'grid h-5 flex-1 place-items-center truncate px-1 transition-colors', active === i ? clsx(tone.fill, 'text-on-fill') : 'text-ink-soft')}>
            {x}
          </span>
        ))}
      </span>
    )
  else if (b.kind === 'tiles')
    body = (
      <span className={clsx('grid grid-cols-2 gap-1 rounded-md', ring)}>
        {b.items!.map((x, i) => (
          <span key={x} className={clsx(box, 'grid h-7 place-items-center truncate px-1', BOARD[(['sol', 'coral', 'turquesa', 'lila'] as const)[i % 4]].wash, BOARD[(['sol', 'coral', 'turquesa', 'lila'] as const)[i % 4]].ink)}>
            {x}
          </span>
        ))}
      </span>
    )
  else if (b.kind === 'check')
    body = (
      <span className={clsx(box, 'flex h-6 items-center gap-1.5 bg-sunken px-1.5', ring)}>
        <span className={clsx('grid size-3.5 shrink-0 place-items-center rounded-sm border', active ? clsx(tone.fill, 'border-transparent text-on-fill') : 'border-ink-soft')}>{active ? <Check className="size-2.5" strokeWidth={4} /> : null}</span>
        <span className="truncate">{text}</span>
      </span>
    )
  else if (b.kind === 'note') body = <span className={clsx(box, 'block truncate px-1.5 py-1.5', tone.wash, tone.ink, ring)}>{text}</span>
  else
    body = (
      <span className={clsx(box, 'flex h-6 items-center justify-between gap-1 bg-sunken px-1.5', ring)}>
        <span className="truncate">{text}</span>
        {value && <span className="num shrink-0 text-ink-soft">{value}</span>}
      </span>
    )
  return (
    <motion.span data-b={b.id} className="block min-w-0" initial={false} animate={visible ? { opacity: 1, y: 0 } : { opacity: 0, y: 6 }} transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}>
      {body}
    </motion.span>
  )
}

/** La maqueta de una pantalla en un paso dado. Es ilustración: el texto accesible va en la lista de pasos. */
export function MiniScreen({ scene, step = 0, pointer = true, className }: { scene: Scene; step?: number; pointer?: boolean; className?: string }) {
  const still = useReducedMotion()
  const stage = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const on = scene.steps[step]?.on

  useLayoutEffect(() => {
    const root = stage.current
    if (!root || !pointer) return
    const measure = () => {
      const el = root.querySelector<HTMLElement>(`[data-b="${on}"]`)
      // offset* ignora los transform de los contenedores (la tarjeta de la guía entra escalada).
      if (el) setPos({ x: el.offsetLeft + el.offsetWidth * 0.62, y: el.offsetTop + el.offsetHeight * 0.55 })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(root)
    return () => ro.disconnect()
  }, [on, pointer, scene])

  return (
    <div className={clsx('overflow-hidden rounded-xl bg-surface text-ink ring-1 ring-line', className)} aria-hidden>
      <div className={clsx('flex h-6 items-center gap-1.5 px-2 text-2xs font-black text-on-fill', BOARD[scene.color].fill)}>
        <span className="size-2.5 rounded-full bg-white ring-2 ring-[rgb(36_48_58/0.35)]" />
        <span className="truncate">{scene.title}</span>
      </div>
      <div ref={stage} className="relative grid min-h-[6.75rem] grid-cols-2 content-start gap-2 p-2">
        {scene.cols.map((col, i) => (
          <div key={i} className="flex min-w-0 flex-col gap-1.5">
            {col.map((x) => (
              <Piece key={x.id} b={x} step={step} focus={pointer && x.id === on} color={scene.color} />
            ))}
          </div>
        ))}
        {pointer && pos && (
          <motion.span className="pointer-events-none absolute left-0 top-0 z-10" initial={false} animate={pos} transition={still ? { duration: 0 } : { type: 'spring', stiffness: 170, damping: 22 }}>
            {!still && <motion.span key={step} className={clsx('absolute -left-2.5 -top-2.5 size-5 rounded-full', BOARD[scene.color].fill)} initial={{ scale: 0.3, opacity: 0 }} animate={{ scale: [0.3, 1, 1.5], opacity: [0, 0.6, 0] }} transition={{ delay: 0.45, duration: 0.5 }} />}
            <Pointer className="relative size-4 fill-ink text-surface" strokeWidth={1.5} />
          </motion.span>
        )}
      </div>
    </div>
  )
}

/**
 * Pantallita con sus pasos: se reproduce sola mientras está a la vista (con pausa) y cada paso se puede tocar.
 * Con «reducir movimiento» o play=false queda quieta y avanza solo al tocar los pasos.
 */
export function MiniGuide({ scene: key, play = true, dense = false }: { scene: string; play?: boolean; dense?: boolean }) {
  const scene = SCENES[key]
  const still = useReducedMotion()
  const root = useRef<HTMLDivElement>(null)
  const seen = useInView(root, { amount: 0.4 })
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(play)
  const running = playing && !still && seen
  const total = scene?.steps.length ?? 0
  useEffect(() => setStep(0), [key])
  useEffect(() => {
    if (!running || total < 2) return
    const t = setInterval(() => setStep((s) => (s + 1) % total), 2600)
    return () => clearInterval(t)
  }, [running, total, step])
  if (!scene) return null
  const tone = BOARD[scene.color]
  return (
    <div ref={root} className="flex flex-col gap-2">
      <div className="relative">
        <MiniScreen scene={scene} step={step} />
        {!still && (
          <button type="button" onClick={() => setPlaying((v) => !v)} aria-label={playing ? 'Pausar la demostración' : 'Ver la demostración'} className="absolute right-0 top-0 grid h-6 w-8 place-items-center text-on-fill">
            {playing ? <Pause className="size-3" fill="currentColor" aria-hidden /> : <Play className="size-3" fill="currentColor" aria-hidden />}
          </button>
        )}
      </div>
      <ol className="flex flex-col">
        {scene.steps.map((s, i) => (
          <li key={i}>
            <button
              type="button"
              onClick={() => (setStep(i), setPlaying(false))}
              aria-current={i === step ? 'step' : undefined}
              className={clsx('flex w-full items-start gap-2 rounded-lg px-1.5 text-left font-bold leading-snug transition-colors', dense ? 'py-1 text-xs' : 'py-1.5 text-sm', i === step ? clsx(tone.wash, tone.ink) : 'text-ink-soft hover:text-ink')}
            >
              <span className={clsx('num grid size-5 shrink-0 place-items-center rounded-md text-2xs font-black', i === step ? clsx(tone.fill, 'text-on-fill') : 'bg-line text-ink')}>{i + 1}</span>
              <span className="pt-0.5">{s.say}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}
