import { motion } from 'framer-motion'
import { LuFileSpreadsheet as FileSpreadsheet, LuKeyboard as Keyboard, LuListPlus as ListPlus, LuZap as Zap } from 'react-icons/lu'
import { useCallback, useRef, useState } from 'react'
import clsx from 'clsx'
import { Kbd } from '@/components/ui/Button'
import { useCan } from '@/stores/auth'
import { BulkDropzone } from './components/BulkDropzone'
import { CameraScanner, cameraScanSupported } from './components/CameraScanner'
import { ListEntry } from './components/ListEntry'
import { QuickAddForm } from './components/QuickAddForm'
import { RecentStack } from './components/RecentStack'
import { MOD } from '@/hooks/useHotkeys'

type Mode = 'continua' | 'lista' | 'archivo'

export default function QuickAddPage() {
  const [mode, setMode] = useState<Mode>('continua')
  const canImport = useCan('productos.importar')
  const [lastMs, setLastMs] = useState<number | null>(null)
  const [camera, setCamera] = useState(false)
  const undoRef = useRef<() => void>(() => {})

  // La cámara usa el mismo camino que el lector USB.
  const scanRef = useRef<(code: string) => void>(() => {})
  const onCameraScan = useCallback((code: string) => scanRef.current(code), [])

  const closeCamera = useCallback(() => setCamera(false), [])

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Cargar productos</h1>
          <p className="mt-1 text-sm font-semibold text-ink-soft">
            Elige categoría y proveedor, escanea el código, completa precio y cantidad, y guarda. Lo que se repite queda para el siguiente.
          </p>
        </div>
        <div role="tablist" aria-label="Modo de carga" className="flex max-w-full overflow-x-auto rounded-2xl bg-sunken p-1">
          {(
            [
              ['continua', 'Carga continua', Zap],
              ['lista', 'Desde lista', ListPlus],
              ...(canImport ? ([['archivo', 'Desde archivo', FileSpreadsheet]] as const) : []),
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              role="tab"
              aria-selected={mode === id}
              onClick={() => setMode(id)}
              className={clsx(
                'relative flex h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-extrabold transition-colors sm:px-4',
                mode === id ? 'text-ink' : 'text-ink-soft hover:text-ink',
              )}
            >
              {mode === id && (
                <motion.span layoutId="qa-mode" className="absolute inset-0 rounded-xl bg-surface shadow-card" transition={{ type: 'spring', stiffness: 500, damping: 36 }} />
              )}
              <Icon className="relative size-4" strokeWidth={2.5} aria-hidden />
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
      </header>

      {mode === 'lista' ? (
        <ListEntry />
      ) : mode === 'continua' || !canImport ? (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="flex min-w-0 flex-col gap-3">
            <QuickAddForm
              onSaved={setLastMs}
              undoRef={undoRef}
              scanRef={scanRef}
              onOpenCamera={cameraScanSupported() ? () => setCamera(true) : undefined}
            />
            <ShortcutStrip />
          </div>
          <RecentStack lastMs={lastMs} onUndo={() => undoRef.current()} />
        </div>
      ) : (
        <BulkDropzone />
      )}

      <CameraScanner open={camera} onClose={closeCamera} onScan={onCameraScan} />
    </div>
  )
}

function ShortcutStrip() {
  const items: [string, string][] = [
    [`${MOD} ↵`, 'guardar y seguir'],
    ['↵', 'en el código: siguiente campo'],
    ['Alt 1–6', 'categoría'],
    ['Alt N', 'limpiar'],
    [`${MOD} Z`, 'deshacer el último'],
  ]
  return (
    <div className="hidden flex-wrap items-center gap-x-5 gap-y-2 px-2 text-xs font-bold text-ink-soft md:flex">
      <Keyboard className="size-4" aria-hidden />
      {items.map(([k, label]) => (
        <span key={label} className="flex items-center gap-1.5">
          <Kbd>{k}</Kbd> {label}
        </span>
      ))}
    </div>
  )
}
