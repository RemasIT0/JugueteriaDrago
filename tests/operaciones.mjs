import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { BinaryBitmap, EAN13Reader, HybridBinarizer, RGBLuminanceSource } from '@zxing/library'

const vite = await createServer({
  configFile: false,
  appType: 'custom',
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  server: { middlewareMode: true, hmr: false, watch: null },
})

try {
  const { commercialEvents, commercialTotals } = await vite.ssrLoadModule('/src/lib/salesStats.ts')
  const { quotePayments, paymentEntries } = await vite.ssrLoadModule('/src/lib/payments.ts')
  const { barcodeModules, internalBarcode } = await vite.ssrLoadModule('/src/lib/internalBarcode.ts')

  const sale = { id: 'venta', status: 'completada', total: 10_000, at: '2026-12-02T13:00:00Z', items: [{ qty: 2 }] }
  const refund = { ...sale, id: 'devolución', creditFor: sale.id, total: -10_000, items: [{ qty: -2 }] }
  const summary = commercialTotals(commercialEvents([sale, refund, { ...sale, test: true }]), 0, Infinity)
  assert.deepEqual([summary.sales, summary.refunds, summary.gross, summary.returned, summary.net, summary.average, summary.netUnits], [1, 1, 10_000, 10_000, 0, 10_000, 0])
  const voided = commercialEvents([{ ...sale, status: 'anulada', voidedAt: '2026-12-03T13:00:00Z' }])
  assert.deepEqual(voided.map((event) => [event.at, event.total]), [['2026-12-02T13:00:00Z', 10_000], ['2026-12-03T13:00:00Z', -10_000]])
  console.log('PASA ventas, devoluciones, anulaciones y exclusión de pruebas')

  const parts = [{ method: 'efectivo', amount: 0.1 }, { method: 'transferencia', amount: 0.2 }]
  assert.equal(quotePayments(parts, 0.3, []).balance, 0)
  assert.equal(quotePayments(parts, 1, []).balance, 70)
  assert.equal(quotePayments([parts[0], parts[0]], 0.2, []).ok, false)
  assert.equal(quotePayments([{ ...parts[0], amount: 0.005 }, parts[1]], 0.2, []).ok, false)
  assert.deepEqual(paymentEntries({ total: -100, paymentMethod: 'efectivo' }).map((p) => p.amount), [-100])
  assert.deepEqual(paymentEntries({ total: -100, payments: [], paymentMethod: 'efectivo' }), [])
  const { money } = await vite.ssrLoadModule('/src/lib/cash.ts')
  assert.deepEqual(['95.000', '1.250.000', '12.500,50', '12500.5', '20000', '$ 9.900', '0.50'].map(money), [95_000, 1_250_000, 12_500.5, 12_500.5, 20_000, 9_900, 0.5])
  assert.ok(Number.isNaN(money('abc')))
  console.log('PASA reparto en centavos, validaciones y compatibilidad histórica')

  for (const serial of [1, 9, 34, 9999, 9_999_999_999]) {
    const code = internalBarcode(serial)
    const bars = '0'.repeat(11) + barcodeModules(code) + '0'.repeat(11)
    const pixels = new Uint8ClampedArray(bars.length * 3 * 50)
    for (let i = 0; i < pixels.length; i++) pixels[i] = bars[Math.floor((i % (bars.length * 3)) / 3)] === '1' ? 0 : 255
    const image = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, bars.length * 3, 50)))
    assert.equal(new EAN13Reader().decode(image).getText(), code)
  }
  console.log('PASA lectura EAN-13 con el lector ZXing que usa el proyecto')
} finally {
  await vite.close()
}
