import { AnimatePresence, motion, useInView, useMotionValueEvent, useReducedMotion, useScroll, useTransform, type MotionValue } from 'framer-motion'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  LuArrowDown as ArrowDown,
  LuArrowRight as ArrowRight,
  LuLogIn as LogIn,
  LuPlus as Plus,
  LuRotateCcw as Replay,
  LuSendHorizontal as Send,
  LuSettings2 as Settings,
  LuSparkles as Sparkles,
  LuStore as Store,
} from 'react-icons/lu'
import { SiDragonframe } from 'react-icons/si'
import { create } from 'zustand'
import clsx from 'clsx'
import { NAV, navFor } from '@/components/layout/nav'
import { Logo } from '@/features/auth/AuthLayout'
import { BOARD } from '@/lib/colors'
import { STORE } from '@/lib/config'
import { cloud } from '@/services/supabase'
import type { BoardColor } from '@/types'

/** La presentación se muestra cada vez que se abre el sistema; desde el ingreso se puede volver a ella. */
/** La presentación no se abre sola: el ingreso va primero. Se abre desde el ingreso o desde Ayuda. */
export const useWelcome = create<{ open: boolean; show: () => void; close: () => void }>((set) => ({
  open: false,
  show: () => (set({ open: true }), window.scrollTo(0, 0)),
  close: () => (set({ open: false }), window.scrollTo(0, 0)),
}))

/* La página tiene su propia paleta fija (petróleo del menú + casillas), igual en tema claro y oscuro. */
const C = {
  deep: 'bg-[#0d2a31]',
  mid: 'bg-[#123740]',
  ink: 'text-[#eef4f2]',
  soft: 'text-[#a9c6c1]',
  line: 'border-[#24525c]',
}

type Spot = { x: number; y: number; title: string; text: string }
type Stop = { to: string; color: BoardColor; label: string; lead: string; shot: string; spots: Spot[] }

/** Recorrido por el panel: capturas reales con puntos sobre lo importante (posiciones en % de la captura). */
const TOUR: Stop[] = [
  {
    to: '/inicio',
    color: 'sol',
    label: 'Inicio',
    lead: 'Lo primero que ves al entrar: cómo viene el día y qué necesita tu atención.',
    shot: 'inicio',
    spots: [
      { x: 9, y: 11.5, title: 'El menú es un tablero', text: 'Cada sección tiene su color. La ficha blanca marca dónde estás.' },
      { x: 20, y: 13.2, title: 'Vendido hoy', text: 'El total del día, cuántas ventas y el ticket promedio, al momento.' },
      { x: 87.6, y: 5.6, title: 'Nueva venta', text: 'Un toque y estás en el mostrador, listo para escanear.' },
      { x: 20, y: 29.8, title: 'Temporadas', text: 'Te avisa con tiempo qué pedir antes de Navidad, Reyes o el Día de las Infancias.' },
      { x: 20, y: 37.8, title: 'Por retirar', text: 'Quién viene hoy a buscar su reserva, con su código y cuánto paga.' },
      { x: 59.8, y: 37.8, title: 'Para reponer', text: 'Los juguetes que se están acabando, del más urgente al menos.' },
    ],
  },
  {
    to: '/vender',
    color: 'hoja',
    label: 'Vender',
    lead: 'El mostrador: escaneas, el juguete cae en el ticket y cobras con comprobante.',
    shot: 'vender',
    spots: [
      { x: 21.4, y: 14.7, title: 'Escanea o escribe', text: 'Con el lector de códigos no hace falta tocar nada: el producto se suma solo.' },
      { x: 21.2, y: 34.1, title: 'Los más vendidos, a mano', text: 'Antes de buscar ya tienes los juguetes que más salen. Un toque y van al ticket.' },
      { x: 69, y: 12.8, title: 'El ticket', text: 'Cantidades, cupón y total, siempre a la vista.' },
      { x: 70.1, y: 64.9, title: 'Cómo paga', text: 'Efectivo, débito, crédito, transferencia o Mercado Pago. Con efectivo te calcula el vuelto.' },
      { x: 70.3, y: 91.2, title: 'Cobrar', text: 'Descuenta el stock y emite la factura A, B o el comprobante X.' },
    ],
  },
  {
    to: '/pedidos',
    color: 'cielo',
    label: 'Pedidos online',
    lead: 'Las reservas de la tienda online llegan acá. El cliente paga cuando viene a buscarlas.',
    shot: 'pedidos',
    spots: [
      { x: 21, y: 16.4, title: 'Por retirar', text: 'Las reservas que esperan al cliente. El número rojo del menú te avisa cuántas hay.' },
      { x: 44.2, y: 16.4, title: 'Búsqueda rápida', text: 'Por el código que tiene el cliente (R-0001), su nombre o su DNI.' },
      { x: 20, y: 25.8, title: 'Cada reserva', text: 'Quién es, qué se lleva y cuánto paga. Toca «Retiró y pagó» y se convierte en venta.' },
      { x: 96, y: 26, title: 'Vencimiento', text: 'Si no viene a tiempo, la reserva vence sola y el stock vuelve a estar disponible.' },
    ],
  },
  {
    to: '/carga',
    color: 'sol',
    label: 'Cargar productos',
    lead: 'Llegó mercadería: cada juguete guardado avanza una casilla del lote.',
    shot: 'carga',
    spots: [
      { x: 67.2, y: 5.3, title: 'Tres formas de cargar', text: 'De a uno escaneando, pegando una lista o subiendo un Excel.' },
      { x: 21.4, y: 53, title: 'El código de barras', text: 'Si el juguete ya existe, se suma al stock. Si es nuevo, completas nombre y precio.' },
      { x: 38.5, y: 47.8, title: 'Con la cámara', text: 'Sin lector, el celular escanea el código.' },
      { x: 21.4, y: 65.2, title: 'Categoría con un toque', text: 'También con el teclado: Alt + 1, Alt + 2…' },
      { x: 21.7, y: 87.1, title: 'Guardar y siguiente', text: 'Ctrl + Enter y sigues con el próximo, sin soltar el lector.' },
    ],
  },
  {
    to: '/',
    color: 'turquesa',
    label: 'Inventario',
    lead: 'Todos los juguetes con su stock, precio y costo. Los que se acaban, marcados.',
    shot: 'inventario',
    spots: [
      { x: 21.1, y: 14.2, title: 'Buscar', text: 'Por nombre, código o marca.' },
      { x: 75.9, y: 14.7, title: 'Stock bajo, medio, alto', text: 'Toca «Bajo» y ves solo lo que hay que reponer.' },
      { x: 21.1, y: 20.9, title: 'Filtros', text: 'Por categoría o por temporada (Navidad, Reyes, Día de las Infancias).' },
      { x: 20, y: 40, title: 'Cada juguete', text: 'Tócalo para cambiar el precio, la foto o ver su historial de movimientos.' },
      { x: 70.4, y: 4.9, title: 'Aumentar precios', text: 'Sube los precios de una categoría entera en un paso.' },
    ],
  },
  {
    to: '/caja',
    color: 'lila',
    label: 'Caja',
    lead: 'Al terminar el turno cuentas el efectivo y el sistema te dice cuánto debería haber.',
    shot: 'caja',
    spots: [
      { x: 20, y: 14.7, title: 'El turno', text: 'Lo que entró por cada medio de pago desde el último cierre.' },
      { x: 61, y: 43.8, title: 'Lo que contaste', text: 'Escribes el efectivo del cajón. Si hay diferencia, se ve antes de cerrar.' },
      { x: 61, y: 70, title: 'Cerrar caja', text: 'Queda registrado quién cerró, cuándo y con qué diferencia.' },
      { x: 20, y: 79.8, title: 'Cierres anteriores', text: 'El historial, para revisar cualquier día.' },
    ],
  },
  {
    to: '/reportes',
    color: 'cielo',
    label: 'Reportes',
    lead: 'Cuánto se vendió, cuánto se ganó y qué juguetes conviene volver a comprar.',
    shot: 'reportes',
    spots: [
      { x: 20, y: 12.4, title: 'Elige el período', text: 'Este mes, el pasado, el año o las fechas que quieras.' },
      { x: 20, y: 22.2, title: 'Los números clave', text: 'Ventas, unidades y ticket promedio de un vistazo.' },
      { x: 20, y: 37, title: 'Ventas por día', text: 'Para ver qué días se mueve más el local. Con «Ver tabla», los números exactos.' },
      { x: 20, y: 82, title: 'Ganancias', text: 'Ventas, IVA, costo y lo que realmente queda, comparado con el período anterior.' },
    ],
  },
]

