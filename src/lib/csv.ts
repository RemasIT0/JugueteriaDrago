/**
 * Planillas para abrir en Excel con la configuración argentina: separador «;», decimales con coma
 * y marca UTF-8 para que las tildes y la ñ se vean bien.
 */
export type Cell = string | number | null | undefined

const cell = (v: Cell) => {
  if (v === null || v === undefined) return ''
  const s = typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(2).replace('.', ',')) : v
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export const toCsv = (rows: Cell[][]) => '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n')

export function downloadCsv(filename: string, rows: Cell[][]) {
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Fecha para el nombre del archivo: 2026-12-01. */
export const fileDate = () => new Date().toLocaleDateString('sv-SE')
