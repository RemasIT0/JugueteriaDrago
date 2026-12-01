import { LuStore as StoreIcon } from "react-icons/lu";
import { useEffect } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import { onExternalChange } from "@/services/localDb";
import { usesRegisters, useRegisters } from "@/stores/registers";
import type { Register } from "@/types";

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("es-AR", {
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * En qué caja cobra este equipo (solo si la tienda trabaja con cajas). Devuelve la caja elegida
 * para que la pantalla la mande al cobrar; si está cerrada, avisa y lleva a abrirla.
 */
export function useDeviceRegister(): {
  enabled: boolean;
  register: Register | null;
  open: boolean;
} {
  const { registers, deviceId, load, status } = useRegisters();
  useEffect(() => {
    if (status === "idle") void load();
    // Si otra persona abre o cierra una caja, este equipo se entera.
    return onExternalChange((t) => t === "sales" && void load());
  }, [load, status]);
  const enabled = usesRegisters(registers);
  const register = registers.find((r) => r.id === deviceId) ?? null;
  return { enabled, register, open: !!register?.session };
}

export function RegisterPicker({ className }: { className?: string }) {
  const { registers, deviceId, choose } = useRegisters();
  const { enabled, register, open } = useDeviceRegister();
  if (!enabled) return null;
  const usable = registers.filter((r) => r.active && r.canOperate);
  return (
    <div
      className={clsx(
        "flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2 text-sm",
        open
          ? "bg-turquesa-wash text-turquesa-ink"
          : "bg-peligro-wash text-peligro",
        className,
      )}
    >
      <StoreIcon className="size-4 shrink-0" aria-hidden />
      <label className="flex items-center gap-1.5 font-extrabold">
        <span className="sr-only">Caja de este equipo</span>
        <select
          value={deviceId ?? ""}
          onChange={(e) => choose(e.target.value)}
          className="rounded-lg bg-transparent font-black focus:outline-none"
          aria-label="Caja de este equipo"
        >
          {!register && <option value="">Elegir caja…</option>}
          {usable.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      <span className="font-bold">
        {!register
          ? "Elige en qué caja cobras"
          : open
            ? `Abierta · ${register.session!.responsibleName} desde las ${time(register.session!.openedAt)}`
            : "Cerrada"}
      </span>
      {register && !open && (
        <Link
          to="/caja"
          className="ml-auto font-black underline underline-offset-2"
        >
          Abrir caja
        </Link>
      )}
    </div>
  );
}
