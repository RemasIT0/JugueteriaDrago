import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { LuArrowRight as ArrowRight, LuEraser as Clear, LuMap as MapIcon, LuMessageCircleQuestion as MessageCircleQuestion, LuSendHorizontal as SendHorizontal, LuX as X } from 'react-icons/lu'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import { NAV } from '@/components/layout/nav'
import { SECTION_HELP } from '@/features/guide/Guide'
import { MiniGuide, MiniScreen } from '@/features/guide/MiniScreen'
import { SCENES } from '@/features/guide/scenes'
import { SiDragonframe } from 'react-icons/si'
import { BOARD } from '@/lib/colors'
import { look } from './look'
import { useAuth, useCan } from '@/stores/auth'
import { useGuide } from '@/stores/guide'
import { useInventory } from '@/stores/inventory'
import { useSales } from '@/stores/sales'
import { intentsFor, matchIntent, type Answer } from './intents'

interface Msg {
  id: number
  from: 'user' | 'bot'
  text: string
  answer?: Answer
}

let seq = 0
const HERE = '¿Qué hago en esta pantalla?'
const HINT_KEY = 'dt-assistant-hint'
/** Pantallas donde se cobra o se cuenta plata: el asistente no se pone encima de los controles. */
const WORK_PATHS = ['/vender', '/caja', '/carga', '/compras']

/** Texto que se escribe palabra por palabra; avisa al terminar para mostrar lo que sigue. */
function TypeText({ text, onDone }: { text: string; onDone: () => void }) {
  const still = useReducedMotion()
  const words = text.split(' ')
  const [n, setN] = useState(still ? words.length : 0)
  useEffect(() => {
    if (n >= words.length) return onDone()
    const t = setTimeout(() => setN((x) => x + 1), 28)
    return () => clearTimeout(t)
  }, [n, words.length, onDone])
  return (
    <p aria-label={text}>
      <span aria-hidden>{words.slice(0, n).join(' ')}</span>
      {n < words.length && <span aria-hidden className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-ink-soft" />}
    </p>
  )
}

/** Respuesta del asistente: el texto se escribe y después aparecen, en cascada, la lista y el enlace. */
function BotMsg({ m, onItem, onLink }: { m: Msg; onItem: (it: NonNullable<Answer['items']>[number]) => void; onLink: (to: string) => void }) {
  const [typed, setTyped] = useState(false)
  const done = useRef(() => setTyped(true)).current
  const a = m.answer
  const cascade = { hidden: {}, show: { transition: { staggerChildren: 0.05 } } }
  const row = { hidden: { opacity: 0, x: -6 }, show: { opacity: 1, x: 0 } }
  return (
    <div className={clsx('rounded-2xl rounded-tl-md bg-sunken px-4 py-3 text-sm font-semibold leading-relaxed', a?.scene || a?.items?.length || a?.link ? 'w-full' : 'max-w-[92%]')}>
      <TypeText text={m.text} onDone={done} />
      {typed && a?.scene && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mt-3">
          <MiniGuide scene={a.scene} dense />
        </motion.div>
      )}
      {typed && a?.items && a.items.length > 0 && (
        <motion.ul initial="hidden" animate="show" variants={cascade} className="mt-2 flex flex-col gap-1">
          {a.items.map((it, i) => (
            <motion.li key={i} variants={row}>
              <button
                onClick={() => onItem(it)}
                className={clsx('flex w-full items-center justify-between gap-3 rounded-lg bg-surface px-3 py-1.5 text-left text-xs', (it.productId || !it.value) && 'hover:ring-2 hover:ring-sol')}
              >
                <span className="min-w-0 truncate font-extrabold">{it.label}</span>
                {it.value && <span className="num shrink-0 font-bold text-ink-soft">{it.value}</span>}
              </button>
            </motion.li>
          ))}
        </motion.ul>
      )}
      {typed && a?.link && (
        <motion.button
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          onClick={() => onLink(a.link!.to)}
          className="group mt-3 flex w-full items-center gap-3 rounded-xl bg-surface p-2 text-left ring-1 ring-line hover:ring-2 hover:ring-sol"
        >
          {!a.scene && SCENES[a.link.to] && (
            <span className="pointer-events-none block h-14 w-24 shrink-0 overflow-hidden rounded-lg">
              <span className="block w-[13rem] origin-top-left scale-[0.46]">
                <MiniScreen scene={SCENES[a.link.to]} step={SCENES[a.link.to].steps.length - 1} pointer={false} />
              </span>
            </span>
          )}
          <span className="min-w-0 flex-1 text-sm font-extrabold">{a.link.label}</span>
          <ArrowRight className="size-4 shrink-0 text-turquesa-ink transition-transform group-hover:translate-x-0.5" aria-hidden />
        </motion.button>
      )}
    </div>
  )
}

