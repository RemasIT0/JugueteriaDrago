import { AnimatePresence, motion } from 'framer-motion'
import { LuCircleHelp as CircleHelp, LuTriangleAlert as AlertTriangle } from 'react-icons/lu'
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { useDialogs, type Req } from '@/lib/ask'

/** Dibuja la ventana de confirmación que esté en cola (ver lib/ask.ts). Funciona igual en web, celular y escritorio. */
export function Dialogs() {
  const current = useDialogs((s) => s.queue[0])
  const close = (value: unknown) => {
    if (!current) return
    current.resolve(value)
    useDialogs.setState((s) => ({ queue: s.queue.slice(1) }))
  }
  return createPortal(
    <AnimatePresence>{current && <DialogCard key={current.id} req={current} onClose={close} />}</AnimatePresence>,
    document.body,
  )
}

function DialogCard({ req, onClose }: { req: Req; onClose: (v: unknown) => void }) {
  const ids = useId()
  const card = useRef<HTMLDivElement>(null)
  const cancelBtn = useRef<HTMLButtonElement>(null)
  const okBtn = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [text, setText] = useState(req.kind === 'text' ? (req.initial ?? '') : '')
  const [touched, setTouched] = useState(false)
  const danger = req.tone === 'danger'
  const cancelValue = req.kind === 'text' ? null : false

  const value = text.trim()
  const textOk = req.kind !== 'text' || (req.mustType ? value.toUpperCase() === req.mustType.toUpperCase() : req.optional || value.length > 0)
  const confirm = () => {
    if (req.kind === 'text') {
      setTouched(true)
      if (textOk) onClose(value)
    } else onClose(true)
  }

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    // El foco arranca en el campo, o en Cancelar si la acción es peligrosa.
    const first = req.kind === 'text' ? input.current : danger ? cancelBtn.current : okBtn.current
    first?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose(cancelValue)
      }
      // El foco no sale de la ventana mientras está abierta.
      if (e.key === 'Tab' && card.current) {
        const items = [...card.current.querySelectorAll<HTMLElement>('button, input')].filter((el) => !el.hasAttribute('disabled'))
        if (!items.length) return
        const [a, z] = [items[0], items[items.length - 1]]
        const to = e.shiftKey ? (document.activeElement === a ? z : null) : document.activeElement === z ? a : null
        if (to) {
          e.preventDefault()
          to.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      prev?.focus?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const Icon = danger ? AlertTriangle : CircleHelp
  const error =
    req.kind === 'text' && touched && !textOk ? (req.mustType ? `Escribe ${req.mustType.toUpperCase()} para confirmar.` : 'Este campo no puede quedar vacío.') : null

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center sm:items-center sm:p-6">
      <motion.div
        className="absolute inset-0 bg-ink/40 backdrop-blur-[2px]"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={() => onClose(cancelValue)}
        aria-hidden
      />
      <motion.div
        ref={card}
        role={danger ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={`${ids}-t`}
        aria-describedby={req.message ? `${ids}-m` : undefined}
        className="relative flex max-h-[90dvh] w-full flex-col gap-4 overflow-y-auto rounded-t-3xl bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-ink shadow-lift sm:max-w-md sm:rounded-3xl sm:p-6"
        initial={{ opacity: 0, y: 40 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 40 }}
        transition={{ type: 'spring', stiffness: 460, damping: 36 }}
      >
        <div className="mx-auto -mt-1 h-1.5 w-10 rounded-full bg-line sm:hidden" aria-hidden />
        <div className="flex items-start gap-3">
          <div className={clsx('grid size-11 shrink-0 place-items-center rounded-2xl', danger ? 'bg-peligro-wash text-peligro' : 'bg-sol/20 text-ink')}>
            <Icon className="size-5" strokeWidth={2.5} aria-hidden />
          </div>
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 id={`${ids}-t`} className="text-lg font-black leading-snug">
              {req.title}
            </h2>
            {req.message && (
              <p id={`${ids}-m`} className="mt-1 whitespace-pre-line text-sm font-semibold text-ink-soft">
                {req.message}
              </p>
            )}
          </div>
        </div>

        {req.kind === 'text' && (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              confirm()
            }}
            className="flex flex-col gap-1.5"
          >
            <label htmlFor={`${ids}-i`} className="text-xs font-extrabold text-ink-soft">
              {req.label}
            </label>
            <input
              ref={input}
              id={`${ids}-i`}
              value={text}
              maxLength={req.maxLength ?? 60}
              placeholder={req.placeholder}
              autoComplete="off"
              autoCapitalize={req.mustType ? 'characters' : 'sentences'}
              onChange={(e) => setText(e.target.value)}
              aria-invalid={!!error}
              aria-describedby={error ? `${ids}-e` : undefined}
              className={clsx(
                'h-12 w-full rounded-xl border-2 bg-surface px-3.5 text-base font-semibold outline-none transition-colors placeholder:text-ink-soft/70 focus:border-ink',
                error ? 'border-peligro' : 'border-line',
              )}
            />
            {error && (
              <p id={`${ids}-e`} className="text-xs font-bold text-peligro">
                {error}
              </p>
            )}
          </form>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            ref={cancelBtn}
            type="button"
            onClick={() => onClose(cancelValue)}
            className="h-12 rounded-2xl bg-sunken px-5 font-extrabold text-ink transition-colors hover:bg-line/70 sm:h-11 sm:rounded-xl"
          >
            {req.cancelLabel ?? 'Cancelar'}
          </button>
          <button
            ref={okBtn}
            type="button"
            onClick={confirm}
            disabled={req.kind === 'text' && !!req.mustType && !textOk}
            className={clsx(
              'h-12 rounded-2xl px-5 font-extrabold shadow-card transition disabled:cursor-not-allowed disabled:opacity-45 sm:h-11 sm:rounded-xl',
              danger ? 'bg-peligro text-white hover:brightness-110' : 'bg-sol text-on-fill hover:brightness-[1.04]',
            )}
          >
            {req.confirmLabel ?? 'Aceptar'}
          </button>
        </div>
      </motion.div>
    </div>
  )
}
