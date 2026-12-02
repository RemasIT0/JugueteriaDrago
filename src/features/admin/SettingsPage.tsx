import { LuBuilding2 as Building2, LuCreditCard as CreditCard, LuShoppingBag as ShoppingBag, LuStore as Store, LuWallet as Wallet } from 'react-icons/lu'
import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { formatPrice } from '@/lib/format'
import { CASH_NOTE_THRESHOLD } from '@/lib/cash'
import { useCan } from '@/stores/auth'
import { useInventory } from '@/stores/inventory'
import { useRegisters } from '@/stores/registers'
import { BusinessDrawer } from '@/features/billing/BillingPage'
import { CardsDrawer } from '@/features/billing/CardsDrawer'
import { RegistersAdmin } from '@/features/cash/RegistersView'
import { ReservationDays } from '@/features/orders/OrdersPage'
import { BackupCard } from './UsersPage'

/**
 * Administración › Configuración: lo que se configura una vez, en un solo lugar. Reutiliza los mismos paneles
 * que siguen disponibles en su contexto (Facturación, Caja, Pedidos), así no hay dos versiones de cada ajuste.
 */
export default function SettingsPage() {
  const settings = useInventory((s) => s.settings)
  const { registers, load } = useRegisters()
  const canBackup = useCan('respaldo.gestionar')
  const canRegisters = useCan('cajas.gestionar')
  const [panel, setPanel] = useState<'emisor' | 'tarjetas' | 'cajas' | null>(null)

  useEffect(() => {
    void load()
  }, [load])

  const b = settings?.business
  const cards = settings?.cards ?? []
  const active = registers.filter((r) => r.active)

  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Configuración</h1>
        <p className="mt-1 max-w-2xl text-sm font-semibold text-ink-soft">Los datos y reglas de la tienda que se configuran una vez. Cada cambio queda registrado en Actividad.</p>
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        <Card icon={<Building2 className="size-5 text-hoja-ink" aria-hidden />} title="Emisor de comprobantes" action={<Button variant="secondary" size="sm" onClick={() => setPanel('emisor')}>Editar</Button>}>
          {b?.name || 'Sin nombre'} · {b?.cuit ? `CUIT ${b.cuit}` : 'falta el CUIT'} · {b?.address || 'falta el domicilio'}
        </Card>
        <Card icon={<CreditCard className="size-5 text-cielo-ink" aria-hidden />} title="Tarjetas y cuotas" action={<Button variant="secondary" size="sm" onClick={() => setPanel('tarjetas')}>Editar</Button>}>
          {cards.length ? `${cards.length} tarjeta${cards.length === 1 ? '' : 's'}: ${cards.map((c) => c.name).join(', ')}` : 'Sin tarjetas cargadas: el crédito se cobra sin recargo.'}
        </Card>
        {canRegisters && (
          <Card icon={<Wallet className="size-5 text-sol-ink" aria-hidden />} title="Cajas" action={<Button variant="secondary" size="sm" onClick={() => setPanel('cajas')}>Administrar</Button>}>
            {active.length ? `${active.length} caja${active.length === 1 ? '' : 's'} activa${active.length === 1 ? '' : 's'}: ${active.map((r) => `${r.name} (fondo ${formatPrice(r.openingFund ?? 0)})`).join(', ')}` : 'Sin cajas: se usa un solo cierre para toda la tienda.'}
          </Card>
        )}
        <Card icon={<ShoppingBag className="size-5 text-coral-ink" aria-hidden />} title="Pedidos online">
          <ReservationDays />
        </Card>
        <Card icon={<Store className="size-5 text-turquesa-ink" aria-hidden />} title="Reglas fijas del sistema">
          <ul className="ml-4 list-disc">
            <li>Al cerrar una caja, una diferencia de más de {formatPrice(CASH_NOTE_THRESHOLD)} exige una nota.</li>
            <li>Los cambios y devoluciones se buscan entre las ventas de los últimos 180 días; fuera de ese plazo, solo el dueño los autoriza.</li>
            <li>Los precios los cambia solo el dueño; quien carga un producto nuevo pone su precio inicial.</li>
          </ul>
        </Card>
      </div>

      {canBackup && (
        <section className="flex flex-col gap-3" aria-label="Copias y recuperación">
          <h2 className="text-lg font-black">Copias y recuperación</h2>
          <BackupCard />
        </section>
      )}

      <BusinessDrawer open={panel === 'emisor'} onClose={() => setPanel(null)} />
      <CardsDrawer open={panel === 'tarjetas'} onClose={() => setPanel(null)} />
      {canRegisters && <RegistersAdmin open={panel === 'cajas'} onClose={() => setPanel(null)} onChanged={load} />}
    </div>
  )
}

function Card({ icon, title, action, children }: { icon: ReactNode; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-3xl bg-surface p-5 shadow-card">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-black">
          {icon} {title}
        </h2>
        {action}
      </div>
      <div className="text-sm font-semibold text-ink-soft">{children}</div>
    </section>
  )
}
