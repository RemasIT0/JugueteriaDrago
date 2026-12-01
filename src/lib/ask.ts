import { create } from 'zustand'
import { uid } from '@/lib/format'

/**
 * Ventanas de confirmación con el diseño de la app, en lugar de confirm() y prompt() del navegador.
 * Las dibuja <Dialogs /> (components/ui/Dialog.tsx), que está montado en AppShell.
 *
 *   if (await ask({ title: '¿Eliminar?', tone: 'danger', confirmLabel: 'Eliminar' })) …
 *   const name = await askText({ title: 'Nueva categoría', label: 'Nombre' })   // null si cancela
 */

export interface Base {
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  /** «danger»: botón rojo y el foco empieza en Cancelar. */
  tone?: 'default' | 'danger'
}
export interface ConfirmReq extends Base {
  kind: 'confirm'
}
export interface TextReq extends Base {
  kind: 'text'
  label: string
  placeholder?: string
  initial?: string
  /** Si se indica, el botón se habilita solo cuando se escribe exactamente esta palabra. */
  mustType?: string
  maxLength?: number
  /** Se puede confirmar vacío. */
  optional?: boolean
}
export type Req = (ConfirmReq | TextReq) & { id: string; resolve: (v: unknown) => void }

export const useDialogs = create<{ queue: Req[] }>(() => ({ queue: [] }))

function open<T>(req: ConfirmReq | TextReq) {
  return new Promise<T>((resolve) => {
    const id = uid('dlg')
    useDialogs.setState((s) => ({ queue: [...s.queue, { ...req, id, resolve: resolve as (v: unknown) => void }] }))
  })
}

/** Pregunta Sí / No. Devuelve true si confirma. */
export const ask = (o: Omit<ConfirmReq, 'kind'>) => open<boolean>({ ...o, kind: 'confirm' })
/** Pide un texto. Devuelve el texto (sin espacios a los costados) o null si cancela. */
export const askText = (o: Omit<TextReq, 'kind'>) => open<string | null>({ ...o, kind: 'text' })

