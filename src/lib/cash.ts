/**
 * Diferencia de caja a partir de la cual la nota es obligatoria (en pesos).
 * Es un umbral de seguridad para el cierre: un error de tipeo o un faltante real tienen que quedar explicados.
 * Se usa en la pantalla y en la capa de datos local; en la nube lo exige la migración 0010.
 */
export const CASH_NOTE_THRESHOLD = 1000

/** Mensaje si falta la explicación de una diferencia grande, o null si está bien. */
export function cashNoteProblem(difference: number, note: string) {
  return Math.abs(difference) > CASH_NOTE_THRESHOLD && !note.trim()
    ? `La diferencia es de más de $ ${CASH_NOTE_THRESHOLD.toLocaleString('es-AR')}: escribe en la nota qué pasó.`
    : null
}
