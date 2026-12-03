import { teamRequestsApi } from '@/services/teamRequests'
import { archiveExchangeEvidence, clearExchangeEvidence, readArchivedExchanges, readExchangeEvidence, saveExchangeEvidence } from './exchangeEvidence'
import type { ExchangeInput } from '@/services/commerce'
import { AnimatePresence, motion } from 'framer-motion'
import {
  LuCamera as Camera,
  LuCheck as Check,
  LuLoaderCircle as Loader2,
  LuMinus as Minus,
  LuPlus as Plus,
  LuPrinter as Printer,
  LuReceiptText as ReceiptText,
  LuRepeat as Repeat,
  LuScanBarcode as ScanBarcode,
  LuSearch as Search,
  LuTicket as Ticket,
  LuTrash2 as Trash2,
  LuPause as Pause,
  LuX as X,
} from 'react-icons/lu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import clsx from 'clsx'
import { Button, Kbd } from '@/components/ui/Button'
import { Field, Input } from '@/components/ui/Field'
import { CardPicker, CashChange } from '@/components/ui/PayExtras'
import { CardFields, type PayDetail } from '@/components/ui/CardFields'
import { CombinedPayment, parsePaymentRows, startCombined } from '@/components/ui/CombinedPayment'
import { collectPayment, demoPayments, type Approved } from '@/lib/demoTerminal'
import { paymentSummary, quotePayments } from '@/lib/payments'
import { money } from '@/lib/cash'
import { paymentDetail, quote } from '@/lib/cards'
import { toast } from '@/components/ui/Toaster'
import { formatDate, formatPrice, opId, uid } from '@/lib/format'
import { priceFor, round2 } from '@/lib/pricing'
import { discountsApi, invoiceLabel, settingsApi, returnsApi, RETURN_DAYS, type CheckoutInput, type ReturnCondition } from '@/services/commerce'
import { paymentLabel, printInvoice } from '@/features/billing/invoiceHtml'
import { ProductThumb } from '@/features/inventory/components/ProductThumb'
import { CameraScanner, cameraScanSupported } from '@/features/quick-add/components/CameraScanner'
import { useScannerDetection } from '@/features/quick-add/hooks/useScannerDetection'
import { normalize } from '@/features/quick-add/parseList'
import { matches, toSearchable } from '@/lib/search'
import { useAuth, useCan } from '@/stores/auth'
import { clearTicket, loadHeld, loadTicket, MAX_HELD, saveHeld, saveTicket, type HeldTicket } from './ticketStore'
import { ask, askText } from '@/lib/ask'
import { useInventory } from '@/stores/inventory'
import { useSales } from '@/stores/sales'
import type { InvoiceType, PaymentMethod, Sale, PaymentPart } from '@/types'
import { RegisterPicker, useDeviceRegister } from '@/features/cash/RegisterPicker'
import { SellTabs } from './SellTabs'
import { ApiError } from '@/services/http'
import { cloud } from '@/services/supabase'
import { isNetworkError, useOfflineSales } from '@/services/offlineSales'
import { DamagePicker, damageOk, damageText, emptyDamage, type DamageValue } from '@/features/suppliers/DamagePicker'

const PAYMENTS: { id: PaymentMethod; label: string }[] = [
  { id: 'efectivo', label: 'Efectivo' },
  { id: 'debito', label: 'Débito' },
  { id: 'credito', label: 'Crédito' },
  { id: 'transferencia', label: 'Transferencia' },
  { id: 'mercadopago', label: 'Mercado Pago' },
]

type Line = { productId: string; qty: number }
/** Lo que el cliente trae de vuelta, por producto de la venta original. */
/** Una línea devuelta: cuántas, en qué estado (solo «apto» vuelve al stock) y si se reclama al proveedor. */
type ReturnLine = { qty: number; restock: boolean; condition: ReturnCondition; claim: boolean; supplierId: string; damage?: DamageValue }
/** offline: la venta quedó guardada en este equipo y se envía sola cuando vuelve internet (sin comprobante todavía). */
type Done = { docs: Sale[]; change: number | null; net: number; offline?: boolean }

/**
 * Venta en el mostrador: se escanea o busca, se arma el ticket y se cobra con comprobante.
 * Modo «Cambio o devolución»: se elige la venta original y lo que devuelve; si se lleva otra cosa,
 * se paga (o se devuelve) solo la diferencia.
 */
