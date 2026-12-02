import type { ExchangeInput } from '@/services/commerce'

export interface ExchangeEvidence {
  at: string
  amount: number
  input: ExchangeInput
}

export interface ArchivedExchange extends ExchangeEvidence {
  archivedAt: string
  resolution: string
}

const key = (userId: string) => 'dragotoy-exchange-evidence-' + userId

export function readExchangeEvidence(userId: string): ExchangeEvidence | null {
  try { return JSON.parse(localStorage.getItem(key(userId)) ?? 'null') as ExchangeEvidence | null }
  catch { return null }
}

export function saveExchangeEvidence(userId: string, evidence: ExchangeEvidence) {
  localStorage.setItem(key(userId), JSON.stringify(evidence))
}

export function clearExchangeEvidence(userId: string) {
  try { localStorage.removeItem(key(userId)) }
  catch { /* El mismo identificador permite recuperar el resultado si aún aparece. */ }
}

export function readArchivedExchanges(userId: string): ArchivedExchange[] {
  try { return JSON.parse(localStorage.getItem(key(userId) + '-archivo') ?? '[]') as ArchivedExchange[] }
  catch { return [] }
}

export function archiveExchangeEvidence(userId: string, evidence: ExchangeEvidence, resolution: string) {
  if (resolution.trim().length < 3) throw new Error('Escribe cómo se concilió el movimiento externo.')
  const records = readArchivedExchanges(userId)
  records.unshift({ ...evidence, archivedAt: new Date().toISOString(), resolution: resolution.trim() })
  localStorage.setItem(key(userId) + '-archivo', JSON.stringify(records))
  clearExchangeEvidence(userId)
}
