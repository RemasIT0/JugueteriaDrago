import { motion, useReducedMotion } from 'framer-motion'
import { LuClock, LuMapPin } from 'react-icons/lu'
import clsx from 'clsx'

/** Local de retiro ficticio de la demostración: es el que ve el cliente en la tienda. */
export const PICKUP = {
  address: 'Av. de los Dragones 1250, Centro',
  hours: 'Lunes a sábado, de 9 a 13 y de 17 a 21 h',
}

const BLOCKS = [
  [18, 16, 92, 52], [126, 16, 70, 52], [212, 16, 60, 40], [288, 16, 94, 52],
  [18, 140, 70, 84], [104, 140, 92, 40], [104, 196, 92, 28], [306, 156, 76, 68],
]

/** Plano ilustrado del barrio con el dragón marcando el local. */
export function StoreMap({ address, compact = false, className }: { address: string; compact?: boolean; className?: string }) {
  const reduce = useReducedMotion()
  return (
    <figure className={clsx('flex flex-col gap-3', className)}>
      <div className="organic relative overflow-hidden border-2 border-[rgb(var(--sw-rim))] bg-[rgb(var(--sw-ground))]">
        <svg viewBox="0 0 400 240" className={clsx('block w-full', compact && 'h-36')} preserveAspectRatio="xMidYMid slice" role="img" aria-label={`Plano: el local está en ${address}`}>
          {/* río y parque */}
          <path d="M-10 92 C 60 78, 110 112, 180 100 S 300 70, 410 96 L410 124 C 300 100, 250 132, 180 126 S 60 108, -10 120 Z" fill="rgb(40 70 84 / 0.55)" />
          <rect x="212" y="140" width="78" height="84" rx="10" fill="rgb(var(--sw-rim) / 0.55)" />
          {[[226, 170], [250, 158], [274, 176], [236, 204], [266, 210]].map(([x, y]) => (
            <path key={x + '-' + y} d={`M${x} ${y - 12} L${x + 8} ${y + 4} L${x - 8} ${y + 4} Z`} fill="rgb(var(--sw-moss) / 0.6)" />
          ))}
          {/* manzanas */}
          {BLOCKS.map(([x, y, w, h]) => (
            <rect key={x + '-' + y} x={x} y={y} width={w} height={h} rx="6" fill="rgb(var(--sw-raised))" stroke="rgb(var(--sw-line))" />
          ))}
          {/* puente y avenida */}
          <rect x="196" y="86" width="16" height="48" fill="rgb(var(--sw-line))" />
          <path d="M0 132 L400 132" stroke="rgb(var(--sw-sage) / 0.35)" strokeWidth="2" strokeDasharray="6 6" />
          <text x="20" y="128" fontSize="9" fontWeight="700" fill="rgb(var(--sw-sage))">Av. de los Dragones</text>
          <text x="226" y="234" fontSize="8" fontWeight="700" fill="rgb(var(--sw-sage) / 0.8)">Plaza del Fuego</text>
          {/* el dragón marca el local, sobre la avenida */}
          {!reduce && (
            <motion.circle cx="300" cy="132" r="10" fill="none" stroke="rgb(var(--sw-fire))" strokeWidth="2" animate={{ r: [6, 26], opacity: [0.9, 0] }} transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut' }} />
          )}
          <motion.g animate={reduce ? undefined : { y: [0, -5, 0] }} transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}>
            <path d="M292 116 L300 130 L308 116 Z" fill="rgb(var(--sw-fire))" />
            <image href="/favicon.svg" x="280" y="80" width="40" height="40" />
          </motion.g>
        </svg>
      </div>
      <figcaption className="flex flex-col gap-1 text-left">
        <span className="flex items-start gap-2 font-extrabold">
          <LuMapPin className="mt-0.5 size-5 shrink-0 text-[rgb(var(--sw-ember))]" aria-hidden /> {address}
        </span>
        <span className="flex items-start gap-2 text-sm font-semibold text-[rgb(var(--sw-sage))]">
          <LuClock className="mt-0.5 size-4 shrink-0" aria-hidden /> {PICKUP.hours}
        </span>
      </figcaption>
    </figure>
  )
}
