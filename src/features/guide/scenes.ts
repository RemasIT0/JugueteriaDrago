import type { BoardColor } from '@/types'

/**
 * Pantallitas: cada sección (y cada «¿cómo hago…?») contada en pocos pasos sobre una maqueta de la pantalla.
 * Los datos son de ejemplo. El mismo texto de los pasos se usa en el asistente, la guía y Ayuda.
 */
export interface Block {
  id: string
  kind: 'input' | 'btn' | 'row' | 'stat' | 'bars' | 'tabs' | 'check' | 'note' | 'tiles'
  /** Un texto, o uno por paso (el último se mantiene). */
  text?: string | string[]
  value?: string | string[]
  /** tabs y tiles: las opciones; en tabs, cuál está elegida en cada paso. */
  items?: string[]
  active?: number[]
  color?: BoardColor
  /** Desde qué paso se ve (o se marca, en check). */
  from?: number
}
export interface Scene {
  title: string
  color: BoardColor
  cols: Block[][]
  steps: { on: string; say: string }[]
}

const b = (kind: Block['kind'], id: string, text?: Block['text'], more: Partial<Block> = {}): Block => ({ kind, id, text, ...more })

export const SCENES: Record<string, Scene> = {
  '/inicio': {
    title: 'Inicio',
    color: 'sol',
    cols: [
      [b('stat', 'hoy', 'Vendido hoy', { value: '$ 360.000', color: 'turquesa' }), b('row', 'dan', '2× Ajedrez', { value: 'Dañado' }), b('row', 'caja', 'Caja 1', { value: 'Abierta' })],
      [b('btn', 'venta', 'Nueva venta'), b('row', 'rep1', 'Peluche Dragón', { value: 'Quedan 2' }), b('row', 'rep2', 'Yo-yo', { value: 'Agotado' })],
    ],
    steps: [
      { on: 'hoy', say: 'Arriba ves cuánto se vendió hoy.' },
      { on: 'dan', say: 'Revisa lo dañado o sin llegar y tócalo para resolverlo.' },
      { on: 'rep1', say: 'Mira qué juguetes hay que reponer.' },
      { on: 'venta', say: '«Nueva venta» te lleva directo al mostrador.' },
    ],
  },
  '/': {
    title: 'Inventario',
    color: 'turquesa',
    cols: [
      [b('input', 'q', ['Buscar…', 'pelu', 'pelu']), b('tabs', 'f', '', { items: ['Todos', 'Bajo'], active: [0, 0, 1] }), b('row', 'p1', 'Peluche Dragón', { value: 'Quedan 2' }), b('row', 'p2', ['Pelota', 'Peluche Oso', 'Peluche Oso'], { value: ['24', '3', '3'] })],
      [b('stat', 'ficha', 'Peluche Dragón', { value: '$ 18.000', from: 3, color: 'turquesa' }), b('row', 'mov', 'Venta', { value: '−1', from: 3 }), b('row', 'mov2', 'Recepción', { value: '+6', from: 3 })],
    ],
    steps: [
      { on: 'q', say: 'Busca por nombre, marca o código.' },
      { on: 'f', say: 'Filtra por stock bajo o por categoría.' },
      { on: 'p1', say: 'Toca un juguete para abrir su ficha.' },
      { on: 'mov', say: 'En la ficha ves el precio y todos sus movimientos.' },
    ],
  },
  '/vender': {
    title: 'Mostrador',
    color: 'hoja',
    cols: [
      [b('input', 'q', ['Escanea o busca', '7750123…', ' ']), b('row', 't1', 'Auto Rally', { value: '$ 12.000', from: 1 })],
      [b('stat', 'tot', 'Total', { value: ['$ 0', '$ 12.000'], color: 'hoja' }), b('tabs', 'pay', '', { items: ['Efectivo', 'Tarjeta'], active: [0, 0, 1, 1] }), b('btn', 'cobrar', ['Cobrar', 'Cobrar $ 12.000', 'Cobrar $ 12.000', 'Cobrado'], { color: 'sol' })],
    ],
    steps: [
      { on: 'q', say: 'Escanea el código o busca el juguete.' },
      { on: 't1', say: 'Aparece abajo con su precio y cantidad.' },
      { on: 'pay', say: 'Elige cómo paga el cliente.' },
      { on: 'cobrar', say: 'Toca «Cobrar»: baja el stock y sale el comprobante.' },
    ],
  },
  '/pedidos': {
    title: 'Pedidos',
    color: 'cielo',
    cols: [
      [b('input', 'q', ['Código, nombre o DNI', 'R-0001']), b('row', 'r1', 'R-0001 · Lucía', { value: '$ 24.000' }), b('row', 'r2', ['R-0002 · Pedro', ' '], { value: ['$ 9.500', ' '] })],
      [b('row', 'it', '2× Rompecabezas', { from: 2 }), b('btn', 'ok', ['Retiró y pagó', 'Retiró y pagó', 'Retiró y pagó', 'Entregado'], { color: 'hoja', from: 2 }), b('note', 'n', 'Si no vino, el stock vuelve solo', { from: 3 })],
    ],
    steps: [
      { on: 'q', say: 'Busca el pedido por código, nombre o DNI.' },
      { on: 'r1', say: 'Ábrelo para ver qué se lleva.' },
      { on: 'ok', say: 'Toca «Retiró y pagó» y elige el medio de pago.' },
      { on: 'n', say: 'Queda como venta. Si no vino, cancélalo y el stock vuelve.' },
    ],
  },
  '/caja': {
    title: 'Caja',
    color: 'lila',
    cols: [
      [b('row', 'f', 'Fondo inicial', { value: '$ 10.000' }), b('btn', 'abrir', ['Abrir', 'Abierta']), b('row', 'm', 'Pago al flete', { value: '− $ 2.000', from: 1 })],
      [b('input', 'c', ['Efectivo contado', 'Efectivo contado', '$ 38.000']), b('btn', 'cerrar', ['Cerrar caja', 'Cerrar caja', 'Cerrar caja', 'Cerrada'], { color: 'lila' }), b('note', 'd', 'Sin diferencia', { from: 3 })],
    ],
    steps: [
      { on: 'abrir', say: 'El dueño abre la caja con el fondo y elige quién cobra.' },
      { on: 'm', say: 'Anota cada ingreso o egreso con su motivo.' },
      { on: 'c', say: 'Al terminar, cuenta el efectivo y escríbelo.' },
      { on: 'd', say: 'Al cerrar ves si sobra o falta.' },
    ],
  },
  '/carga': {
    title: 'Cargar stock',
    color: 'sol',
    cols: [
      [b('row', 'ent', 'Entrega · Andina', { value: 'Recibir' }), b('row', 'p1', 'Ajedrez · pedido 20', { from: 1 }), b('row', 'p2', 'Baldecito · pedido 5', { from: 1 })],
      [b('input', 'q1', [' ', '19'], { from: 1 }), b('check', 'dan', 'Hay dañados', { from: 1, active: [0, 0, 1] }), b('note', 'falta', 'Falta 1', { from: 2 }), b('btn', 'ok', ['Confirmar', 'Confirmar', 'Confirmar', 'Guardada'], { color: 'sol' })],
    ],
    steps: [
      { on: 'ent', say: 'Abre la entrega que encargó el dueño.' },
      { on: 'q1', say: 'Escribe cuántos llegaron. Enter baja al siguiente.' },
      { on: 'dan', say: 'Marca si hay dañados y escribe por qué. Lo que falta se calcula solo.' },
      { on: 'ok', say: 'Confirma: lo bueno entra al stock y lo demás se le informa al dueño.' },
    ],
  },
  '/compras': {
    title: 'Compras',
    color: 'cielo',
    cols: [
      [b('row', 'prov', 'Distribuidora Andina'), b('check', 'c1', 'Ajedrez', { active: [0, 1] }), b('check', 'c2', 'Baldecito', { active: [0, 1] })],
      [b('row', 'q1', 'Ajedrez', { value: ['', '', '20 u', '20 u'], from: 2 }), b('row', 'q2', 'Baldecito', { value: ['', '', '5 u', '5 u'], from: 2 }), b('btn', 'ok', ['Registrar compra', 'Registrar compra', 'Registrar compra', 'En camino'], { color: 'cielo' })],
    ],
    steps: [
      { on: 'prov', say: 'Elige a qué proveedor le compras.' },
      { on: 'c1', say: 'Marca los juguetes con las casillas.' },
      { on: 'q1', say: 'Escribe cantidad y costo, como en una planilla.' },
      { on: 'ok', say: 'Registra la compra: al repositor le aparece para recibir.' },
    ],
  },
  '/proveedores': {
    title: 'Proveedores',
    color: 'cielo',
    cols: [
      [b('stat', 'prov', 'Distribuidora Andina', { value: '12 juguetes', color: 'cielo' }), b('btn', 'abrir', 'Compras y reclamos')],
      [b('row', 'rec', '2× Casa de muñecas', { value: ['', 'Pendiente', 'Pendiente', 'Resuelto'], from: 1 }), b('note', 'why', 'Faltan piezas', { from: 1 }), b('btn', 'ok', 'Resuelto', { color: 'hoja', from: 2 })],
    ],
    steps: [
      { on: 'abrir', say: 'Abre «Compras y reclamos» del proveedor.' },
      { on: 'rec', say: 'Mira lo que llegó dañado y lo que todavía falta.' },
      { on: 'ok', say: 'El dueño toca «Resuelto» cuando el proveedor responde.' },
      { on: 'rec', say: 'Si mandó productos nuevos, entran al stock.' },
    ],
  },
  '/temporadas': {
    title: 'Temporadas',
    color: 'coral',
    cols: [
      [b('stat', 'dias', 'Navidad', { value: 'en 23 días', color: 'coral' }), b('note', 'av', 'Pedir ahora · 37 u')],
      [b('row', 'p1', 'Castillo Medieval', { value: '+8' }), b('row', 'p2', 'Peluche Dragón', { value: '+12' }), b('note', 'why', 'Por ventas del año pasado', { from: 2 })],
    ],
    steps: [
      { on: 'dias', say: 'Cada fecha fuerte muestra cuánto falta.' },
      { on: 'p1', say: 'Ves cuánto conviene pedir de cada juguete.' },
      { on: 'why', say: 'Y de qué dato sale esa cantidad.' },
    ],
  },
  '/descuentos': {
    title: 'Promociones',
    color: 'coral',
    cols: [
      [b('tabs', 'k', '', { items: ['Juguete', 'Categoría'], active: [0, 1] }), b('row', 'cat', 'Peluches', { from: 1 }), b('input', 'pct', ['%', '%', '15 %'])],
      [b('stat', 'prev', ['Peluche Oso', 'Peluche Oso', 'Queda en'], { value: ['$ 20.000', '$ 20.000', '$ 17.000'], color: 'coral' }), b('btn', 'ok', ['Crear descuento', 'Crear descuento', 'Crear descuento', 'Vigente'], { color: 'coral' })],
    ],
    steps: [
      { on: 'k', say: 'Elige a qué se aplica: juguetes, categoría, temporada o cupón.' },
      { on: 'cat', say: 'Marca cuál.' },
      { on: 'pct', say: 'Escribe el porcentaje y mira el precio final.' },
      { on: 'ok', say: 'Créala, con fechas si quieres que empiece o termine sola.' },
    ],
  },
  '/reportes': {
    title: 'Reportes',
    color: 'cielo',
    cols: [
      [b('tabs', 'per', '', { items: ['Este mes', 'Este año'], active: [0, 0] }), b('stat', 'v', 'Vendido', { value: '$ 1.240.000', color: 'cielo' }), b('stat', 'g', 'Ganancia', { value: '$ 410.000', color: 'hoja' })],
      [b('bars', 'bars'), b('row', 'top', 'Más vendido', { value: 'Yo-yo' })],
    ],
    steps: [
      { on: 'per', say: 'Elige el período.' },
      { on: 'g', say: 'Mira cuánto vendiste, ganaste y compraste.' },
      { on: 'bars', say: 'El gráfico muestra qué días se mueve más el local.' },
      { on: 'top', say: 'Abajo, los juguetes que más salen. El resto está en «Ver más detalles».' },
    ],
  },
  '/facturacion': {
    title: 'Comprobantes',
    color: 'hoja',
    cols: [
      [b('input', 'q', ['Buscar comprobante', 'Lucía']), b('row', 'f1', 'Factura B 0012', { value: '$ 24.000' }), b('row', 'f2', ['Factura B 0011', ' '], { value: ['$ 9.500', ' '] })],
      [b('btn', 'imp', 'Imprimir', { from: 1 }), b('btn', 'dev', 'Cambio o devolución', { from: 1, color: 'coral' })],
    ],
    steps: [
      { on: 'q', say: 'Busca por número, cliente o fecha.' },
      { on: 'imp', say: 'Abre el comprobante para volver a imprimirlo.' },
      { on: 'dev', say: 'Desde ahí también lo devuelves o lo anulas.' },
    ],
  },
  '/categorias': {
    title: 'Categorías',
    color: 'lila',
    cols: [[b('tiles', 't', '', { items: ['Muñecas', 'Bloques', 'Peluches', 'Mesa'] }), b('btn', 'n', 'Nueva categoría')], [b('row', 'e', 'Edad mínima', { value: '3 años', from: 1 }), b('row', 'm', 'Stock mínimo', { value: '5', from: 1 })]],
    steps: [
      { on: 't', say: 'Los tipos de juguete, cada uno con su color.' },
      { on: 'e', say: 'Sus valores se completan solos al dar de alta un juguete.' },
    ],
  },
  '/usuarios': {
    title: 'Usuarios',
    color: 'lila',
    cols: [
      [b('row', 'u1', 'Juan', { value: 'Vendedor' }), b('row', 'u2', 'Rosa', { value: 'Repositor' }), b('btn', 'n', 'Nuevo usuario')],
      [b('input', 'nom', ['Nombre', 'Nombre', 'Sofía']), b('tabs', 'rol', '', { items: ['Vendedor', 'Repositor'], active: [0, 0, 0, 1] }), b('btn', 'ok', 'Crear usuario', { color: 'lila' })],
    ],
    steps: [
      { on: 'u1', say: 'Todas las cuentas y su rol.' },
      { on: 'n', say: 'Toca «Nuevo usuario».' },
      { on: 'nom', say: 'Completa el nombre y la contraseña.' },
      { on: 'rol', say: 'Elige el rol: decide qué ve y qué puede hacer.' },
    ],
  },
  '/actividad': {
    title: 'Actividad',
    color: 'turquesa',
    cols: [[b('input', 'q', ['Filtrar', 'Juan'])], [b('row', 'a1', 'Venta · Juan', { value: '10:32' }), b('row', 'a2', ['Precio · Ana', 'Cierre · Juan'], { value: ['10:15', '09:58'] }), b('row', 'a3', ['Recepción · Rosa', ' '], { value: ['09:40', ' '] })]],
    steps: [
      { on: 'a1', say: 'Quién hizo qué, y a qué hora.' },
      { on: 'q', say: 'Filtra por persona o por tipo de acción.' },
    ],
  },
  '/configuracion': {
    title: 'Configuración',
    color: 'lila',
    cols: [[b('row', 'em', 'Emisor', { value: 'Editar' }), b('row', 'tj', 'Tarjetas', { value: 'Editar' })], [b('row', 'res', 'Reservas', { value: ['3 días', '3 días', '5 días'] }), b('note', 'n', 'Queda en Actividad', { from: 2 })]],
    steps: [
      { on: 'em', say: 'Los datos que salen en el comprobante.' },
      { on: 'tj', say: 'Las tarjetas y sus cuotas.' },
      { on: 'res', say: 'Cuántos días se guarda una reserva.' },
    ],
  },
  cuotas: {
    title: 'Cobrar en cuotas',
    color: 'hoja',
    cols: [[b('row', 't', 'Castillo Medieval', { value: '$ 60.000' }), b('tabs', 'pay', '', { items: ['Efectivo', 'Crédito'], active: [1] })], [b('tabs', 'card', '', { items: ['Visa', 'Master'], active: [-1, 0] }), b('tabs', 'q', '', { items: ['1 pago', '3 cuotas'], active: [-1, -1, 1], from: 1 }), b('btn', 'ok', ['Cobrar $ 60.000', 'Cobrar $ 60.000', 'Cobrar $ 66.000'], { color: 'sol' })]],
    steps: [
      { on: 'pay', say: 'Con el ticket armado, elige «Crédito».' },
      { on: 'card', say: 'Elige la tarjeta.' },
      { on: 'q', say: 'Elige las cuotas: el recargo se suma solo.' },
      { on: 'ok', say: 'Toca «Cobrar».' },
    ],
  },
  cambio: {
    title: 'Cambio o devolución',
    color: 'coral',
    cols: [[b('btn', 'abrir', 'Cambio o devolución'), b('row', 'v1', 'Factura B 0012', { value: '$ 24.000', from: 1 }), b('row', 'v2', 'Factura B 0011', { value: '$ 9.500', from: 1 })], [b('check', 'd', 'Rompecabezas', { from: 2, active: [0, 0, 1] }), b('input', 'mot', [' ', ' ', 'Motivo', 'Le faltan piezas'], { from: 2 }), b('btn', 'ok', 'Devolver $ 12.000', { color: 'coral', from: 3 })]],
    steps: [
      { on: 'abrir', say: 'En Vender, toca «Cambio o devolución».' },
      { on: 'v1', say: 'Elige la venta entre las últimas, o búscala.' },
      { on: 'd', say: 'Marca qué devuelve y en qué estado está.' },
      { on: 'mot', say: 'Escribe el motivo y confirma. Si se lleva otra cosa, se cobra la diferencia.' },
    ],
  },
  danado: {
    title: 'Llegó algo dañado',
    color: 'coral',
    cols: [[b('row', 'p', 'Ajedrez · pedido 20'), b('input', 'q', [' ', '19'])], [b('check', 'dan', 'Hay dañados', { active: [0, 0, 1] }), b('row', 'cuantos', 'Cuántos', { value: '2', from: 2 }), b('input', 'why', [' ', ' ', 'Por qué', 'Caja mojada'], { from: 2 })]],
    steps: [
      { on: 'p', say: 'En la entrega, busca el juguete.' },
      { on: 'q', say: 'Escribe cuántos llegaron en total.' },
      { on: 'dan', say: 'Marca «Hay dañados» y cuántos.' },
      { on: 'why', say: 'Escribe por qué. El dueño lo ve en Inicio y reclama.' },
    ],
  },
  nuevo: {
    title: 'Producto nuevo',
    color: 'sol',
    cols: [[b('tabs', 'tab', '', { items: ['Recibir', 'Producto nuevo'], active: [1] }), b('tiles', 'cat', '', { items: ['Muñecas', 'Bloques'] })], [b('input', 'sku', ['Código', 'Código', '7750123…']), b('input', 'nom', ['Nombre', 'Nombre', 'Pelota saltarina']), b('btn', 'ok', ['Guardar y siguiente', 'Guardar y siguiente', 'Guardar y siguiente', 'Guardado'], { color: 'sol' })]],
    steps: [
      { on: 'tab', say: 'Abre la pestaña «Producto nuevo».' },
      { on: 'cat', say: 'Elige la categoría: edad, pilas y mínimo se completan solos.' },
      { on: 'sku', say: 'Escanea el código y escribe nombre, precio y cantidad.' },
      { on: 'ok', say: 'Ctrl + Enter guarda y sigue con el próximo.' },
    ],
  },
}

export const sceneSteps = (key: string) => SCENES[key]?.steps.map((s) => s.say)
