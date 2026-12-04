import type { CardPlan } from '@/lib/cards'
/** Colores de casilla disponibles para categorías (ver tailwind.config.js). */
export type BoardColor = 'sol' | 'coral' | 'turquesa' | 'lila' | 'hoja' | 'cielo'

export type StockLevel = 'bajo' | 'medio' | 'alto'

export interface Product {
  id: string
  sku: string
  name: string
  categoryId: string
  supplierId: string | null
  price: number
  pricePending?: boolean
  internalCode?: boolean
  stockVersion?: number
  /** Precio de compra (costo). null = todavía no se cargó: no entra en márgenes. */
  cost: number | null
  /** Temporadas a las que pertenece (ids de Season). */
  seasons: string[]
  stock: number
  minStock: number
  ageMin: number
  batteries: boolean
  brand: string
  /** URLs de fotos; la primera es la principal. */
  photos: string[]
  loteId: string | null
  /** Ficha para la tienda: texto libre que lee el cliente. Vacío = sin ficha. */
  description?: string
  /** Ficha para la tienda: puntos cortos (material, medidas, qué incluye…). */
  features?: string[]
  createdAt: string
  updatedAt: string
}

/** Lo que el formulario envía; el resto lo completa el servicio. */
export type ProductInput = Omit<Product, 'id' | 'createdAt' | 'updatedAt' | 'photos'> & {
  photos?: string[]
}

/** Producto en pantalla: puede estar guardándose todavía o haber fallado. */
export interface ProductRow extends Product {
  syncState?: 'saving' | 'error'
}

export interface Category {
  id: string
  name: string
  color: BoardColor
  /** Plantilla inteligente: valores que se pre-llenan al elegir la categoría. */
  defaults: Partial<Pick<Product, 'ageMin' | 'batteries' | 'minStock'>>
  /** Margen sugerido sobre el costo (%), para el precio recomendado. Si falta, usa el general. */
  marginTarget?: number
}

export interface Supplier {
  id: string
  name: string
  contact: string
  phone: string
  email: string
}

/** Juguetes que llegaron dañados: reclamo al proveedor (reembolso o cambio). */
export interface SupplierClaim {
  id: string
  supplierId: string | null
  supplierName: string
  productId: string | null
  productName: string
  qty: number
  /** Costo unitario al registrar (solo para quien ve costos). */
  unitCost: number | null
  /** «sin definir»: lo informó el repositor y el dueño todavía no decidió qué pedir. */
  request: 'reembolso' | 'cambio' | 'sin definir'
  note: string
  stockDiscounted: boolean
  status: 'pendiente' | 'resuelto' | 'rechazado'
  resolution: string
  createdAt: string
  userName: string
  resolvedAt: string | null
  resolvedByName: string | null
  /** Recepción donde llegó dañado, o devolución de un cliente (nota de crédito) que lo originó. */
  receptionId?: string | null
  creditSaleId?: string | null
}

/** Lo que se le compró a un proveedor, por producto (atribuido por recepciones). */
export interface SupplierPurchase {
  productId: string
  sku: string
  name: string
  stock: number
  minStock: number
  cost: number | null
  /** Unidades que llegaron bien en recepciones de este proveedor. */
  received: number
  /** Stock con el que se dio de alta el producto (si el producto es de este proveedor). */
  initial: number
  /** Faltantes de sus recepciones que todavía no llegaron. */
  pending: number
  sold: number
  damaged: number
  lastIn: string | null
}

/** Un renglón de una recepción: lo que llegó bien, dañado y lo que faltó. */
export interface ReceptionItem {
  id: number
  productId: string
  productName: string
  sku: string
  ok: number
  damaged: number
  pending: number
  pendingSettled: number
  pendingNote: string
  damageNote: string
  claimId: string | null
}

/** Lo que el dueño le encargó a un proveedor. */
export interface Purchase {
  id: string
  number: number
  supplierId: string | null
  supplierName: string
  note: string
  status: 'en camino' | 'parcial' | 'recibida' | 'cancelada'
  userName: string
  at: string
  closedAt: string | null
  /** Cuándo se espera (AAAA-MM-DD); undefined si la base todavía no lo guarda (0023). */
  expectedOn?: string | null
  /** cost: null para quien no ve costos. */
  items: { productId: string; productName: string; sku: string; qty: number; cost: number | null; arrived?: number; damaged?: number }[]
  receptions?: Pick<Reception, 'id' | 'number' | 'reference' | 'at'>[]
  requestId?: string
}

