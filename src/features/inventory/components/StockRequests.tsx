import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Field, Input } from '@/components/ui/Field'
import { toast } from '@/components/ui/Toaster'
import { ask, askText } from '@/lib/ask'
import { formatDate, formatTime, uid } from '@/lib/format'
import { onExternalChange } from '@/services/localDb'
import { teamRequestsApi } from '@/services/teamRequests'
import { stockRequestsApi } from '@/services/stockRequests'
import { useCan } from '@/stores/auth'
import { useInventory } from '@/stores/inventory'
import type { Product, StockAdjustmentRequest } from '@/types'

export function StockRequests({ product }: { product: Product }) {
  const canReport = useCan('productos.reponer')
  const canResolve = useCan('stock.ajustar')
  const canAskCount = useCan('ventas.crear') && !canResolve
  const [rows, setRows] = useState<StockAdjustmentRequest[]>([])
  const [draft, setDraft] = useState<{ product: Product; version: string; id: string } | null>(null)
  const [counted, setCounted] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    void stockRequestsApi.list().then((all) => setRows(all.filter((row) => row.productId === product.id))).catch(console.error)
  }, [product.id])

  useEffect(() => {
    load()
    return onExternalChange((table) => { if (table === 'stockRequests') load() })
  }, [load])

  const begin = async () => {
    try {
      const version = await stockRequestsApi.begin(product)
      setDraft({ product, version, id: uid('aj') })
      setCounted('')
      setReason('')
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo iniciar el recuento.') }
  }

  const submit = async () => {
    if (!draft || working.current || draft.product.id !== product.id) return
    if (!/^\d+$/.test(counted) || reason.trim().length < 3) return setError('Indica las unidades contadas y un motivo.')
    working.current = true
    setBusy(true)
    try {
      await stockRequestsApi.create(draft.product, Number(counted), reason, draft.version, draft.id)
      setDraft(null)
      setError('')
      load()
      toast({ tone: 'ok', text: 'Solicitud enviada al dueño.' })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo enviar la solicitud.')
      void useInventory.getState().refreshProducts()
    } finally { setBusy(false); working.current = false }
  }

  const resolve = async (row: StockAdjustmentRequest, action: 'aprobada' | 'rechazada' | 'revisión') => {
    if (working.current) return
    working.current = true
    setBusy(true)
    try {
      const note = action === 'aprobada'
        ? (await ask({ title: row.claimId ? '¿Confirmar los dañados?' : '¿Aplicar el ajuste?', message: row.claimId ? `Las ${row.observedStock - row.counted} unidades ya están apartadas del stock.` : `Diferencia de ${row.counted - row.observedStock} unidades (${row.observedStock} → ${row.counted})`, confirmLabel: row.claimId ? 'Confirmar' : 'Aplicar' }) ? '' : null)
        : await askText({ title: action === 'revisión' ? 'Pedir un nuevo recuento' : row.claimId ? 'No están dañados: vuelven al stock' : 'Rechazar ajuste', label: 'Motivo', maxLength: 300 })
      if (note === null) return
      await stockRequestsApi.resolve(row.id, action, note)
      setError('')
      load()
      void useInventory.getState().refreshProducts()
      toast({ tone: 'ok', text: 'Resolución registrada.' })
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo resolver la solicitud.') }
    finally { setBusy(false); working.current = false }
  }

  if (!canReport && !canAskCount && !rows.length) return null
  return (
    <section aria-label="Solicitudes de stock" className="flex flex-col gap-3 rounded-2xl bg-sunken p-4">
      {canAskCount && <Button size="sm" variant="secondary" className="self-start" onClick={async () => {
        const note = await askText({ title: 'Pedir recuento a Reposición', label: 'Motivo', placeholder: 'Ej.: No encontré la última unidad', maxLength: 300 })
        if (!note) return
        try {
          await teamRequestsApi.create('recuento', product.id, note)
          toast({ tone: 'ok', text: 'Recuento solicitado. La respuesta aparecerá en la bandeja.' })
        } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo pedir el recuento.') }
      }}>Pedir recuento</Button>}
      {canReport && !draft && <Button size="sm" variant="secondary" className="self-start" onClick={() => void begin()}>Informar diferencia de stock</Button>}
      {draft?.product.id === product.id && (
        <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void submit() }}>
          <p className="text-sm font-bold">Stock registrado al comenzar el recuento: {draft.product.stock}</p>
          <Field label="Unidades contadas" htmlFor="count-stock"><Input id="count-stock" inputMode="numeric" value={counted} onChange={(e) => setCounted(e.target.value)} /></Field>
          <Field label="Motivo" htmlFor="count-reason"><Input id="count-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="flex gap-2"><Button type="submit" disabled={busy} size="sm">Enviar solicitud</Button><Button size="sm" variant="ghost" onClick={() => { setDraft(null); setError('') }}>Cancelar</Button></div>
        </form>
      )}
      {error && <p role="alert" className="text-sm font-bold text-peligro">{error}</p>}
      {rows.map((row) => (
        <article key={row.id} className="flex flex-col gap-1 rounded-xl bg-surface p-3 text-sm">
          <p className="font-black capitalize">{row.status} · {row.observedStock} → {row.counted} unidades</p>
          <p>{row.reason} · {row.authorName} · {formatDate(row.createdAt)} {formatTime(row.createdAt)}</p>
          {row.resolvedAt && <p>{row.resolvedBy} · {formatDate(row.resolvedAt)} {formatTime(row.resolvedAt)}{row.resolution && ' · ' + row.resolution}</p>}
          {canResolve && row.status === 'pendiente' && <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => void resolve(row, 'aprobada')}>Aprobar</Button>
            {!row.claimId && <Button size="sm" disabled={busy} variant="secondary" onClick={() => void resolve(row, 'revisión')}>Pedir revisión</Button>}
            <Button size="sm" disabled={busy} variant="ghost" onClick={() => void resolve(row, 'rechazada')}>Rechazar</Button>
          </div>}
        </article>
      ))}
    </section>
  )
}
