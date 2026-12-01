/** Texto para comparar: sin tildes, en minúsculas y con los símbolos (°, -, /, .) como espacios. */
export const searchText = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim()

/** Lo que se precalcula por producto para buscar rápido en catálogos grandes. */
export interface Searchable {
  text: string
  compact: string
}
export const toSearchable = (s: string): Searchable => {
  const text = searchText(s)
  return { text, compact: text.replace(/ /g, '') }
}

/**
 * ¿Coincide la búsqueda? Cada palabra tiene que aparecer, en cualquier orden («dragon peluche» encuentra
 * «Peluche Dragón»), y se ignoran los símbolos: «n5» encuentra «N°5» y «m90» encuentra «M-90».
 */
export function matches(target: Searchable, query: string) {
  const words = searchText(query).split(' ').filter(Boolean)
  return words.length > 0 && words.every((w) => target.text.includes(w) || target.compact.includes(w))
}
