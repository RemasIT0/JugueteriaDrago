import { motion } from 'framer-motion'
import { LuFileSpreadsheet as FileSpreadsheet, LuKeyboard as Keyboard, LuListPlus as ListPlus, LuPackageCheck as PackageCheck, LuPackagePlus as PackagePlus } from 'react-icons/lu'
import { useCallback, useRef, useState } from 'react'
import clsx from 'clsx'
import { Kbd } from '@/components/ui/Button'
import { useCan } from '@/stores/auth'
import { BulkDropzone } from './components/BulkDropzone'
import { CameraScanner, cameraScanSupported } from './components/CameraScanner'
import { ListEntry } from './components/ListEntry'
import { QuickAddForm } from './components/QuickAddForm'
import { RecentStack } from './components/RecentStack'
import { RestockPanel } from './components/RestockPanel'
import { RecentReceptions } from './components/RecentReceptions'
import { IncomingDeliveries } from './components/IncomingDeliveries'
import { MOD } from '@/hooks/useHotkeys'

type Mode = 'reponer' | 'nuevo' | 'importar'

export default function QuickAddPage() {
  const [mode, setMode] = useState<Mode>('reponer')
  const canImport = useCan('productos.importar')
  const canCreate = useCan('productos.crear')
  const [lastMs, setLastMs] = useState<number | null>(null)
  const [camera, setCamera] = useState(false)
  const [prefill, setPrefill] = useState<{ sku?: string; name?: string } | undefined>()
  const [importFrom, setImportFrom] = useState<'lista' | 'archivo'>('lista')
  const undoRef = useRef<() => void>(() => {})
  // Con una entrega abierta, solo se ve su lista.
  const [receiving, setReceiving] = useState(false)
  const [receivedTick, setReceivedTick] = useState(0)

  // La cámara usa el mismo camino que el lector USB.
  const scanRef = useRef<(code: string) => void>(() => {})
  const onCameraScan = useCallback((code: string) => scanRef.current(code), [])
  const closeCamera = useCallback(() => setCamera(false), [])
  const openCamera = cameraScanSupported() ? () => setCamera(true) : undefined

  const go = (m: Mode) => {
    setPrefill(undefined)
    setMode(m)
  }
  const tabs = [
    ['reponer', 'Recibir mercadería', PackageCheck],
    ...(canCreate ? ([['nuevo', 'Producto nuevo', PackagePlus]] as const) : []),
    ...(canCreate ? ([['importar', canImport ? 'Importar varios' : 'Reponer desde una lista', FileSpreadsheet]] as const) : []),
  ] as const

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Cargar stock</h1>
          <p className="mt-1 text-sm font-semibold text-ink-soft">
            {mode === 'reponer'
              ? 'Llegó una entrega: elige el proveedor, escanea lo que vino y anota lo dañado o lo que faltó.'
              : mode === 'nuevo'
                ? 'Un juguete que todavía no está en el inventario: código, nombre, precio y cantidad.'
                : canImport ? 'Pega una lista o sube un archivo de Excel.' : 'Pega una lista para sumar unidades a productos que ya existen.'}
          </p>
        </div>
        <div role="tablist" aria-label="Qué vas a cargar" className="flex w-fit max-w-full overflow-x-auto rounded-2xl bg-sunken p-1">
          {tabs.map(([id, label, Icon]) => (
            <button
              key={id}
              role="tab"
              aria-selected={mode === id}
              onClick={() => go(id)}
              className={clsx(
                'relative flex h-11 shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-extrabold transition-colors sm:px-4',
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

      {mode === 'importar' ? (
        <div className="flex flex-col gap-4">
          {canImport && (
            <div className="flex gap-2" role="radiogroup" aria-label="Importar desde">
              {(
                [
                  ['lista', 'Pegar una lista', ListPlus],
                  ['archivo', 'Subir Excel', FileSpreadsheet],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={importFrom === id}
                  onClick={() => setImportFrom(id)}
                  className={clsx('flex h-10 items-center gap-2 rounded-xl px-4 text-sm font-extrabold', importFrom === id ? 'bg-ink text-surface' : 'bg-sunken text-ink-soft hover:text-ink')}
                >
                  <Icon className="size-4" aria-hidden /> {label}
                </button>
              ))}
            </div>
          )}
          {importFrom === 'archivo' && canImport ? <BulkDropzone /> : <ListEntry />}
        </div>
      ) : (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="flex min-w-0 flex-col gap-3">
            {mode === 'reponer' && <IncomingDeliveries onOpenChange={setReceiving} onReceived={() => setReceivedTick((n) => n + 1)} />}
            {mode === 'reponer' && receiving ? null : mode === 'reponer' ? (
              <RestockPanel
                undoRef={undoRef}
                scanRef={scanRef}
                onOpenCamera={openCamera}
                onReceived={() => setReceivedTick((n) => n + 1)}
                onCreate={(p) => {
                  setPrefill(p)
                  setMode('nuevo')
                }}
              />
            ) : (
              <>
                <QuickAddForm key={JSON.stringify(prefill ?? {})} prefill={prefill} onSaved={setLastMs} undoRef={undoRef} scanRef={scanRef} onOpenCamera={openCamera} />
                <ShortcutStrip />
              </>
            )}
          </div>
          {mode === 'reponer' ? <RecentReceptions version={receivedTick} /> : <RecentStack lastMs={lastMs} onUndo={() => undoRef.current()} />}
        </div>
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