/** Una entrega de un proveedor (con su remito). */
export interface Reception {
  id: string
  purchaseId?: string | null
  number: number
  supplierId: string | null
  supplierName: string
  reference: string
  note: string
  userName: string
  at: string
  items: ReceptionItem[]
}

/** Mercadería que todavía falta recibir. */
export interface PendingReception {
  purchaseId?: string | null
  itemId: number
  receptionId: string
  receptionNumber: number
  reference: string
  supplierId: string | null
  supplierName: string
  productId: string
  productName: string
  qty: number
  at: string
}

export interface StockMovement {
  id: string
  productId: string
  date: string
  delta: number
  reason: 'alta' | 'ingreso' | 'venta' | 'ajuste'
  /** Quién lo hizo (id de usuario) y nota opcional. */
  userId?: string
  note?: string
}

export interface StockAdjustmentRequest {
  id: string
  productId: string
  productName: string
  authorId: string
  authorName: string
  counted: number
  observedStock: number
  stockVersion?: string
  reason: string
  status: 'pendiente' | 'revisión' | 'aprobada' | 'rechazada'
  createdAt: string
  resolvedAt?: string | null
  resolvedBy?: string | null
  resolution?: string | null
  /** Dañados ya apartados: el reclamo al que pertenecen. */
  claimId?: string | null
}

// ── Usuarios, permisos y auditoría ──────────────────────────────────────────────

/**
 * admin: la cuenta que creó el sistema. Puede todo y nadie le puede quitar el rol, desactivarla ni
 * cambiarle la contraseña. dueno y vendedor son los perfiles que el Admin (o un dueño) asigna.
 */
export type Role = 'admin' | 'dueno' | 'vendedor' | 'repositor'

export interface User {
  id: string
  username: string
  name: string
  role: Role
  active: boolean
  /** PBKDF2-SHA256 en base64; nunca se guarda la contraseña. */
  passwordHash: string
  salt: string
  createdAt: string
  lastLoginAt?: string
}

export type PublicUser = Omit<User, 'passwordHash' | 'salt'> & {
  /** Admin que conserva todo porque todavía no hay un Dueño activo. */
  fullAdmin?: boolean
}

export interface AuditEntry {
  id: string
  at: string
  userId: string | null
  userName: string
  action: string
  detail: string
}

export interface LoteEntry {
  id: string
  kind: 'nuevo' | 'reposicion'
  productId: string
  sku: string
  name: string
  categoryId: string
  qty: number
  /** Stock y mínimo al guardar, para pintar los pips sin depender del inventario cargado. */
  stock?: number
  minStock?: number
  at: string
}

export interface Lote {
  id: string
  supplierId: string | null
  goal: number
  startedAt: string
  entries: LoteEntry[]
}

// ── Temporadas, descuentos, ventas y ajustes ──────────────────────────────────────

/** Fecha que se repite cada año: día fijo o «n-ésimo día de la semana del mes». */
export type SeasonRule = { type: 'fija'; month: number; day: number } | { type: 'nesimo'; month: number; weekday: number; n: number }

export interface Season {
  id: string
  name: string
  color: BoardColor
  rule: SeasonRule
  /** Con cuántos días de anticipación avisar para reponer. */
  leadDays: number
}

export interface Discount {
  id: string
  name: string
  kind: 'producto' | 'categoria' | 'temporada' | 'cupon'
  /** Producto, categoría o temporada a la que aplica (no en cupones). */
  targetId: string | null
  /** Solo "producto": todos los productos elegidos (los descuentos viejos solo tienen targetId). */
  targetIds?: string[]
  /** Solo cupones: código que escribe el cliente. */
  code: string | null
  percent: number
  /** Solo cupones: cuántas veces se puede usar (vacío: sin tope) y cuántas se usó. */
  maxUses?: number | null
  uses?: number
  startsAt: string | null
  endsAt: string | null
  active: boolean
  createdAt: string
}

export type PaymentMethod = 'efectivo' | 'debito' | 'credito' | 'transferencia' | 'mercadopago'

export interface PaymentPart {
  method: PaymentMethod
  amount: number
  card?: string | null
  installments?: number
  reference?: string
  /** Tarjeta: banco emisor y últimos 4 dígitos. Nunca el número completo, el código ni el PIN. */
  bank?: string
  last4?: string
  /** El operador comprobó el movimiento en su terminal o aplicación. */
  verified?: boolean
}

