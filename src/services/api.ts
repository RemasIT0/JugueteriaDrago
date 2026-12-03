/**
 * Capa de datos. Toda la app habla con estas funciones y nunca con la base directamente.
 * Con Supabase configurado (.env.local) cada operación es una función de la base que valida
 * permisos en el servidor; sin él, se guarda en la base local del navegador (localDb.ts).
 *
 * En modo local, cada operación valida permisos, guarda de inmediato, deja un movimiento
 * de stock cuando el stock cambia y registra en la actividad las acciones sensibles.
 */
import { seedCategories, seedProducts, seedSuppliers } from '@/mocks/seed'
import { defaultSeasons } from '@/lib/defaults'
import { formatPrice, uid } from '@/lib/format'
import { can } from '@/lib/permissions'
import type { Category, PriceChange, Product, ProductInput, StockMovement, Supplier } from '@/types'
import { audit } from './audit'
import { requirePermission } from './auth'
import { ApiError } from './http'
import { internalBarcode } from '@/lib/internalBarcode'
import { changeLocal, loadDb, markInitialized, save, type Tables } from './localDb'
import { currentUser } from './session'
import { cloud, rpc } from './supabase'

function build(input: ProductInput): Product {
  const at = new Date().toISOString()
  return { photos: [], ...input, id: uid('prd'), createdAt: at, updatedAt: at }
}

function assertUniqueSku(products: Product[], sku: string, ignoreId?: string) {
  if (products.some((p) => p.sku === sku && p.id !== ignoreId)) throw new ApiError(409, `Ya existe un producto con el código ${sku}`)
}

function movement(productId: string, delta: number, reason: StockMovement['reason'], note?: string): StockMovement {
  return { id: uid('mov'), productId, date: new Date().toISOString(), delta, reason, userId: currentUser()?.id, note }
}

/** Deja asentado un cambio de precio o de costo. Devuelve si hubo cambio. */
function logPriceChange(db: Tables, before: Product, after: Product, note: string) {
  if (before.price === after.price && before.cost === after.cost) return false
  db.priceChanges.unshift({
    productId: after.id,
    at: new Date().toISOString(),
    oldPrice: before.price,
    newPrice: after.price,
    oldCost: before.cost,
    newCost: after.cost,
    userName: currentUser()?.name ?? 'Sistema',
    note,
  })
  return true
}

/** Foto como data URL: en modo local tiene que sobrevivir a recargas. Se reduce para no llenar el disco. */
async function fileToDataUrl(file: File, max = 1200): Promise<string> {
  const bmp = await createImageBitmap(file)
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height))
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * scale), height: Math.round(bmp.height * scale) })
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.82)
}

/** Límites de la ficha de tienda (los mismos que valida la base en la nube). */
export const DETAILS_LIMITS = { description: 1500, features: 12, feature: 120 } as const

/** Validación del producto en la capa de datos local (misma regla que validate_product en la nube). */
function assertProductInput(p: ProductInput) {
  if (!p.sku?.trim()) throw new ApiError(400, 'Falta el código del producto')
  if (!p.name?.trim()) throw new ApiError(400, 'Falta el nombre del producto')
  if (!p.pricePending && !(p.price > 0)) throw new ApiError(400, 'El precio de venta tiene que ser mayor a $0')
  if (p.cost != null && !(p.cost >= 0)) throw new ApiError(400, 'El precio de compra no puede ser negativo')
  if (!Number.isInteger(p.stock) || p.stock < 0) throw new ApiError(400, 'La cantidad debe ser un número entero no negativo')
}

const viewProduct = (product: Product): Product => ({ ...structuredClone(product), cost: can(currentUser()?.role, 'costos.ver') ? product.cost : null })

