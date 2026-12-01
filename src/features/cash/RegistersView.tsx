import {
  LuLoaderCircle as Loader2,
  LuLock as Lock,
  LuLockOpen as Unlock,
  LuPlus as Plus,
  LuRefreshCw as Refresh,
  LuSettings2 as Settings,
  LuTrash2 as Trash,
} from "react-icons/lu";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import clsx from "clsx";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { Field, Input } from "@/components/ui/Field";
import { Shimmer } from "@/components/ui/Skeleton";
import { toast } from "@/components/ui/Toaster";
import { formatDate, formatPrice, formatTime } from "@/lib/format";
import { round2 } from "@/lib/pricing";
import { ask } from "@/lib/ask";
import {
  CASH_NOTE_THRESHOLD,
  cashNoteProblem,
  diffText,
  diffTone,
  money,
} from "@/lib/cash";
import { paymentLabel } from "@/features/billing/invoiceHtml";
import { registersApi } from "@/services/registers";
import { listUsers } from "@/services/auth";
import { onExternalChange } from "@/services/localDb";
import { useAuth, useCan } from "@/stores/auth";
import { useRegisters } from "@/stores/registers";
import type {
  PublicUser,
  Register,
  RegisterSession,
  SessionDetail,
} from "@/types";

const errText = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;

/** Tablas que cambian el estado de las cajas (en la nube llega como «sales»). */
const CASH_TABLES = new Set([
  "sales",
  "registers",
  "registerSessions",
  "cashMovements",
]);

/** Varias cajas: una tarjeta por caja, abrir con fondo, detalle del turno y cierre a ciegas. */
export function RegistersView({ onAdmin }: { onAdmin?: () => void }) {
  const { registers, load, deviceId, choose } = useRegisters();
  const canManage = !!onAdmin;
  const canHistory = useCan("caja.historial");
  const [params, setParams] = useSearchParams();
  const [historyKey, setHistoryKey] = useState(0);
  const detailId = params.get("caja");
  const detailReg = registers.find((r) => r.id === detailId) ?? null;

  useEffect(
    () => onExternalChange((t) => CASH_TABLES.has(t) && void load()),
    [load],
  );

  const refresh = useCallback(async () => {
    await load();
    setHistoryKey((k) => k + 1);
  }, [load]);

  const shown = registers.filter((r) => r.active || canManage);
  const closeDetail = useCallback(
    () => setParams({}, { replace: true }),
    [setParams],
  );

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">
            Cajas
          </h1>
          <p className="mt-1 max-w-2xl text-sm font-semibold text-ink-soft">
            Cada caja se abre con un fondo y un responsable. Las ventas en
            efectivo, ingresos y egresos suman al cajón; tarjeta, transferencia
            y Mercado Pago no.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => void refresh()}>
            <Refresh className="size-4" aria-hidden /> Actualizar
          </Button>
          {onAdmin && (
            <Button variant="secondary" size="sm" onClick={onAdmin}>
              <Settings className="size-4" aria-hidden /> Administrar cajas
            </Button>
          )}
        </div>
      </header>

      {shown.length === 0 ? (
        <p className="rounded-3xl bg-surface px-6 py-12 text-center text-sm font-semibold text-ink-soft shadow-card">
          No tienes cajas asignadas. Pídele al dueño que te habilite una.
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((r) => (
            <RegisterCard
              key={r.id}
              r={r}
              here={r.id === deviceId}
              onChoose={() => choose(r.id)}
              onDetail={() => setParams({ caja: r.id })}
              onChanged={refresh}
            />
          ))}
        </ul>
      )}

      {canHistory && <SessionsHistory key={historyKey} />}

      <SessionDrawer
        register={detailReg}
        onClose={closeDetail}
        onChanged={refresh}
      />
    </div>
  );
}