export default function SellPage() {
  const products = useInventory((s) => s.products)
  const categories = useInventory((s) => s.categories)
  const discounts = useInventory((s) => s.discounts)
  const settings = useInventory((s) => s.settings)
  const checkout = useSales((s) => s.checkout)
  const canReturn = useCan('ventas.devolver')
  const [params, setParams] = useSearchParams()

  // El ticket que quedó armado antes de recargar (o de un corte) se recupera al entrar.
  const userId = useAuth((s) => s.user?.id ?? 'anon')
  const [saved] = useState(() => loadTicket(userId))
  const [archivedExchanges, setArchivedExchanges] = useState(() => readArchivedExchanges(userId))
  const [pendingExchange, setPendingExchange] = useState(() => readExchangeEvidence(userId))
  const [held, setHeld] = useState<HeldTicket[]>(() => loadHeld(userId))
  const [q, setQ] = useState('')
  const [lines, setLines] = useState<Line[]>(() => saved?.lines ?? [])
  const [pay, setPay] = useState<PaymentMethod>(() => saved?.pay ?? 'efectivo')
  const [card, setCard] = useState<string | null>(() => saved?.card ?? null)
  const [cardDetail, setCardDetail] = useState<PayDetail>(() => saved?.cardDetail ?? {})
  const [installments, setInstallments] = useState(() => saved?.installments ?? 1)
  const [cash, setCash] = useState('')
  const [split, setSplit] = useState(saved?.split ?? false)
  const [paymentRows, setPaymentRows] = useState(() => saved?.paymentRows ?? startCombined())
  const [paymentReference, setPaymentReference] = useState(saved?.paymentReference ?? '')
  const [couponOpen, setCouponOpen] = useState(!!saved?.coupon)
  const [promotionsOpen, setPromotionsOpen] = useState(false)
  const [emptied, setEmptied] = useState<HeldTicket['ticket'] | null>(null)
  const [returnMode, setReturnMode] = useState<'devolucion' | 'cambio' | null>(null)
  const [invoice, setInvoice] = useState<InvoiceType>(() => saved?.invoice ?? 'B')
  const [name, setName] = useState(() => saved?.name ?? '')
  const [doc, setDoc] = useState(() => saved?.doc ?? '')
  const [couponText, setCouponText] = useState(() => saved?.coupon?.code ?? '')
  const [coupon, setCoupon] = useState<{ code: string; percent: number } | null>(() => saved?.coupon ?? null)
  const [couponBusy, setCouponBusy] = useState(false)
  // Cupón, cliente y comprobante: plegados salvo que ya tengan algo o la factura los exija.
  const [more, setMore] = useState(false)
  const moreOpen = more || invoice === 'A' || !!coupon || !!name.trim() || !!doc.trim()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [detail, setDetail] = useState(false)
  const [done, setDone] = useState<Done | null>(null)
  const [camera, setCamera] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  // Celular: mientras el botón de cobrar no está a la vista, una barra fija muestra el total y lleva hasta él.
  const chargeRef = useRef<HTMLDivElement>(null)
  const [chargeVisible, setChargeVisible] = useState(true)
  useEffect(() => {
    const el = chargeRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => setChargeVisible(e.isIntersecting), { threshold: 0.6 })
    io.observe(el)
    return () => io.disconnect()
  })
  // Identificador del cobro en curso: si se toca «Cobrar» dos veces o se reintenta tras un corte,
  // la base reconoce el mismo cobro y no registra otra venta. Cambia apenas cambia el ticket.
  const approvals = useRef(new Map<string, Approved>())
  const requestId = useRef<string | null>(saved?.requestId ?? null)

  // Cambio o devolución
  const [finding, setFinding] = useState(false)
  const [original, setOriginal] = useState<Sale | null>(null)
  const [returns, setReturns] = useState<Record<string, ReturnLine>>({})
  const [reason, setReason] = useState('')

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  // El primer render es el ticket recuperado: conserva su identificador (por si ya se había cobrado).
  const firstRender = useRef(true)
  useEffect(() => {
    if (firstRender.current) return void (firstRender.current = false)
    requestId.current = null
  }, [lines, pay, card, installments, invoice, coupon, name, doc, returns, original])

  // Se guarda cada cambio del ticket; un ticket vacío (o un cambio/devolución) no se guarda.
  useEffect(() => {
    if (original) return
    if (!lines.length) return clearTicket(userId)
    saveTicket(userId, { lines, pay, card, installments, invoice, name, doc, coupon, split, paymentRows, paymentReference, cardDetail, requestId: requestId.current })
  }, [userId, lines, pay, card, installments, invoice, name, doc, coupon, original])

  useEffect(() => saveHeld(userId, held), [userId, held])

  // Al recuperar: lo que ya no existe se quita y la cantidad no pasa del stock actual.
  const ready = useInventory((s) => s.status === 'ready')
  const restoring = useRef(!!saved)
  useEffect(() => {
    if (!ready || !restoring.current) return
    restoring.current = false
    const kept = lines.filter((l) => byId.has(l.productId)).map((l) => ({ ...l, qty: Math.min(l.qty, byId.get(l.productId)!.stock) })).filter((l) => l.qty > 0)
    const changed = kept.length !== lines.length || kept.some((l, i) => l.qty !== lines[i].qty)
    if (changed) setLines(kept)
    const units = kept.reduce((a, l) => a + l.qty, 0)
    if (units)
      toast({ tone: 'ok', text: `Recuperamos el ticket que estaba armado (${units} ${units === 1 ? 'juguete' : 'juguetes'})${changed ? '. Se ajustó lo que ya no tiene stock.' : '.'}` })
    else if (lines.length) toast({ tone: 'error', text: 'El ticket que estaba armado ya no tiene stock disponible.' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  // Desde Facturación: /vender?devolver=<id de la venta>
  useEffect(() => {
    const authorization = params.get('autorizacion')
    if (authorization) {
      setParams({}, { replace: true })
      void teamRequestsApi.authorizedSale(authorization).then(pickOriginal).catch((error) => toast({ tone: 'error', text: error.message }))
      return
    }
    if (params.get('promociones')) {
      setPromotionsOpen(true)
      setParams({}, { replace: true })
      return
    }
    const id = params.get('devolver')
    if (!id) return
    const sale = useSales.getState().sales.find((s) => s.id === id)
    setParams({}, { replace: true })
    if (!sale) return setFinding(true)
    void returnsApi.search(invoiceLabel(sale)).then((list) => {
      const found = list.find((s) => s.id === id)
      if (found) pickOriginal(found)
      else setFinding(true)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, setParams])

  const pickOriginal = (sale: Sale) => {
    if (lines.length) {
      if (held.length >= MAX_HELD) return toast({ tone: 'error', text: 'Cobra o retira un ticket en espera antes de iniciar la devolución.' })
      holdCurrent()
    }
    setReturnMode(null)
    setSplit(false)
    // Se devuelve por donde se pagó.
    setPay(sale.payments?.[0]?.method ?? sale.paymentMethod)
    setPaymentRows(startCombined())
    setPaymentReference('')
    setOriginal(sale)
    setReturns({})
    setFinding(false)
    setCoupon(null)
    setDone(null)
    setError(null)
  }
  const askOwner = async (sale: Sale) => {
    try {
      await teamRequestsApi.create('devolucion', sale.id, `${reason.trim()} · ${error ?? ''}`)
      toast({ tone: 'ok', text: 'Pedido enviado al dueño. Cuando lo autorice, continúa la devolución desde Tareas.' })
      setError(null)
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo enviar la solicitud.' })
    }
  }
  const exitExchange = () => {
    setOriginal(null)
    setReturns({})
    setReason('')
    setReturnMode(null)
    setFinding(false)
  }

  // Texto de búsqueda de cada producto, calculado una vez (rápido con catálogos de miles de juguetes).
  const haystack = useMemo(() => new Map(products.map((p) => [p.id, toSearchable(`${p.name} ${p.brand}`)])), [products])
  // «12*» antes del nombre o del código: carga 12 de una vez.
  const times = /^\s*(\d{1,3})\s*\*/.exec(q)
  const mult = Math.max(1, Number(times?.[1] ?? 1))
  const term = times ? q.slice(times[0].length) : q
  const results = useMemo(() => {
    if (!normalize(term)) return []
    return products
      .filter((p) => !p.syncState)
      .filter((p) => p.sku.includes(term.trim()) || matches(haystack.get(p.id)!, term))
      .sort((a, b) => Number(b.stock > 0) - Number(a.stock > 0) || a.name.localeCompare(b.name, 'es'))
      .slice(0, 30)
  }, [products, term])
  // Resultado marcado con las flechas (−1 = ninguno).
  const [hi, setHi] = useState(-1)
  useEffect(() => setHi(-1), [term])

  const rows = lines
    .map((l) => {
      const p = byId.get(l.productId)
      if (!p) return null
      const price = priceFor(p, discounts)
      return { ...l, p, price, total: round2(price.final * l.qty) }
    })
    .filter((r) => r !== null)

  const exchange = !!original
  const subtotal = round2(rows.reduce((a, r) => a + r.price.list * r.qty, 0))
  const afterPromos = round2(rows.reduce((a, r) => a + r.total, 0))
  const newTotal = round2(afterPromos * (1 - (exchange ? 0 : (coupon?.percent ?? 0)) / 100))
  // Recargo por cuotas (misma cuenta que hace la base al cobrar). En cambios no se ofrecen cuotas.
  const payQuote = quote(settings?.cards ?? [], pay, exchange ? null : card, exchange ? 1 : installments, newTotal)
  // Lo que pagó por lo que devuelve (con su promo y su cupón de entonces).
  const retRows = original
    ? original.items
        .map((i) => ({ i, ret: returns[i.productId], left: i.qty - (original.returned?.[i.productId] ?? 0) }))
        .filter((r) => r.left > 0)
    : []
  const credit = original
    ? round2(round2(retRows.reduce((a, r) => a + (r.ret?.qty ?? 0) * r.i.unitFinal, 0)) * (1 - original.couponPercent / 100))
    : 0
  const returningUnits = retRows.reduce((a, r) => a + (r.ret?.qty ?? 0), 0)
  // Neto: positivo paga el cliente, negativo se le devuelve.
  const net = round2(newTotal - credit)
  const units = rows.reduce((a, r) => a + r.qty, 0)
  const parts = split && (!exchange || net !== 0) ? parsePaymentRows(paymentRows) : undefined
  const splitQuote = parts && quotePayments(parts, exchange ? Math.abs(net) : newTotal, settings?.cards ?? [], exchange)
  const splitOk = !parts || (splitQuote?.ok === true && splitQuote.balance === 0)
  const chargeTotal = splitQuote?.ok ? splitQuote.total : !exchange && payQuote.ok ? payQuote.total : newTotal
  const cashDue = split ? (parts?.find((p) => p.method === 'efectivo')?.amount ?? 0) : pay === 'efectivo' ? (exchange ? Math.max(0, net) : chargeTotal) : 0
  const cashN = money(cash)
  const change = cashDue > 0 && (!exchange || net > 0) && cash.trim() && Number.isFinite(cashN) ? round2(cashN - cashDue) : null

  const add = (id: string, n = mult) => {
    if (original && returnMode !== 'cambio') return
    const p = byId.get(id)
    if (!p) return
    if (p.pricePending) return toast({ tone: 'error', text: 'El dueño todavía tiene que aprobar el precio de este producto.' })
    const inTicket = lines.find((l) => l.productId === id)?.qty ?? 0
    if (inTicket + n > p.stock) {
      toast({ tone: 'error', text: p.stock ? `Solo hay ${p.stock} de «${p.name}» en stock.` : `«${p.name}» no tiene stock.` })
      return
    }
    setEmptied(null)
    setLines((ls) => (inTicket ? ls.map((l) => (l.productId === id ? { ...l, qty: l.qty + n } : l)) : [...ls, { productId: id, qty: n }]))
    if (times) setQ('')
    setError(null)
    setDone(null)
  }
  const setQty = (id: string, qty: number) => {
    const max = byId.get(id)?.stock ?? 0
    setLines((ls) => (qty <= 0 ? ls.filter((l) => l.productId !== id) : ls.map((l) => (l.productId === id ? { ...l, qty: Math.min(qty, max) } : l))))
  }
  const [removed, setRemoved] = useState<{ line: Line; at: number; name: string } | null>(null)
  useEffect(() => {
    if (!removed) return
    const t = setTimeout(() => setRemoved(null), 8000)
    return () => clearTimeout(t)
  }, [removed])
  const removeLine = (id: string) => {
    const at = lines.findIndex((l) => l.productId === id)
    if (at < 0) return
    setRemoved({ line: lines[at], at, name: byId.get(id)?.name ?? 'El juguete' })
    setLines((ls) => ls.filter((l) => l.productId !== id))
    search.current?.focus()
  }
  const undoRemove = () => {
    if (!removed) return
    const { line, at } = removed
    // Si mientras tanto lo volvieron a cargar, no se duplica.
    setLines((ls) => (ls.some((l) => l.productId === line.productId) ? ls : [...ls.slice(0, at), line, ...ls.slice(at)]))
    setRemoved(null)
    search.current?.focus()
  }
  const setReturn = (productId: string, patch: Partial<ReturnLine>) =>
    setReturns((r) => {
      const prev: ReturnLine = r[productId] ?? { qty: 0, restock: true, condition: 'apto', claim: false, supplierId: '' }
      const next: ReturnLine = { ...prev, ...patch }
      next.condition ??= next.restock ? 'apto' : 'danado'
      next.restock = next.condition === 'apto'
      if (next.condition === 'apto') next.claim = false
      return { ...r, [productId]: next }
    })

  /** Código exacto (lector, cámara o tecleado) → al ticket. */
  const addByCode = (code: string) => {
    const p = products.find((x) => x.sku === code.trim())
    if (!p) {
      toast({ tone: 'error', text: `No hay ningún producto con el código ${code}.` })
      return false
    }
    add(p.id)
    setQ('')
    return true
  }
  useScannerDetection({ onScan: (code) => void addByCode(code), enabled: !camera && !finding })

  const applyCoupon = async () => {
    if (!couponText.trim()) return
    setCouponBusy(true)
    try {
      const c = await discountsApi.checkCoupon(couponText.trim())
      if (!c) toast({ tone: 'error', text: 'Ese cupón no existe o ya venció.' })
      setCoupon(c)
    } catch (error) {
      toast({ tone: 'error', text: error instanceof Error ? error.message : 'No se pudo comprobar el cupón.' })
    } finally {
      setCouponBusy(false)
    }
  }

  const reset = () => {
    approvals.current.clear()
    setRemoved(null)
    setLines([])
    setCash('')
    setSplit(false)
    setPaymentRows(startCombined())
    setPaymentReference('')
    setCardDetail({})
    setName('')
    setDoc('')
    setCoupon(null)
    setCouponOpen(false)
    setCouponText('')
    setInvoice('B')
    setMore(false)
    setPay('efectivo')
    setCard(null)
    setInstallments(1)
    setError(null)
    exitExchange()
    search.current?.focus()
  }

  // ── Tickets en espera: atender a otro cliente sin perder el ticket armado ──
  const clampLines = (ls: Line[]) =>
    ls.filter((l) => byId.has(l.productId)).map((l) => ({ ...l, qty: Math.min(l.qty, byId.get(l.productId)!.stock) })).filter((l) => l.qty > 0)
  const current = () => ({ lines, pay, card, installments, invoice, name, doc, coupon, split, paymentRows, paymentReference, cardDetail })
  const clearCurrent = () => { setEmptied(current()); reset() }
  const nextLabel = (list: HeldTicket[]) => {
    for (let n = 1; ; n++) if (!list.some((h) => h.label === `Cliente ${n}`)) return `Cliente ${n}`
  }
  const holdCurrent = () => {
    if (!lines.length || exchange) return
    if (held.length >= MAX_HELD) return toast({ tone: 'error', text: `Ya hay ${MAX_HELD} tickets en espera: cobra o descarta alguno.` })
    const label = name.trim() || nextLabel(held)
    setHeld((list) => [...list, { id: uid('esp'), label, savedAt: Date.now(), ticket: current() }])
    reset()
    toast({ tone: 'ok', text: `Ticket de ${label} en espera. Ya puedes atender al siguiente.` })
  }
  const restore = (t: HeldTicket['ticket']) => {
    const ls = clampLines(t.lines)
    setLines(ls)
    setPay(t.pay)
    setCard(t.card)
    setInstallments(t.installments)
    setInvoice(t.invoice)
    setName(t.name)
    setDoc(t.doc)
    setCoupon(t.coupon)
    setCouponText(t.coupon?.code ?? '')
    setCouponOpen(!!t.coupon)
    setSplit(!!t.split)
    setPaymentRows(t.paymentRows ?? startCombined())
    setPaymentReference(t.paymentReference ?? '')
    setCardDetail(t.cardDetail ?? {})
    setCash('')
    setError(null)
    setDone(null)
    return t.lines.reduce((a, l) => a + l.qty, 0) - ls.reduce((a, l) => a + l.qty, 0)
  }
  const resume = (h: HeldTicket) => {
    const rest = held.filter((x) => x.id !== h.id)
    // Si había un ticket armado, pasa a la espera en su lugar.
    setHeld(lines.length ? [...rest, { id: uid('esp'), label: name.trim() || nextLabel(rest), savedAt: Date.now(), ticket: current() }] : rest)
    const lost = restore(h.ticket)
    toast({ tone: lost ? 'error' : 'ok', text: `Retomaste el ticket de ${h.label}${lost ? `. Se quitaron ${lost} unidades que ya no hay en stock.` : '.'}` })
  }
  const discard = async (h: HeldTicket) => {
    if (await ask({ title: `¿Descartar el ticket de ${h.label}?`, message: 'Se borra el ticket en espera. No afecta el stock ni las ventas.', confirmLabel: 'Descartar', tone: 'danger' }))
      setHeld((list) => list.filter((x) => x.id !== h.id))
  }

  // Candado inmediato: el botón se deshabilita recién al redibujar, y un doble toque llega antes.
  const charging = useRef(false)
  // Con varias cajas, la venta se registra en la caja elegida en este equipo.
  const deviceRegister = useDeviceRegister()
  const registerReady = !deviceRegister.enabled || deviceRegister.open
  const charge = async () => {
    if (charging.current) return
    charging.current = true
    try {
      await chargeNow()
    } finally {
      charging.current = false
    }
  }
  const chargeNow = async () => {
    setError(null)
    if (!splitOk) return setError('Completa el reparto hasta que el saldo sea cero.')
    if (change !== null && change < 0) {
      setError(`Faltan ${formatPrice(-change)}: el cliente pagó menos que el total.`)
      return
    }
    // Se cobra de verdad (no es una devolución de dinero): sin pago aprobado no hay venta.
    let single: PaymentPart = { method: pay, amount: original ? net : chargeTotal, card, installments: original ? 1 : installments, reference: paymentReference.trim() || undefined, ...cardDetail }
    let paid = parts
    const collect = async () => {
      if (original && net <= 0) return true
      const charged = await collectPayment({ pay: single, cards: settings?.cards ?? [], parts, quoted: splitQuote?.ok ? splitQuote.payments : undefined }, approvals.current)
      if (!charged.ok) return setError(charged.error), false
      single = charged.pay
      paid = charged.parts
      return true
    }
    if (original) {
      if (!returnMode) return setError('Elige devolución o cambio.')
      if (returnMode === 'cambio' && !rows.length) return setError('Agrega el juguete que se lleva.')
      if (!returningUnits) return setError('Elige qué devuelve el cliente.')
      if (!reason.trim()) return setError('Escribe el motivo de la devolución (talle, falla, no le gustó…).')
      // Para reclamar al proveedor hace falta decir qué daño tiene.
      if (Object.values(returns).some((r) => r.qty > 0 && r.claim && !damageOk(r.damage ?? emptyDamage())))
        return setError('Marca qué daño tiene lo que se reclama al proveedor (roto, faltan piezas…).')
      if (!(await collect())) return
      setBusy(true)
      requestId.current ??= opId()
      let savedEvidence = false
      try {
        const exchangeInput: ExchangeInput = {
          requestId: requestId.current,
          saleId: original.id,
          returns: Object.entries(returns)
            .filter(([, r]) => r.qty > 0)
            .map(([productId, r]) => ({
              productId,
              qty: r.qty,
              restock: r.condition === 'apto',
              condition: r.condition,
              claim: r.claim,
              supplierId: r.supplierId || null,
              damageNote: r.condition === 'apto' ? '' : damageText(r.damage ?? emptyDamage()),
            })),
          items: rows.map((r) => ({ productId: r.productId, qty: r.qty })),
          paymentMethod: parts?.[0]?.method ?? pay,
          payments: paid,
          paymentReference: single.reference,
          card: net > 0 ? single.card : null,
          cardDetail: { bank: single.bank, last4: single.last4 },
          reason,
          registerId: deviceRegister.register?.id ?? null,
          outOfWindow: !!original.outOfWindow,
          authorizationId: original.authorizationId,
        }
        if (parts?.some((p) => p.method !== 'efectivo') || (!parts && pay !== 'efectivo' && net !== 0)) {
          if (pendingExchange && pendingExchange.input.requestId !== exchangeInput.requestId)
            throw new Error('Primero recupera la operación externa pendiente para conservar su referencia.')
          const evidence = { at: new Date().toISOString(), amount: net, input: exchangeInput }
          saveExchangeEvidence(userId, evidence)
          setPendingExchange(evidence)
          savedEvidence = true
        }
        const res = await returnsApi.exchange(exchangeInput)
        if (savedEvidence) { clearExchangeEvidence(userId); setPendingExchange(null) }
        void useInventory.getState().refreshProducts()
        if (useSales.getState().status === 'ready') void useSales.getState().load(true)
        setDone({ docs: [res.credit, ...(res.sale ? [res.sale] : [])], change, net })
        reset()
      } catch (e) {
        // Rechazada por una regla: no quedó nada pendiente de conciliar.
        if (savedEvidence && e instanceof ApiError && e.status === 403) { clearExchangeEvidence(userId); setPendingExchange(null) }
        setError(e instanceof Error ? e.message : 'No se pudo registrar. Intenta de nuevo.')
      } finally {
        setBusy(false)
      }
      return
    }
    if (!rows.length) return
    if (invoice === 'A' && (!/^\d{11}$/.test(doc.replace(/\D/g, '')) || !name.trim())) {
      setError('Para factura A hacen falta la razón social y un CUIT de 11 dígitos.')
      return
    }
    if (!split && !payQuote.ok) return setError(payQuote.error)
    if (!(await collect())) return
    setBusy(true)
    requestId.current ??= opId()
    saveTicket(userId, { lines, pay, card, installments, invoice, name, doc, coupon, split, paymentRows, paymentReference, cardDetail, requestId: requestId.current })
    const digits = doc.replace(/\D/g, '')
    const input: CheckoutInput = {
      requestId: requestId.current,
      channel: 'mostrador',
      items: rows.map((r) => ({ productId: r.productId, qty: r.qty })),
      couponCode: coupon?.code,
      customer: { name: name.trim() || 'Consumidor final', email: '', docType: invoice === 'A' ? 'CUIT' : digits ? 'DNI' : '', doc: digits },
      paymentMethod: split ? 'efectivo' : pay,
      payments: paid,
      paymentReference: single.reference,
      cardDetail: { bank: single.bank, last4: single.last4 },
      card: split ? null : card,
      installments: split ? 1 : installments,
      invoiceType: invoice,
      test: false,
      registerId: deviceRegister.register?.id ?? null,
    }
    try {
      const sale = await checkout({ ...input, expectedTotal: chargeTotal })
      setDone({ docs: [sale], change, net: sale.total })
      reset()
    } catch (e) {
      // Sin internet (versión en la nube): la venta se guarda en este equipo y se envía sola al volver la conexión.
      if (cloud && isNetworkError(e)) {
        useOfflineSales.getState().add({
          requestId: input.requestId!, // siempre está: se asigna antes de cobrar
          userId,
          at: new Date().toISOString(),
          input,
          total: chargeTotal,
          summary: rows.map((r) => `${r.qty}× ${r.p.name}`).join(', '),
        })
        // El stock de la pantalla baja ya, para no vender dos veces la última unidad desde este equipo.
        useInventory.setState((st) => ({ products: st.products.map((p) => { const l = rows.find((x) => x.productId === p.id); return l ? { ...p, stock: Math.max(0, p.stock - l.qty) } : p }) }))
        setDone({ docs: [], change, net: chargeTotal, offline: true })
        reset()
        return
      }
      // Cambió un precio, una promoción o un recargo: se trae todo de nuevo para que el ticket muestre el total actual.
      if (e instanceof ApiError && e.status === 409)
        void Promise.all([useInventory.getState().refreshProducts(), discountsApi.list(), settingsApi.get()]).then(([, discounts, settings]) => useInventory.setState({ discounts, settings })).catch(() => {})
      setError(e instanceof Error ? e.message : 'No se pudo cobrar. Intenta de nuevo.')
    } finally {
      setBusy(false)
    }
  }

  const print = (s: Sale) => settings && !printInvoice(s, settings) && toast({ tone: 'error', text: 'El navegador bloqueó la ventana de impresión. Permite ventanas emergentes.' })
  const showTotals = rows.length > 0 || exchange
  const recoverExchange = async () => {
    if (!pendingExchange || charging.current) return
    charging.current = true
    setBusy(true)
    try {
      const result = await returnsApi.exchange(pendingExchange.input)
      clearExchangeEvidence(userId)
      setPendingExchange(null)
      setDone({ docs: [result.credit, ...(result.sale ? [result.sale] : [])], change: null, net: pendingExchange.amount })
      void useInventory.getState().refreshProducts()
      reset()
    } catch (error) {
      toast({ tone: 'error', text: error instanceof Error ? error.message : 'La operación sigue pendiente.' })
    } finally { setBusy(false); charging.current = false }
  }

  // F2 busca, F4 efectivo, F9 dos veces cobra (la primera solo avisa, para no cobrar sin querer).
  const [armed, setArmed] = useState(false)
  useEffect(() => setArmed(false), [lines, pay, split, paymentRows, cash, coupon, card, installments, returns, returnMode])
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])
  const canCharge = showTotals && registerReady && (!exchange || !!returnMode) && !busy && splitOk && (!exchange || (returningUnits > 0 && (returnMode !== 'cambio' || rows.length > 0)))
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (!['F2', 'F4', 'F9'].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey || e.repeat) return
    if (camera || finding || document.querySelector('[aria-modal="true"]')) return
    e.preventDefault()
    if (e.key === 'F2') (search.current?.focus(), search.current?.select())
    else if (e.key === 'F4') rows.length > 0 && (setSplit(false), setPay('efectivo'), setCard(null), setInstallments(1))
    else if (canCharge) armed ? (setArmed(false), void charge()) : setArmed(true)
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])

  const actionLabel = exchange ? (net > 0 ? `Cobrar diferencia ${formatPrice(net)}` : net < 0 ? `Devolver ${formatPrice(-net)}` : 'Confirmar cambio') : `Cobrar ${formatPrice(chargeTotal)}`

  // Venta común en la computadora: la pantalla entra entera, sin bajar. Cambios y búsquedas largas usan el alto que necesiten.
  const fit = !exchange && !finding && !promotionsOpen

  return (
    <div className={clsx('flex flex-col gap-4', fit && 'lg:-mb-6 lg:h-[calc(100dvh-3rem)] lg:min-h-[35rem]')}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sr-only">Vender</h1>
        <SellTabs />
        <RegisterPicker view="chip" />
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" className="h-10" aria-expanded={promotionsOpen} onClick={() => setPromotionsOpen(!promotionsOpen)}>
            <Ticket className="size-4" aria-hidden /> Promociones vigentes
          </Button>
          {canReturn && !exchange && (
            <Button variant="secondary" size="sm" className="h-10" onClick={() => setFinding((f) => !f)} aria-expanded={finding}>
              <Repeat className="size-4" aria-hidden /> Cambio o devolución
            </Button>
          )}
        </div>
      </header>

      <RegisterPicker view="alert" />
      {promotionsOpen && <section className="rounded-2xl bg-surface p-4 shadow-card" aria-label="Promociones vigentes">
        {discounts.some((d) => d.active && (!d.startsAt || Date.parse(d.startsAt) <= Date.now()) && (!d.endsAt || Date.parse(d.endsAt) > Date.now())) ? <ul className="space-y-2">
          {discounts.filter((d) => d.active && (!d.startsAt || Date.parse(d.startsAt) <= Date.now()) && (!d.endsAt || Date.parse(d.endsAt) > Date.now())).map((d) => (
            <li key={d.id} className="text-sm"><strong>{d.name} · {d.percent}%</strong> · {d.kind === 'cupon' ? 'Requiere código del cliente' : d.kind === 'categoria' ? (categories.find((c) => c.id === d.targetId)?.name ?? 'Categoría') : d.kind === 'temporada' ? 'Temporada' : 'Juguetes seleccionados'}{d.endsAt && ' · hasta ' + formatDate(d.endsAt)}</li>
          ))}
        </ul> : <p className="text-sm font-semibold">No hay promociones vigentes.</p>}
      </section>}
      {pendingExchange && <section role="status" className="rounded-2xl bg-sol-wash p-3 text-sm font-bold text-sol-ink">
        <p>Operación externa por conciliar · {formatPrice(Math.abs(pendingExchange.amount))} · {new Date(pendingExchange.at).toLocaleString('es-AR')}</p>
        <p className="my-2">Verifica el movimiento con el medio de pago antes de recuperar el registro. Recuperarlo no vuelve a cobrar ni reintegrar en la terminal.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void recoverExchange()}>Recuperar registro</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={async () => {
            const resolution = await askText({ title: 'Archivar operación externa conciliada', message: 'Comprueba el movimiento en la terminal y revisa los comprobantes antes de archivar.', label: 'Cómo se resolvió', maxLength: 300 })
            if (!resolution) return
            try {
              archiveExchangeEvidence(userId, pendingExchange, resolution)
              setPendingExchange(null)
              setArchivedExchanges(readArchivedExchanges(userId))
            } catch (error) { toast({ tone: 'error', text: error instanceof Error ? error.message : 'No se pudo archivar la operación.' }) }
          }}>Archivar conciliación</Button>
        </div>
      </section>}

      {!!archivedExchanges.length && <details className="rounded-2xl bg-surface p-3 text-sm"><summary className="cursor-pointer font-bold">Conciliaciones de este equipo</summary>
        <ul className="space-y-2 pt-2">{archivedExchanges.map((entry) => <li key={entry.input.requestId ?? entry.at}>
          {new Date(entry.at).toLocaleString('es-AR')} · {formatPrice(Math.abs(entry.amount))} · {entry.resolution}
        </li>)}</ul>
      </details>}

      <AnimatePresence initial={false}>{finding && <FindOriginal onPick={pickOriginal} onClose={() => setFinding(false)} />}</AnimatePresence>
      {finding && <Button variant="ghost" size="sm" className="self-start" onClick={async () => {
        const ticket = await askText({ title: 'Solicitar devolución fuera de plazo', label: 'Comprobante', placeholder: 'Ej.: B-12', maxLength: 10 })
        if (!ticket) return
        const reason = await askText({ title: '¿Por qué se solicita la devolución?', label: 'Motivo', maxLength: 300 })
        if (!reason) return
        try {
          await teamRequestsApi.create('devolucion', ticket, reason)
          toast({ tone: 'ok', text: 'Solicitud registrada. Consulta la bandeja para ver la respuesta.' })
        } catch (error) { toast({ tone: 'error', text: error instanceof Error ? error.message : 'No se pudo enviar la solicitud.' }) }
      }}>Solicitar autorización fuera de plazo</Button>}

      <div className={clsx('grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_24rem] 2xl:grid-cols-[minmax(0,1fr)_26rem]', fit && 'lg:min-h-0 lg:flex-1 lg:grid-rows-[minmax(0,1fr)]')}>
        <div className={clsx('flex flex-col gap-5', fit && 'lg:h-full lg:min-h-0')}>
          {original && (
            <ReturnPicker
              sale={original}
              rows={retRows}
              returns={returns}
              setReturn={setReturn}
              onCancel={exitExchange}
            />
          )}

          {original && <section className="flex flex-col gap-3 rounded-3xl bg-surface p-4 shadow-card">
            <h2 className="font-black">2. Motivo y tipo de operación</h2>
            <Field label="Motivo de la devolución" htmlFor="ex-reason">
              <Input id="ex-reason" value={reason} maxLength={120} onChange={(e) => setReason(e.target.value)} placeholder="Ej.: Falla de fábrica" className="h-10" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button variant={returnMode === 'devolucion' ? 'primary' : 'secondary'} disabled={!returningUnits || !reason.trim()} onClick={() => { setReturnMode('devolucion'); setLines([]); setSplit(false) }}>Devolver dinero</Button>
              <Button variant={returnMode === 'cambio' ? 'primary' : 'secondary'} disabled={!returningUnits || !reason.trim()} onClick={() => setReturnMode('cambio')}>Cambiar por otro juguete</Button>
            </div>
          </section>}
          {/* Buscar y agregar */}
          {(!exchange || returnMode === 'cambio') && <section className={clsx('flex flex-col gap-3 rounded-3xl bg-surface p-4 shadow-card', fit && 'lg:min-h-0 lg:flex-1')} aria-label={exchange ? 'Lo que se lleva a cambio' : 'Agregar productos'}>
            {exchange && <h2 className="font-black">¿Se lleva algo a cambio? (opcional)</h2>}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (!q.trim()) return
                if (products.some((p) => p.sku === term.trim())) addByCode(term)
                else if (results[hi]) add(results[hi].id)
                else if (results.length === 1) (add(results[0].id), setQ(''))
              }}
            >
              <label className="relative flex-1">
                <span className="sr-only">Buscar producto</span>
                <ScanBarcode className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-ink-soft" aria-hidden />
                <input
                  ref={search}
                  autoFocus
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setQ('')
                    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && results.length) {
                      e.preventDefault()
                      const next = e.key === 'ArrowDown' ? Math.min(results.length - 1, hi + 1) : Math.max(0, hi - 1)
                      setHi(next)
                      document.getElementById(`res-${next}`)?.scrollIntoView({ block: 'nearest' })
                    }
                  }}
                  aria-activedescendant={hi >= 0 ? `res-${hi}` : undefined}
                  placeholder="Escanea o escribe nombre, marca o código"
                  className="h-12 w-full rounded-xl border-2 border-line bg-ground pl-11 pr-12 font-bold placeholder:font-semibold placeholder:text-ink-soft/80 focus:border-turquesa focus:shadow-focus focus:outline-none"
                />
                {!q && <Kbd className="absolute right-3.5 top-1/2 hidden -translate-y-1/2 text-ink-soft lg:inline-flex">F2</Kbd>}
                {q && (
                  <button type="button" onClick={() => (setQ(''), search.current?.focus())} aria-label="Borrar búsqueda" className="absolute right-1.5 top-1.5 grid size-9 place-items-center rounded-lg text-ink-soft hover:bg-sunken hover:text-ink">
                    <X className="size-5" aria-hidden />
                  </button>
                )}
              </label>
              {cameraScanSupported() && (
                <Button type="button" variant="secondary" className="h-12" onClick={() => setCamera(true)} aria-label="Escanear con la cámara">
                  <Camera className="size-5" aria-hidden /> <span className="hidden sm:inline">Cámara</span>
                </Button>
              )}
            </form>

            {!term.trim() ? (
              times ? (
                <p className="rounded-2xl bg-sunken px-4 py-3 text-sm font-bold">Se cargan {mult} de una vez: escanea o escribe el juguete.</p>
              ) : (
              rows.length === 0 && (
                <p className="rounded-2xl bg-sunken px-4 py-10 text-center text-sm font-semibold text-ink-soft">
                  {exchange
                    ? 'Si solo devuelve, déjalo vacío: se le devuelve el dinero. Si cambia, escanea lo que se lleva.'
                    : 'Escanea el código o escribe parte del nombre. Los juguetes que agregues aparecen acá con su precio.'}
                </p>
              ))
            ) : results.length === 0 ? (
              <p className="rounded-2xl bg-sunken px-4 py-8 text-center text-sm font-semibold text-ink-soft">Ningún producto coincide con «{term}».</p>
            ) : (
              <ul className="flex max-h-[45vh] flex-col divide-y lg:min-h-[9rem] lg:max-h-none lg:flex-1 lg:basis-0 divide-line overflow-y-auto rounded-2xl border-2 border-line">
                {results.map((p, i) => {
                  const price = priceFor(p, discounts)
                  const inTicket = lines.find((l) => l.productId === p.id)?.qty ?? 0
                  const out = p.stock - inTicket <= 0
                  return (
                    <li key={p.id} id={`res-${i}`}>
                      <button
                        onClick={() => add(p.id)}
                        disabled={out}
                        className={clsx('flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-sunken/70 disabled:cursor-not-allowed disabled:opacity-50', hi === i && 'bg-turquesa-wash')}
                      >
                        <span className="w-11 shrink-0">
                          <ProductThumb category={categories.find((c) => c.id === p.categoryId)} imageUrl={p.photos[0]} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-extrabold">{p.name}</span>
                          <span className="num block truncate text-xs font-semibold text-ink-soft">
                            {p.sku} · {p.pricePending ? 'Precio pendiente' : p.stock ? `${p.stock - inTicket} disponibles` : 'Sin stock'}
                            {inTicket > 0 && ` · ${inTicket} en el ticket`}
                          </span>
                        </span>
                        <span className="text-right">
                          <span className="num block font-black">{p.pricePending ? 'Precio pendiente' : formatPrice(price.final)}</span>
                          {price.percent > 0 && <span className="num block text-xs font-bold text-coral-ink">−{price.percent}%</span>}
                        </span>
                        {!out && <Plus className="size-5 shrink-0 text-ink-soft" aria-hidden />}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}

            {/* Lo que ya se agregó: una sola lista, lo último arriba. */}
            {rows.length > 0 && (
              <div className={clsx('flex flex-col', fit && 'lg:min-h-0', fit && term.trim() && 'lg:max-h-[48%] lg:shrink-0')}>
                <div aria-hidden className={clsx('hidden items-center gap-2 border-b-2 border-line pb-1.5 pr-2 text-xs font-extrabold text-ink-soft', ROW_COLS)}>
                  <span />
                  <span>Juguete</span>
                  <span className="text-right">Precio</span>
                  <span className="text-center">Cantidad</span>
                  <span className="text-right">Importe</span>
                  <span />
                </div>
                <ul aria-label={exchange ? 'Se lleva' : 'Juguetes agregados'} className={clsx('flex flex-col divide-y divide-line pr-2', fit && 'lg:min-h-0 lg:overflow-y-auto')}>
                  {[...rows].reverse().map((r) => {
                    const compact = rows.length > 15 || !!term.trim()
                    const many = r.qty >= MANY
                    return (
                      <li key={r.productId} className={clsx('grid grid-cols-[2.25rem_minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1 [grid-template-areas:"t_n_n_x"_"u_u_q_p"]', ROW_COLS, compact ? 'py-1' : 'py-1.5')}>
                        <span className={clsx('[grid-area:t] [&>*]:!size-9', compact && 'min-[1340px]:[&>*]:!size-8')}>
                          <ProductThumb category={categories.find((c) => c.id === r.p.categoryId)} imageUrl={r.p.photos[0]} />
                        </span>
                        <span className={clsx('min-w-0 font-extrabold leading-tight [grid-area:n]', compact ? 'truncate text-sm' : 'line-clamp-2 text-[0.9375rem]')} title={r.p.name}>
                          {r.p.name}
                        </span>
                        <span title={r.price.percent > 0 ? `Antes ${formatPrice(r.price.list)}` : undefined} className="num whitespace-nowrap text-sm font-bold leading-tight [grid-area:u] min-[1340px]:text-right">
                          {formatPrice(r.price.final)}
                          {r.price.percent > 0 && (
                            <span className="block font-extrabold text-coral-ink">
                              −{r.price.percent}%
                            </span>
                          )}
                        </span>
                        <span className={clsx('justify-self-end rounded-xl [grid-area:q]', many && 'ring-2 ring-sol')} title={many ? `Son ${r.qty}: revisa que sea correcto` : undefined}>
                          <QtyInput value={r.qty} onChange={(n) => setQty(r.productId, n)} max={r.p.stock} name={r.p.name} compact={compact} onDone={() => search.current?.focus()} />
                        </span>
                        <span className="num min-w-[6.25rem] whitespace-nowrap text-right font-black [grid-area:p]">{formatPrice(r.total)}</span>
                        <button type="button" onClick={() => removeLine(r.productId)} aria-label={`Eliminar ${r.p.name}`} title="Eliminar" className="grid size-9 justify-self-end place-items-center rounded-xl text-ink-soft [grid-area:x] hover:bg-peligro-wash hover:text-peligro">
                          <Trash2 className="size-4" aria-hidden />
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
            {removed && (
              <p role="status" className="flex shrink-0 items-center justify-between gap-3 rounded-xl bg-sunken px-3 py-1.5 text-sm font-bold">
                <span className="min-w-0 truncate">Quitaste {removed.line.qty}× {removed.name}</span>
                <Button size="sm" variant="secondary" onClick={undoRemove}>
                  Deshacer
                </Button>
              </p>
            )}
          </section>}
        </div>

        {/* Ticket */}
        <section aria-label="Ticket" className={clsx('flex flex-col gap-3 rounded-3xl bg-surface p-4 shadow-card', fit ? 'lg:max-h-full lg:min-h-0 lg:gap-2' : 'lg:sticky lg:top-6')}>
          <AnimatePresence initial={false}>
            {done?.offline && (
              <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} className="flex flex-col gap-2 rounded-2xl bg-sol-wash p-4" role="status">
                <p className="font-black text-sol-ink">Venta guardada sin conexión · {formatPrice(done.net)}</p>
                <p className="text-sm font-bold text-sol-ink">
                  No hay internet: la venta quedó en este equipo y se registra sola cuando vuelva la conexión (ahí se emite el comprobante). Puedes seguir vendiendo.
                  {done.change !== null && done.change > 0 && ` Vuelto: ${formatPrice(done.change)}.`}
                </p>
                <Button size="sm" variant="ghost" className="w-fit" onClick={() => setDone(null)}>
                  Cerrar
                </Button>
              </motion.div>
            )}
            {done && !done.offline && (
              <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, height: 0 }}
                className="flex flex-col gap-3 rounded-2xl bg-turquesa-wash p-4"
                role="status"
              >
                <p className="flex items-start gap-2 font-black text-turquesa-ink">
                  <Check className="mt-0.5 size-5 shrink-0" strokeWidth={3} aria-hidden />
                  <span>
                    {done.docs[0].creditFor ? (done.docs.length > 1 ? 'Cambio registrado' : 'Devolución registrada') : 'Venta cobrada'} ·{' '}
                    {done.docs.map((d) => invoiceLabel(d)).join(' + ')}
                  </span>
                </p>
                <p className="text-sm font-bold text-turquesa-ink">
                  {done.net > 0
                    ? `Cobrado ${formatPrice(done.net)} con ${paymentDetail(settings?.cards, done.docs[done.docs.length - 1], paymentLabel(done.docs[done.docs.length - 1].paymentMethod).toLowerCase(), formatPrice)}`
                    : done.net < 0
                      ? `Se devolvieron ${formatPrice(-done.net)} en ${paymentSummary(done.docs[0])}`
                      : 'Sin diferencia de dinero'}
                  {done.change !== null && done.change > 0 && (
                    <>
                      {' '}
                      · Vuelto: <span className="num text-base font-black">{formatPrice(done.change)}</span>
                    </>
                  )}
                </p>
                <div className="flex flex-wrap gap-2">
                  {done.docs.map((d) => (
                    <Button key={d.id} size="sm" variant="secondary" onClick={() => print(d)}>
                      <Printer className="size-4" aria-hidden /> {d.creditFor ? 'Imprimir nota de crédito' : 'Imprimir comprobante'}
                    </Button>
                  ))}
                  <Button size="sm" variant="ghost" onClick={() => setDone(null)}>
                    Cerrar
                  </Button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-black">{exchange ? 'Cambio o devolución' : 'Ticket'}</h2>
            <div className="flex items-baseline gap-3">
              {!exchange && rows.length > 0 && (
                <button onClick={holdCurrent} className="flex items-center gap-1 text-sm font-extrabold text-ink-soft hover:text-ink" title="Guardar este ticket y atender a otro cliente">
                  <Pause className="size-3.5 self-center" aria-hidden /> En espera
                </button>
              )}
              {(rows.length > 0 || exchange) && (
                <button onClick={exchange ? reset : clearCurrent} className="text-sm font-extrabold text-ink-soft hover:text-peligro">
                  {exchange ? 'Cancelar' : 'Vaciar'}
                </button>
              )}
            </div>
          </div>

          {!exchange && !rows.length && emptied && <Button variant="secondary" size="sm" onClick={() => { restore(emptied); setEmptied(null) }}>Deshacer vaciado</Button>}
          {!exchange && held.length > 0 && (
            <div className="flex flex-col gap-1.5" aria-label="Tickets en espera">
              <span className="text-xs font-extrabold text-ink-soft">En espera · tócalo para retomarlo</span>
              <ul className="flex flex-wrap gap-1.5">
                {held.map((h) => {
                  const units = h.ticket.lines.reduce((a, l) => a + l.qty, 0)
                  return (
                    <li key={h.id} className="flex items-center rounded-xl bg-sol-wash text-sol-ink">
                      <button onClick={() => resume(h)} className="h-9 rounded-l-xl pl-3 pr-2 text-sm font-extrabold hover:bg-sol/30">
                        {h.label} · {units} u
                      </button>
                      <button onClick={() => void discard(h)} className="grid h-9 w-8 place-items-center rounded-r-xl hover:bg-sol/30" aria-label={`Descartar el ticket de ${h.label}`}>
                        <X className="size-3.5" aria-hidden />
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          {exchange && (
            <div className="flex flex-col gap-1 rounded-2xl bg-coral-wash px-4 py-3 text-sm">
              <span className="flex justify-between font-bold text-coral-ink">
                <span>Devuelve ({returningUnits} u)</span>
                <span className="num">−{formatPrice(credit)}</span>
              </span>
              {!returningUnits && <span className="text-xs font-semibold text-coral-ink">Marca a la izquierda qué trae el cliente.</span>}
            </div>
          )}

          {rows.length === 0 && !exchange && (
            <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-line px-4 py-10 text-center">
              <ReceiptText className="size-8 text-ink-soft" strokeWidth={1.8} aria-hidden />
              <p className="text-sm font-bold text-ink-soft">El ticket está vacío</p>
            </div>
          )}

          {showTotals && (!exchange || !!returnMode) && (
            <>
              {rows.length > 0 && (
                <div className="flex shrink-0 items-baseline justify-between gap-3">
                  <p className="num text-lg font-black">
                    {units} {units === 1 ? 'juguete' : 'juguetes'}
                    {units !== rows.length && <span className="text-sm font-bold text-ink-soft"> · {rows.length} {rows.length === 1 ? 'distinto' : 'distintos'}</span>}
                  </p>
                  <button type="button" onClick={() => setDetail(!detail)} aria-expanded={detail} className="text-sm font-extrabold text-turquesa-ink hover:underline">
                    {detail ? 'Ocultar detalle' : 'Ver detalle'}
                  </button>
                </div>
              )}
              {/* Cada juguete con su importe; si son muchos, se desplaza solo esta lista. */}
              {rows.length > 0 && detail && (
                <ul aria-label="Detalle del ticket" className={clsx('flex flex-col divide-y divide-line', fit && 'lg:min-h-[5.5rem] lg:shrink-[20] lg:overflow-y-auto')}>
                  {[...rows].reverse().map((r) => (
                    <li key={r.productId} className="flex items-baseline gap-2 py-1.5 text-sm">
                      <span className="num w-8 shrink-0 font-black text-turquesa-ink">{r.qty}×</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-extrabold" title={r.p.name}>{r.p.name}</span>
                        {r.qty > 1 && (
                          <span className="num block truncate text-xs font-semibold text-ink-soft">
                            {formatPrice(r.price.final)} c/u
                          </span>
                        )}
                      </span>
                      {r.price.percent > 0 && <span className="num shrink-0 text-xs font-black text-coral-ink">−{r.price.percent}%</span>}
                      <span className="num shrink-0 font-black">{formatPrice(r.total)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <div className={clsx('flex flex-col gap-2', fit && 'lg:min-h-[8rem] lg:shrink lg:overflow-y-auto')}>
              <dl className="flex flex-col gap-1 border-t-2 border-line pt-2 text-sm">
                {exchange ? (
                  <>
                    <div className="flex justify-between font-semibold text-ink-soft">
                      <dt>Se lleva ({units} u)</dt>
                      <dd className="num">{formatPrice(newTotal)}</dd>
                    </div>
                    <div className="flex justify-between font-semibold text-coral-ink">
                      <dt>Devuelve</dt>
                      <dd className="num">−{formatPrice(credit)}</dd>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex justify-between font-semibold text-ink-soft">
                      <dt>Subtotal ({units} u)</dt>
                      <dd className="num">{formatPrice(subtotal)}</dd>
                    </div>
                    {subtotal - newTotal > 0.004 && (
                      <div className="flex justify-between font-semibold text-coral-ink">
                        <dt>Descuentos</dt>
                        <dd className="num">−{formatPrice(round2(subtotal - newTotal))}</dd>
                      </div>
                    )}
                  </>
                )}
                {!exchange && !split && payQuote.ok && payQuote.surcharge > 0 && (
                  <div className="flex justify-between font-semibold text-ink-soft">
                    <dt>Recargo {payQuote.installments} cuotas (+{payQuote.percent}%)</dt>
                    <dd className="num">+{formatPrice(payQuote.surcharge)}</dd>
                  </div>
                )}
              </dl>

              {(!exchange || net !== 0) && (
                <div className="flex flex-col gap-2">
                  {exchange && net < 0 && <span className="text-xs font-extrabold text-ink-soft">Se devuelve con</span>}
                  {split ? <CombinedPayment rows={paymentRows} onChange={setPaymentRows} base={exchange ? Math.abs(net) : newTotal} cards={settings?.cards ?? []} exchange={exchange} refund={exchange && net <= 0} /> : <>
                  <div role="radiogroup" aria-label="Medio de pago" className="grid grid-cols-3 gap-1.5">
                    {PAYMENTS.map((m) => (
                      <button
                        key={m.id}
                        role="radio"
                        aria-checked={pay === m.id}
                        onClick={() => (setPay(m.id), setCard(null), setInstallments(1), setCardDetail({}), setPaymentReference(''), setError(null))}
                        className={clsx('h-9 truncate rounded-xl border-2 px-1 text-sm font-extrabold transition-colors', pay === m.id ? 'border-ink bg-ink text-ground' : 'border-line text-ink-soft hover:text-ink')}
                      >
                        {m.label}
                        {m.id === 'efectivo' && !exchange && <Kbd className="ml-1 hidden lg:inline-flex">F4</Kbd>}
                      </button>
                    ))}
                    <button type="button" onClick={() => { setSplit(true); setCash('') }} className="h-9 truncate rounded-xl border-2 border-dashed border-line px-1 text-sm font-extrabold text-ink-soft hover:text-ink">
                      Dividir pago
                    </button>
                  </div>
                  {(!exchange || net > 0) && settings && (
                    <CardPicker
                      cards={settings.cards ?? []}
                      method={pay}
                      card={card}
                      installments={installments}
                      base={newTotal}
                      brandOnly={exchange}
                      onChange={(v) => (setCard(v.card), setInstallments(v.installments), setError(null))}
                    />
                  )}
                  {(!exchange || net !== 0) && (
                    <CardFields
                      method={pay}
                      amount={Math.abs(exchange ? net : chargeTotal)}
                      detail={cardDetail}
                      reference={paymentReference}
                      onDetail={(d) => (setCardDetail(d), setError(null))}
                      onReference={(v) => (setPaymentReference(v), setError(null))}
                      label="la tarjeta u operación"
                      optional={exchange && net < 0}
                      demo={demoPayments && !(exchange && net < 0)}
                    />
                  )}
                  </>}
                  {split && <Button size="sm" variant="ghost" className="self-start" onClick={() => { setSplit(false); setCash('') }}>Usar un solo medio</Button>}
                  {cashDue > 0 && (!exchange || net > 0) && <CashChange total={cashDue} value={cash} onChange={setCash} />}
                </div>
              )}

              {!exchange && (
                <div className="flex flex-col gap-2">
                  {/* Lo que no hace falta en una venta común queda plegado en una fila. */}
                  <div className="flex gap-1.5">
                    <Button size="sm" variant="secondary" className="h-9 shrink-0" aria-expanded={couponOpen} onClick={() => setCouponOpen(!couponOpen)}>{coupon ? `Cupón −${coupon.percent}%` : 'Aplicar cupón'}</Button>
                    <button
                      type="button"
                      onClick={() => setMore((v) => !v)}
                      aria-expanded={moreOpen}
                      aria-label="Datos del cliente y comprobante"
                      title="Datos del cliente y comprobante"
                      disabled={invoice === 'A'}
                      className="flex h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl bg-sunken px-3 text-left text-sm font-extrabold text-ink-soft transition-colors hover:text-ink disabled:cursor-default"
                    >
                      <span className="min-w-0 truncate">{invoice === 'X' ? 'Comprob. X' : `Factura ${invoice}`} · {name.trim() || 'Consumidor final'}</span>
                      {invoice !== 'A' && <span className="shrink-0 text-turquesa-ink">{moreOpen ? 'Ocultar' : 'Cambiar'}</span>}
                    </button>
                  </div>
                  {couponOpen && <>
                {coupon ? (
                  <p className="flex items-center gap-2 rounded-xl bg-coral-wash px-3 py-2 text-sm font-bold text-coral-ink">
                    <Ticket className="size-4" aria-hidden /> Cupón {coupon.code} −{coupon.percent}%
                    <button onClick={() => setCoupon(null)} aria-label="Quitar cupón" className="ml-auto grid size-6 place-items-center rounded-full hover:bg-coral/20">
                      <X className="size-4" aria-hidden />
                    </button>
                  </p>
                ) : (
                  <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), void applyCoupon())}>
                    <Input value={couponText} onChange={(e) => setCouponText(e.target.value.toUpperCase())} placeholder="Cupón" aria-label="Cupón" className="h-10" />
                    <Button type="submit" size="sm" variant="secondary" className="h-10" disabled={couponBusy || !couponText.trim()}>
                      {couponBusy ? <Loader2 className="size-4 animate-spin" /> : 'Aplicar'}
                    </Button>
                  </form>
                )}
                  </>}
                  {moreOpen && (
                    <>
                      <div role="radiogroup" aria-label="Comprobante" className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            ['B', 'Factura B'],
                            ['A', 'Factura A'],
                            ['X', 'Comprob. X'],
                          ] as [InvoiceType, string][]
                        ).map(([t, label]) => (
                          <button
                            key={t}
                            role="radio"
                            aria-checked={invoice === t}
                            onClick={() => setInvoice(t)}
                            className={clsx('h-9 rounded-xl border-2 text-sm font-extrabold transition-colors', invoice === t ? 'border-ink bg-ink text-ground' : 'border-line text-ink-soft hover:text-ink')}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {invoice === 'A' && <p className="text-xs font-extrabold text-ink-soft">Factura A: hacen falta la razón social y el CUIT del cliente.</p>}
                      <div className="grid grid-cols-2 gap-2">
                        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={invoice === 'A' ? 'Razón social' : 'Cliente (opcional)'} aria-label="Cliente" className="h-10" />
                        <Input
                          inputMode="numeric"
                          value={doc}
                          onChange={(e) => setDoc(e.target.value)}
                          placeholder={invoice === 'A' ? 'CUIT (11 dígitos)' : 'DNI (opcional)'}
                          aria-label={invoice === 'A' ? 'CUIT' : 'DNI'}
                          className="num h-10"
                        />
                      </div>
                    </>
                  )}
                </div>
              )}

              </div>
              <dl>
                <div className="flex items-baseline justify-between border-t-2 border-line pt-2">
                  <dt className="font-black">{exchange ? (net > 0 ? 'Paga la diferencia' : net < 0 ? 'Se le devuelve' : 'Sin diferencia') : 'Total'}</dt>
                  <dd className="num text-3xl font-black">{formatPrice(Math.abs(exchange ? net : chargeTotal))}</dd>
                </div>
              </dl>
              {error && (
                <p role="alert" className="rounded-xl bg-peligro-wash px-3 py-2 text-sm font-bold text-peligro">
                  {error}
                </p>
              )}
              {error && original && /autorización/.test(error) && (
                <Button variant="secondary" onClick={() => void askOwner(original)}>
                  Pedir autorización al dueño
                </Button>
              )}

              <div ref={chargeRef} className="flex flex-col">
                <Button variant={exchange && net < 0 ? 'danger' : 'primary'} className="h-14 text-lg lg:h-12" disabled={busy || !registerReady || !splitOk || (exchange && (!returningUnits || (returnMode === 'cambio' && !rows.length)))} onClick={() => void charge()}>
                  {busy ? <Loader2 className="size-5 animate-spin" /> : exchange ? <Repeat className="size-5" aria-hidden /> : <Check className="size-5" strokeWidth={3} aria-hidden />} {!registerReady ? (deviceRegister.register?.session ? 'Caja de otra persona' : 'Caja cerrada') : armed ? `F9 otra vez: ${actionLabel.toLowerCase()}` : actionLabel}
                  {!armed && registerReady && <Kbd className="hidden lg:inline-flex">F9</Kbd>}
                </Button>
              </div>
            </>
          )}
        </section>
      </div>

      <AnimatePresence>
        {showTotals && !chargeVisible && (
          <motion.div
            initial={{ y: 80, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 80, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            className="fixed inset-x-3 bottom-[calc(4.9rem+env(safe-area-inset-bottom))] z-30 flex items-center gap-3 rounded-2xl bg-ink px-4 py-2.5 text-ground shadow-lift lg:hidden"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-bold opacity-75">{exchange ? 'Cambio o devolución' : `${units} ${units === 1 ? 'juguete' : 'juguetes'}`}</span>
              <span className="num block text-xl font-black leading-tight">{formatPrice(Math.abs(exchange ? net : chargeTotal))}</span>
            </span>
            <button
              type="button"
              onClick={() => chargeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
              className="h-11 shrink-0 rounded-xl bg-sol px-4 font-black text-on-fill"
            >
              Ir a cobrar
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <CameraScanner
        open={camera}
        onClose={() => setCamera(false)}
        onScan={(code) => {
          if (addByCode(code)) setCamera(false)
        }}
      />
    </div>
  )
}

/** Columnas de la lista en pantallas anchas; más angosto, cada juguete va en dos líneas. */
const ROW_COLS = 'min-[1340px]:grid min-[1340px]:grid-cols-[2.25rem_minmax(0,1fr)_6.5rem_6.5rem_6.75rem_2.25rem] min-[1340px]:[grid-template-areas:"t_n_u_q_p_x"]'
/** Desde cuántas unidades iguales se marca el renglón para revisarlo. */
const MANY = 10

/** Cantidad con − y +, que también se puede escribir. Baja hasta 1: para quitar el juguete está la papelera. */
function QtyInput({ value, onChange, max, name, compact, onDone }: { value: number; onChange: (n: number) => void; max: number; name: string; compact?: boolean; onDone: () => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const n = Number(draft)
    setDraft(null)
    if (!draft || n < 1) return
    if (n > max) toast({ tone: 'error', text: `Solo hay ${max} de «${name}» en stock.` })
    onChange(Math.min(n, max))
  }
  const btn = clsx('grid place-items-center rounded-xl hover:bg-line disabled:opacity-40', compact ? 'size-8' : 'h-9 w-8')
  return (
    <span className="flex shrink-0 items-center rounded-xl bg-sunken">
      <button type="button" onClick={() => onChange(value - 1)} disabled={value <= 1} aria-label={`Quitar uno de ${name}`} className={btn}>
        <Minus className="size-4" aria-hidden />
      </button>
      <input
        inputMode="numeric"
        maxLength={4}
        value={draft ?? value}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.preventDefault(), commit(), onDone())
          if (e.key === 'Escape') setDraft(null)
        }}
        aria-label={`Cantidad de ${name}`}
        className="num h-8 w-9 rounded-lg bg-transparent text-center font-black hover:bg-surface focus:bg-surface focus:shadow-focus focus:outline-none"
      />
      <button type="button" onClick={() => onChange(value + 1)} disabled={value >= max} aria-label={`Sumar uno de ${name}`} className={btn}>
        <Plus className="size-4" aria-hidden />
      </button>
    </span>
  )
}

function Stepper({ value, onChange, max, min = 0, name }: { value: number; onChange: (n: number) => void; max: number; min?: number; name: string }) {
  return (
    <span className="flex shrink-0 items-center rounded-xl bg-ground">
      <button onClick={() => onChange(value - 1)} disabled={value <= min} aria-label={`Quitar uno de ${name}`} className="grid size-9 place-items-center rounded-xl hover:bg-line disabled:opacity-40">
        {value === 1 && min === 0 ? <Trash2 className="size-4" aria-hidden /> : <Minus className="size-4" aria-hidden />}
      </button>
      <span className="num w-7 text-center font-black">{value}</span>
      <button onClick={() => onChange(value + 1)} disabled={value >= max} aria-label={`Sumar uno de ${name}`} className="grid size-9 place-items-center rounded-xl hover:bg-line disabled:opacity-40">
        <Plus className="size-4" aria-hidden />
      </button>
    </span>
  )
}

/** Buscar la venta original por número de comprobante, nombre o DNI. */
function FindOriginal({ onPick, onClose }: { onPick: (s: Sale) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [list, setList] = useState<Sale[] | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    // Sin escribir nada se ven las últimas ventas de la tienda.
    if (q.trim() && !/\d/.test(q) && q.trim().length < 2) return setList(null)
    let alive = true
    setBusy(true)
    const t = setTimeout(() => {
      returnsApi
        .search(q)
        .then((r) => alive && setList(r))
        .catch((e) => alive && toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo buscar.' }))
        .finally(() => alive && setBusy(false))
    }, 250)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [q])

  return (
    <motion.section
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0 }}
      className="overflow-hidden"
      aria-label="Buscar la venta original"
    >
      <div className="flex flex-col gap-3 rounded-3xl border-2 border-coral/50 bg-surface p-4 shadow-card sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-black">¿De qué venta es lo que trae?</h2>
          <button onClick={onClose} aria-label="Cerrar" className="grid size-8 place-items-center rounded-full text-ink-soft hover:bg-sunken hover:text-ink">
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <label className="relative">
          <span className="sr-only">Número de comprobante, juguete, nombre o DNI</span>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-ink-soft" aria-hidden />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Número del ticket (ej. 12), juguete, nombre o DNI"
            className="h-12 w-full rounded-xl border-2 border-line bg-ground pl-11 pr-10 font-bold placeholder:font-semibold placeholder:text-ink-soft/80 focus:border-turquesa focus:shadow-focus focus:outline-none"
          />
          {busy && <Loader2 className="absolute right-3.5 top-1/2 size-5 -translate-y-1/2 animate-spin text-ink-soft" />}
        </label>
        {list && list.length > 0 && !q.trim() && <p className="text-xs font-extrabold text-ink-soft">Últimas ventas de la tienda</p>}
        {list &&
          (list.length === 0 ? (
            <p className="rounded-2xl bg-sunken px-4 py-6 text-center text-sm font-semibold text-ink-soft">{q.trim() ? `No hay ventas cobradas de los últimos 6 meses con «${q}».` : 'Escribe el número del ticket, el juguete, o el nombre o DNI del cliente.'}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line rounded-2xl border-2 border-line">
              {list.map((s) => (
                <li key={s.id}>
                  <button onClick={() => onPick(s)} className="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 px-4 py-3 text-left hover:bg-sunken/70">
                    <span className="num truncate text-sm font-extrabold">{invoiceLabel(s)}</span>
                    <span className="num text-right font-black">{formatPrice(s.total)}</span>
                    <span className="truncate text-xs font-semibold text-ink-soft">
                      {s.customer.name} · {formatDate(s.at)} · {s.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ))}
      </div>
    </motion.section>
  )
}

/** Productos de la venta original: cuántos devuelve y si vuelven al stock. */
function ReturnPicker({
  sale,
  rows,
  returns,
  setReturn,
  onCancel,
}: {
  sale: Sale
  rows: { i: Sale['items'][number]; ret?: ReturnLine; left: number }[]
  returns: Record<string, ReturnLine>
  setReturn: (productId: string, patch: Partial<ReturnLine>) => void
  onCancel: () => void
}) {
  const products = useInventory((st) => st.products)
  const suppliers = useInventory((st) => st.suppliers)
  return (
    <motion.section initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col gap-3 rounded-3xl border-2 border-coral/50 bg-surface p-4 shadow-card sm:p-5" aria-label="Lo que devuelve">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-black">1. ¿Qué devuelve?</h2>
          <p className="num text-sm font-semibold text-ink-soft">
            {invoiceLabel(sale)} · {sale.customer.name} · {formatDate(sale.at)}
            {sale.couponPercent > 0 && ` · cupón −${sale.couponPercent}%`}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Otra venta
        </Button>
      </div>
      {sale.outOfWindow && (
        <p className="rounded-2xl bg-sol-wash px-4 py-3 text-sm font-bold text-sol-ink">
          Esta venta tiene más de {RETURN_DAYS} días. Como dueño puedes autorizar la devolución como excepción: queda registrada en Actividad con tu nombre.
        </p>
      )}
      {rows.length === 0 ? (
        <p className="rounded-2xl bg-sunken px-4 py-6 text-center text-sm font-semibold text-ink-soft">De esta venta ya se devolvió todo.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-2xl border-2 border-line">
          {rows.map(({ i, left }) => {
            const r = returns[i.productId]
            const qty = r?.qty ?? 0
            return (
              <li key={i.productId} className="flex flex-col gap-2 px-4 py-3">
                <span className="flex items-baseline gap-3">
                  <span className="min-w-0 flex-1 text-sm font-extrabold">{i.name}</span>
                  <span className="num text-xs font-semibold text-ink-soft">
                    pagó {formatPrice(i.unitFinal)} c/u · {left < i.qty ? `quedan ${left} de ${i.qty}` : `${i.qty} comprado${i.qty > 1 ? 's' : ''}`}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <Stepper value={qty} onChange={(n) => setReturn(i.productId, { qty: Math.max(0, Math.min(left, n)) })} max={left} name={i.name} />
                  {qty > 0 && (
                    <span role="radiogroup" aria-label={`Estado de ${i.name}`} className="flex gap-1 rounded-xl bg-sunken p-1">
                      {(
                        [
                          ['apto', 'Apto para vender'],
                          ['danado', 'Dañado'],
                          ['defectuoso', 'Defectuoso'],
                        ] as const
                      ).map(([v, label]) => (
                        <button
                          key={v}
                          role="radio"
                          aria-checked={(r?.condition ?? 'apto') === v}
                          onClick={() => setReturn(i.productId, { condition: v, claim: v === 'defectuoso' })}
                          className={clsx('h-8 rounded-lg px-2.5 text-xs font-extrabold', (r?.condition ?? 'apto') === v ? 'bg-surface text-ink shadow-card' : 'text-ink-soft hover:text-ink')}
                        >
                          {label}
                        </button>
                      ))}
                    </span>
                  )}
                </span>
                {qty > 0 && r && r.condition !== 'apto' && (
                  <DamagePicker id={`ret-dmg-${i.productId}`} value={r.damage ?? emptyDamage()} onChange={(damage) => setReturn(i.productId, { damage })} compact />
                )}
                {qty > 0 && r && r.condition !== 'apto' && (
                  <span className="flex flex-wrap items-center gap-2 text-xs font-bold">
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" checked={r.claim} onChange={(e) => setReturn(i.productId, { claim: e.target.checked })} className="size-4" />
                      Reclamar al proveedor
                    </label>
                    {r.claim && (
                      <select
                        value={r.supplierId || products.find((p) => p.id === i.productId)?.supplierId || ''}
                        onChange={(e) => setReturn(i.productId, { supplierId: e.target.value })}
                        aria-label={`Proveedor al que se reclama ${i.name}`}
                        className="h-8 rounded-lg border-2 border-line bg-surface px-2 font-bold"
                      >
                        <option value="">Elegir proveedor…</option>
                        {suppliers.map((sp) => (
                          <option key={sp.id} value={sp.id}>
                            {sp.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <p className="text-xs font-semibold text-ink-soft">
        Se devuelve lo que pagó (con su promoción y cupón de entonces). Solo lo apto vuelve al stock; lo dañado o defectuoso no, y si es falla de fábrica se reclama al proveedor (queda en Proveedores).
      </p>
    </motion.section>
  )
}
