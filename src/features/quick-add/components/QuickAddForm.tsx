import { zodResolver } from '@hookform/resolvers/zod'
import { AnimatePresence, motion, useAnimate } from 'framer-motion'
import { LuCamera as Camera, LuCheck as Check, LuImagePlus as ImagePlus, LuPackageCheck as PackageCheck, LuRotateCcw as RotateCcw, LuSparkles as Sparkles, LuX as X } from 'react-icons/lu'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { Button, Kbd } from '@/components/ui/Button'
import { Field, Input, Select } from '@/components/ui/Field'
import { StockPips } from '@/components/ui/Board'
import { askText } from '@/lib/ask'
import { toast } from '@/components/ui/Toaster'
import { formatAge, formatPrice, uid } from '@/lib/format'
import { marginFor, realMargin, recommendedPrice } from '@/lib/pricing'
import { BOARD } from '@/lib/colors'
import clsx from 'clsx'
import { parseAmount } from '../importFile'
import { useInventory } from '@/stores/inventory'
import { useLote } from '@/stores/lote'
import { useCan } from '@/stores/auth'
import { confirmOutsidePurchase } from '@/stores/incoming'
import { nextBoardColor } from '@/services/commerce'
import type { Category, Product } from '@/types'
import { quickAddSchema, type QuickAddInput, type QuickAddValues } from '../schema'
import { MOD, useHotkeys } from '@/hooks/useHotkeys'
import { useScannerDetection } from '../hooks/useScannerDetection'
import { productsApi } from '@/services/api'
import { downloadBarcode } from '@/lib/internalBarcode'
import { CategoryPicker } from './CategoryPicker'

const EMPTY: QuickAddInput = {
  sku: '',
  internalCode: false,
  pricePending: false,
  name: '',
  categoryId: '',
  price: '',
  stock: '',
  ageMin: '3',
  batteries: false,
  minStock: '5',
  brand: '',
  cost: '',
  seasons: [],
}

/** Campos de plantilla: se pre-llenan desde la categoría salvo que el usuario los toque. */
const TEMPLATE_FIELDS = ['ageMin', 'batteries', 'minStock'] as const

function templateValues(cat?: Category) {
  return {
    ageMin: String(cat?.defaults.ageMin ?? 3),
    batteries: cat?.defaults.batteries ?? false,
    minStock: String(cat?.defaults.minStock ?? 5),
  }
}

interface Props {
  /** Lo que se escribió al buscar en «Reponer stock» y no estaba en el inventario. */
  prefill?: { sku?: string; name?: string }
  onSaved: (ms: number) => void
  onOpenCamera?: () => void
  /** Registro de la función de deshacer, para que la pila de recientes pueda llamarla. */
  undoRef: React.MutableRefObject<() => void>
  /** Entrada de códigos desde otras fuentes (cámara). */
  scanRef: React.MutableRefObject<(code: string) => void>
}