export interface SalePayment extends PaymentPart {
  surcharge?: number
}
export type InvoiceType = 'A' | 'B' | 'X'

export interface SaleItem {
  productId: string
  sku: string
  name: string
  qty: number
  /** Precio de lista unitario al momento de vender. */
  unitPrice: number
  /** % de descuento aplicado al producto (promoción). */
  discountPercent: number
  /** Precio final unitario cobrado (con descuento, IVA incluido). */
  unitFinal: number
  /** Costo unitario al momento de vender (null si el producto no tenía costo). */
  unitCost: number | null
  /** En una nota de crédito: si el producto volvió al stock (false = vino dañado, su costo es pérdida). */
  restock?: boolean
  /** En una nota de crédito: estado del producto devuelto (solo «apto» vuelve al stock vendible). */
  condition?: 'apto' | 'danado' | 'defectuoso'
  /** En una nota de crédito: qué daño tenía lo devuelto (marcas y detalle). */
  damageNote?: string
}

export interface Sale {
  id: string
  /** Número correlativo del comprobante, por tipo. */
  number: number
  invoiceType: InvoiceType
  at: string
  channel: 'tienda' | 'mostrador'
  customer: { name: string; email: string; docType: 'DNI' | 'CUIT' | ''; doc: string }
  items: SaleItem[]
  subtotal: number
  couponCode: string | null
  couponPercent: number
  /** Total de descuentos (promociones + cupón). */
  discountTotal: number
  total: number
  /** IVA contenido en el total. */
  iva: number
  paymentMethod: PaymentMethod
  /** Importes absolutos. null representa una operación histórica de un solo medio. */
  payments?: SalePayment[] | null
  /**
   * reservada: pedido de la tienda que separa stock, sin numerar (no cuenta en reportes). Con payments, ya está pagado online.
   * completada: venta cobrada con comprobante. anulada: venta cobrada que se anuló.
   * cancelada: reserva que no se retiró (el stock volvió).
   */
  status: 'reservada' | 'completada' | 'anulada' | 'cancelada'
  /** Fecha de anulación o cancelación. */
  voidedAt?: string
  voidReason?: string
  /** Solo pedidos de la tienda: código R-0001 que el cliente muestra al retirar. */
  reservationCode?: number | null
  /** Pagado online: ya es venta y falta entregarlo en el local. */
  toDeliver?: boolean
  reservedAt?: string | null
  /** Hasta cuándo se guarda la reserva. */
  expiresAt?: string | null
  /**
   * Nota de crédito (devolución): id de la venta original. Sus importes y cantidades son negativos,
   * así Reportes y ganancias restan solos.
   */
  creditFor?: string | null
  /** Identificador del cobro que mandó la caja: si llega repetido (doble clic, reintento), no se registra otra venta. */
  requestId?: string | null
  /** Tarjeta (id de la lista de Tarjetas y cuotas), si pagó con débito o crédito y se indicó. */
  card?: string | null
  /** Cuotas (1 = un pago). */
  installments?: number
  /** Recargo por cuotas, ya incluido en total. */
  surcharge?: number
  /** Caja y sesión donde se registró (mostrador, con varias cajas). */
  registerId?: string | null
  sessionId?: string | null
  /** Sesión desde la que se devolvió la plata al anular (puede ser otro turno u otra caja). */
  voidSessionId?: string | null
  /** La devolución usó una autorización del dueño: no cuenta para el límite. */
  refundAuthorized?: boolean
  creditForLabel?: string | null
  /** Solo al buscar una venta para devolver: unidades ya devueltas por producto. */
  returned?: Record<string, number>
  /** Solo al buscar una venta para devolver: tiene más de 180 días (excepción que autoriza el dueño). */
  outOfWindow?: boolean
  authorizationId?: string
  /** Compra de prueba: se ve en reportes marcada y se puede excluir. */
  test: boolean
  userId: string | null
}

/** Totales de un medio de pago en un turno de caja. */
export interface CashMethodTotal {
  method: PaymentMethod
  /** Neto: ventas − devoluciones − anulaciones de turnos anteriores. */
  amount: number
  sales: number
  refunds: number
  voids: number
}

