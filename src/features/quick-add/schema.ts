import { z } from 'zod'
import { parseAmount } from './importFile'

/** Acepta "39,90" y "39.90"; vacío cuenta como sin valor. */
const integer = (msg: string) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? (v.trim() === '' ? undefined : Number(v)) : v),
    z.number({ error: msg }).int({ error: 'Debe ser un número entero' }),
  )

export const quickAddSchema = z.object({
  sku: z.string().trim().max(32, { error: 'Máximo 32 caracteres' }),
  internalCode: z.boolean(),
  pricePending: z.boolean(),
  name: z.string().trim().min(2, { error: 'Escribe el nombre del producto' }).max(120, { error: 'Máximo 120 caracteres' }),
  categoryId: z.string().min(1, { error: 'Elige una categoría' }),
  cost: z.preprocess(
    (v) => (typeof v === 'string' ? (v.trim() === '' ? null : parseAmount(v)) : v),
    z.number({ error: 'Precio de compra inválido' }).min(0, { error: 'No puede ser negativo' }).nullable(),
  ),
  // Un juguete a $0 se vendería gratis por error (en el mostrador y en la tienda online).
  price: z.string().transform((v) => v.trim() ? parseAmount(v) : 0),
  stock: integer('¿Cuántas unidades llegaron?').pipe(z.number().min(1, { error: 'Al menos 1 unidad' }).max(9999, { error: 'Como mucho 9.999 unidades por carga' })),
  ageMin: integer('Edad inválida').pipe(z.number().min(0).max(18, { error: 'Máximo 18 años' })),
  batteries: z.boolean(),
  minStock: integer('Stock mínimo inválido').pipe(z.number().min(0).max(999)),
  brand: z.string().trim().max(60),
  seasons: z.array(z.string()),
}).superRefine((v, ctx) => {
  if (!v.internalCode && (v.sku.length < 4 || !/^[\p{L}\p{N}-]+$/u.test(v.sku)))
    ctx.addIssue({ code: 'custom', path: ['sku'], message: 'Escanea o escribe al menos 4 letras, números o guiones.' })
  if (!v.pricePending && (!Number.isFinite(v.price) || v.price <= 0))
    ctx.addIssue({ code: 'custom', path: ['price'], message: 'Escribe un precio de venta mayor a $0.' })
})

export type QuickAddInput = z.input<typeof quickAddSchema>
export type QuickAddValues = z.output<typeof quickAddSchema>

/** Valores que se mantienen de un producto al siguiente dentro del mismo lote. */
export const STICKY_FIELDS = ['categoryId', 'ageMin', 'batteries', 'minStock', 'brand', 'seasons'] as const
