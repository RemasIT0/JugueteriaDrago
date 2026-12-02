import { LuMessageCircleQuestion as Question, LuPlay as Play, LuPresentation as Presentation } from 'react-icons/lu'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { NAV, navFor } from '@/components/layout/nav'
import { BOARD } from '@/lib/colors'
import { can, ROLE_LABEL } from '@/lib/permissions'
import { useAuth } from '@/stores/auth'
import { useGuide } from '@/stores/guide'
import { useWelcome } from '@/features/welcome/WelcomePage'
import { SECTION_HELP } from './Guide'

/** Pestañas que viven dentro de una sección del menú y también tienen su ayuda. */
const TABS: { to: string; label: string; parent: string; perm: Parameters<typeof can>[1] }[] = [
  { to: '/pedidos', label: 'Pedidos (en Mostrador)', parent: '/vender', perm: 'pedidos.gestionar' },
  { to: '/caja', label: 'Caja (en Mostrador)', parent: '/vender', perm: 'caja.cerrar' },
  { to: '/compras', label: 'Compras (en Proveedores)', parent: '/proveedores', perm: 'compras.gestionar' },
  { to: '/facturacion', label: 'Comprobantes (en Reportes)', parent: '/reportes', perm: 'facturacion.ver' },
  { to: '/categorias', label: 'Categorías (en Inventario)', parent: '/', perm: 'categorias.ver' },
]

/**
 * Ayuda: el recorrido corto del rol, la presentación general del sistema (antes se abría antes del ingreso)
 * y cómo se usa cada sección que la persona tiene en su menú.
 */
export default function HelpPage() {
  const user = useAuth((s) => s.user)
  const startGuide = useGuide((s) => s.start)
  const showWelcome = useWelcome((s) => s.show)
  const items = navFor(user?.role)
  const sections = [
    ...items.map((n) => ({ to: n.to, label: n.label, color: n.color })),
    ...TABS.filter((t) => items.some((i) => i.to === t.parent) && can(user?.role, t.perm)).map((t) => ({ to: t.to, label: t.label, color: NAV.find((n) => n.to === t.parent)?.color ?? 'sol' })),
  ].filter((s) => SECTION_HELP[s.to])

  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Ayuda</h1>
        <p className="mt-1 max-w-2xl text-sm font-semibold text-ink-soft">
          Lo que necesitas para tu trabajo{user ? ` como ${ROLE_LABEL[user.role].toLowerCase()}` : ''}: un recorrido corto, la presentación del sistema y cómo se usa cada sección.
        </p>
      </header>

      <div className="grid gap-4 md:grid-cols-3">
        <section className="flex flex-col gap-3 rounded-3xl bg-surface p-5 shadow-card">
          <h2 className="flex items-center gap-2 font-black">
            <Play className="size-5 text-hoja-ink" aria-hidden /> Recorrido de tu rol
          </h2>
          <p className="flex-1 text-sm font-semibold text-ink-soft">Te lleva por las pantallas que usas todos los días, en pocos pasos.</p>
          <Button variant="primary" onClick={startGuide}>
            Empezar el recorrido
          </Button>
        </section>
        <section className="flex flex-col gap-3 rounded-3xl bg-surface p-5 shadow-card">
          <h2 className="flex items-center gap-2 font-black">
            <Presentation className="size-5 text-sol-ink" aria-hidden /> Presentación del sistema
          </h2>
          <p className="flex-1 text-sm font-semibold text-ink-soft">Qué es DragoToY y qué hace cada parte, para conocerlo de punta a punta.</p>
          <Button variant="secondary" onClick={showWelcome}>
            Ver la presentación
          </Button>
        </section>
        <section className="flex flex-col gap-3 rounded-3xl bg-surface p-5 shadow-card">
          <h2 className="flex items-center gap-2 font-black">
            <Question className="size-5 text-cielo-ink" aria-hidden /> Preguntas rápidas
          </h2>
          <p className="flex-1 text-sm font-semibold text-ink-soft">El botón «Preguntar» de abajo responde con los datos de la tienda y sugiere las preguntas de tu tarea.</p>
        </section>
      </div>

      <section className="flex flex-col gap-3" aria-labelledby="help-sections">
        <h2 id="help-sections" className="text-lg font-black">
          Cómo se usa cada sección
        </h2>
        <ul className="grid gap-3 md:grid-cols-2">
          {sections.map((s) => {
            const help = SECTION_HELP[s.to]
            return (
              <li key={s.to} className="flex flex-col gap-2 rounded-3xl bg-surface p-5 shadow-card">
                <div className="flex items-center gap-2">
                  <span className={clsx('size-3 rounded-full', BOARD[s.color].fill)} aria-hidden />
                  <Link to={s.to} className="font-black hover:underline">
                    {s.label}
                  </Link>
                </div>
                <p className="text-sm font-semibold text-ink-soft">{help.body}</p>
                {help.how && (
                  <ol className="ml-5 list-decimal text-sm font-semibold">
                    {help.how.map((h) => (
                      <li key={h}>{h}</li>
                    ))}
                  </ol>
                )}
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
