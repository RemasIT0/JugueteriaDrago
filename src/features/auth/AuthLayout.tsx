import { motion, useReducedMotion } from 'framer-motion'
import { useEffect, useState, type ReactNode } from 'react'
import { SiDragonframe } from 'react-icons/si'
import clsx from 'clsx'
import { STORE } from '@/lib/config'
import { cloud } from '@/services/supabase'
import { IsoBoard, SQUARES } from '@/features/welcome/IsoBoard'

export function Logo({ className }: { className?: string }) {
  return (
    <span className={clsx('flex items-center gap-2.5 font-black tracking-tight', className)}>
      <span className="grid size-10 place-items-center logo-tile rounded-xl" aria-hidden>
        <SiDragonframe className="size-6" />
      </span>
      {STORE.name}
    </span>
  )
}

/** La ficha recorre el tablero de secciones en loop. */
function HoppingBoard() {
  const still = useReducedMotion()
  const [at, setAt] = useState(0)
  useEffect(() => {
    if (still) return
    const t = setInterval(() => setAt((s) => (s + 1) % SQUARES.length), 1700)
    return () => clearInterval(t)
  }, [still])
  return <IsoBoard at={at} delay={0.2} className="block w-full max-w-[44rem]" />
}

/** Marco de las pantallas de ingreso: panel animado con el dragón y el tablero, formulario a la derecha. */
export function AuthLayout({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const still = useReducedMotion()
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-rail p-10 text-white lg:flex">
        {/* Brasas subiendo */}
        {Array.from({ length: 14 }, (_, i) => (
          <motion.span
            key={i}
            aria-hidden
            className="absolute size-1.5 rounded-full bg-sol"
            style={{ left: `${(i * 41) % 100}%`, bottom: -8 }}
            animate={still ? undefined : { y: [0, -700], opacity: [0, 0.7, 0] }}
            transition={{ duration: 7 + (i % 4), repeat: Infinity, delay: i * 0.6, ease: 'easeOut' }}
          />
        ))}
        <Logo className="relative text-2xl" />

        <div className="relative flex flex-col gap-6">
          <p className="text-[clamp(2.4rem,3.9vw,4.2rem)] font-black leading-[0.96] tracking-[-0.035em]">
            Toda la juguetería,
            <span className="block">en un tablero.</span>
          </p>
          <HoppingBoard />
        </div>
        <p className="relative text-sm font-semibold text-rail-ink">{cloud ? 'Los datos se guardan en la nube y se comparten entre tus equipos.' : 'Los datos se guardan en este equipo.'}</p>
      </aside>

      <main className="flex flex-col items-center justify-center px-4 py-10 sm:px-8">
        <motion.div
          className="w-full max-w-sm"
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: 'spring', stiffness: 160, damping: 20, delay: 0.1 }}
        >
          <Logo className="mb-10 text-2xl lg:hidden" />
          <h1 className="text-3xl font-black tracking-tight">{title}</h1>
          {subtitle ? <p className="mb-8 mt-2 text-[0.9375rem] font-semibold text-ink-soft">{subtitle}</p> : <div className="mb-8" />}
          <motion.div initial="hidden" animate="show" variants={{ show: { transition: { staggerChildren: 0.07, delayChildren: 0.25 } } }}>
            {children}
          </motion.div>
        </motion.div>
      </main>
    </div>
  )
}
