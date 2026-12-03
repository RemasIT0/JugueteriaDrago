import { lazy, Suspense, useEffect, useRef } from 'react'
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom'
import { LuShieldOff as ShieldOff } from 'react-icons/lu'
import { AppShell } from '@/components/layout/AppShell'
import { TableSkeleton } from '@/components/ui/Skeleton'
import LoginPage from '@/features/auth/LoginPage'
import SetupPage from '@/features/auth/SetupPage'
import WelcomePage, { useWelcome } from '@/features/welcome/WelcomePage'
import InventoryPage from '@/features/inventory/InventoryPage'
import QuickAddPage from '@/features/quick-add/QuickAddPage'
import { can, type Permission } from '@/lib/permissions'
import { useAuth, useCan } from '@/stores/auth'
import type { Role } from '@/types'
import { useInventory } from '@/stores/inventory'
import { useSales } from '@/stores/sales'
import { onExternalChange } from '@/services/localDb'
import { useOrders } from '@/stores/orders'
import { discountsApi, expireLocalReservations, reservationLabel } from '@/services/commerce'
import { formatPrice } from '@/lib/format'
import { toast } from '@/components/ui/Toaster'
import { UpdateBanner } from '@/components/layout/UpdateBanner'

// Las secciones de consulta se cargan bajo demanda; Inventario y Cargar productos van en el paquete inicial.
const SuppliersPage = lazy(() => import('@/features/suppliers/SuppliersPage'))
const CategoriesPage = lazy(() => import('@/features/categories/CategoriesPage'))
const ReportsPage = lazy(() => import('@/features/reports/ReportsPage'))
const UsersPage = lazy(() => import('@/features/admin/UsersPage'))
const ActivityPage = lazy(() => import('@/features/admin/ActivityPage'))
const SeasonsPage = lazy(() => import('@/features/seasons/SeasonsPage'))
const DiscountsPage = lazy(() => import('@/features/discounts/DiscountsPage'))
const BillingPage = lazy(() => import('@/features/billing/BillingPage'))
const SellPage = lazy(() => import('@/features/sell/SellPage'))
const OrdersPage = lazy(() => import('@/features/orders/OrdersPage'))
const HomePage = lazy(() => import('@/features/home/HomePage'))
const CashPage = lazy(() => import('@/features/cash/CashPage'))
const SettingsPage = lazy(() => import('@/features/admin/SettingsPage'))
const PurchasesPage = lazy(() => import('@/features/suppliers/PurchasesPage'))
const TeamTasksPage = lazy(() => import('@/features/alerts/TeamTasksPage'))
const HelpPage = lazy(() => import('@/features/guide/HelpPage'))
// La tienda para clientes es un paquete aparte: no carga nada del panel interno.
const StorePage = lazy(() => import('@/features/store/StorePage'))

/** Muestra la sección solo si el rol tiene el permiso; si no, explica por qué. */
function Guard({ p, else: to, children }: { p: Permission; else?: string; children: React.ReactNode }) {
  const allowed = useCan(p)
  if (!allowed && to) return <Navigate to={to} replace />
  if (!allowed)
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-24 text-center">
        <ShieldOff className="size-10 text-ink-soft" strokeWidth={1.8} aria-hidden />
        <p className="text-lg font-black">Tu usuario no tiene acceso a esta sección</p>
        <p className="max-w-sm text-sm font-semibold text-ink-soft">Si necesitas acceso, pídele al dueño que cambie tu rol en Usuarios.</p>
      </div>
    )
  return <Suspense fallback={<TableSkeleton rows={4} />}>{children}</Suspense>
}

/** Pantalla de arranque de cada rol: el vendedor en el mostrador, el repositor cargando mercadería. */
const START: Partial<Record<Role, string>> = { vendedor: '/vender', repositor: '/carga' }

const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      { path: '/inicio', element: <Guard p="inventario.ver"><HomePage /></Guard> },
      { path: '/', element: <Guard p="inventario.ver" else="/usuarios"><InventoryPage /></Guard> },
      { path: '/carga', element: <Guard p="productos.reponer"><QuickAddPage /></Guard> },
      { path: '/vender', element: <Guard p="ventas.crear"><SellPage /></Guard> },
      { path: '/caja', element: <Guard p="caja.cerrar"><CashPage /></Guard> },
      { path: '/pedidos', element: <Guard p="pedidos.gestionar"><OrdersPage /></Guard> },
      { path: '/proveedores', element: <Guard p="proveedores.ver"><SuppliersPage /></Guard> },
      { path: '/categorias', element: <Guard p="categorias.ver"><CategoriesPage /></Guard> },
      { path: '/reportes', element: <Guard p="reportes.ver"><ReportsPage /></Guard> },
      { path: '/usuarios', element: <Guard p="usuarios.gestionar"><UsersPage /></Guard> },
      { path: '/actividad', element: <Guard p="actividad.ver"><ActivityPage /></Guard> },
      { path: '/temporadas', element: <Guard p="temporadas.ver"><SeasonsPage /></Guard> },
      { path: '/descuentos', element: <Guard p="descuentos.gestionar"><DiscountsPage /></Guard> },
      { path: '/facturacion', element: <Guard p="facturacion.ver"><BillingPage /></Guard> },
      { path: '/compras', element: <Guard p="compras.gestionar"><PurchasesPage /></Guard> },
      { path: '/configuracion', element: <Guard p="ajustes.gestionar"><SettingsPage /></Guard> },
      { path: '/tareas', element: <Guard p="inventario.ver"><TeamTasksPage /></Guard> },
      { path: '/ayuda', element: <Suspense fallback={<TableSkeleton rows={4} />}><HelpPage /></Suspense> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
])

