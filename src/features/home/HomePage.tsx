import { motion } from "framer-motion";
import {
  LuArrowRight as ArrowRight,
  LuCalendarHeart as CalendarHeart,
  LuCircleCheck as CircleCheck,
  LuScanBarcode as ScanBarcode,
  LuZap as Zap,
} from "react-icons/lu";
import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import { useAlerts } from "@/features/alerts/useAlerts";
import { ProductThumb } from "@/features/inventory/components/ProductThumb";
import { BOARD } from "@/lib/colors";
import { formatPrice, stockLevel } from "@/lib/format";
import { completed } from "@/lib/salesStats";
import { useAuth, useCan } from "@/stores/auth";
import { useInventory } from "@/stores/inventory";
import { usePendingOrders } from "@/stores/orders";
import { useSales } from "@/stores/sales";
import type { BoardColor } from "@/types";
import { onExternalChange } from "@/services/localDb";
import { usesRegisters, useRegisters } from "@/stores/registers";

const greeting = () => {
  const h = new Date().getHours();
  return h < 13 ? "Buen día" : h < 20 ? "Buenas tardes" : "Buenas noches";
};

const code = (n?: number | null) =>
  n ? `R-${String(n).padStart(4, "0")}` : "";

function expires(at?: string | null) {
  if (!at) return "";
  const ms = Date.parse(at) - Date.now();
  if (ms < 0) return "Vencida";
  const days = Math.floor(ms / 86_400_000);
  return days < 1 ? "Vence hoy" : `Vence en ${days} día${days > 1 ? "s" : ""}`;
}

/**
 * Inicio: el resumen del día. No repite el menú: muestra solo lo que pide atención hoy
 * (lo vendido, quién viene a retirar y qué reponer), cada cosa una sola vez.
 */