export const productsApi = {
  async list(): Promise<Product[]> {
    if (cloud) return rpc('list_products')
    requirePermission('inventario.ver')
    return (await loadDb()).products.map(viewProduct)
  },

  async create(input: ProductInput): Promise<Product> {
    if (cloud) return rpc('product_create', { p: input })
    requirePermission('productos.crear')
    return changeLocal(['products', 'movements', 'internalCodeSequence'], (db) => {
      const generate = input.internalCode && !input.sku.trim()
      let sku = input.sku.trim()
      if (generate) {
        const used = new Set(db.products.map((p) => p.sku))
        const previous = db.internalCodeSequence[0] ?? db.products.reduce((max, p) =>
          p.internalCode && /^20\d{11}$/.test(p.sku) ? Math.max(max, Number(p.sku.slice(2, 12))) : max, 0)
        let serial = previous
        do { sku = internalBarcode(++serial) } while (used.has(sku))
        db.internalCodeSequence[0] = serial
      }
      const data = { ...input, sku, internalCode: !!generate, price: input.pricePending ? 0 : input.price }
      assertProductInput(data)
      assertUniqueSku(db.products, sku)
      const product = build(data)
      db.products.unshift(product)
      db.movements.unshift(movement(product.id, product.stock, 'alta', input.loteId ? 'Carga de productos' : undefined))
      return structuredClone(product)
    })
  },

  // Todo o nada: si una fila falla, no se guarda ninguna.
  async bulkCreate(inputs: ProductInput[]): Promise<Product[]> {
    if (cloud) return rpc('product_bulk_create', { p_items: inputs })
    requirePermission('productos.importar')
    const db = await loadDb()
    const seen = new Set<string>()
    for (const i of inputs) {
      assertProductInput(i)
      assertUniqueSku(db.products, i.sku)
      if (seen.has(i.sku)) throw new ApiError(409, `El código ${i.sku} está repetido en el archivo`)
      seen.add(i.sku)
    }
    const created = inputs.map(build)
    db.products.unshift(...created)
    db.movements.unshift(...created.map((p) => movement(p.id, p.stock, 'alta', 'Importación de archivo')))
    await Promise.all([save('products'), save('movements')])
    await audit('Importación', `${created.length} productos desde archivo`)
    return structuredClone(created)
  },

  /**
   * Cambio de precios masivo (aumento por %). Todo o nada: si un producto falla, no se cambia ninguno.
   * cost solo se toca si viene en el ítem.
   */
  async setPrices(items: { id: string; price: number; cost?: number | null }[], note: string): Promise<Product[]> {
    if (cloud) return rpc('products_set_prices', { p_items: items, p_note: note })
    requirePermission('precios.editar')
    if (!items.length) throw new ApiError(400, 'No hay productos para cambiar')
    const db = await loadDb()
    // Primero se valida todo; recién después se toca algo.
    const targets = items.map((it) => {
      const p = db.products.find((x) => x.id === it.id)
      if (!p) throw new ApiError(404, 'Un producto ya no existe: vuelve a abrir el aumento')
      if (!(it.price > 0)) throw new ApiError(400, 'Hay un precio de venta en $0 o inválido')
      if (it.cost != null && !(it.cost >= 0)) throw new ApiError(400, 'Hay un costo inválido')
      return { p, it }
    })
    const now = new Date().toISOString()
    for (const { p, it } of targets) {
      const before = { ...p }
      p.price = Math.round(it.price * 100) / 100
      if ('cost' in it) p.cost = it.cost == null ? null : Math.round(it.cost * 100) / 100
      p.updatedAt = now
      logPriceChange(db, before, p, note.trim() || 'Aumento masivo')
    }
    await Promise.all([save('products'), save('priceChanges')])
    await audit('Cambio de precios masivo', `${note.trim() || 'Precios actualizados'} · ${items.length} producto${items.length === 1 ? '' : 's'}`)
    return targets.map(({ p }) => structuredClone(p))
  },

  // Suma unidades que llegaron (cualquier usuario).
  async restock(id: string, qty: number): Promise<Product> {
    if (cloud) return rpc('product_restock', { p_id: id, p_qty: qty })
    requirePermission('productos.reponer')
    if (!Number.isInteger(qty) || qty <= 0) throw new ApiError(400, 'La cantidad debe ser un número entero mayor a 0')
    return changeLocal(['products', 'movements'], (db) => {
      const p = db.products.find((x) => x.id === id)
      if (!p) throw new ApiError(404, 'El producto ya no existe')
      p.stock += qty
      p.updatedAt = new Date().toISOString()
      db.movements.unshift(movement(p.id, qty, 'ingreso', 'Reposición'))
      return viewProduct(p)
    })
  },

  // Un cambio de stock por esta vía es un ajuste y exige motivo.
  async update(id: string, patch: Partial<ProductInput>, reason?: string): Promise<Product> {
    if (cloud) return rpc('product_update', { p_id: id, p_patch: patch, p_reason: reason ?? null })
    const { product, before, stockChanges, priceChanges } = await changeLocal(['products', 'priceChanges', 'movements'], (db) => {
      const { pricePending: _pending, internalCode: _internal, stockVersion: _version, ...allowedPatch } = patch
      patch = allowedPatch
      const i = db.products.findIndex((p) => p.id === id)
      if (i < 0) throw new ApiError(404, 'El producto ya no existe')
      const before = db.products[i]
      const stockChanges = patch.stock !== undefined && patch.stock !== before.stock
      if (stockChanges) {
        requirePermission('stock.ajustar')
        if (!reason?.trim()) throw new ApiError(400, 'Indica el motivo del ajuste de stock')
        if (!Number.isInteger(patch.stock) || patch.stock! < 0) throw new ApiError(400, 'El stock debe ser un número entero no negativo')
      } else {
        requirePermission('productos.editar')
      }
      const priceChanges = patch.price !== undefined && patch.price !== before.price
      if (priceChanges) {
        requirePermission('precios.editar')
        if (!(patch.price! > 0)) throw new ApiError(400, 'El precio de venta tiene que ser mayor a $0')
      }
      // El costo solo lo cambia quien puede verlo (igual que en la nube).
      if ('cost' in patch && !can(currentUser()?.role, 'costos.ver')) delete patch.cost
      if (patch.sku) assertUniqueSku(db.products, patch.sku, id)
      db.products[i] = { ...before, ...patch, pricePending: priceChanges ? false : before.pricePending, internalCode: patch.sku && patch.sku !== before.sku ? false : before.internalCode, updatedAt: new Date().toISOString() }
      logPriceChange(db, before, db.products[i], before.pricePending && priceChanges ? 'Precio aprobado' : '')
      if (stockChanges) db.movements.unshift(movement(id, patch.stock! - before.stock, 'ajuste', reason))
      return { product: viewProduct(db.products[i]), before, stockChanges, priceChanges }
    })
    if (stockChanges) await audit('Ajuste de stock', before.name + ': ' + before.stock + ' → ' + product.stock + ' · ' + reason)
    if (priceChanges) await audit(before.pricePending ? 'Precio aprobado' : 'Cambio de precio', before.name + ': ' + formatPrice(before.price) + ' → ' + formatPrice(product.price))
    return product
  },

  /** Historial de precios del producto (el más reciente primero). El costo solo para quien puede verlo. */
  async priceHistory(id: string): Promise<PriceChange[]> {
    if (cloud) return rpc('list_price_changes', { p_product_id: id })
    requirePermission('inventario.ver')
    const costs = can(currentUser()?.role, 'costos.ver')
    return (await loadDb()).priceChanges
      .filter((c) => c.productId === id)
      .slice(0, 200)
      .map(({ productId: _, ...c }) => ({ ...c, oldCost: costs ? c.oldCost : null, newCost: costs ? c.newCost : null }))
  },

  // Se conserva su historial de movimientos.
  async remove(id: string): Promise<void> {
    if (cloud) return rpc('product_delete', { p_id: id })
    requirePermission('productos.eliminar')
    const db = await loadDb()
    const p = db.products.find((x) => x.id === id)
    if (!p) return
    db.products = db.products.filter((x) => x.id !== id)
    await save('products')
    await audit('Producto eliminado', `${p.name} (${p.sku}) con ${p.stock} u en stock`)
  },

  // Deshacer una carga recién hecha: permitido a quien la cargó.
  async undoCreate(id: string): Promise<void> {
    if (cloud) return rpc('product_undo_create', { p_id: id })
    requirePermission('productos.crear')
    const db = await loadDb()
    const p = db.products.find((x) => x.id === id)
    if (!p) return
    const mine = db.movements.find((m) => m.productId === id && m.reason === 'alta')
    const fresh = Date.now() - new Date(p.createdAt).getTime() < 30 * 60_000
    if (!(mine && mine.userId === currentUser()?.id && fresh)) requirePermission('productos.eliminar')
    db.products = db.products.filter((x) => x.id !== id)
    db.movements = db.movements.filter((m) => m.productId !== id)
    await Promise.all([save('products'), save('movements')])
    await audit('Carga deshecha', `${p.name} (${p.sku})`)
  },

  // Revierte una reposición recién hecha.
  async undoRestock(id: string, qty: number): Promise<Product> {
    if (cloud) return rpc('product_undo_restock', { p_id: id, p_qty: qty })
    requirePermission('productos.reponer')
    const db = await loadDb()
    const p = db.products.find((x) => x.id === id)
    if (!p) throw new ApiError(404, 'El producto ya no existe')
    const mine = db.movements.filter((m) => m.productId === id && m.userId === currentUser()?.id && Date.parse(m.date) > Date.now() - 30 * 60_000)
    const count = (note: string, delta: number) => mine.filter((m) => m.note === note && m.delta === delta).length
    if (!(qty > 0) || count('Reposición', qty) <= count('Reposición deshecha', -qty)) throw new ApiError(409, 'Solo se deshace una reposición tuya de los últimos 30 minutos.')
    if (p.stock < qty) throw new ApiError(409, 'Ya no quedan esas unidades: pide un ajuste al dueño.')
    p.stock -= qty
    p.updatedAt = new Date().toISOString()
    db.movements.unshift(movement(id, -qty, 'ingreso', 'Reposición deshecha'))
    await Promise.all([save('products'), save('movements')])
    await audit('Reposición deshecha', `${p.name}: −${qty} u`)
    return structuredClone(p)
  },

  // Foto reducida; en la nube viaja como data URL hasta sumar el almacenamiento de archivos.
  async addPhoto(id: string, file: File): Promise<Product> {
    if (cloud) return rpc('product_add_photo', { p_id: id, p_url: await fileToDataUrl(file) })
    requirePermission('productos.fotos')
    const db = await loadDb()
    const p = db.products.find((x) => x.id === id)
    if (!p) throw new ApiError(404, 'El producto ya no existe')
    p.photos = [...p.photos, await fileToDataUrl(file)]
    await save('products')
    return structuredClone(p)
  },

  /** Foto desde una dirección web (https). La imagen queda alojada donde está; se guarda solo el enlace. */
  async addPhotoUrl(id: string, url: string): Promise<Product> {
    const clean = url.trim()
    if (!/^https:\/\/\S+$/i.test(clean) || clean.length > 2000) throw new ApiError(400, 'Pega una dirección que empiece con https://')
    if (cloud) return rpc('product_add_photo', { p_id: id, p_url: clean })
    requirePermission('productos.fotos')
    const db = await loadDb()
    const p = db.products.find((x) => x.id === id)
    if (!p) throw new ApiError(404, 'El producto ya no existe')
    if (p.photos.includes(clean)) throw new ApiError(409, 'Esa foto ya está cargada')
    p.photos = [...p.photos, clean]
    await save('products')
    return structuredClone(p)
  },

  /** Ficha para la tienda: descripción y características. Mismos límites que la base en la nube. */
  async setDetails(id: string, description: string, features: string[]): Promise<Product> {
    const desc = description.trim()
    const feats = features.map((f) => f.trim()).filter(Boolean)
    if (cloud) return rpc('product_set_details', { p_id: id, p_description: desc, p_features: feats })
    requirePermission('productos.editar')
    if (desc.length > DETAILS_LIMITS.description) throw new ApiError(400, `La descripción puede tener hasta ${DETAILS_LIMITS.description} letras`)
    if (feats.length > DETAILS_LIMITS.features) throw new ApiError(400, `Pon hasta ${DETAILS_LIMITS.features} características`)
    if (feats.some((f) => f.length > DETAILS_LIMITS.feature)) throw new ApiError(400, `Cada característica puede tener hasta ${DETAILS_LIMITS.feature} letras`)
    const db = await loadDb()
    const p = db.products.find((x) => x.id === id)
    if (!p) throw new ApiError(404, 'El producto ya no existe')
    p.description = desc
    p.features = feats
    p.updatedAt = new Date().toISOString()
    await save('products')
    await audit('Ficha de tienda editada', p.name)
    return structuredClone(p)
  },

  // Movimientos recientes de todo el inventario (para el asistente).
  async recentMovements(days: number): Promise<StockMovement[]> {
    if (cloud) return rpc('list_movements', { p_product_id: null, p_days: days })
    requirePermission('inventario.ver')
    const from = Date.now() - days * 86_400_000
    return structuredClone((await loadDb()).movements.filter((m) => new Date(m.date).getTime() >= from))
  },

  // Historial real, el más reciente primero.
  async movements(product: Product): Promise<StockMovement[]> {
    if (cloud) return rpc('list_movements', { p_product_id: product.id, p_days: null })
    requirePermission('inventario.ver')
    return structuredClone((await loadDb()).movements.filter((m) => m.productId === product.id))
  },
}

