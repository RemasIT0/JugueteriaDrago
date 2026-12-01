import { LuLoaderCircle as Loader2, LuPlus as Plus, LuTrash2 as Trash2 } from 'react-icons/lu'
import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { Drawer } from '@/components/ui/Drawer'
import { Input } from '@/components/ui/Field'
import { toast } from '@/components/ui/Toaster'
import { cardsProblem, type CardPlan } from '@/lib/cards'
import { useInventory } from '@/stores/inventory'

const slug = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30)

/**
 * Tarjetas que acepta el local y sus planes de cuotas. El recargo de cada plan es el que paga el cliente
 * sobre el total: lo define la dueña según lo que le cobra su procesador de pagos.
 */
export function CardsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { settings, updateSettings } = useInventory()
  const [cards, setCards] = useState<CardPlan[]>([])
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) setCards(structuredClone(settings?.cards ?? []))
  }, [open, settings])

  const problem = cardsProblem(cards)
  const patch = (i: number, p: Partial<CardPlan>) => setCards((cs) => cs.map((c, j) => (j === i ? { ...c, ...p } : c)))
  const setPlan = (i: number, k: number, p: Partial<{ n: number; surcharge: number }>) =>
    patch(i, { installments: cards[i].installments.map((x, j) => (j === k ? { ...x, ...p } : x)) })

  const addCard = () => {
    const name = newName.trim()
    if (!name) return
    let root = slug(name) || 'tarjeta'
    if (root.length < 2) root = `${root}-t`
    root = root.slice(0, 26) // deja lugar para el sufijo: así el número siempre cambia el id
    let id = root
    for (let n = 2; cards.some((c) => c.id === id); n++) id = `${root}-${n}`
    setCards((cs) => [...cs, { id, name, credit: true, debit: false, active: true, installments: [{ n: 1, surcharge: 0 }] }])
    setNewName('')
  }

  const save = async () => {
    if (problem) return
    setBusy(true)
    try {
      await updateSettings({ cards })
      // Si la base todavía no tiene la actualización 0009, ignora el campo: no se dice «guardado» si no se guardó.
      if (!useInventory.getState().settings?.cards) throw new Error('La base de datos todavía no tiene esta opción: falta aplicar la actualización 0009 en Supabase.')
      toast({ tone: 'ok', text: 'Tarjetas y cuotas guardadas' })
      onClose()
    } catch (e) {
      toast({ tone: 'error', text: e instanceof Error ? e.message : 'No se pudo guardar.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer open={open} onClose={onClose} title="Tarjetas y cuotas">
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5 pt-16 sm:p-6 sm:pt-16">
        <div>
          <h2 className="text-2xl font-black">Tarjetas y cuotas</h2>
          <p className="mt-1 text-sm font-semibold text-ink-soft">
            Qué tarjetas aceptas y en cuántas cuotas. El recargo se suma al total cuando el cliente elige ese plan, en el mostrador, en la tienda online y al retirar una reserva. Los
            porcentajes iniciales son un punto de partida: ajústalos a lo que te cobra tu procesador de pagos.
          </p>
        </div>

        <ul className="flex flex-col gap-3">
          {cards.map((c, i) => (
            <li key={c.id} className={clsx('flex flex-col gap-3 rounded-2xl border-2 p-4', c.active ? 'border-line' : 'border-dashed border-line opacity-60')}>
              <div className="flex items-center gap-2">
                <Input value={c.name} onChange={(e) => patch(i, { name: e.target.value })} aria-label="Nombre de la tarjeta" className="h-10 flex-1 font-black" />
                <label className="flex items-center gap-1.5 text-sm font-bold">
                  <input type="checkbox" checked={c.active} onChange={(e) => patch(i, { active: e.target.checked })} className="size-4 accent-[rgb(var(--turquesa))]" /> Activa
                </label>
                <button type="button" onClick={() => setCards((cs) => cs.filter((_, j) => j !== i))} className="grid size-9 place-items-center rounded-lg text-ink-soft hover:bg-peligro-wash hover:text-peligro" aria-label={`Quitar ${c.name}`}>
                  <Trash2 className="size-4" />
                </button>
              </div>
              <div className="flex gap-4 text-sm font-bold">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={c.debit} onChange={(e) => patch(i, { debit: e.target.checked })} className="size-4" /> Débito
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={c.credit}
                    onChange={(e) => patch(i, { credit: e.target.checked, installments: e.target.checked && !c.installments.length ? [{ n: 1, surcharge: 0 }] : c.installments })}
                    className="size-4"
                  />{' '}
                  Crédito
                </label>
              </div>
              {c.credit && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-extrabold text-ink-soft">Planes de cuotas</span>
                  {c.installments.map((p, k) => (
                    <div key={k} className="flex items-center gap-2 text-sm font-bold">
                      <Input type="number" inputMode="numeric" min={1} max={24} value={p.n} onChange={(e) => setPlan(i, k, { n: Number(e.target.value) })} aria-label="Cuotas" className="num !h-9 !w-20 text-center" />
                      <span>{p.n === 1 ? 'pago' : 'cuotas'} con</span>
                      <Input type="number" inputMode="decimal" min={0} max={300} step="0.5" value={p.surcharge} onChange={(e) => setPlan(i, k, { surcharge: Number(e.target.value) })} aria-label="Recargo %" className="num !h-9 !w-20 text-center" />
                      <span>% de recargo</span>
                      <button type="button" onClick={() => patch(i, { installments: c.installments.filter((_, j) => j !== k) })} className="ml-auto grid size-8 place-items-center rounded-lg text-ink-soft hover:bg-sunken" aria-label="Quitar plan">
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => patch(i, { installments: [...c.installments, { n: Math.min(24, Math.max(0, ...c.installments.map((x) => x.n)) + 3), surcharge: 0 }] })}
                    className="flex w-fit items-center gap-1 rounded-lg px-2 py-1 text-sm font-extrabold text-turquesa-ink hover:bg-turquesa-wash"
                  >
                    <Plus className="size-4" aria-hidden /> Agregar plan
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>

        <form onSubmit={(e) => (e.preventDefault(), addCard())} className="flex gap-2">
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Otra tarjeta (ej.: Tarjeta Shopping)" aria-label="Nombre de la tarjeta nueva" className="h-10" />
          <Button type="submit" variant="secondary" disabled={!newName.trim()}>
            <Plus className="size-4" aria-hidden /> Agregar
          </Button>
        </form>

        {problem && (
          <p role="alert" className="rounded-xl bg-peligro-wash px-3 py-2 text-sm font-bold text-peligro">
            {problem}
          </p>
        )}
        <Button variant="primary" onClick={() => void save()} disabled={busy || !!problem} className="self-start">
          {busy && <Loader2 className="size-4 animate-spin" />} Guardar
        </Button>
      </div>
    </Drawer>
  )
}