/** El recorrido de un juguete por el local: una secuencia real, por eso va en casillas numeradas. */
const DAY: { color: BoardColor; title: string; where: string }[] = [
  { color: 'sol', title: 'Llega la caja de mercadería', where: 'Cargar productos' },
  { color: 'turquesa', title: 'Los juguetes quedan en stock', where: 'Inventario' },
  { color: 'coral', title: 'Aparecen solos en la tienda online', where: 'Tienda' },
  { color: 'cielo', title: 'Un cliente reserva desde su casa', where: 'Pedidos online' },
  { color: 'hoja', title: 'Viene, paga y se lo lleva', where: 'Vender' },
  { color: 'lila', title: 'Cierras la caja y ves lo ganado', where: 'Caja y Reportes' },
]

const FAQ = [
  { q: '¿Necesito instalar algo?', a: 'No. Se abre desde el navegador en la computadora del local o en el celular, y se puede agregar a la pantalla de inicio como una app.' },
  { q: '¿Y si se corta internet?', a: 'La versión conectada necesita internet: si se corta, te avisa y no registra ninguna venta a medias. Para trabajar sin conexión existe la versión de escritorio que guarda todo en esa computadora, pero sus datos no se comparten con las demás ni con la tienda online.' },
  { q: '¿El vendedor ve cuánto gano?', a: 'No. Cada cuenta ve solo lo que su rol permite: los costos, las ganancias y la caja son del dueño.' },
  { q: '¿Me perdí, cómo sigo?', a: 'Adentro tienes «Recorrer el sistema», que te lleva por cada pantalla, y el asistente, al que le puedes preguntar con tus palabras.' },
]

/** Presentación del sistema: qué es y cómo se usa, antes de ingresar. */
export default function WelcomePage({ setup, inApp = false }: { setup: boolean; inApp?: boolean }) {
  const close = useWelcome((s) => s.close)
  const [stop, setStop] = useState(0)

  const enter = (big?: boolean) => (
    <button
      onClick={close}
      className={clsx(
        'inline-flex items-center gap-2.5 rounded-2xl bg-sol font-black text-[#24303a] shadow-[0_6px_0_rgb(122_87_0/0.55)] transition-transform hover:-translate-y-0.5 active:translate-y-1 active:shadow-none',
        big ? 'h-16 px-8 text-xl' : 'h-14 px-7 text-lg',
      )}
    >
      {setup ? <Settings className="size-5" strokeWidth={2.5} aria-hidden /> : <LogIn className="size-5" strokeWidth={2.5} aria-hidden />}
      {inApp ? 'Volver al sistema' : setup ? 'Configurar la tienda' : 'Ingresar al sistema'}
    </button>
  )

  return (
    <div className={clsx('min-h-dvh overflow-x-clip', C.deep, C.ink)}>
      <Intro />
      <Hero setup={setup} enter={enter()} close={close} />
      <Statement />
      <Tour stop={stop} setStop={setStop} />
      <Day />
      <Phones />
      <AssistantDemo />
      <Roles />
      <Faq />
      <Final setup={setup} enter={enter(true)} />
    </div>
  )
}

/* ───────────────────────── Entrada ───────────────────────── */

let introShown = false