export const catalogApi = {
  async categories(): Promise<Category[]> {
    if (cloud) return rpc('list_categories')
    return structuredClone((await loadDb()).categories)
  },
  async suppliers(): Promise<Supplier[]> {
    if (cloud) return rpc('list_suppliers')
    return structuredClone((await loadDb()).suppliers)
  },
}

/**
 * Primer uso: deja las categorías base (con sus plantillas), las temporadas y, solo si se pide,
 * el catálogo de ejemplo. Los productos de ejemplo quedan marcados en su proveedor "(ejemplo)".
 */
export async function initializeLocalData({ demo }: { demo: boolean }) {
  if (cloud) {
    const demoData = demo ? { suppliers: seedSuppliers, products: seedProducts } : null
    return rpc('initialize_store', { p_categories: seedCategories, p_seasons: defaultSeasons(), p_demo: demoData })
  }
  const db = await loadDb()
  if (!db.categories.length) {
    db.categories = structuredClone(seedCategories)
    await save('categories')
  }
  if (demo && !db.products.length) {
    db.suppliers = structuredClone(seedSuppliers)
    db.products = structuredClone(seedProducts)
    db.movements = db.products.map((p) => ({ id: uid('mov'), productId: p.id, date: p.createdAt, delta: p.stock, reason: 'alta' as const, note: 'Dato de ejemplo' }))
    await Promise.all([save('suppliers'), save('products'), save('movements')])
    await audit('Datos de ejemplo cargados', `${db.products.length} productos de ejemplo`)
  }
  await markInitialized()
}