function RegisterCard({
  r,
  here,
  onChoose,
  onDetail,
  onChanged,
}: {
  r: Register;
  here: boolean;
  onChoose: () => void;
  onDetail: () => void;
  onChanged: () => Promise<void>;
}) {
  const [fund, setFund] = useState("");
  const [busy, setBusy] = useState(false);
  const s = r.session;
  const open = async () => {
    const amount = money(fund || "0");
    if (Number.isNaN(amount) || amount < 0)
      return toast({
        tone: "error",
        text: "Escribe el fondo inicial (puede ser 0).",
      });
    setBusy(true);
    try {
      await registersApi.open(r.id, amount);
      onChoose();
      toast({
        tone: "ok",
        text: `${r.name} abierta con ${formatPrice(amount)} de fondo`,
      });
      setFund("");
      await onChanged();
    } catch (e) {
      toast({ tone: "error", text: errText(e, "No se pudo abrir la caja.") });
    } finally {
      setBusy(false);
    }
  };
  const state = !r.active ? "Desactivada" : s ? "Abierta" : "Cerrada";
  return (
    <li
      className={clsx(
        "flex flex-col gap-3 rounded-3xl bg-surface p-5 shadow-card",
        !r.active && "opacity-60",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-black">{r.name}</h2>
          {here && (
            <p className="text-xs font-extrabold text-ink-soft">
              Este equipo cobra acá
            </p>
          )}
        </div>
        <span
          className={clsx(
            "flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-black",
            s
              ? "bg-turquesa-wash text-turquesa-ink"
              : "bg-sunken text-ink-soft",
          )}
        >
          {s ? (
            <Unlock className="size-3.5" aria-hidden />
          ) : (
            <Lock className="size-3.5" aria-hidden />
          )}{" "}
          {state}
        </span>
      </div>
      {s ? (
        <>
          <p className="text-sm font-semibold text-ink-soft">
            {s.responsibleName} · desde las {formatTime(s.openedAt)} · fondo{" "}
            {formatPrice(s.openingCash)}
          </p>
          <div className="flex items-baseline justify-between rounded-2xl bg-sunken px-4 py-3">
            <span className="text-sm font-extrabold text-ink-soft">
              Efectivo esperado
            </span>
            <span className="num text-2xl font-black">
              {s.expectedCash !== null
                ? formatPrice(s.expectedCash)
                : "A ciegas"}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {r.canOperate && !here && (
              <Button size="sm" variant="secondary" onClick={onChoose}>
                Cobrar en esta caja
              </Button>
            )}
            <Button
              size="sm"
              variant="primary"
              className="ml-auto"
              onClick={onDetail}
            >
              Movimientos y cierre
            </Button>
          </div>
        </>
      ) : r.active && r.canOperate ? (
        <form
          onSubmit={(e) => (e.preventDefault(), void open())}
          className="flex items-end gap-2"
        >
          <Field
            label="Fondo inicial"
            htmlFor={`fund-${r.id}`}
            className="flex-1"
          >
            <Input
              id={`fund-${r.id}`}
              inputMode="decimal"
              className="num"
              value={fund}
              onChange={(e) => setFund(e.target.value)}
              placeholder="$ 0"
            />
          </Field>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Unlock className="size-4" aria-hidden />
            )}{" "}
            Abrir
          </Button>
        </form>
      ) : (
        <p className="text-sm font-semibold text-ink-soft">
          {r.active
            ? "No estás habilitado para esta caja."
            : "No se usa. Actívala en Administrar cajas."}
        </p>
      )}
    </li>
  );
}

