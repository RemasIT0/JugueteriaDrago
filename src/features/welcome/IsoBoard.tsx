import { motion, useReducedMotion } from 'framer-motion'
import { useEffect, useRef } from 'react'
import type { IconType } from 'react-icons'
import { LuBoxes, LuCalendarHeart, LuChartColumn, LuHouse, LuZap, LuReceipt, LuScanBarcode, LuShoppingBag, LuTag, LuTruck, LuUsers, LuWallet } from 'react-icons/lu'
import { SiDragonframe } from 'react-icons/si'
import clsx from 'clsx'
import type { BoardColor } from '@/types'

/** Las doce casillas del tablero: una por sección, en el orden en que un juguete pasa por el local. */
export const SQUARES: { to: string; label: string; color: BoardColor; Icon: IconType }[] = [
  { to: '/inicio', label: 'Inicio', color: 'sol', Icon: LuHouse },
  { to: '/compras', label: 'Compras', color: 'cielo', Icon: LuTruck },
  { to: '/carga', label: 'Cargar stock', color: 'sol', Icon: LuZap },
  { to: '/', label: 'Inventario', color: 'turquesa', Icon: LuBoxes },
  { to: '/descuentos', label: 'Promociones', color: 'coral', Icon: LuTag },
  { to: '/pedidos', label: 'Pedidos online', color: 'cielo', Icon: LuShoppingBag },
  { to: '/vender', label: 'Vender', color: 'hoja', Icon: LuScanBarcode },
  { to: '/caja', label: 'Caja', color: 'lila', Icon: LuWallet },
  { to: '/facturacion', label: 'Comprobantes', color: 'hoja', Icon: LuReceipt },
  { to: '/reportes', label: 'Reportes', color: 'cielo', Icon: LuChartColumn },
  { to: '/temporadas', label: 'Temporadas', color: 'coral', Icon: LuCalendarHeart },
  { to: '/usuarios', label: 'Usuarios', color: 'lila', Icon: LuUsers },
]

// Anillo de 4 × 4: sentido horario desde la esquina de adelante.
const RING: [number, number][] = [[3, 3], [2, 3], [1, 3], [0, 3], [0, 2], [0, 1], [0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2]]
const HEX: Record<BoardColor, string> = { sol: '#f6c945', coral: '#f07c6b', turquesa: '#3db4a8', lila: '#9c8ce8', hoja: '#7cc46b', cielo: '#5aa9e6' }
const W = 92
const H = 54
const THICK = 26
const iso = (c: number, r: number): [number, number] => [(c - r) * W, (c + r) * H]

/** Una ficha del tablero con espesor real: el mismo contorno apilado hacia abajo. */
function Slab({ size, hex, rx }: { size: number; hex: string; rx: number }) {
  const m = `matrix(${W / 100} ${H / 100} ${-W / 100} ${H / 100} 0 `
  const s = size * 100 - 10
  return (
    <>
      {Array.from({ length: 9 }, (_, i) => (
        <rect key={i} x={5} y={5} width={s} height={s} rx={rx} transform={`${m}${THICK - i * (THICK / 9)})`} style={{ fill: `color-mix(in srgb, ${hex} 58%, #06181c)` }} />
      ))}
      <rect className="iso-top" x={5} y={5} width={s} height={s} rx={rx} transform={`${m}0)`} fill={hex} />
    </>
  )
}

/**
 * El tablero de la juguetería en perspectiva: las casillas caen una por una y la ficha va de sección en sección.
 * Con onPick cada casilla es un botón; sin él es decorativo.
 */