/** Botón flotante que se transforma en el panel de preguntas. Responde con los datos de la tienda, en el momento. */
export function AssistantWidget() {
  const role = useAuth((s) => s.user?.role)
  const name = useAuth((s) => s.user?.name.split(' ')[0])
  const canSales = useCan('ventas.ver')
  const loadSales = useSales((s) => s.load)
  const startGuide = useGuide((s) => s.start)
  const guideOpen = useGuide((s) => s.open)
  const [open, setOpen] = useState(false)
  const [hint, setHint] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [text, setText] = useState('')
  const [thinking, setThinking] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  // Cambia de pantalla: se cierra y empieza de cero (lo que respondió era sobre la pantalla anterior).
  const screen = useRef(pathname)
  /** Cambia al limpiar o al cambiar de pantalla: descarta la respuesta que estaba en camino. */
  const chat = useRef(0)
  const clear = () => {
    chat.current++
    setMsgs([])
    setText('')
    setThinking(false)
  }
  useEffect(() => {
    if (screen.current === pathname) return
    screen.current = pathname
    setOpen(false)
    clear()
  }, [pathname])
  const still = useReducedMotion()
  const questions = intentsFor(role)
  const here = NAV.find((n) => n.to === pathname)
  // En las pantallas de cobro y arqueo el asistente no tapa nada: va abajo a la izquierda del contenido
  // (en la computadora) y en el celular se oculta; sigue disponible en las demás pantallas.
  const work = WORK_PATHS.includes(pathname)
  const side = work ? 'bottom-24 left-4 max-lg:hidden lg:bottom-24 lg:left-[11.75rem]' : 'bottom-24 right-4 lg:bottom-6 lg:right-6'

  useEffect(() => {
    if (open && canSales) void loadSales()
  }, [open, canSales, loadSales])

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [msgs, thinking])

  // Una sola vez por sesión, un globito avisa que se le puede preguntar (si no está la guía abierta).
  useEffect(() => {
    if (guideOpen) return
    let shown = true
    try {
      shown = !!sessionStorage.getItem(HINT_KEY)
      sessionStorage.setItem(HINT_KEY, '1')
    } catch {
      /* sin almacenamiento: se muestra igual */
      shown = false
    }
    if (shown) return
    const a = setTimeout(() => setHint(true), 2500)
    const b = setTimeout(() => setHint(false), 9500)
    return () => (clearTimeout(a), clearTimeout(b))
  }, [guideOpen])

  useEffect(() => {
    if (!open) return
    setHint(false)
    const t = setTimeout(() => input.current?.focus(), 250)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', esc)
    return () => (clearTimeout(t), window.removeEventListener('keydown', esc))
  }, [open])

  const ask = async (question: string) => {
    const q = question.trim()
    if (!q || thinking) return
    const from = chat.current
    setText('')
    setMsgs((m) => [...m, { id: ++seq, from: 'user', text: q }])
    setThinking(true)
    // Pausa breve para que se lea como respuesta y no como un salto de pantalla.
    await new Promise((r) => setTimeout(r, 450))
    let answer: Answer
    if (q === HERE) {
      const help = SECTION_HELP[pathname]
      answer = help
        ? { text: `Estás en ${SCENES[pathname]?.title ?? here?.label ?? 'esta sección'}. ${help.body}`, scene: pathname }
        : { text: 'Esta pantalla no tiene ayuda propia todavía. El recorrido guiado te muestra cada sección paso a paso.' }
    } else {
      const intent = questions.find((i) => i.question === q) ?? matchIntent(q, role)
      try {
        const { products, seasons, settings } = useInventory.getState()
        answer = intent
          ? await intent.answer({ products, seasons, settings, sales: useSales.getState().sales })
          : { text: 'Todavía no sé responder eso. Prueba con alguna de estas preguntas, o abre el recorrido guiado desde arriba:', items: questions.slice(0, 4).map((i) => ({ label: i.question, value: '' })) }
      } catch (e) {
        answer = { text: e instanceof Error ? e.message : 'No pude calcular la respuesta.' }
      }
    }
    // Si mientras pensaba se limpió o se cambió de pantalla, la respuesta ya no corresponde.
    if (chat.current !== from) return
    setThinking(false)
    setMsgs((m) => [...m, { id: ++seq, from: 'bot', text: answer.text, answer }])
  }

  const go = (to: string) => (setOpen(false), navigate(to))
  const onItem = (it: NonNullable<Answer['items']>[number]) => (it.productId ? go(`/?producto=${it.productId}`) : !it.value && void ask(it.label))
  const tour = () => (setOpen(false), startGuide())
  const chips = [...(SECTION_HELP[pathname] ? [{ id: 'here', question: HERE }] : []), ...questions]
  const morph = still ? { duration: 0 } : { type: 'spring' as const, stiffness: 420, damping: 34 }

  return (
    <>
      <AnimatePresence>
        {!open && (
          <motion.div key="launcher" className={clsx('fixed z-40 flex flex-col gap-2', work ? 'items-start' : 'items-end', side)}>
            <AnimatePresence>
              {hint && !guideOpen && !work && (
                <motion.p
                  initial={{ opacity: 0, y: 8, scale: 0.9 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.9 }}
                  className="relative rounded-2xl bg-surface px-4 py-2 text-sm font-extrabold shadow-lift ring-1 ring-line"
                  role="status"
                >
                  ¿Dudas? Pregúntame lo que quieras.
                  <span className="absolute -bottom-1.5 right-7 size-3 rotate-45 bg-surface ring-1 ring-line [clip-path:polygon(100%_0,100%_100%,0_100%)]" aria-hidden />
                </motion.p>
              )}
            </AnimatePresence>
            <motion.button
              layoutId="assistant-shell"
              transition={morph}
              onClick={() => setOpen(true)}
              whileHover={{ y: -2 }}
              whileTap={{ scale: 0.95 }}
              style={{ borderRadius: 28 }}
              className={clsx('flex h-14 items-center gap-2 bg-ink pl-4 pr-4 text-sol shadow-lift', !work && 'sm:pr-5')}
              aria-label="Abrir asistente: preguntas sobre la tienda"
              aria-expanded={false}
            >
              <motion.span
                animate={hint && !still ? { rotate: [0, -14, 12, -8, 0] } : {}}
                transition={{ duration: 0.8, repeat: hint ? 2 : 0, repeatDelay: 0.6 }}
                className="grid place-items-center"
              >
                <MessageCircleQuestion className="size-7" aria-hidden />
              </motion.span>
              {/* En Vender el botón queda chico para no tapar «Cobrar». */}
              <span className={clsx('hidden text-sm font-black text-ground', !work && 'sm:inline')}>Preguntar</span>
            </motion.button>
          </motion.div>
        )}

        {open && (
          <motion.section
            key="panel"
            layoutId="assistant-shell"
            transition={morph}
            style={{ borderRadius: 24 }}
            aria-label="Asistente"
            className={clsx('fixed z-40 flex max-h-[min(42rem,calc(100dvh-8rem))] w-[min(26rem,calc(100vw-2rem))] flex-col overflow-hidden bg-surface shadow-lift ring-1 ring-line', side)}
          >
            <motion.div className="flex min-h-0 flex-1 flex-col" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ delay: still ? 0 : 0.12, duration: 0.15 }}>
              <header className="flex items-center gap-3 bg-rail px-4 py-3.5 text-white">
                <span className="logo-tile grid size-9 shrink-0 place-items-center rounded-xl">
                  <SiDragonframe className="size-5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-black">Asistente</p>
                  <p className="hidden truncate text-xs font-semibold text-rail-ink sm:block">Responde con los datos de la tienda.</p>
                </div>
                {msgs.length > 0 && (
                  <button onClick={() => (clear(), input.current?.focus())} className="flex h-9 items-center gap-1 rounded-lg px-1.5 text-xs sm:gap-1.5 sm:px-2.5 font-extrabold text-rail-ink hover:bg-rail-hover hover:text-white" title="Borrar los mensajes y empezar de nuevo">
                    <Clear className="size-4" aria-hidden /> Limpiar
                  </button>
                )}
                <button onClick={tour} className="flex h-9 items-center gap-1 rounded-lg px-1.5 text-xs sm:gap-1.5 sm:px-2.5 font-extrabold text-rail-ink hover:bg-rail-hover hover:text-white" title="Recorrido por cada pantalla">
                  <MapIcon className="size-4" aria-hidden /> Guía
                </button>
                <button onClick={() => setOpen(false)} className="grid size-9 place-items-center rounded-lg text-rail-ink hover:bg-rail-hover hover:text-white" aria-label="Cerrar asistente">
                  <X className="size-5" />
                </button>
              </header>

              <div className="flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">
                {msgs.length === 0 && (
                  <div className="flex flex-col gap-3">
                    <p className="text-lg font-black leading-tight">Hola{name ? `, ${name}` : ''}. ¿En qué te ayudo?</p>
                    {SECTION_HELP[pathname] && SCENES[pathname] && (
                      <button onClick={() => void ask(HERE)} className="group flex items-center gap-3 rounded-2xl bg-sol-wash p-2.5 text-left hover:ring-2 hover:ring-sol">
                        <span className="pointer-events-none block h-[4.6rem] w-32 shrink-0 overflow-hidden rounded-lg">
                          <span className="block w-[14rem] origin-top-left scale-[0.57]">
                            <MiniScreen scene={SCENES[pathname]} step={1} pointer={false} />
                          </span>
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block font-black leading-tight text-sol-ink">{HERE}</span>
                          <span className="mt-0.5 block text-xs font-bold text-sol-ink">Te lo muestro paso a paso</span>
                        </span>
                      </button>
                    )}
                    <ul className="flex flex-col">
                      {questions.map((q, i) => {
                        const { Icon, color } = look(q.id)
                        return (
                          <motion.li key={q.id} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.12 + i * 0.03 }}>
                            <button onClick={() => void ask(q.question)} className="group flex w-full items-center gap-3 rounded-xl px-1.5 py-1.5 text-left text-sm font-extrabold hover:bg-sunken">
                              <span className={clsx('grid size-8 shrink-0 place-items-center rounded-lg text-on-fill transition-transform group-hover:-rotate-6', BOARD[color].fill)}>
                                <Icon className="size-4" aria-hidden />
                              </span>
                              <span className="min-w-0 flex-1 leading-snug">{q.question}</span>
                            </button>
                          </motion.li>
                        )
                      })}
                    </ul>
                  </div>
                )}
                {msgs.map((m) => (
                  <motion.div
                    key={m.id}
                    initial={{ opacity: 0, y: 10, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                    style={{ transformOrigin: m.from === 'user' ? 'bottom right' : 'bottom left' }}
                    className={clsx('flex', m.from === 'user' ? 'justify-end' : 'justify-start')}
                  >
                    {m.from === 'user' ? (
                      <p className="max-w-[88%] rounded-2xl rounded-br-md bg-sol px-4 py-2.5 text-sm font-extrabold text-on-fill">{m.text}</p>
                    ) : (
                      <BotMsg m={m} onItem={onItem} onLink={go} />
                    )}
                  </motion.div>
                ))}
                {thinking && (
                  <motion.div initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} className="flex w-fit gap-1 rounded-2xl rounded-bl-md bg-sunken px-4 py-3" aria-label="Pensando">
                    {[0, 1, 2].map((i) => (
                      <motion.span key={i} className="size-2 rounded-full bg-ink-soft" animate={{ y: [0, -5, 0] }} transition={{ duration: 0.6, repeat: Infinity, delay: i * 0.12 }} />
                    ))}
                  </motion.div>
                )}
                <div ref={end} />
              </div>

              {msgs.length > 0 && (
                <div className="flex gap-2 overflow-x-auto border-t-2 border-line px-3 py-2">
                  {chips.slice(0, 7).map((q) => (
                    <button
                      key={q.id}
                      onClick={() => void ask(q.question)}
                      className={clsx('shrink-0 rounded-full px-3 py-1.5 text-xs font-extrabold hover:bg-sol-wash', q.id === 'here' ? 'bg-sol-wash' : 'bg-sunken')}
                    >
                      {q.question}
                    </button>
                  ))}
                </div>
              )}
              <form onSubmit={(e) => (e.preventDefault(), void ask(text))} className="flex gap-2 border-t-2 border-line p-3">
                <input
                  ref={input}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Ej.: ¿qué me falta reponer?"
                  aria-label="Tu pregunta"
                  className="h-11 min-w-0 flex-1 rounded-xl border-2 border-line bg-ground px-3 text-sm font-bold placeholder:font-semibold placeholder:text-ink-soft/80 focus:border-turquesa focus:shadow-focus focus:outline-none"
                />
                <motion.button
                  type="submit"
                  disabled={!text.trim() || thinking}
                  whileTap={{ scale: 0.88, rotate: -12 }}
                  className="grid size-11 place-items-center rounded-xl bg-ink text-ground disabled:opacity-40"
                  aria-label="Enviar"
                >
                  <SendHorizontal className="size-5" />
                </motion.button>
              </form>
            </motion.div>
          </motion.section>
        )}
      </AnimatePresence>
    </>
  )
}