/** Entrada al abrir: el tablero se dibuja a mano alzada, la ficha cae y el telón sube. Una vez por apertura. */
function Intro() {
  const still = useReducedMotion()
  const [on, setOn] = useState(!introShown && !still)
  useEffect(() => {
    if (!on) return
    introShown = true
    const t = setTimeout(() => setOn(false), 2300)
    const skip = () => setOn(false)
    window.addEventListener('keydown', skip)
    return () => (clearTimeout(t), window.removeEventListener('keydown', skip))
  }, [on])
  // Casillas del tablero en zigzag, como el logo del ingreso.
  const squares = [
    [0, 0], [64, 0], [128, 0], [192, 0],
    [192, 64], [128, 64], [64, 64], [0, 64],
  ]
  const colors = ['#f6c945', '#f07c6b', '#3db4a8', '#9c8ce8', '#7cc46b', '#5aa9e6', '#5aa9e6', '#f6c945']
  return (
    <AnimatePresence>
      {on && (
        <motion.div
          key="intro"
          className="fixed inset-0 z-[80] grid cursor-pointer place-items-center bg-[#06181c]"
          onClick={() => setOn(false)}
          exit={{ clipPath: 'inset(0 0 100% 0)' }}
          transition={{ duration: 0.75, ease: [0.76, 0, 0.24, 1] }}
          aria-hidden
        >
          <div className="flex flex-col items-center gap-8">
            <svg viewBox="-8 -8 264 136" className="w-64 overflow-visible sm:w-80">
              {squares.map(([x, y], i) => (
                <g key={i}>
                  <motion.rect
                    x={x}
                    y={y}
                    width={56}
                    height={56}
                    rx={14}
                    fill={colors[i]}
                    initial={{ fillOpacity: 0 }}
                    animate={{ fillOpacity: 1 }}
                    transition={{ delay: 0.9 + i * 0.06, duration: 0.3 }}
                  />
                  <motion.rect
                    x={x}
                    y={y}
                    width={56}
                    height={56}
                    rx={14}
                    fill="none"
                    stroke="#eef4f2"
                    strokeWidth={2}
                    initial={{ pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ delay: i * 0.08, duration: 0.6, ease: 'easeInOut' }}
                  />
                </g>
              ))}
              <motion.circle
                cx={28}
                cy={28}
                r={11}
                fill="#24303a"
                stroke="#fff"
                strokeWidth={4}
                initial={{ y: -90, opacity: 0 }}
                animate={{ y: [-90, 0, -14, 0], opacity: 1, x: [0, 0, 0, 0] }}
                transition={{ delay: 1.25, duration: 0.6, times: [0, 0.55, 0.78, 1] }}
              />
            </svg>
            <motion.p
              className="text-2xl font-black tracking-tight text-[#eef4f2]"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 1.4, duration: 0.4 }}
            >
              {STORE.name}
            </motion.p>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/* ───────────────────────── Piezas de animación ───────────────────────── */

const EASE = [0.76, 0, 0.24, 1] as const

/** Texto que sube detrás de una máscara, línea por línea (como un telón). */
function Lines({ lines, delay = 0, className, id, as: Tag = 'h2', inView = true }: { lines: string[]; delay?: number; className?: string; id?: string; as?: 'h1' | 'h2'; inView?: boolean }) {
  const still = useReducedMotion()
  // Se observa la máscara (que está a la vista), no el texto escondido debajo de ella.
  const trigger = inView ? { whileInView: 'show', viewport: { once: true, amount: 0.5 } } : { animate: 'show' }
  return (
    <Tag className={className} id={id}>
      {lines.map((l, i) => (
        <motion.span key={i} className="block overflow-hidden pb-[0.08em]" initial={still ? false : 'hidden'} {...trigger}>
          <motion.span
            className="block"
            variants={{ hidden: { y: '110%' }, show: { y: '0%' } }}
            transition={{ duration: 0.9, ease: EASE, delay: delay + i * 0.09 }}
          >
            {l}
          </motion.span>
        </motion.span>
      ))}
    </Tag>
  )
}

/** Sello circular con texto que gira, como un botón de reproducir. */
function Badge({ text, href, className }: { text: string; href: string; className?: string }) {
  const still = useReducedMotion()
  const ring = `${text} · ${text} · `
  return (
    <a href={href} className={clsx('group relative grid size-32 place-items-center rounded-full bg-sol text-[#24303a] shadow-[0_20px_40px_-12px_rgb(0_0_0/0.6)] transition-transform hover:scale-105 sm:size-36', className)}>
      <motion.svg
        viewBox="0 0 100 100"
        className="absolute inset-0 size-full"
        animate={still ? undefined : { rotate: 360 }}
        transition={{ duration: 16, repeat: Infinity, ease: 'linear' }}
        aria-hidden
      >
        <defs>
          <path id="badge-circle" d="M50,50 m-37,0 a37,37 0 1,1 74,0 a37,37 0 1,1 -74,0" />
        </defs>
        <text className="fill-current text-[9.4px] font-black tracking-[0.06em]">
          <textPath href="#badge-circle">{ring}</textPath>
        </text>
      </motion.svg>
      <ArrowDown className="relative size-7 transition-transform group-hover:translate-y-1" strokeWidth={2.5} aria-hidden />
      <span className="sr-only">{text}</span>
    </a>
  )
}

/* ───────────────────────── Portada ───────────────────────── */

function Hero({ setup, enter, close }: { setup: boolean; enter: ReactNode; close: () => void }) {
  const still = useReducedMotion()
  const after = introShown || still ? 0.15 : 2.6 // la portada entra cuando sube el telón
  const reel = useRef<HTMLDivElement>(null)
  const { scrollYProgress } = useScroll({ target: reel, offset: ['start end', 'start 0.15'] })
  const scale = useTransform(scrollYProgress, [0, 1], [0.78, 1])
  const radius = useTransform(scrollYProgress, [0, 1], [48, 20])
  const lift = useTransform(scrollYProgress, [0, 1], [80, 0])

  return (
    <header className="relative isolate">
      <div aria-hidden className="pointer-events-none absolute -right-40 top-0 -z-10 size-[46rem] rounded-full bg-[radial-gradient(closest-side,rgb(240_124_107/0.22),transparent)]" />
      <div aria-hidden className="pointer-events-none absolute -left-60 top-60 -z-10 size-[40rem] rounded-full bg-[radial-gradient(closest-side,rgb(61_180_168/0.16),transparent)]" />
      <Embers />

      <div className="mx-auto max-w-7xl px-4 sm:px-8">
        <nav className="flex items-center justify-between gap-4 pb-5 pt-6">
          <Logo className="text-xl" />
          <div className="flex items-center gap-1">
            <a href="/tienda" target="_blank" rel="noreferrer" className={clsx('hidden h-10 items-center rounded-xl px-4 text-sm font-extrabold transition-colors hover:bg-white/10 hover:text-white sm:inline-flex', C.soft)}>
              Ver la tienda online
            </a>
            <button onClick={close} className="h-10 rounded-xl bg-white/10 px-4 text-sm font-extrabold text-white transition-colors hover:bg-white/20">
              {setup ? 'Saltar presentación' : 'Ingresar'}
            </button>
          </div>
        </nav>
        {/* La línea del encabezado se traza de punta a punta */}
        <motion.div
          aria-hidden
          className="h-px origin-left bg-white/25"
          initial={still ? false : { scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ duration: 1.2, ease: EASE, delay: after - 0.1 }}
        />

        <div className="flex flex-col items-center gap-9 pb-16 pt-16 text-center sm:pt-24">
          <Lines
            as="h1"
            inView={false}
            delay={after}
            lines={['Toda la juguetería,', 'en un tablero.']}
            className="text-[3rem] font-black leading-[0.95] tracking-[-0.035em] sm:text-7xl xl:text-[6.5rem]"
          />
          <motion.div
            initial={still ? false : { opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: after + 0.45, duration: 0.6, ease: EASE }}
            className="flex flex-wrap items-center justify-center gap-3"
          >
            {enter}
          </motion.div>
        </div>
      </div>

      {/* La captura crece al bajar, como un video de presentación */}
      <div ref={reel} className="relative mx-auto max-w-7xl px-4 pb-24 sm:px-8">
        <motion.div style={still ? undefined : { scale, y: lift }} className="relative origin-top">
          <motion.div style={still ? undefined : { borderRadius: radius }} className="overflow-hidden border-[8px] border-[#06181c] bg-[#06181c] shadow-[0_60px_120px_-40px_rgb(0_0_0/0.85)]">
            <BrowserBar path="/inicio" />
            <img src="/presentacion/inicio.webp" alt="La pantalla de Inicio del sistema: lo vendido hoy, las reservas por retirar y lo que hay que reponer" width={1440} height={900} className="block aspect-[16/10] w-full rounded-md object-cover object-top" />
          </motion.div>
          <Badge text="Recorre el panel" href="#recorrido" className="absolute -bottom-12 left-1/2 -translate-x-1/2 sm:-bottom-14" />
        </motion.div>
      </div>
    </header>
  )
}

function Embers() {
  const still = useReducedMotion()
  if (still) return null
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      {Array.from({ length: 18 }, (_, i) => (
        <motion.span
          key={i}
          className={clsx('absolute size-1.5 rounded-full', i % 3 ? 'bg-sol' : 'bg-coral')}
          style={{ left: `${(i * 37 + 7) % 100}%`, bottom: -10 }}
          animate={{ y: [0, -760], opacity: [0, 0.75, 0] }}
          transition={{ duration: 8 + (i % 5), repeat: Infinity, delay: i * 0.55, ease: 'easeOut' }}
        />
      ))}
    </div>
  )
}

/* ───────────────────────── Qué es ───────────────────────── */

/** Palabras que llegan desordenadas y se acomodan mientras bajas; las clave llevan el color de su casilla. */
const STATEMENT: [string, BoardColor?][] = [
  [STORE.name], ['junta'], ['el'], ['stock,', 'turquesa'], ['el'], ['mostrador,', 'hoja'], ['las'], ['reservas', 'cielo'], ['online'], ['y'], ['la'], ['caja', 'lila'],
  ['en'], ['un'], ['solo'], ['tablero.', 'sol'], ['Cada'], ['sección'], ['es'], ['una'], ['casilla'], ['de'], ['color:'], ['siempre'], ['sabes'], ['dónde'], ['estás'], ['y'], ['qué'], ['sigue.'],
]

function Statement() {
  const ref = useRef<HTMLDivElement>(null)
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start 0.95', 'center 0.55'] })
  const still = useReducedMotion()
  return (
    <section aria-label="Qué es" className="mx-auto max-w-6xl px-4 pb-28 pt-36 sm:px-8 sm:pt-44">
      <div ref={ref}>
        <p className="text-center text-[1.9rem] font-extrabold leading-[1.3] tracking-[-0.02em] sm:text-5xl sm:leading-[1.25]">
          {STATEMENT.map(([w, c], i) => (
            <Word key={i} i={i} word={w} color={c} progress={scrollYProgress} still={!!still} />
          ))}
        </p>
      </div>
    </section>
  )
}

function Word({ i, word, color, progress, still }: { i: number; word: string; color?: BoardColor; progress: MotionValue<number>; still: boolean }) {
  // Desorden fijo por palabra (no al azar en cada render)
  const k = window.innerWidth < 640 ? 0.35 : 1 // en el celular el desorden es menor
  const r = (n: number) => Math.sin(i * 12.9898 + n * 78.233) * 0.5 * k
  const x = useTransform(progress, [0, 1], [r(1) * 420, 0])
  const y = useTransform(progress, [0, 1], [r(2) * 260 - 60, 0])
  const rotate = useTransform(progress, [0, 1], [r(3) * 70, 0])
  const opacity = useTransform(progress, [0, 0.85], [0.12, 1])
  return (
    <>
      <motion.span
        style={still ? undefined : { x, y, rotate, opacity }}
        className={clsx('inline-block', color ? clsx('font-black', TEXT[color]) : 'text-[#eef4f2]')}
      >
        {word}
      </motion.span>{' '}
    </>
  )
}

/** Tonos claros de cada casilla para leerse sobre el petróleo. */
const TEXT: Record<BoardColor, string> = {
  sol: 'text-sol',
  coral: 'text-coral',
  turquesa: 'text-turquesa',
  lila: 'text-lila',
  hoja: 'text-hoja',
  cielo: 'text-cielo',
}

/* ───────────────────────── Recorrido con capturas ───────────────────────── */

function Tour({ stop, setStop }: { stop: number; setStop: (i: number) => void }) {
  const s = TOUR[stop]
  const [spot, setSpot] = useState<number | null>(null)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  useEffect(() => setSpot(null), [stop])
  useEffect(() => TOUR.forEach((t) => void (new Image().src = `/presentacion/${t.shot}.webp`)), [])

  const key = (e: React.KeyboardEvent, i: number) => {
    const n = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
    if (!n) return
    e.preventDefault()
    const next = (i + n + TOUR.length) % TOUR.length
    setStop(next)
    tabs.current[next]?.focus()
  }

  return (
    <section id="recorrido" aria-labelledby="recorrido-t" className={clsx('scroll-mt-4 border-y', C.mid, C.line)}>
      <div className="mx-auto max-w-7xl px-4 py-20 sm:px-8 lg:py-28">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-2xl">
            <Lines lines={['Recorre el panel']} className="text-[2.6rem] leading-[1] font-black tracking-[-0.02em] sm:text-6xl" id="recorrido-t" />
            <p className={clsx('mt-4 text-lg font-semibold', C.soft)}>Son las pantallas reales del sistema. Elige una sección y toca los números para ver para qué sirve cada parte.</p>
          </div>
        </div>

        <div className="mt-12 grid gap-8 lg:grid-cols-[14.5rem_minmax(0,1fr)] lg:gap-10">
          {/* Casillas: en celular se deslizan de costado */}
          <div role="tablist" aria-label="Secciones" aria-orientation="vertical" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
            {TOUR.map((t, i) => (
              <button
                key={t.to}
                ref={(el) => {
                  tabs.current[i] = el
                }}
                role="tab"
                id={`tab-${i}`}
                aria-selected={stop === i}
                aria-controls="tour-panel"
                tabIndex={stop === i ? 0 : -1}
                onClick={() => setStop(i)}
                onKeyDown={(e) => key(e, i)}
                className={clsx(
                  'relative flex shrink-0 items-center gap-3 rounded-2xl py-2.5 pl-2.5 pr-4 text-left font-black transition-colors lg:pr-3',
                  stop === i ? 'bg-white/10 text-white' : clsx(C.soft, 'hover:bg-white/5 hover:text-white'),
                )}
              >
                <span className={clsx('grid size-10 shrink-0 place-items-center rounded-xl', BOARD[t.color].fill)}>
                  {stop === i && <motion.span layoutId="tour-pawn" aria-hidden className="size-4 rounded-full bg-[#24303a] ring-2 ring-white" transition={{ type: 'spring', stiffness: 500, damping: 26 }} />}
                </span>
                <span className="whitespace-nowrap">{t.label}</span>
              </button>
            ))}
          </div>

          <div id="tour-panel" role="tabpanel" aria-labelledby={`tab-${stop}`} className="flex min-w-0 flex-col gap-8">
            <div className="min-w-0">
              <AnimatePresence mode="wait" initial={false}>
                <motion.p
                  key={s.to}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                  className="mb-5 text-xl font-extrabold leading-snug sm:text-2xl"
                >
                  {s.lead}
                </motion.p>
              </AnimatePresence>
              <div className="relative">
                <div className="overflow-hidden rounded-[1.1rem] border-[7px] border-[#06181c] bg-[#06181c] shadow-[0_40px_80px_-30px_rgb(0_0_0/0.7)]">
                  <BrowserBar path={s.to} />
                  <div className="relative aspect-[16/10]">
                    <AnimatePresence initial={false}>
                      <motion.img
                        key={s.shot}
                        src={`/presentacion/${s.shot}.webp`}
                        alt={`Pantalla de ${s.label}`}
                        initial={{ opacity: 0, scale: 1.015 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.35 }}
                        className="absolute inset-0 size-full rounded-md object-cover object-top"
                      />
                    </AnimatePresence>
                    {s.spots.map((p, i) => (
                      <HotSpot key={`${s.to}-${i}`} n={i + 1} spot={p} active={spot === i} onEnter={() => setSpot(i)} onLeave={() => setSpot(null)} delay={0.25 + i * 0.07} />
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <ol className="grid gap-1 sm:grid-cols-2 xl:grid-cols-3" aria-label={`Partes de ${s.label}`}>
              {s.spots.map((p, i) => (
                <motion.li key={`${s.to}-${i}`} initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.1 + i * 0.05 }}>
                  <button
                    onMouseEnter={() => setSpot(i)}
                    onMouseLeave={() => setSpot(null)}
                    onFocus={() => setSpot(i)}
                    onBlur={() => setSpot(null)}
                    onClick={() => setSpot(spot === i ? null : i)}
                    className={clsx('flex w-full gap-3 rounded-2xl p-3 text-left transition-colors', spot === i ? 'bg-white/10' : 'hover:bg-white/5')}
                  >
                    <span className={clsx('num grid size-7 shrink-0 place-items-center rounded-lg text-sm font-black text-[#24303a]', BOARD[s.color].fill)}>{i + 1}</span>
                    <span>
                      <span className="block font-black">{p.title}</span>
                      <span className={clsx('mt-0.5 block text-sm font-semibold leading-relaxed', C.soft)}>{p.text}</span>
                    </span>
                  </button>
                </motion.li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </section>
  )
}

function HotSpot({ n, spot, active, onEnter, onLeave, delay }: { n: number; spot: Spot; active: boolean; onEnter: () => void; onLeave: () => void; delay: number }) {
  const still = useReducedMotion()
  const right = spot.x > 62
  const below = spot.y < 22
  return (
    <motion.div
      className={clsx('absolute -translate-x-1/2 -translate-y-1/2', active ? 'z-30' : 'z-10')}
      style={{ left: `${Math.min(96, Math.max(2.5, spot.x - 1.7))}%`, top: `${Math.min(92, Math.max(4, spot.y - 2.6))}%` }}
      initial={{ scale: 0 }}
      animate={{ scale: 1 }}
      transition={{ delay, type: 'spring', stiffness: 500, damping: 20 }}
    >
      <button
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onFocus={onEnter}
        onBlur={onLeave}
        aria-label={`${n}. ${spot.title}`}
        className={clsx(
          'relative grid size-5 place-items-center rounded-full bg-coral text-[10px] font-black text-white ring-2 ring-white shadow-[0_4px_12px_rgb(0_0_0/0.35)] transition-transform sm:size-7 sm:text-xs sm:ring-[3px]',
          active && 'scale-125',
        )}
      >
        {!still && !active && <span aria-hidden className="absolute inset-0 animate-ping rounded-full bg-coral/60 [animation-duration:2.2s]" />}
        <span className="num relative">{n}</span>
      </button>
      <AnimatePresence>
        {active && (
          <motion.div
            initial={{ opacity: 0, y: below ? -4 : 4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className={clsx(
              'pointer-events-none absolute hidden w-64 rounded-2xl bg-white p-3.5 text-left text-[#24303a] shadow-[0_20px_40px_-12px_rgb(0_0_0/0.5)] sm:block',
              right ? 'right-0' : 'left-0',
              below ? 'top-10' : 'bottom-10',
            )}
          >
            <p className="font-black">{spot.title}</p>
            <p className="mt-1 text-sm font-semibold leading-snug text-[#5a666f]">{spot.text}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

function BrowserBar({ path }: { path: string }) {
  return (
    <div className="flex items-center gap-3 px-2 pb-2 pt-1" aria-hidden>
      <span className="flex gap-1.5">
        <span className="size-2.5 rounded-full bg-coral" />
        <span className="size-2.5 rounded-full bg-sol" />
        <span className="size-2.5 rounded-full bg-hoja" />
      </span>
      <span className="hidden flex-1 truncate rounded-md bg-white/10 px-3 py-0.5 text-xs font-bold text-[#a9c6c1] sm:block">
        {STORE.name.toLowerCase()}.app{path}
      </span>
    </div>
  )
}

/* ───────────────────────── Un día en el local ───────────────────────── */

function Day() {
  const ref = useRef<HTMLDivElement>(null)
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start 0.75', 'end 0.55'] })
  const [at, setAt] = useState(0)
  useMotionValueEvent(scrollYProgress, 'change', (v) => setAt(Math.min(DAY.length - 1, Math.max(0, Math.floor(v * DAY.length)))))
  const fill = useTransform(scrollYProgress, [0, 1], ['0%', '100%'])

  return (
    <section aria-labelledby="dia-t" className="mx-auto max-w-7xl px-4 py-20 sm:px-8 lg:py-28">
      <div className="max-w-2xl">
        <Lines lines={['Un día en el local']} className="text-[2.6rem] leading-[1] font-black tracking-[-0.02em] sm:text-6xl" id="dia-t" />
        <p className={clsx('mt-4 text-lg font-semibold', C.soft)}>Sigue a un juguete desde que llega en la caja de cartón hasta que se va con un cliente. Baja y mira cómo avanza la ficha.</p>
      </div>

      <div ref={ref} className="relative mt-14">
        {/* El camino: horizontal en pantallas grandes, vertical en el celular */}
        <div aria-hidden className="absolute bottom-8 left-[1.7rem] top-8 w-2 rounded-full bg-white/10 lg:bottom-auto lg:left-8 lg:right-8 lg:top-[1.7rem] lg:h-2 lg:w-auto">
          <motion.div className="absolute inset-x-0 top-0 rounded-full bg-sol lg:hidden" style={{ height: fill }} />
          <motion.div className="absolute inset-y-0 left-0 hidden rounded-full bg-sol lg:block" style={{ width: fill }} />
        </div>
        <ol className="relative grid gap-8 lg:grid-cols-6 lg:gap-4">
          {DAY.map((d, i) => (
            <li key={d.title} className="flex gap-5 lg:flex-col lg:gap-4">
              <span
                className={clsx(
                  'relative grid size-16 shrink-0 place-items-center rounded-2xl text-2xl font-black shadow-[0_5px_0_rgb(0_0_0/0.3)] transition-[filter,opacity] duration-300',
                  BOARD[d.color].fill,
                  i > at && 'opacity-35 saturate-50',
                )}
              >
                {i === at ? (
                  <motion.span layoutId="day-pawn" aria-hidden className="size-7 rounded-full bg-[#24303a] ring-[3px] ring-white shadow-[0_4px_0_rgb(0_0_0/0.3)]" transition={{ type: 'spring', stiffness: 380, damping: 20 }} />
                ) : (
                  <span className="num text-[#24303a]">{i + 1}</span>
                )}
              </span>
              <div className={clsx('pt-2 transition-opacity duration-300 lg:pt-0', i > at && 'opacity-50')}>
                <p className="text-lg font-black leading-tight">{d.title}</p>
                <p className={clsx('mt-1 text-sm font-bold', C.soft)}>{d.where}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}

/* ───────────────────────── Tienda y celular ───────────────────────── */

function Phones() {
  return (
    <section aria-labelledby="celu-t" className={clsx('overflow-hidden border-y', C.mid, C.line)}>
      <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 py-20 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:py-28">
        <div className="flex flex-col gap-6">
          <Lines lines={['Tu tienda online', 'sale sola']} className="text-[2.6rem] leading-[1] font-black tracking-[-0.02em] sm:text-6xl" id="celu-t" />
          <p className={clsx('text-lg font-semibold leading-relaxed', C.soft)}>
            Todo lo que tiene stock aparece en la tienda para tus clientes, con fotos y precios. No hay que publicar nada aparte: cargas el juguete y ya está a la venta.
          </p>
          <p className={clsx('text-lg font-semibold leading-relaxed', C.soft)}>Y el panel también va en el celular: vender, cargar o revisar avisos desde el mostrador o el depósito.</p>
          <a href="/tienda" target="_blank" rel="noreferrer" className="inline-flex w-fit items-center gap-2 rounded-2xl bg-white/10 px-5 py-3.5 font-black text-white transition-colors hover:bg-white/20">
            <Store className="size-5" aria-hidden /> Abrir la tienda online
          </a>
        </div>

        <div className="relative mx-auto flex h-[30rem] w-full max-w-lg items-center justify-center sm:h-[40rem]">
          <Phone src="movil-tienda" alt="La tienda online en un celular" className="absolute left-0 top-0 z-10 w-[48%] -rotate-6" from={-30} />
          <Phone src="movil-inicio" alt="El panel en un celular" className="absolute bottom-0 right-0 w-[48%] rotate-[5deg]" from={30} />
        </div>
      </div>
    </section>
  )
}

function Phone({ src, alt, className, from }: { src: string; alt: string; className: string; from: number }) {
  const still = useReducedMotion()
  return (
    <motion.figure
      initial={still ? false : { opacity: 0, y: 60, x: from }}
      whileInView={{ opacity: 1, y: 0, x: 0 }}
      viewport={{ once: true, amount: 0.3 }}
      transition={{ type: 'spring', stiffness: 60, damping: 16 }}
      className={className}
    >
      <div className="rounded-[2.4rem] bg-[#06181c] p-2.5 shadow-[0_50px_80px_-30px_rgb(0_0_0/0.8)] ring-1 ring-white/10">
        <div className="relative overflow-hidden rounded-[1.9rem]">
          <img src={`/presentacion/${src}.webp`} alt={alt} loading="lazy" width={390} height={844} className="block aspect-[390/844] w-full object-cover object-top" />
        </div>
      </div>
    </motion.figure>
  )
}

/* ───────────────────────── Asistente ───────────────────────── */

const CHAT = {
  q: '¿Qué reponer para la próxima temporada?',
  a: 'Navidad es en 25 días. Conviene pedir 46 unidades:',
  items: [
    ['Peluche Dragón 30 cm', '+12 u'],
    ['Castillo Medieval 480 piezas', '+8 u'],
    ['Casa de muñecas de madera', '+7 u'],
    ['Bloques Magnéticos 60 piezas', '+7 u'],
  ],
}

function AssistantDemo() {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useInView(ref, { once: false, amount: 0.5 })
  const still = useReducedMotion()
  const [run, setRun] = useState(0)
  const [phase, setPhase] = useState(0) // 0 nada · 1 escribiendo pregunta · 2 pensando · 3 respondiendo
  const [typed, setTyped] = useState('')
  const [words, setWords] = useState(0)

  useEffect(() => {
    if (!seen) return
    if (still) return void (setPhase(3), setTyped(CHAT.q), setWords(99))
    setPhase(1)
    setTyped('')
    setWords(0)
    const timers: number[] = []
    const at = (ms: number, f: () => void) => timers.push(window.setTimeout(f, ms))
    CHAT.q.split('').forEach((_, i) => at(400 + i * 38, () => setTyped(CHAT.q.slice(0, i + 1))))
    const sent = 400 + CHAT.q.length * 38 + 350
    at(sent, () => setPhase(2))
    at(sent + 900, () => setPhase(3))
    CHAT.a.split(' ').forEach((_, i) => at(sent + 950 + i * 70, () => setWords(i + 1)))
    return () => timers.forEach(clearTimeout)
  }, [seen, run, still])

  const answerWords = CHAT.a.split(' ')
  const answered = words >= answerWords.length

  return (
    <section aria-labelledby="asis-t" className="mx-auto grid max-w-7xl items-center gap-14 px-4 py-20 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:py-28">
      <div className="flex flex-col gap-6 lg:order-2">
        <Lines lines={['Pregúntale', 'con tus palabras']} className="text-[2.6rem] leading-[1] font-black tracking-[-0.02em] sm:text-6xl" id="asis-t" />
        <p className={clsx('text-lg font-semibold leading-relaxed', C.soft)}>
          El asistente está en todas las pantallas. Responde con los datos de tu tienda en el momento: qué reponer, qué se vende más, cuánto se ganó este mes, qué hacer en la pantalla donde estás.
        </p>
        <div className="flex flex-wrap gap-2">
          {['¿Qué me falta reponer?', '¿Qué se vendió más esta semana?', '¿Qué hago en esta pantalla?'].map((q) => (
            <span key={q} className="rounded-full bg-white/10 px-4 py-2 text-sm font-extrabold">
              {q}
            </span>
          ))}
        </div>
      </div>

      <div ref={ref} className="relative mx-auto w-full max-w-md lg:order-1">
        <div aria-hidden className="absolute -inset-10 -z-10 rounded-full bg-[radial-gradient(closest-side,rgb(246_201_69/0.18),transparent)]" />
        <div className="overflow-hidden rounded-3xl bg-white text-[#24303a] shadow-[0_50px_90px_-30px_rgb(0_0_0/0.8)]" role="img" aria-label={`Ejemplo: le preguntan «${CHAT.q}» y responde «${CHAT.a}» con una lista de juguetes.`}>
          <div className="flex items-center gap-3 bg-[#1e4d57] px-5 py-4 text-white">
            <span className="grid size-9 place-items-center rounded-xl bg-sol text-[#24303a]">
              <Sparkles className="size-5" aria-hidden />
            </span>
            <div className="flex-1">
              <p className="font-black">Asistente</p>
              <p className="text-xs font-semibold text-[#d5e7e4]">Responde con los datos de la tienda.</p>
            </div>
            <button onClick={() => setRun((r) => r + 1)} className="grid size-9 place-items-center rounded-lg text-[#d5e7e4] hover:bg-white/10 hover:text-white" aria-label="Repetir la demostración">
              <Replay className="size-4" />
            </button>
          </div>
          <div className="flex h-[22rem] flex-col gap-3 bg-[#faf7f0] p-4" aria-hidden>
            {phase >= 2 && (
              <motion.p initial={{ opacity: 0, y: 10, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }} className="max-w-[85%] self-end rounded-2xl rounded-br-md bg-[#24303a] px-4 py-2.5 text-sm font-bold text-white">
                {CHAT.q}
              </motion.p>
            )}
            {phase === 2 && (
              <motion.div initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} className="flex w-fit gap-1 rounded-2xl rounded-bl-md bg-[#f3efe6] px-4 py-3">
                {[0, 1, 2].map((i) => (
                  <motion.span key={i} className="size-2 rounded-full bg-[#5a666f]" animate={{ y: [0, -5, 0] }} transition={{ duration: 0.6, repeat: Infinity, delay: i * 0.12 }} />
                ))}
              </motion.div>
            )}
            {phase === 3 && (
              <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="max-w-[92%] rounded-2xl rounded-bl-md bg-[#f3efe6] px-4 py-3 text-sm font-semibold">
                <p>{answerWords.slice(0, words).join(' ')}</p>
                {answered && (
                  <motion.ul initial="h" animate="s" variants={{ s: { transition: { staggerChildren: 0.09 } } }} className="mt-2 flex flex-col gap-1">
                    {CHAT.items.map(([l, v]) => (
                      <motion.li key={l} variants={{ h: { opacity: 0, x: -8 }, s: { opacity: 1, x: 0 } }} className="flex justify-between gap-3 rounded-lg bg-white px-3 py-1.5 text-xs">
                        <span className="font-extrabold">{l}</span>
                        <span className="num font-bold text-[#5a666f]">{v}</span>
                      </motion.li>
                    ))}
                  </motion.ul>
                )}
              </motion.div>
            )}
          </div>
          <div className="flex gap-2 border-t-2 border-[#e9e3d6] p-3" aria-hidden>
            <div className="flex h-11 flex-1 items-center rounded-xl border-2 border-[#e9e3d6] px-3 text-sm font-bold">
              {phase === 1 ? (
                <>
                  {typed}
                  <span className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-[#24303a]" />
                </>
              ) : (
                <span className="font-semibold text-[#5a666f]/80">Escribe tu pregunta…</span>
              )}
            </div>
            <span className="grid size-11 place-items-center rounded-xl bg-[#24303a] text-white">
              <Send className="size-5" />
            </span>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ───────────────────────── Roles ───────────────────────── */

function Roles() {
  const [role, setRole] = useState<'dueno' | 'vendedor' | 'repositor'>('dueno')
  const allowed = navFor(role)
  return (
    <section aria-labelledby="roles-t" className={clsx('border-y', C.mid, C.line)}>
      <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 py-20 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:py-28">
        <div className="flex flex-col gap-6">
          <Lines lines={['Cada uno', 've lo suyo']} className="text-[2.6rem] leading-[1] font-black tracking-[-0.02em] sm:text-6xl" id="roles-t" />
          <p className={clsx('text-lg font-semibold leading-relaxed', C.soft)}>
            El dueño crea una cuenta para cada empleado. El menú se arma según el rol: el vendedor atiende y cobra; el repositor carga la mercadería. Ninguno ve costos ni ganancias.
          </p>
          <div role="radiogroup" aria-label="Ver el menú de" className="flex w-fit gap-1 rounded-2xl bg-black/25 p-1.5">
            {(['dueno', 'vendedor', 'repositor'] as const).map((r) => (
              <button
                key={r}
                role="radio"
                aria-checked={role === r}
                onClick={() => setRole(r)}
                className={clsx('relative h-12 rounded-xl px-4 font-black transition-colors sm:px-6', role === r ? 'text-[#24303a]' : clsx(C.soft, 'hover:text-white'))}
              >
                {role === r && <motion.span layoutId="role-pill" className="absolute inset-0 rounded-xl bg-sol" transition={{ type: 'spring', stiffness: 500, damping: 34 }} />}
                <span className="relative">{r === 'dueno' ? 'Dueño' : r === 'vendedor' ? 'Vendedor' : 'Repositor'}</span>
              </button>
            ))}
          </div>
          <p className={clsx('text-sm font-bold', C.soft)} aria-live="polite">
            {role === 'dueno' ? `Ve las ${allowed.length} secciones.` : `Ve ${allowed.length} de ${NAV.length} secciones.`}
          </p>
        </div>

        {/* El menú tal como lo ve cada rol */}
        <div className="mx-auto w-full max-w-xl rounded-3xl bg-[#1e4d57] p-5 shadow-[0_40px_80px_-30px_rgb(0_0_0/0.7)]">
          <Logo className="mb-4 px-2 pt-1 text-lg" />
          <ul className="grid gap-x-3 gap-y-1 sm:grid-cols-2">
            {NAV.map((n) => {
              const ok = allowed.includes(n)
              const Icon = n.icon
              return (
                <motion.li key={n.to} layout animate={{ opacity: ok ? 1 : 0.22 }} transition={{ duration: 0.25 }} className="flex items-center gap-3 rounded-xl px-2 py-1">
                  <span className={clsx('grid size-8 place-items-center rounded-lg text-[#24303a]', BOARD[n.color].fill, !ok && 'grayscale')}>
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <span className={clsx('font-extrabold', ok ? 'text-white' : 'text-[#a9c6c1] line-through decoration-2')}>{n.label}</span>
                  <span className="sr-only">{ok ? '' : '(no disponible)'}</span>
                </motion.li>
              )
            })}
          </ul>
        </div>
      </div>
    </section>
  )
}

/* ───────────────────────── Preguntas ───────────────────────── */

function Faq() {
  const [open, setOpen] = useState<number | null>(0)
  return (
    <section aria-labelledby="faq-t" className="mx-auto max-w-3xl px-4 py-20 sm:px-8 lg:py-28">
      <Lines lines={['Preguntas de siempre']} className="text-[2.6rem] leading-[1] font-black tracking-[-0.02em] sm:text-6xl" id="faq-t" />
      <ul className={clsx('mt-10 divide-y-2 border-y-2', C.line, 'divide-[#24525c]')}>
        {FAQ.map((f, i) => (
          <li key={f.q}>
            <button onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i} className="flex w-full items-center justify-between gap-4 py-5 text-left text-lg font-black sm:text-xl">
              {f.q}
              <motion.span animate={{ rotate: open === i ? 45 : 0 }} className="grid size-9 shrink-0 place-items-center rounded-xl bg-white/10" aria-hidden>
                <Plus className="size-5" />
              </motion.span>
            </button>
            <AnimatePresence initial={false}>
              {open === i && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22 }} className="overflow-hidden">
                  <p className={clsx('pb-6 pr-12 text-lg font-semibold leading-relaxed', C.soft)}>{f.a}</p>
                </motion.div>
              )}
            </AnimatePresence>
          </li>
        ))}
      </ul>
    </section>
  )
}

/* ───────────────────────── Cierre ───────────────────────── */

function Final({ setup, enter }: { setup: boolean; enter: ReactNode }) {
  const still = useReducedMotion()
  return (
    <footer className="relative isolate overflow-hidden bg-[#1e4d57]">
      <Embers />
      <div className="mx-auto flex max-w-4xl flex-col items-center gap-8 px-4 py-24 text-center sm:px-8">
        <motion.span
          className="relative grid size-28 place-items-center rounded-[2rem] logo-tile !shadow-[0_10px_0_rgb(110_25_15/0.35)]"
          animate={still ? undefined : { y: [0, -8, 0], rotate: [0, -3, 3, 0] }}
          transition={{ duration: 5, repeat: Infinity, ease: 'easeInOut' }}
          aria-hidden
        >
          <SiDragonframe className="size-16" />
        </motion.span>
        <h2 className="text-4xl font-black tracking-[-0.02em] sm:text-6xl">{setup ? 'Empecemos por tu tienda.' : '¿Listo para tu turno?'}</h2>
        <p className={clsx('max-w-xl text-lg font-semibold', C.soft)}>
          {setup ? 'Crea la cuenta principal y después sumas a tu equipo.' : 'Ingresa con el usuario que te dio el dueño de la tienda.'}{' '}
          {cloud ? 'Los datos se guardan en la nube y se comparten entre tus equipos.' : 'Los datos se guardan en este equipo.'}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          {enter}
          <a href="#recorrido" className={clsx('inline-flex h-16 items-center gap-2 rounded-2xl px-6 font-extrabold transition-colors hover:bg-white/10 hover:text-white', C.soft)}>
            Volver al recorrido <ArrowRight className="size-5" aria-hidden />
          </a>
        </div>
      </div>
    </footer>
  )
}