export function IsoBoard({ at, onPick, delay = 0, className }: { at: number; onPick?: (i: number) => void; delay?: number; className?: string }) {
  const still = useReducedMotion()
  const prev = useRef(at)
  const spot = (i: number) => {
    const [x, y] = iso(RING[i][0] + 0.5, RING[i][1] + 0.5)
    return { x, y: y + 8 }
  }
  const from = spot(prev.current)
  const to = spot(at)
  useEffect(() => void (prev.current = at), [at])
  const drop = (order: number) =>
    still ? { initial: false as const } : { initial: { y: -420, opacity: 0 }, animate: { y: 0, opacity: 1 }, transition: { delay: delay + order * 0.07, type: 'spring' as const, stiffness: 190, damping: 19, opacity: { delay: delay + order * 0.07, duration: 0.15 } } }
  const order = RING.map(([c, r], i) => ({ i, c, r })).sort((a, b) => a.c + a.r - (b.c + b.r))

  const square = ({ i, c, r }: { i: number; c: number; r: number }) => {
    const s = SQUARES[i]
    const [x, y] = iso(c, r)
    return (
      <g key={s.to} transform={`translate(${x} ${y})`}>
        <motion.g {...drop(i)}>
          <motion.g
            initial={false}
            animate={{ y: i === at ? 8 : 0 }}
            transition={still ? { duration: 0 } : { type: 'spring', stiffness: 500, damping: 18, delay: i === at ? 0.36 : 0 }}
            {...(onPick && {
              role: 'button',
              tabIndex: 0,
              'aria-label': `Ver ${s.label}`,
              'aria-pressed': i === at,
              onClick: () => onPick(i),
              onKeyDown: (e: React.KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onPick(i)),
            })}
            className={clsx(onPick && 'iso-square cursor-pointer outline-none')}
          >
            <Slab size={1} hex={HEX[s.color]} rx={18} />
            <g transform={`matrix(${W / 100} ${H / 100} ${-W / 100} ${H / 100} 0 0) translate(26 26) rotate(-45 24 24)`} color="#24303a" opacity={i === at ? 0 : 1}>
              <s.Icon size={48} strokeWidth={2.4} />
            </g>
          </motion.g>
        </motion.g>
      </g>
    )
  }

  const [cx, cy] = iso(1, 1)
  return (
    <svg viewBox={`${-4 * W - 6} -70 ${8 * W + 12} ${8 * H + THICK + 84}`} className={clsx('overflow-visible', className)} {...(onPick ? { role: 'group', 'aria-label': 'Tablero del sistema' } : { 'aria-hidden': true })}>
      {order.filter((o) => o.c + o.r < 3).map(square)}
      <g transform={`translate(${cx} ${cy})`}>
        <motion.g {...drop(13)}>
          <Slab size={2} hex="#d8493a" rx={34} />
          <g transform={`matrix(${W / 100} ${H / 100} ${-W / 100} ${H / 100} 0 0) translate(38 38) rotate(-45 62 62)`} color="#fff3d6">
            <SiDragonframe size={124} />
          </g>
        </motion.g>
      </g>
      {order.filter((o) => o.c + o.r >= 3).map(square)}
      {/* La ficha */}
      <motion.g pointerEvents="none" {...drop(16)}>
        <motion.g
          key={still ? 'still' : at}
          initial={still ? false : { x: from.x, y: from.y }}
          animate={still ? { x: to.x, y: to.y } : { x: to.x, y: from === to ? to.y : [from.y, Math.min(from.y, to.y) - 74, to.y] }}
          transition={still ? { duration: 0 } : { duration: 0.46, x: { duration: 0.46, ease: 'linear' }, y: { duration: 0.46, times: [0, 0.48, 1], ease: ['easeOut', 'easeIn'] } }}
        >
          <ellipse cy={3} rx={30} ry={17} fill="#06181c" opacity={0.28} />
          <path d="M-25 -2 C-25 -16 -11 -22 -9 -44 L9 -44 C11 -22 25 -16 25 -2 C25 13 -25 13 -25 -2 Z" fill="#24303a" stroke="#fff" strokeWidth={4} strokeLinejoin="round" />
          <circle cy={-58} r={20} fill="#24303a" stroke="#fff" strokeWidth={4} />
        </motion.g>
      </motion.g>
    </svg>
  )
}