/** Recarga los pedidos y avisa si entró uno nuevo desde la tienda. */
async function refreshOrders() {
  const before = new Set(useOrders.getState().orders.map((o) => o.id))
  const wasReady = useOrders.getState().status === 'ready'
  await useOrders.getState().load(true)
  if (!wasReady) return
  for (const o of useOrders.getState().orders)
    if (!before.has(o.id) && o.status === 'reservada')
      toast({ tone: 'ok', text: `Nuevo pedido online: ${reservationLabel(o.reservationCode!)} de ${o.customer.name} (${formatPrice(o.total)})` })
}

function Splash() {
  return (
    <div className="grid min-h-dvh place-items-center bg-rail" aria-busy="true" aria-label="Cargando">
      <span className="size-8 animate-pulse rounded-full bg-sol" />
    </div>
  )
}

/** No se pudo arrancar (por ejemplo, el servidor está pausado o no hay internet): se explica y se ofrece reintentar. */
function BootError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-rail px-6 text-center text-rail-ink">
      <div className="flex max-w-md flex-col items-center gap-4">
        <span className="size-3 rounded-full bg-sol" aria-hidden />
        <h1 className="text-2xl font-black">No pudimos conectar con el sistema</h1>
        <p className="text-sm font-semibold">{message}</p>
        <button onClick={retry} className="h-11 rounded-xl bg-sol px-6 font-black text-on-fill">
          Reintentar
        </button>
      </div>
    </div>
  )
}

const isStore = () => window.location.pathname.startsWith('/tienda')

export default function App() {
  if (isStore())
    return (
      <Suspense fallback={<Splash />}>
        <StorePage />
      </Suspense>
    )
  return <Panel />
}

/** Panel interno: pide ingreso y carga los datos según el rol. */
function Panel() {
  const { phase, boot, bootError } = useAuth()
  const load = useInventory((s) => s.load)
  const loadSales = useSales((s) => s.load)
  const canSales = useCan('ventas.ver')
  const canStock = useCan('inventario.ver')
  const canOrders = useCan('pedidos.gestionar')
  const loadOrders = useOrders((s) => s.load)

  useEffect(() => {
    void boot()
  }, [boot])

  useEffect(() => {
    if (phase === 'in') void load()
  }, [phase, load])

  // Recién al ingresar (desde la pantalla de ingreso o la configuración) se arranca en Inicio.
  // Una recarga con la sesión abierta deja a la persona donde estaba (por ejemplo, en Inventario).
  const prevPhase = useRef(phase)
  useEffect(() => {
    const from = prevPhase.current
    prevPhase.current = phase
    if (phase !== 'in') return
    const justLoggedIn = from === 'login' || from === 'setup'
    // Con la sesión abierta: abrir el sistema arranca en Inicio; recargar la página (F5) no.
    const reloaded = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload'
    if (!justLoggedIn && reloaded) return
    // El vendedor arranca en Vender (su pantalla de trabajo); el dueño, en Inicio.
    if (window.location.pathname === '/' && !window.location.search) {
      const role = useAuth.getState().user?.role ?? 'dueno'
      // El Admin (que no maneja el local) arranca en Usuarios.
      void router.navigate(START[role] ?? (can(role, 'inventario.ver') ? '/inicio' : '/usuarios'), { replace: true })
    }
  }, [phase])

  // Si en otra pestaña (la tienda) hubo una venta, se refrescan stock y ventas sin recargar.
  useEffect(() => {
    if (phase !== 'in') return
    return onExternalChange((table) => {
      if (table === 'products' && canStock) void useInventory.getState().refreshProducts()
      if (table === 'discounts' && canStock) void discountsApi.list().then((discounts) => useInventory.setState({ discounts })).catch(console.error)
      if (table === 'sales' && canSales) void loadSales(true)
      if (table === 'sales' && canOrders) void refreshOrders()
    })
  }, [phase, canStock, canSales, canOrders, loadSales])

  // Pedidos de la tienda: el número del menú y el aviso de pedido nuevo, en cualquier sección.
  useEffect(() => {
    if (phase === 'in' && canOrders) {
      void loadOrders()
      const refresh = () => void expireLocalReservations().then((n) => {
        if (n > 0) {
          void loadOrders(true)
          void useInventory.getState().refreshProducts()
        }
      }).catch(console.error)
      const timer = window.setInterval(refresh, 30_000)
      return () => window.clearInterval(timer)
    }
    if (phase !== 'in') useOrders.getState().reset()
  }, [phase, canOrders, loadOrders])

  // Las ventas alimentan avisos de temporada, reportes y el asistente (solo si el rol las puede ver).
  useEffect(() => {
    if (phase === 'in' && canSales) void loadSales()
  }, [phase, canSales, loadSales])

  // El sistema abre directo en el ingreso. La presentación se abre a pedido (desde el ingreso o desde Ayuda)
  // y un error de conexión siempre se muestra primero, para que no quede tapado.
  const welcome = useWelcome((s) => s.open)
  const screen =
    phase === 'checking' ? <Splash />
    : phase === 'error' ? <BootError message={bootError ?? ''} retry={() => void boot()} />
    : welcome ? <WelcomePage setup={phase === 'setup'} inApp={phase === 'in'} />
    : phase === 'setup' ? <SetupPage />
    : phase === 'login' ? <LoginPage />
    : <RouterProvider router={router} />
  return (
    <>
      {screen}
      <UpdateBanner />
    </>
  )
}
