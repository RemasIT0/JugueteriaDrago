import { useEffect, useState } from 'react'

/**
 * Como useState, pero el valor se conserva en esta pestaña al recargar o al ir y volver de una pantalla
 * (por ejemplo, los filtros del inventario). Si el navegador no deja guardar, funciona como useState.
 */
export function useSessionState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = sessionStorage.getItem(key)
      return raw === null ? initial : (JSON.parse(raw) as T)
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify(value))
    } catch {
      /* sin almacenamiento: el filtro dura mientras la pantalla esté abierta */
    }
  }, [key, value])
  return [value, setValue] as const
}
