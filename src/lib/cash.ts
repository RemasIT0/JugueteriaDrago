import { formatPrice } from "./format";
/**
 * Diferencia de caja a partir de la cual la nota es obligatoria (en pesos).
 * Es un umbral de seguridad para el cierre: un error de tipeo o un faltante real tienen que quedar explicados.
 * Se usa en la pantalla y en la capa de datos local; en la nube lo exige la migración 0010.
 */
export const CASH_NOTE_THRESHOLD = 1000;

/** Mensaje si falta la explicación de una diferencia grande, o null si está bien. */
export function cashNoteProblem(difference: number, note: string) {
  return Math.abs(difference) > CASH_NOTE_THRESHOLD && !note.trim()
    ? `La diferencia es de más de $ ${CASH_NOTE_THRESHOLD.toLocaleString("es-AR")}: escribe en la nota qué pasó.`
    : null;
}

/** "12.500,50" o "12500.5" → número; vacío o inválido → NaN. */
export const money = (v: string) => {
  const t = v.trim().replace(/\$/g, "").replace(/\s/g, "");
  if (!t) return NaN;
  const n = Number(
    t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t,
  );
  return Number.isFinite(n) ? n : NaN;
};
export const diffText = (d: number) =>
  Math.abs(d) < 0.005
    ? "Sin diferencia"
    : d > 0
      ? `Sobran ${formatPrice(d)}`
      : `Faltan ${formatPrice(-d)}`;
export const diffTone = (d: number) =>
  Math.abs(d) < 0.005
    ? "text-turquesa-ink"
    : d > 0
      ? "text-sol-ink"
      : "text-peligro";
