/** EAN-13 de circulación interna. Se mantiene como texto para conservar cualquier cero. */
export function internalBarcode(serial: number) {
  if (!Number.isInteger(serial) || serial < 1 || serial > 9_999_999_999) throw new Error('No quedan códigos internos disponibles.')
  const body = '20' + String(serial).padStart(10, '0')
  const sum = [...body].reduce((n, digit, i) => n + Number(digit) * (i % 2 ? 3 : 1), 0)
  return body + String((10 - (sum % 10)) % 10)
}

const left = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011']
const parity = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL']
const invert = (bits: string) => bits.replace(/[01]/g, (bit) => bit === '0' ? '1' : '0')

export function barcodeModules(code: string) {
  if (!/^\d{13}$/.test(code)) throw new Error('Código de etiqueta inválido.')
  const digits = [...code].map(Number)
  const first = digits.slice(1, 7).map((digit, i) => parity[digits[0]][i] === 'L' ? left[digit] : [...invert(left[digit])].reverse().join(''))
  return '101' + first.join('') + '01010' + digits.slice(7).map((digit) => invert(left[digit])).join('') + '101'
}

export function downloadBarcode(code: string) {
  const bars = barcodeModules(code)
  const canvas = document.createElement('canvas')
  canvas.width = (bars.length + 22) * 3
  canvas.height = 155
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('No se pudo crear la etiqueta.')
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = 'black'
  for (const [i, bit] of [...bars].entries()) if (bit === '1') ctx.fillRect((i + 11) * 3, 12, 3, 112)
  ctx.font = '20px monospace'
  ctx.textAlign = 'center'
  ctx.fillText(code, canvas.width / 2, 147)
  const link = document.createElement('a')
  link.href = canvas.toDataURL('image/png')
  link.download = 'etiqueta-' + code + '.png'
  link.click()
}