export function QuickAddForm({ onSaved, onOpenCamera, undoRef, scanRef, prefill }: Props) {
  const categories = useInventory((s) => s.categories)
  const seasonsList = useInventory((s) => s.seasons)
  const addCategory = useInventory((s) => s.addCategory)
  const canCreateCategory = useCan('categorias.crear')
  const settings = useInventory((s) => s.settings)
  const products = useInventory((s) => s.products)
  const addOptimistic = useInventory((s) => s.addOptimistic)
  const addPhoto = useInventory((s) => s.addPhoto)
  const [photo, setPhoto] = useState<File | null>(null)
  const restock = useInventory((s) => s.restock)
  const undoEntry = useInventory((s) => s.undoEntry)
  const { lote, record, undoLast, lastCategoryId, setLastCategory, setSupplier } = useLote()
  const suppliers = useInventory((s) => s.suppliers)

  const startCategory = lastCategoryId && categories.some((c) => c.id === lastCategoryId) ? lastCategoryId : ''
  const startCat = categories.find((c) => c.id === startCategory)

  const {
    register,
    control,
    handleSubmit,
    reset,
    setValue,
    getValues,
    watch,
    formState: { errors },
  } = useForm<QuickAddInput, unknown, QuickAddValues>({
    resolver: zodResolver(quickAddSchema),
    // Valida al guardar y luego en vivo mientras se corrige: sin avisos mientras se teclea rápido.
    mode: 'onSubmit',
    reValidateMode: 'onChange',
    defaultValues: { ...EMPTY, sku: prefill?.sku ?? '', name: prefill?.name ?? '', categoryId: startCategory, ...templateValues(startCat) },
  })

  /** Campos de plantilla que el usuario cambió a mano en este producto. */
  const manual = useRef(new Set<string>())
  const [scope, animate] = useAnimate()
  const [savedTick, setSavedTick] = useState(0)
  const [showTpl, setShowTpl] = useState(false)

  // ── Producto existente: si el código ya está, guardar = reponer stock ──────────
  const internalCode = watch('internalCode')
  const pricePending = watch('pricePending')
  const [createdCode, setCreatedCode] = useState('')
  const savingSpecial = useRef(false)
  const sku = watch('sku')
  const categoryId = watch('categoryId')
  const existing = useMemo<Product | undefined>(
    () => (!internalCode && sku?.trim().length >= 4 ? products.find((p) => p.sku === sku.trim()) : undefined),
    [sku, products, internalCode],
  )

  useEffect(() => {
    if (!existing) return
    setValue('name', existing.name, { shouldValidate: true })
    setValue('categoryId', existing.categoryId, { shouldValidate: true })
    setValue('pricePending', !!existing.pricePending)
    setValue('price', String(existing.price), { shouldValidate: true })
    setValue('cost', existing.cost === null ? '' : String(existing.cost))
    setValue('seasons', existing.seasons)
    setValue('ageMin', String(existing.ageMin))
    setValue('batteries', existing.batteries)
    setValue('minStock', String(existing.minStock))
    setValue('brand', existing.brand)
  }, [existing, setValue])

  const tplOpen = showTpl || !!errors.ageMin || !!errors.minStock

  // ── Plantillas inteligentes ────────────────────────────────────────────────────
  const category = categories.find((c) => c.id === categoryId)
  // Precio recomendado y margen real, en vivo mientras se escribe.
  const margin = marginFor(category, settings)
  const costNum = parseAmount(watch('cost') as string)
  const priceNum = parseAmount(watch('price') as string)
  const recommended = Number.isFinite(costNum) ? recommendedPrice(costNum, margin) : null
  const priceMargin = Number.isFinite(costNum) && Number.isFinite(priceNum) ? realMargin(priceNum, costNum) : null
  const chooseCategory = useCallback(
    (id: string) => {
      setValue('categoryId', id, { shouldValidate: true, shouldDirty: true })
      const tpl = templateValues(categories.find((c) => c.id === id))
      for (const f of TEMPLATE_FIELDS) if (!manual.current.has(f)) setValue(f, tpl[f])
    },
    [categories, setValue],
  )

  const createCategory = async () => {
    const name = await askText({ title: 'Nueva categoría', message: 'Se crea con los valores de siempre (desde 3 años, sin pilas, stock mínimo 5). Después la puedes ajustar en Categorías.', label: 'Nombre de la categoría', placeholder: 'Ej.: Disfraces', confirmLabel: 'Crear categoría', maxLength: 40 })
    if (!name) return
    try {
      const cat = await addCategory({ name, color: nextBoardColor(categories), defaults: { ageMin: 3, batteries: false, minStock: 5 } })
      chooseCategory(cat.id)
      toast({ tone: 'ok', text: `Categoría «${cat.name}» creada` })
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo crear la categoría.' })
    }
  }

  // ── Guardar y siguiente ────────────────────────────────────────────────────────
  // El foco se mueve directo en el DOM: setFocus de RHF usa setTimeout y, con un lector
  // o alguien tecleando rápido, las primeras teclas caerían en el campo anterior.
  const skuInput = useRef<HTMLInputElement | null>(null)
  const focusSku = useCallback(() => {
    skuInput.current?.focus()
    skuInput.current?.select()
  }, [])
  const focusField = (name: 'sku' | 'name' | 'price' | 'stock') => {
    const el = document.getElementById(`qa-${name}`) as HTMLInputElement | null
    el?.focus()
    el?.select()
  }

  const onValid = async (v: QuickAddValues) => {
    if (savingSpecial.current) return
    const t0 = performance.now()
    const at = new Date().toISOString()

    if (existing) {
      if (!(await confirmOutsidePurchase([existing.id]))) return
      void restock(existing.id, v.stock).catch(() =>
        toast({ tone: 'error', text: `No se pudo reponer ${existing.name}. Revisa la conexión.` }),
      )
      record({ id: uid('e'), kind: 'reposicion', productId: existing.id, sku: v.sku, name: existing.name, categoryId: existing.categoryId, qty: v.stock, stock: existing.stock + v.stock, minStock: existing.minStock, at })
    } else {
      const input = {
        sku: v.sku,
        name: v.name,
        categoryId: v.categoryId,
        supplierId: lote.supplierId,
        price: v.pricePending ? 0 : v.price,
        pricePending: v.pricePending,
        internalCode: v.internalCode,
        stock: v.stock,
        minStock: v.minStock,
        ageMin: v.ageMin,
        batteries: v.batteries,
        brand: v.brand,
        cost: v.cost,
        seasons: v.seasons,
        loteId: lote.id,
      }
      // El producto se guarda primero: si la foto falla, no se pierde la carga.
      const file = photo
      const uploadPhoto = (productId: string) =>
        file
          ? addPhoto(productId, file).catch(() => toast({ tone: 'error', text: `${v.name} se guardó, pero sin la foto. Agrégala desde su ficha.` }))
          : Promise.resolve()
      let id: string
      let code = v.sku
      if (v.internalCode || v.pricePending) {
        savingSpecial.current = true
        try {
          const saved = await productsApi.create({ ...input, sku: v.internalCode ? '' : v.sku })
          id = saved.id
          code = saved.sku
          if (v.internalCode) setCreatedCode(saved.sku)
          void uploadPhoto(saved.id).then(() => useInventory.getState().refreshProducts())
        } catch (error) {
          toast({ tone: 'error', text: error instanceof Error ? error.message : 'No se pudo guardar el producto.' })
          return
        } finally { savingSpecial.current = false }
      } else id = addOptimistic(input, (savedId) => void uploadPhoto(savedId))
      record({ id: uid('e'), kind: 'nuevo', productId: id, sku: code, name: v.name, categoryId: v.categoryId, qty: v.stock, stock: v.stock, minStock: v.minStock, at })
    }

    // Se limpia todo menos lo que suele repetirse dentro del lote.
    focusSku()
    setLastCategory(v.categoryId)
    setPhoto(null)
    manual.current.clear()
    const cat = categories.find((c) => c.id === v.categoryId)
    // keepFieldsRef: sin él, reset() vacía el registro de campos y lo que se teclee después se pierde.
    reset({ ...EMPTY, categoryId: v.categoryId, brand: v.brand, seasons: v.seasons, ...templateValues(cat) }, { keepFieldsRef: true })
    onSaved(performance.now() - t0)

    setSavedTick((n) => n + 1)
    void animate(scope.current, { x: [0, 18, 0], opacity: [1, 0.35, 1] }, { duration: 0.28, ease: [0.16, 1, 0.3, 1] })
  }

  const showErrors = handleSubmit(
    () => {},
    (errs) => {
      const first = (['sku', 'name', 'categoryId', 'price', 'stock'] as const).find((k) => errs[k])
      if (first && first !== 'categoryId') focusField(first)
    },
  )

  /**
   * Validación síncrona: si todo está bien se guarda en el mismo tick (sin esperar al resolver).
   * Si no, handleSubmit muestra los errores y activa la revalidación en vivo hasta corregirlos.
   */
  const submit = () => {
    const parsed = quickAddSchema.safeParse(getValues())
    if (parsed.success) void onValid(parsed.data)
    else void showErrors()
  }

  const clearCurrent = useCallback(() => {
    focusSku()
    setPhoto(null)
    manual.current.clear()
    const { categoryId: cid, brand, seasons } = getValues()
    reset({ ...EMPTY, categoryId: cid, brand, seasons, ...templateValues(categories.find((c) => c.id === cid)) }, { keepFieldsRef: true })
  }, [categories, focusSku, getValues, reset])

  // ── Deshacer el último ─────────────────────────────────────────────────────────
  undoRef.current = () => {
    const last = undoLast()
    if (!last) return
    focusSku()
    undoEntry(last)
      .then(() => toast({ tone: 'ok', text: `Deshecho: ${last.name}` }))
      .catch((e) => {
        // Si no se pudo, la entrada vuelve a la pista para que no quede descuadrada.
        record(last)
        toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo deshacer.' })
      })
  }

  // ── Teclado y escáner ──────────────────────────────────────────────────────────
  const hotkeys: Record<string, () => void> = {
    'mod+enter': submit,
    'alt+n': clearCurrent,
    'mod+n': clearCurrent, // Chrome reserva Ctrl+N fuera de una app instalada; Alt+N siempre funciona.
    'mod+z': () => {
      const el = document.activeElement
      if (!(el instanceof HTMLInputElement) || el.value === '') undoRef.current()
    },
  }
  categories.slice(0, 9).forEach((c, i) => (hotkeys[`alt+${i + 1}`] = () => chooseCategory(c.id)))
  useHotkeys(hotkeys)

  const onScan = (code: string) => {
    setValue('internalCode', false)
    setValue('sku', code, { shouldValidate: true })
    // Si existe, solo falta la cantidad; si es nuevo, el nombre.
    const known = useInventory.getState().products.some((p) => p.sku === code)
    focusField(known ? 'stock' : 'name')
  }
  scanRef.current = onScan
  useScannerDetection({ onScan })

  // Si se entra directo a esta página, las categorías llegan después del primer render:
  // en cuanto llegan se restaura la última usada, sin pisar una elección hecha mientras tanto.
  useEffect(() => {
    if (startCategory && !getValues('categoryId')) chooseCategory(startCategory)
  }, [startCategory, chooseCategory, getValues])

  useEffect(() => {
    // Con el código ya escrito, se sigue por el nombre.
    if (prefill?.sku) focusField('name')
    else focusSku()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSku])

  const skuField = register('sku')

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      noValidate
      className="flex flex-col rounded-3xl bg-surface shadow-card"
      aria-label="Cargar un producto"
    >
      <fieldset className="flex flex-col gap-3 rounded-t-3xl bg-sunken/60 px-4 pb-4 pt-4 sm:px-6">
        <legend className="sr-only">Categoría y datos que se completan solos</legend>
        <Field label="Categoría" htmlFor="qa-category" error={errors.categoryId?.message}>
          <Controller
            control={control}
            name="categoryId"
            render={({ field }) => (
              <CategoryPicker
                ref={field.ref}
                categories={categories}
                value={field.value}
                onChange={chooseCategory}
                invalid={!!errors.categoryId}
                describedBy={errors.categoryId ? 'qa-category-error' : undefined}
                onCreate={canCreateCategory ? createCategory : undefined}
              />
            )}
          />
        </Field>

        <label className="flex flex-col gap-1.5 sm:max-w-xs">
          <span className="text-sm font-extrabold">Proveedor</span>
          <Select value={lote.supplierId ?? ''} onChange={(e) => setSupplier(e.target.value || null)} className="h-11">
            <option value="">Sin proveedor</option>
            {suppliers.map((sp) => (
              <option key={sp.id} value={sp.id}>
                {sp.name}
              </option>
            ))}
          </Select>
        </label>
        {/* Los datos de la plantilla se completan solos: se muestran en una línea y se abren solo para cambiarlos. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-extrabold text-ink-soft">
          <Sparkles className="size-4 text-sol-ink" strokeWidth={2.5} aria-hidden />
          <span className="min-w-0 flex-1">
            {category
              ? `Se completa solo: ${formatAge(Number(watch('ageMin')))}, ${watch('batteries') ? 'con baterías' : 'sin baterías'}, aviso con stock ≤ ${watch('minStock')}${watch('brand') ? `, marca ${watch('brand')}` : ''}${watch('seasons').length ? `, ${watch('seasons').length} temporada${watch('seasons').length === 1 ? '' : 's'}` : ''}.`
              : 'Elige una categoría y la edad, las baterías y el aviso de stock se completan solos.'}
          </span>
          <button type="button" onClick={() => setShowTpl((v) => !v)} aria-expanded={tplOpen} className="rounded-md font-black text-turquesa-ink underline decoration-dotted underline-offset-2 hover:decoration-solid">
            {tplOpen ? 'Listo' : 'Cambiar'}
          </button>
        </div>
        {tplOpen && (
          <>
        {seasonsList.length > 0 && (
          <Controller
            control={control}
            name="seasons"
            render={({ field }) => (
              <div role="group" aria-label="Temporadas" className="flex flex-wrap items-center gap-2">
                <span className="mr-1 text-xs font-extrabold text-ink-soft">Temporadas</span>
                {seasonsList.map((s) => {
                  const on = field.value.includes(s.id)
                  return (
                    <button
                      key={s.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => field.onChange(on ? field.value.filter((x) => x !== s.id) : [...field.value, s.id])}
                      className={clsx(
                        'flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-extrabold transition-colors',
                        on ? clsx(BOARD[s.color].fill, 'text-on-fill') : 'bg-surface text-ink-soft hover:text-ink',
                      )}
                    >
                      {on && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
                      {s.name}
                    </button>
                  )
                })}
              </div>
            )}
          />
        )}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Edad mínima" htmlFor="qa-age" error={errors.ageMin?.message}>
            <Input
              id="qa-age"
              inputMode="numeric"
              className="num h-11"
              {...register('ageMin', { onChange: () => manual.current.add('ageMin') })}
            />
          </Field>
          <Field label="Requiere baterías" htmlFor="qa-batteries">
            <Controller
              control={control}
              name="batteries"
              render={({ field }) => (
                <button
                  id="qa-batteries"
                  type="button"
                  role="switch"
                  aria-checked={field.value}
                  onClick={() => {
                    manual.current.add('batteries')
                    field.onChange(!field.value)
                  }}
                  className="flex h-11 items-center gap-3 rounded-xl border-2 border-line bg-surface px-3 text-[0.9375rem] font-bold"
                >
                  <span className={`relative h-6 w-10 rounded-full transition-colors ${field.value ? 'bg-turquesa' : 'bg-line'}`}>
                    <motion.span
                      className="absolute top-1 size-4 rounded-full bg-surface shadow"
                      animate={{ left: field.value ? 20 : 4 }}
                      transition={{ type: 'spring', stiffness: 700, damping: 32 }}
                    />
                  </span>
                  {field.value ? 'Sí' : 'No'}
                </button>
              )}
            />
          </Field>
          <Field label="Avisar con stock ≤" htmlFor="qa-min" error={errors.minStock?.message}>
            <Input
              id="qa-min"
              inputMode="numeric"
              className="num h-11"
              {...register('minStock', { onChange: () => manual.current.add('minStock') })}
            />
          </Field>
          <Field label="Marca (opcional)" htmlFor="qa-brand">
            <Input id="qa-brand" autoComplete="off" className="h-11" placeholder="Se mantiene" {...register('brand')} />
          </Field>
        </div>
          </>
        )}
      </fieldset>
      <div ref={scope} className="flex flex-col gap-5 p-4 sm:p-6">
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
          <Field
            label="Código de barras / SKU"
            htmlFor="qa-sku"
            error={errors.sku?.message}
            hint={existing ? undefined : 'Escanea con el lector o escribe el código'}
          >
            <div className="flex gap-2">
              <Input
                id="qa-sku"
                data-scan-target="true"
                readOnly={internalCode}
                autoComplete="off"
                inputMode="text"
                spellCheck={false}
                className="num text-base tracking-wide"
                aria-invalid={!!errors.sku}
                aria-describedby={errors.sku ? 'qa-sku-error' : undefined}
                {...skuField}
                ref={(el) => {
                  skuField.ref(el)
                  skuInput.current = el
                }}
                onKeyDown={(e) => {
                  // Enter en el código avanza al siguiente campo útil en vez de guardar.
                  if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                    e.preventDefault()
                    onScan(e.currentTarget.value.trim())
                  }
                }}
              />
              {onOpenCamera && (
                <Button variant="secondary" size="lg" className="w-12 px-0" onClick={onOpenCamera} aria-label="Escanear con la cámara">
                  <Camera size={20} className="shrink-0" strokeWidth={2.5} />
                </Button>
              )}
            </div>
            {!existing && <label className="mt-2 flex items-center gap-2 text-sm font-bold">
              <input type="checkbox" {...register('internalCode')} /> Producto sin código de barras
            </label>}
            {createdCode && <Button variant="ghost" size="sm" onClick={() => downloadBarcode(createdCode)}>Descargar etiqueta {createdCode}</Button>}
          </Field>

          <Field label="Nombre del producto" htmlFor="qa-name" error={errors.name?.message}>
            <Input
              id="qa-name"
              autoComplete="off"
              placeholder="Ej.: Rompecabezas Selva 500 piezas"
              readOnly={!!existing}
              aria-invalid={!!errors.name}
              aria-describedby={errors.name ? 'qa-name-error' : undefined}
              className={existing ? 'bg-sunken' : undefined}
              {...register('name')}
            />
          </Field>
        </div>

        <AnimatePresence initial={false}>
          {existing && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="overflow-hidden"
            >
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl bg-cielo-wash px-4 py-3 text-sm font-bold text-cielo-ink">
                <PackageCheck className="size-5 shrink-0" strokeWidth={2.5} aria-hidden />
                <span>
                  Ya está en el inventario con <span className="num">{existing.stock}</span> unidades. Al guardar se suma la cantidad.
                </span>
                <StockPips product={existing} withLabel />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
          <Field label="Precio de compra" htmlFor="qa-cost" error={errors.cost?.message} hint={existing ? undefined : 'Lo que te cobra el proveedor'}>
            <Input
              id="qa-cost"
              inputMode="decimal"
              autoComplete="off"
              placeholder="Opcional"
              className="num"
              readOnly={!!existing}
              aria-invalid={!!errors.cost}
              {...register('cost')}
            />
          </Field>
          <Field
            label="Precio de venta"
            htmlFor="qa-price"
            error={errors.price?.message}
            hint={
              !existing && !pricePending && recommended !== null ? (
                <button
                  type="button"
                  onClick={() => setValue('price', String(recommended), { shouldValidate: true })}
                  className="num rounded-md font-extrabold text-turquesa-ink underline decoration-dotted underline-offset-2 hover:decoration-solid"
                >
                  Usar recomendado {formatPrice(recommended)} (+{margin}%)
                </button>
              ) : priceMargin !== null ? (
                <span className={priceMargin < 15 ? 'font-extrabold text-peligro' : undefined}>Margen {priceMargin.toFixed(0)}%</span>
              ) : undefined
            }
          >
            <Input
              id="qa-price"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0,00"
              className="num"
              readOnly={!!existing || pricePending}
              aria-invalid={!!errors.price}
              aria-describedby={errors.price ? 'qa-price-error' : undefined}
              {...register('price')}
            />
            {!existing && <label className="mt-2 flex items-center gap-2 text-sm font-bold"><input type="checkbox" {...register('pricePending')} /> Dejar precio pendiente</label>}
          </Field>
          <Field label={existing ? 'Unidades que llegaron' : 'Cantidad recibida'} htmlFor="qa-stock" error={errors.stock?.message}>
            <Input
              id="qa-stock"
              inputMode="numeric"
              autoComplete="off"
              placeholder="0"
              className="num"
              aria-invalid={!!errors.stock}
              aria-describedby={errors.stock ? 'qa-stock-error' : undefined}
              {...register('stock')}
            />
          </Field>
        </div>

        {!existing && <PhotoField file={photo} onChange={setPhoto} />}
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t-2 border-line/70 px-4 py-4 sm:px-6">
        <Button type="submit" variant="primary" size="lg" className="relative min-w-[15rem] flex-1 overflow-hidden sm:flex-none">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={savedTick}
              className="flex items-center gap-2.5"
              initial={savedTick ? { y: 18, opacity: 0 } : false}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -18, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 600, damping: 30 }}
            >
              {savedTick > 0 && <SavedCheck />}
              {existing ? 'Reponer y siguiente' : 'Guardar y siguiente'}
            </motion.span>
          </AnimatePresence>
          <Kbd className="ml-1 hidden sm:inline-flex">{MOD} ↵</Kbd>
        </Button>
        <Button variant="ghost" onClick={clearCurrent}>
          <RotateCcw className="size-4" strokeWidth={2.5} aria-hidden />
          Limpiar
          <Kbd className="hidden sm:inline-flex">Alt N</Kbd>
        </Button>
      </div>

    </form>
  )
}

/** Foto del juguete nuevo: en el celular se puede sacar en el momento; también se puede soltar un archivo. */
function PhotoField({ file, onChange }: { file: File | null; onChange: (f: File | null) => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!file) return setUrl(null)
    const u = URL.createObjectURL(file)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [file])
  const pick = async (f?: File) => {
    if (!f) return
    try {
      // Se abre antes de guardar: un formato que el navegador no lee (p. ej. HEIC) se avisa acá.
      ;(await createImageBitmap(f)).close()
      onChange(f)
    } catch {
      toast({ tone: 'error', text: 'No se pudo leer esa imagen. Usa una foto JPG, PNG o WebP.' })
    }
  }
  return (
    <div
      className="flex items-center gap-3"
      onDragOver={(e) => (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => (e.preventDefault(), setOver(false), void pick(e.dataTransfer.files[0]))}
    >
      <label
        className={clsx(
          'flex cursor-pointer items-center justify-center gap-2 overflow-hidden rounded-xl border-2 border-dashed text-sm font-extrabold text-ink-soft transition-colors focus-within:shadow-focus hover:border-ink-soft/50 hover:text-ink',
          over ? 'border-turquesa bg-turquesa-wash' : 'border-line',
          url ? 'size-20 shrink-0' : 'h-12 w-full sm:w-auto sm:px-5',
        )}
      >
        {url ? (
          <img src={url} alt="Foto del producto" className="size-full object-cover" />
        ) : (
          <>
            <ImagePlus className="size-5" strokeWidth={2.4} aria-hidden /> Agregar foto (opcional)
          </>
        )}
        <input type="file" accept="image/*" aria-label={url ? 'Cambiar foto' : 'Agregar foto'} className="sr-only" onChange={(e) => (void pick(e.target.files?.[0]), (e.target.value = ''))} />
      </label>
      {url && (
        <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
          <X className="size-4" aria-hidden /> Quitar foto
        </Button>
      )}
    </div>
  )
}

/** Check que se dibuja dentro del botón al guardar. */
function SavedCheck() {
  return (
    <motion.span
      className="grid size-6 place-items-center rounded-full bg-turquesa text-on-fill"
      initial={{ scale: 0.3, rotate: -40 }}
      animate={{ scale: 1, rotate: 0 }}
      transition={{ type: 'spring', stiffness: 700, damping: 15 }}
      aria-hidden
    >
      <Check className="size-4" strokeWidth={3.5} />
    </motion.span>
  )
}