export default function HomePage() {
  const user = useAuth((s) => s.user);
  const canSell = useCan("ventas.crear");
  const canSales = useCan("ventas.ver");
  const canOrders = useCan("pedidos.gestionar");
  const canLoad = useCan("productos.crear");
  const products = useInventory((s) => s.products);
  const categories = useInventory((s) => s.categories);
  const sales = useSales((s) => s.sales);
  const pending = usePendingOrders();
  const { alerts } = useAlerts();

  const dayStart = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
  const today = completed(sales, false).filter(
    (s) => new Date(s.at).getTime() >= dayStart,
  );
  const total = today.reduce((a, s) => a + s.total, 0);
  const units = today.reduce(
    (a, s) => a + s.items.reduce((b, i) => b + i.qty, 0),
    0,
  );
  const low = products
    .filter((p) => !p.syncState && stockLevel(p) === "bajo")
    .sort(
      (a, b) =>
        a.stock / Math.max(1, a.minStock) - b.stock / Math.max(1, b.minStock),
    );
  const seasons = alerts.filter((a) => a.seasonId);
  const date = new Date().toLocaleDateString("es-AR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-bold text-ink-soft first-letter:uppercase">
            {date}
          </p>
          <h1 className="mt-0.5 text-2xl font-black tracking-tight sm:text-3xl">
            {greeting()}
            {user?.name ? `, ${user.name.split(" ")[0]}` : ""}
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {canLoad && (
            <Link
              to="/carga"
              className="inline-flex h-11 items-center gap-2 rounded-2xl border-2 border-line px-4 text-sm font-extrabold transition-colors hover:border-ink-soft/40"
            >
              <Zap className="size-4" aria-hidden /> Cargar mercadería
            </Link>
          )}
          {canSell && (
            <Link
              to="/vender"
              className="inline-flex h-11 items-center gap-2 rounded-2xl bg-ink px-5 text-sm font-black text-ground transition-transform hover:-translate-y-0.5"
            >
              <ScanBarcode className="size-4" aria-hidden /> Nueva venta
            </Link>
          )}
        </div>
      </header>

      {canSales && (
        <motion.section
          aria-label="Ventas de hoy"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="grid gap-x-10 gap-y-4 rounded-3xl bg-rail p-6 text-white sm:grid-cols-[auto_1fr] sm:items-center sm:p-7"
        >
          <div>
            <p className="text-sm font-bold text-rail-ink">Vendido hoy</p>
            <p className="num mt-1 text-4xl font-black tracking-tight sm:text-5xl">
              {formatPrice(total)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3 sm:justify-end">
            <Stat label="ventas" value={today.length} />
            <Stat label="juguetes" value={units} />
            <Stat
              label="ticket promedio"
              value={today.length ? formatPrice(total / today.length) : "—"}
            />
            <Link
              to="/reportes"
              className="inline-flex items-center gap-1.5 text-sm font-extrabold text-rail-ink hover:text-white"
            >
              Ver reportes <ArrowRight className="size-4" aria-hidden />
            </Link>
          </div>
        </motion.section>
      )}

      {seasons.map((a) => (
        <Link
          key={a.id}
          to="/temporadas"
          className="flex items-center gap-3 rounded-2xl bg-sol-wash px-5 py-3.5 text-sol-ink transition-colors hover:bg-sol/30"
        >
          <CalendarHeart className="size-5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 text-sm">
            <span className="font-black">{a.title}.</span>{" "}
            <span className="font-bold">{a.detail}.</span>
          </span>
          <ArrowRight className="size-4 shrink-0" aria-hidden />
        </Link>
      ))}

      <div
        className={clsx(
          "grid items-start gap-6",
          canOrders && "lg:grid-cols-2",
        )}
      >
        <div className="flex flex-col gap-6">
          {canOrders && (
            <Panel
              title="Por retirar"
              count={pending.length}
              color="cielo"
              more={{ to: "/pedidos", label: "Ir a pedidos" }}
              empty="Ninguna reserva esperando. Las nuevas de la tienda online aparecen acá."
            >
              {pending.slice(0, 5).map((o) => (
                <li key={o.id}>
                  <Link
                    to="/pedidos"
                    className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-sunken/70"
                  >
                    <span className="num shrink-0 rounded-lg bg-cielo-wash px-2 py-1 text-xs font-black text-cielo-ink">
                      {code(o.reservationCode)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-extrabold">
                        {o.customer.name}
                      </span>
                      <span className="block truncate text-xs font-semibold text-ink-soft">
                        {o.items.map((i) => `${i.qty}× ${i.name}`).join(", ")}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="num block text-sm font-black">
                        {formatPrice(o.total)}
                      </span>
                      <span
                        className={clsx(
                          "block text-xs font-bold",
                          expires(o.expiresAt) === "Vencida"
                            ? "text-peligro"
                            : "text-ink-soft",
                        )}
                      >
                        {expires(o.expiresAt)}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </Panel>
          )}

          {/* Debajo de «Por retirar» */}
          <RegistersPanel />
        </div>

        <Panel
          title="Para reponer"
          count={low.length}
          color="coral"
          more={{ to: "/", label: "Ir al inventario" }}
          empty="Todo el stock está por encima del mínimo."
        >
          {low.slice(0, 5).map((p) => (
            <li key={p.id}>
              <Link
                to={`/?producto=${p.id}`}
                className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-sunken/70"
              >
                <ProductThumb
                  category={categories.find((c) => c.id === p.categoryId)}
                  imageUrl={p.photos[0]}
                />
                <span className="min-w-0 flex-1 truncate text-sm font-extrabold">
                  {p.name}
                </span>
                <span className="shrink-0 text-right text-xs font-bold text-ink-soft">
                  <span
                    className={clsx(
                      "num block text-sm font-black",
                      p.stock === 0 ? "text-peligro" : "text-ink",
                    )}
                  >
                    {p.stock === 0 ? "Agotado" : `Quedan ${p.stock}`}
                  </span>
                  mínimo {p.minStock}
                </span>
              </Link>
            </li>
          ))}
        </Panel>
      </div>
    </div>
  );
}

const CASH_TABLES = new Set([
  "sales",
  "registers",
  "registerSessions",
  "cashMovements",
]);

/** Estado de cajas (dueño): efectivo esperado en total y por caja, con acceso a sus movimientos. */
function RegistersPanel() {
  const canSee = useCan("caja.historial");
  const { registers, load } = useRegisters();
  useEffect(() => {
    if (!canSee) return;
    void load();
    return onExternalChange((t) => CASH_TABLES.has(t) && void load());
  }, [canSee, load]);
  if (!canSee || !usesRegisters(registers)) return null;
  const active = registers.filter((r) => r.active);
  const totalCash = active.reduce(
    (a, r) => a + (r.session?.expectedCash ?? 0),
    0,
  );
  const openCount = active.filter((r) => r.session).length;
  const hhmm = (iso: string) =>
    new Date(iso).toLocaleTimeString("es-AR", {
      hour: "2-digit",
      minute: "2-digit",
    });
  return (
    <Panel
      title="Estado de cajas"
      count={active.length}
      color="turquesa"
      more={{ to: "/caja", label: "Ir a cajas" }}
      empty=""
    >
      <li className="flex items-baseline justify-between gap-3 px-5 py-3">
        <span className="text-sm font-extrabold text-ink-soft">
          Efectivo esperado · {openCount} de {active.length} abierta
          {active.length === 1 ? "" : "s"}
        </span>
        <span className="num text-2xl font-black">
          {formatPrice(totalCash)}
        </span>
      </li>
      {active.map((r) => (
        <li key={r.id}>
          <Link
            to={r.session ? `/caja?caja=${r.id}` : "/caja"}
            className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-sunken/70"
          >
            <span
              className={clsx(
                "shrink-0 rounded-lg px-2 py-1 text-xs font-black",
                r.session
                  ? "bg-turquesa-wash text-turquesa-ink"
                  : "bg-sunken text-ink-soft",
              )}
            >
              {r.session ? "Abierta" : "Cerrada"}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-extrabold">
                {r.name}
              </span>
              <span className="block truncate text-xs font-semibold text-ink-soft">
                {r.session
                  ? `${r.session.responsibleName} · desde las ${hhmm(r.session.openedAt)}`
                  : "Sin responsable"}
              </span>
            </span>
            {r.session && (
              <span className="num shrink-0 text-sm font-black">
                {formatPrice(r.session.expectedCash ?? 0)}
              </span>
            )}
          </Link>
        </li>
      ))}
    </Panel>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <p className="flex items-baseline gap-2">
      <span className="num text-2xl font-black">{value}</span>
      <span className="text-sm font-bold text-rail-ink">{label}</span>
    </p>
  );
}

function Panel({
  title,
  count,
  color,
  more,
  empty,
  children,
}: {
  title: string;
  count: number;
  color: BoardColor;
  more: { to: string; label: string };
  empty: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="overflow-hidden rounded-3xl bg-surface shadow-card"
    >
      <header className="flex items-center gap-3 px-5 pb-3 pt-5">
        <span
          className={clsx("size-3 rounded-full", BOARD[color].fill)}
          aria-hidden
        />
        <h2 className="flex-1 text-lg font-black">
          {title}{" "}
          {count > 0 && (
            <span
              className={clsx(
                "num ml-1 rounded-full px-2 py-0.5 text-sm",
                BOARD[color].wash,
                BOARD[color].ink,
              )}
            >
              {count}
            </span>
          )}
        </h2>
        {count > 0 && (
          <Link
            to={more.to}
            className="inline-flex items-center gap-1 text-sm font-extrabold text-ink-soft hover:text-ink"
          >
            {more.label} <ArrowRight className="size-4" aria-hidden />
          </Link>
        )}
      </header>
      {count === 0 ? (
        <p className="flex items-center gap-2 px-5 pb-6 pt-1 text-sm font-bold text-ink-soft">
          <CircleCheck className="size-5 text-turquesa-ink" aria-hidden />{" "}
          {empty}
        </p>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {children}
        </ul>
      )}
    </section>
  );
}