/** Turno de caja abierto: lo que entró y salió desde el último cierre. */
export interface CashStatus {
  salesCount?: number
  refundsCount?: number
  from: string
  to: string
  /** Lo que se dejó en caja en el último cierre (fondo para este turno). */
  openingCash: number
  byMethod: CashMethodTotal[]
  /** null: quien cierra cuenta a ciegas. */
  cashNet: number | null
  lastClosedBy?: string | null
}

/** Caja física (con varias cajas): nombre, activa y quiénes pueden operarla. */
export interface Register {
  id: string
  name: string
  active: boolean
  /** Fondo con el que abre (lo fija el dueño; no cambia con la caja abierta). */
  openingFund: number
  userIds: string[]
  /** ¿Puede operarla quien consulta? */
  canOperate: boolean
  /** Tiene sesiones o ventas: no se puede borrar, solo desactivar. */
  hasHistory: boolean
  /** Sesión abierta ahora, si hay. */
  session: RegisterSession | null
  /** Último cierre (traspaso de turno): quién lo cerró y cuánto dejó de fondo. */
  lastClosed?: { responsibleName: string; closedByName: string | null; closedAt: string; keptCash: number | null } | null
}

/** Una apertura de caja: un único responsable, fondo inicial, movimientos y cierre. */
export interface RegisterSession {
  id: string
  registerId: string
  registerName?: string
  responsibleId: string
  responsibleName: string
  openedAt: string
  openingCash: number
  closedAt?: string | null
  closedByName?: string | null
  /** Por medio de pago (efectivo aparte de tarjetas, transferencias y Mercado Pago). */
  byMethod: CashMethodTotal[]
  cashIn: number
  cashOut: number
  /** Efectivo que debería haber: null para quien cuenta a ciegas (hasta cerrar). */
  expectedCash: number | null
  countedCash?: number | null
  difference?: number | null
  keptCash?: number | null
  note: string
}

export interface CashMovement {
  kind: 'ingreso' | 'egreso'
  amount: number
  reason: string
  userName: string
  at: string
}

export interface SessionDetail extends RegisterSession {
  registerName: string
  movements: CashMovement[]
  sales: { id: string; label: string; at: string; /** null mientras se cuenta a ciegas. */ total: number | null; paymentMethod: PaymentMethod; payments?: SalePayment[] | null; status: Sale['status']; userName: string; voidedHere?: boolean; voidedAt?: string | null }[]
}

export interface CashClosing {
  id: string
  openedAt: string
  closedAt: string
  userId: string | null
  userName: string
  openingCash: number
  byMethod: CashMethodTotal[]
  salesCount: number
  refundsCount: number
  expectedCash: number
  countedCash: number
  /** Contado − esperado: positivo sobra, negativo falta. */
  difference: number
  keptCash: number
  note: string
}

export interface Settings {
  /** Gastos fijos mensuales (alquiler, sueldos, servicios…) para el punto de equilibrio. */
  fixedCosts: { id: string; name: string; amount: number }[]
  /** Margen general sobre el costo (%) para el precio recomendado. */
  defaultMargin: number
  ivaRate: number
  /** Datos del emisor para los comprobantes. */
  business: { name: string; cuit: string; address: string; ivaCondition: string }
  /** Días que se guarda una reserva de la tienda online antes de vencer (lo define la dueña). */
  reservationDays: number
  /** La tienda cobra al reservar. Falta si la base no tiene la 0033. */
  onlinePayments?: boolean
  /** Monto desde el que una devolución o un egreso necesita al dueño. Falta si la base no tiene la 0024. */
  approvalLimit?: number
  /** Tarjetas aceptadas y sus planes de cuotas con recargo. */
  cards: CardPlan[]
}

/** Un cambio de precio (o de costo) de un producto, con quién y cuándo. */
export interface PriceChange {
  at: string
  oldPrice: number
  newPrice: number
  /** null si quien consulta no puede ver costos. */
  oldCost: number | null
  newCost: number | null
  userName: string
  note: string
}

export interface TeamRequest {
  id: string
  kind: 'recuento' | 'devolucion'
  targetId: string
  subject: string
  authorId: string
  authorName: string
  reason: string
  status: 'pendiente' | 'aprobada' | 'rechazada' | 'resuelta'
  createdAt: string
  resolvedAt?: string | null
  resolvedBy?: string | null
  resolution?: string | null
}