/** Detalle del turno: totales, ingresos/egresos, ventas con quién las hizo y cierre a ciegas. */
function SessionDrawer({
  register,
  onClose,
  onChanged,
}: {
  register: Register | null;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const meId = useAuth((s) => s.user?.id);
  const canManage = useCan("cajas.gestionar");
  const sessionId = register?.session?.id ?? null;
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [closed, setClosed] = useState<RegisterSession | null>(null);
  const [kind, setKind] = useState<"ingreso" | "egreso">("egreso");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [counted, setCounted] = useState("");
  const [kept, setKept] = useState("");
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const closing = useRef(false);

  const reload = useCallback(async () => {
    if (!sessionId) return;
    try {
      setDetail(await registersApi.detail(sessionId));
    } catch (e) {
      toast({ tone: "error", text: errText(e, "No se pudo cargar la caja.") });
    }
  }, [sessionId]);

  useEffect(() => {
    setDetail(null);
    setCounted("");
    setKept("");
    setNote("");
    setNoteError(null);
    if (sessionId) {
      setClosed(null);
      void reload();
    }
  }, [sessionId, reload]);

  const addMovement = async () => {
    const a = money(amount);
    if (!sessionId || Number.isNaN(a) || a <= 0)
      return toast({ tone: "error", text: "Escribe un monto mayor a $0." });
    if (!reason.trim())
      return toast({ tone: "error", text: "Escribe el motivo." });
    setBusy(true);
    try {
      await registersApi.addMovement(sessionId, kind, a, reason);
      setAmount("");
      setReason("");
      toast({
        tone: "ok",
        text: `${kind === "ingreso" ? "Ingreso" : "Egreso"} de ${formatPrice(a)} registrado`,
      });
      await Promise.all([reload(), onChanged()]);
    } catch (e) {
      toast({ tone: "error", text: errText(e, "No se pudo registrar.") });
    } finally {
      setBusy(false);
    }
  };

  const co = money(counted);
  const ke = kept.trim() === "" ? 0 : money(kept);
  const validClose =
    !Number.isNaN(co) && co >= 0 && !Number.isNaN(ke) && ke >= 0 && ke <= co;
  const mayClose =
    !!register?.session &&
    (register.session.responsibleId === meId || canManage);
  const reassign = mayClose && register?.session?.responsibleId !== meId;

  const close = async () => {
    if (!sessionId || !register?.session || !validClose || closing.current)
      return;
    // Quien ve el esperado (el dueño) recibe el aviso de la nota antes; quien cuenta a ciegas, lo recibe de la base.
    const exp = detail?.expectedCash;
    if (exp != null) {
      const problem = cashNoteProblem(round2(co - exp), note);
      if (problem)
        return (
          setNoteError(problem),
          void document.getElementById("rs-note")?.focus()
        );
    }
    closing.current = true;
    const ok = await ask({
      title: `¿Cerrar ${register.name}?`,
      message: `Contaste ${formatPrice(co)}; quedan ${formatPrice(ke)} de fondo y se retiran ${formatPrice(round2(co - ke))}.${reassign ? ` La caja está a nombre de ${register.session.responsibleName}: el cierre queda a tu nombre y la caja queda libre para otro responsable.` : ""} El cierre queda registrado y no se puede deshacer.`,
      confirmLabel: "Sí, cerrar la caja",
      cancelLabel: "Revisar",
    });
    if (!ok) return void (closing.current = false);
    setBusy(true);
    try {
      const res = await registersApi.close(sessionId, co, ke, note);
      setClosed(res);
      toast({
        tone:
          res.difference && Math.abs(res.difference) >= 0.005 ? "error" : "ok",
        text: `${register.name} cerrada · ${diffText(res.difference ?? 0)}`,
      });
      await onChanged();
    } catch (e) {
      const msg = errText(e, "No se pudo cerrar la caja.");
      // La base pide nota cuando la diferencia es grande (el que cuenta a ciegas recién se entera acá).
      if (/nota|explica/i.test(msg)) setNoteError(msg);
      toast({ tone: "error", text: msg });
    } finally {
      setBusy(false);
      closing.current = false;
    }
  };

  const title = register ? register.name : "Caja";
  return (
    <Drawer
      open={!!register && (!!register.session || !!closed)}
      onClose={onClose}
      title={title}
    >
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5 pt-16">
        <h2 className="text-xl font-black">{title}</h2>
        {closed ? (
          <section
            role="status"
            className="flex flex-col gap-2 rounded-2xl bg-sunken p-4 text-sm"
          >
            <p className="font-black">
              Caja cerrada a las {formatTime(closed.closedAt!)}
            </p>
            <Row
              label="Efectivo esperado"
              value={formatPrice(closed.expectedCash ?? 0)}
            />
            <Row
              label="Efectivo contado"
              value={formatPrice(closed.countedCash ?? 0)}
            />
            <p
              className={clsx(
                "num text-lg font-black",
                diffTone(closed.difference ?? 0),
              )}
            >
              {diffText(closed.difference ?? 0)}
            </p>
            <Row
              label="Queda de fondo"
              value={formatPrice(closed.keptCash ?? 0)}
            />
            <p className="font-semibold text-ink-soft">
              La caja quedó libre: se puede volver a abrir con otro responsable.
            </p>
          </section>
        ) : !detail ? (
          <Shimmer className="h-64 rounded-2xl" />
        ) : (
          <>
            <p className="-mt-3 text-sm font-semibold text-ink-soft">
              Responsable:{" "}
              <span className="text-ink">{detail.responsibleName}</span> · abrió
              el {formatDate(detail.openedAt)} a las{" "}
              {formatTime(detail.openedAt)}
            </p>
            <section className="flex flex-col gap-1.5 rounded-2xl bg-sunken p-4 text-sm">
              <Row
                label="Fondo inicial"
                value={formatPrice(detail.openingCash)}
              />
              {detail.byMethod.map((m) => (
                <Row
                  key={m.method}
                  label={`${paymentLabel(m.method)} (${m.sales} venta${m.sales === 1 ? "" : "s"})`}
                  value={formatPrice(m.amount)}
                />
              ))}
              <Row label="Ingresos" value={formatPrice(detail.cashIn)} />
              <Row label="Egresos" value={`− ${formatPrice(detail.cashOut)}`} />
              <div className="mt-1 flex items-baseline justify-between border-t border-line pt-2">
                <span className="font-extrabold">Efectivo esperado</span>
                <span className="num text-xl font-black">
                  {detail.expectedCash !== null
                    ? formatPrice(detail.expectedCash)
                    : "Conteo a ciegas"}
                </span>
              </div>
            </section>

            <form
              onSubmit={(e) => (e.preventDefault(), void addMovement())}
              className="flex flex-col gap-3"
              aria-labelledby="rs-mov"
            >
              <h3 id="rs-mov" className="font-black">
                Ingreso o egreso de efectivo
              </h3>
              <div
                className="flex gap-2"
                role="radiogroup"
                aria-label="Tipo de movimiento"
              >
                {(["egreso", "ingreso"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={kind === k}
                    onClick={() => setKind(k)}
                    className={clsx(
                      "flex-1 rounded-xl px-3 py-2 text-sm font-black",
                      kind === k
                        ? "bg-ink text-surface"
                        : "bg-sunken text-ink-soft",
                    )}
                  >
                    {k === "egreso"
                      ? "Egreso (sale plata)"
                      : "Ingreso (entra plata)"}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2">
                <Field label="Monto" htmlFor="rs-amount">
                  <Input
                    id="rs-amount"
                    inputMode="decimal"
                    className="num"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="$ 0"
                  />
                </Field>
                <Field label="Motivo" htmlFor="rs-reason">
                  <Input
                    id="rs-reason"
                    maxLength={120}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Ej.: pago al cadete"
                  />
                </Field>
              </div>
              <Button type="submit" variant="secondary" disabled={busy}>
                Registrar {kind}
              </Button>
              {detail.movements.length > 0 && (
                <ul className="divide-y divide-line text-sm">
                  {detail.movements.map((m, i) => (
                    <li key={i} className="flex justify-between gap-3 py-2">
                      <span className="min-w-0">
                        <span className="font-extrabold">{m.reason}</span>
                        <span className="block text-xs font-semibold text-ink-soft">
                          {formatTime(m.at)} · {m.userName}
                        </span>
                      </span>
                      <span
                        className={clsx(
                          "num font-black",
                          m.kind === "egreso" && "text-peligro",
                        )}
                      >
                        {m.kind === "egreso" ? "− " : "+ "}
                        {formatPrice(m.amount)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </form>

            <section className="flex flex-col gap-2" aria-labelledby="rs-sales">
              <h3 id="rs-sales" className="font-black">
                Ventas del turno ({detail.sales.length})
              </h3>
              {detail.sales.length === 0 ? (
                <p className="text-sm font-semibold text-ink-soft">
                  Todavía no hubo ventas en esta caja.
                </p>
              ) : (
                <ul className="max-h-64 divide-y divide-line overflow-y-auto text-sm">
                  {detail.sales.map((s) => (
                    <li key={s.id} className="flex justify-between gap-3 py-2">
                      <span className="min-w-0">
                        <span className="font-extrabold">{s.label}</span>
                        <span className="block text-xs font-semibold text-ink-soft">
                          {formatTime(s.at)} · {paymentLabel(s.paymentMethod)} ·{" "}
                          {s.userName}
                          {s.status !== "completada" && ` · ${s.status}`}
                        </span>
                      </span>
                      <span
                        className={clsx(
                          "num font-black",
                          s.total < 0 && "text-peligro",
                        )}
                      >
                        {formatPrice(s.total)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {mayClose ? (
              <form
                onSubmit={(e) => (e.preventDefault(), void close())}
                className="flex flex-col gap-3 rounded-2xl border-2 border-line p-4"
                aria-labelledby="rs-close"
              >
                <h3 id="rs-close" className="font-black">
                  {reassign ? "Cerrar y liberar la caja" : "Cerrar la caja"}
                </h3>
                <p className="text-xs font-semibold text-ink-soft">
                  Cuenta billetes y monedas del cajón. El sistema muestra si
                  sobra o falta al confirmar.
                </p>
                <Field label="Efectivo contado" htmlFor="rs-count">
                  <Input
                    id="rs-count"
                    inputMode="decimal"
                    className="num"
                    value={counted}
                    onChange={(e) => setCounted(e.target.value)}
                    placeholder="$ 0"
                  />
                </Field>
                <Field
                  label="Queda en la caja de fondo"
                  htmlFor="rs-kept"
                  error={
                    !Number.isNaN(ke) && !Number.isNaN(co) && ke > co
                      ? "No puede ser más que lo contado"
                      : undefined
                  }
                >
                  <Input
                    id="rs-kept"
                    inputMode="decimal"
                    className="num"
                    value={kept}
                    onChange={(e) => setKept(e.target.value)}
                    placeholder="$ 0"
                  />
                </Field>
                <Field
                  label={`Nota (obligatoria si la diferencia supera ${formatPrice(CASH_NOTE_THRESHOLD)})`}
                  htmlFor="rs-note"
                  error={noteError ?? undefined}
                >
                  <Input
                    id="rs-note"
                    maxLength={200}
                    value={note}
                    onChange={(e) => (
                      setNote(e.target.value),
                      setNoteError(null)
                    )}
                    placeholder="Ej.: faltante por vuelto mal dado"
                    aria-invalid={!!noteError}
                  />
                </Field>
                <Button
                  type="submit"
                  variant="primary"
                  className="h-12"
                  disabled={busy || !validClose}
                >
                  {busy ? (
                    <Loader2 className="size-5 animate-spin" />
                  ) : (
                    <Lock className="size-5" aria-hidden />
                  )}{" "}
                  Cerrar caja
                </Button>
              </form>
            ) : (
              <p className="text-sm font-semibold text-ink-soft">
                Solo {detail.responsibleName} o el dueño pueden cerrar esta
                caja.
              </p>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex justify-between gap-3">
    <span className="font-semibold text-ink-soft">{label}</span>
    <span className="num font-extrabold">{value}</span>
  </div>
);

/** Cierres anteriores de todas las cajas (dueño). */
function SessionsHistory() {
  const [rows, setRows] = useState<RegisterSession[] | null>(null);
  useEffect(() => {
    registersApi
      .history()
      .then(setRows)
      .catch(() => setRows([]));
  }, []);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="rs-hist">
      <h2 id="rs-hist" className="text-lg font-black">
        Cierres anteriores
      </h2>
      <div className="overflow-hidden rounded-3xl bg-surface shadow-card">
        {!rows ? (
          <div className="p-5">
            <Shimmer className="h-12 rounded-xl" />
          </div>
        ) : rows.length === 0 ? (
          <p className="px-6 py-10 text-center text-sm font-semibold text-ink-soft">
            Todavía no se cerró ninguna caja.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((s) => (
              <li
                key={s.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 px-5 py-3 sm:grid-cols-[12rem_minmax(0,1fr)_9rem]"
              >
                <span className="num text-sm font-extrabold">
                  {s.registerName} · {formatDate(s.closedAt!)}{" "}
                  {formatTime(s.closedAt!)}
                </span>
                <span
                  className={clsx(
                    "num text-right text-sm font-black sm:order-3",
                    diffTone(s.difference ?? 0),
                  )}
                >
                  {diffText(s.difference ?? 0)}
                </span>
                <span className="num text-xs font-semibold text-ink-soft sm:order-2 sm:text-sm">
                  Responsable {s.responsibleName}
                  {s.closedByName &&
                    s.closedByName !== s.responsibleName &&
                    ` · cerró ${s.closedByName}`}{" "}
                  · fondo {formatPrice(s.openingCash)} · contado{" "}
                  {formatPrice(s.countedCash ?? 0)}
                  {s.note && ` · ${s.note}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Crear, renombrar, activar/desactivar y autorizar empleados por caja (dueño). */
export function RegistersAdmin({
  open,
  onClose,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const { registers } = useRegisters();
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [edit, setEdit] = useState<{
    id?: string;
    name: string;
    active: boolean;
    userIds: string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open)
      listUsers()
        .then(setUsers)
        .catch(() => setUsers([]));
    else setEdit(null);
  }, [open]);

  const submit = async () => {
    if (!edit) return;
    setBusy(true);
    try {
      await registersApi.save(edit);
      toast({
        tone: "ok",
        text: edit.id ? "Caja guardada" : `Caja «${edit.name.trim()}» creada`,
      });
      setEdit(null);
      await onChanged();
    } catch (e) {
      toast({ tone: "error", text: errText(e, "No se pudo guardar la caja.") });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (r: Register) => {
    const ok = await ask({
      title: `¿Borrar ${r.name}?`,
      message: "La caja no tiene movimientos, así que se puede borrar.",
      confirmLabel: "Borrar",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await registersApi.remove(r.id);
      toast({ tone: "ok", text: `${r.name} borrada` });
      await onChanged();
    } catch (e) {
      toast({ tone: "error", text: errText(e, "No se pudo borrar la caja.") });
    }
  };

  const sellers = users.filter((u) => u.role !== "dueno");
  return (
    <Drawer open={open} onClose={onClose} title="Administrar cajas">
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5 pt-16">
        <h2 className="text-xl font-black">Administrar cajas</h2>
        {registers.length === 0 && (
          <p className="rounded-2xl bg-sol-wash px-4 py-3 text-sm font-bold text-sol-ink">
            Al crear la primera caja, cada venta del mostrador se cobra en una
            caja abierta. Antes, haz el cierre de caja de siempre para empezar
            de cero.
          </p>
        )}
        {edit ? (
          <form
            onSubmit={(e) => (e.preventDefault(), void submit())}
            className="flex flex-col gap-3 rounded-2xl border-2 border-line p-4"
          >
            <Field label="Nombre" htmlFor="ra-name">
              <Input
                id="ra-name"
                maxLength={40}
                value={edit.name}
                onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                placeholder="Ej.: Caja 1, Mostrador"
                autoFocus
              />
            </Field>
            <label className="flex items-center gap-2 text-sm font-extrabold">
              <input
                type="checkbox"
                checked={edit.active}
                onChange={(e) => setEdit({ ...edit, active: e.target.checked })}
                className="size-4"
              />{" "}
              Activa
            </label>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 text-sm font-extrabold">
                Empleados que pueden operarla
              </legend>
              {sellers.length === 0 ? (
                <p className="text-xs font-semibold text-ink-soft">
                  No hay vendedores cargados. El dueño puede operar todas las
                  cajas.
                </p>
              ) : (
                sellers.map((u) => (
                  <label
                    key={u.id}
                    className="flex items-center gap-2 text-sm font-semibold"
                  >
                    <input
                      type="checkbox"
                      className="size-4"
                      checked={edit.userIds.includes(u.id)}
                      onChange={(e) =>
                        setEdit({
                          ...edit,
                          userIds: e.target.checked
                            ? [...edit.userIds, u.id]
                            : edit.userIds.filter((x) => x !== u.id),
                        })
                      }
                    />
                    {u.name}
                  </label>
                ))
              )}
            </fieldset>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setEdit(null)}
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                variant="primary"
                className="flex-1"
                disabled={busy || edit.name.trim().length < 2}
              >
                {edit.id ? "Guardar" : "Crear caja"}
              </Button>
            </div>
          </form>
        ) : (
          <Button
            variant="primary"
            onClick={() => setEdit({ name: "", active: true, userIds: [] })}
          >
            <Plus className="size-4" aria-hidden /> Nueva caja
          </Button>
        )}
        <ul className="divide-y divide-line">
          {registers.map((r) => (
            <li key={r.id} className="flex items-center gap-2 py-3">
              <span className="min-w-0 flex-1">
                <span className="font-black">{r.name}</span>
                <span className="block text-xs font-semibold text-ink-soft">
                  {!r.active
                    ? "Desactivada"
                    : r.session
                      ? `Abierta por ${r.session.responsibleName}`
                      : "Cerrada"}{" "}
                  ·{" "}
                  {r.userIds.length
                    ? users
                        .filter((u) => r.userIds.includes(u.id))
                        .map((u) => u.name)
                        .join(", ") || `${r.userIds.length} empleado(s)`
                    : "solo el dueño"}
                </span>
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setEdit({
                    id: r.id,
                    name: r.name,
                    active: r.active,
                    userIds: [...r.userIds],
                  })
                }
              >
                Editar
              </Button>
              {!r.hasHistory && (
                <button
                  onClick={() => void remove(r)}
                  aria-label={`Borrar ${r.name}`}
                  className="grid size-9 place-items-center rounded-xl text-ink-soft hover:bg-sunken hover:text-peligro"
                >
                  <Trash className="size-4" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </Drawer>
  );
}
