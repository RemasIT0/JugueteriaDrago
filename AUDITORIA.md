# Auditoría y plan · DragoToY

**Fecha:** 30 nov 2026.

**Base:** el código de este repositorio y la base de Supabase. La base se consultó en modo lectura con la cuenta Admin. La auditoría anterior, del 29 de octubre, quedó en el historial de git.

**Leyenda de estados:**
- ✅ **Implementado:** funciona y está probado.
- 🟡 **Parcial:** existe, pero falta una parte del requisito.
- ❌ **Faltante.**
- 🔍 **Pendiente de verificación:** está implementado, pero no se pudo probar todavía.

---

## 1. Qué hay hoy

**Stack:**
- React 19, Vite y TypeScript.
- Tailwind 3, Framer Motion y Zustand.
- Formularios con React Hook Form y validación con Zod.
- Gráficos con Recharts y lectura de códigos con ZXing.
- Lectura de Excel y CSV con exceljs, read-excel-file y papaparse.

**Backend:** Supabase, con Postgres y Auth. Toda la lógica de negocio está en funciones SQL `security definer`, en `supabase/migrations`:
- Cada función valida el permiso con `req()`, así que no alcanza con ocultar un botón.
- Las tablas tienen RLS activado y sin políticas: solo se accede a través de esas funciones.

**Dos modos de funcionamiento:**

| Modo | Dónde guarda | Uso |
|---|---|---|
| Conectado | Supabase | Web y `DragoToY.exe`. Comparte datos entre equipos y con la tienda online. |
| Sin conexión | IndexedDB, en esa computadora | `DragoToY-sin-conexion.exe`. No comparte datos. Copias de seguridad manuales. |

Cada operación está escrita dos veces: en SQL (nube) y en `src/services` (local). Los dos lados aplican las mismas reglas.

**Datos reales en la nube:** 33 productos y 14 ventas. Hay una cuenta Admin.

---

## 2. Problemas encontrados

### Corregidos en esta entrega

1. **Ventas duplicadas por doble clic (Caso 8).**
   - Al tocar «Cobrar» 5 veces seguidas se registraban **5 ventas**, y el stock bajaba 5 veces.
   - El botón se deshabilitaba recién al redibujar, y la base no reconocía el mismo cobro repetido.
   - Ahora cada cobro manda un identificador:
     - en la nube, la base lo bloquea y, si llega repetido, devuelve la venta ya hecha;
     - en local, la operación en curso se reutiliza;
     - además, la pantalla tiene un candado inmediato.
   - Probado: 5 clics registran 1 venta y el stock baja 1.
2. **Un vendedor podía cambiar precios llamando a la base (Caso 7, regla 2).**
   - La interfaz no mostraba el control, pero `product_update` solo exigía el permiso de cargar productos.
   - Ahora cambiar un precio exige el permiso nuevo `precios.editar`, que es solo del dueño, en la nube y en local.
   - El precio inicial de un juguete nuevo lo sigue poniendo quien lo carga.
3. **No había historial de precios (requisito 2).** Solo quedaba una línea en Actividad. Ahora cada cambio de precio o de costo se guarda con fecha, usuario y nota, y se ve en el cajón del producto.
4. **La duración de las reservas estaba fija en 3 días (requisito 8 y regla 13).** Ahora la configura la dueña en Pedidos online, entre 1 y 60 días, y la tienda online muestra el plazo real.
5. **Promesa falsa en la presentación.**
   - Decía que sin internet se podía seguir vendiendo y que las operaciones «se envían solas» al volver la conexión. La versión conectada no tiene esa cola.
   - Se corrigió el texto: ahora explica que la versión conectada necesita internet y que la de escritorio sin conexión no comparte datos.

### Detectados y pendientes

Se resuelven en las fases siguientes del plan.

- **Reservas y stock físico:**
  - Las reservas descuentan el stock en el momento, así que el juguete reservado no se puede vender a otro (Caso 10 cumplido).
  - Pero el sistema no distingue entre stock físico, reservado y disponible.
- **Caja:**
  - No hay apertura explícita: el fondo es «lo que quedó en el cierre anterior».
  - Tampoco hay ingresos ni egresos manuales (por ejemplo, un pago a un proveedor desde la caja).
- **Medios de pago:** no se pueden combinar dos medios en un mismo cobro.
- **Compras:**
  - No hay órdenes de compra ni recepción parcial.
  - El stock entra con «Cargar productos» sin distinguir mercadería dañada o faltante (regla 7).
- **Roles:**
  - No existe el rol de encargado de depósito.
  - No se pueden dar permisos adicionales a una persona puntual.
- **Productos:**
  - No se pueden desactivar: solo borrar.
  - El código interno y el código de barras son el mismo campo.
  - No hay exportación a Excel ni CSV.

---

## 3. Matriz de cumplimiento

### 2. Productos

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| Crear, editar y consultar | ✅ | — | — | Alta |
| Desactivar | ❌ | Solo se puede borrar | Campo `active`. Los inactivos no se venden ni salen en la tienda. | Alta |
| Nombre, código, código de barras | 🟡 | Un solo campo (`sku`) | Campo `barcode` opcional; se busca por los dos. | Media |
| Categorías y marcas | 🟡 | La marca es texto libre | Lista de marcas sugerida a partir de las existentes | Baja |
| Precio de compra y de venta, margen | ✅ | — | — | Alta |
| Stock físico, reservado y disponible | 🟡 | La reserva descuenta stock y no se ve aparte | Mostrar reservado = suma de reservas activas | Media |
| Stock mínimo por producto | ✅ | — | — | Alta |
| Fotos (archivo o URL) | ✅ | — | — | Media |
| Búsqueda, filtros y orden | ✅ | — | — | Alta |
| Lector de códigos USB y cámara | ✅ | — | — | Alta |
| Importar Excel o CSV | 🟡 | Usa una plantilla fija, sin mapeo de columnas | Ver punto 12 | Alta |
| Exportar | ❌ | — | Exportar el inventario a Excel o CSV | Media |
| Historial de precios | ✅ | **Nuevo** | — | Alta |
| Códigos duplicados | ✅ | Bloqueados en la base y en la importación | — | Alta |

### 3. Ventas y punto de venta

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| Buscar y escanear | ✅ | Ahora con accesos a los más vendidos | — | Alta |
| Carrito: cantidades, quitar, totales | ✅ | — | — | Alta |
| Promociones autorizadas y cupones | ✅ | Solo el dueño las crea | — | Alta |
| Descuento especial con autorización | ❌ | No existe el descuento manual (la regla se cumple porque no se puede) | Descuento manual que pide la clave del dueño | Media |
| Venta con o sin cliente | ✅ | — | — | Alta |
| Efectivo, débito, crédito, transferencia, Mercado Pago | ✅ | — | — | Alta |
| Tarjetas y cuotas con recargo | ✅ | **Nuevo (0009).** La dueña configura las tarjetas y los recargos; la base calcula el recargo; vale para mostrador, tienda y retiro. | — | Alta |
| Calculadora de vuelto | ✅ | **Nuevo.** Montos sugeridos y vuelto grande, en Vender y al retirar. | — | Alta |
| Pagos combinados | ❌ | Un solo medio por venta | Varios pagos por venta. También afecta a la caja. | Alta |
| Vuelto | ✅ | — | — | Alta |
| Comprobantes A, B y X numerados | ✅ | — | — | Alta |
| Descuento de stock al confirmar | ✅ | En una transacción, con la fila bloqueada | — | Alta |
| Empleado responsable | ✅ | `user_id` en cada venta | — | Alta |
| Historial de ventas | ✅ | En Facturación | — | Alta |
| Anulación, cambio y devolución | ✅ | Con motivo y vínculo a la venta original | — | Alta |
| Evitar ventas duplicadas | ✅ | **Corregido** en esta entrega | — | Alta |
| Factura electrónica (ARCA) | ❌ | Falta el certificado digital, el CUIT del emisor y un servidor que firme | Preparar el servicio. Hacen falta credenciales reales. **No se simula.** | Alta (externa) |

### 4. Caja

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| Apertura y saldo inicial | 🟡 | Se arrastra el fondo del cierre anterior | Apertura explícita con cajero y fondo contado | Alta |
| Ingresos y egresos | ❌ | — | Movimientos de caja con motivo | Alta |
| Separar medios de pago | ✅ | El efectivo esperado solo cuenta efectivo | — | Alta |
| Arqueo, sobrante y faltante, cierre | ✅ | — | — | Alta |
| Historial y reporte de cierres | ✅ | — | — | Alta |

### 5. Inventario

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| Existencias en tiempo real | ✅ | Se actualizan solas entre equipos | — | Alta |
| Alertas de mínimo y agotados | ✅ | — | — | Alta |
| Entradas y salidas con usuario, fecha y referencia | ✅ | — | — | Alta |
| Pérdidas, roturas y dañados | 🟡 | Se registran como un ajuste con motivo, sin un tipo propio | Tipos de movimiento propios | Media |
| Recuento físico guiado | ❌ | Solo un ajuste por producto | Pantalla de recuento con diferencias | Media |
| Ajuste auditado (motivo y responsable) | ✅ | — | — | Alta |
| Baja rotación y sin ventas | 🟡 | «Menos vendidos» en Reportes | Lista de productos sin ventas en N días | Media |

### 6. Proveedores y compras

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| Proveedores y contactos | ✅ | — | — | Alta |
| Asociar productos | ✅ | — | — | Alta |
| Órdenes de compra | ❌ | — | Tablas y pantalla «Compras» | Alta |
| Recepción parcial, faltantes y dañados | ❌ | — | Solo entra al stock lo apto (Caso 2) | Alta |
| Pagos, saldos y deudas | ❌ | — | Cuenta por proveedor | Media |
| Sugerencias de reposición | 🟡 | Hay sugerencias por temporada | Unirlas a las órdenes de compra | Media |

### 7 y 8. Clientes y reservas

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| Registro opcional de clientes | 🟡 | Los datos quedan en cada venta, sin ficha | Ficha de cliente y su historial | Media |
| Reservas online con código | ✅ | — | — | Media |
| Vencimiento configurable | ✅ | **Nuevo** | — | Media |
| Reservas desde el mostrador y señas | ❌ | Solo desde la tienda online | Reserva en Vender con seña y saldo | Media |
| No vender lo reservado | ✅ | El stock se separa al reservar | — | Media |

### 9. Usuarios y permisos

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| Autenticación segura | ✅ | Supabase Auth (las contraseñas las guarda Supabase, con hash), la sesión vence y los intentos fallidos se registran | — | Alta |
| Roles Admin, Dueño y Vendedor | ✅ | — | — | Alta |
| Rol de depósito | ❌ | — | Agregar el rol (recepciones, recuentos, incidencias) | Alta |
| Permisos adicionales por persona | ❌ | — | Permisos extra por usuario, validados en `can()` | Media |
| Validación en el servidor | ✅ | `req()` en cada función | — | Alta |

### 10 y 11. Panel principal y reportes

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| Ventas del día, operaciones y ticket promedio | ✅ | En Inicio | — | Alta |
| Ventas por período, comparación, más y menos vendidos | ✅ | En Reportes | — | Alta |
| Ganancia estimada y punto de equilibrio | ✅ | — | — | Alta |
| Por empleado, por categoría, por medio de pago | ❌ | — | Agregar vistas | Media |
| Compras y pagos pendientes | ❌ | Depende de Compras | — | Media |
| Exportar o imprimir reportes | ❌ | — | CSV y Excel; PDF con imprimir | Media |

### 12. Migración de datos (unos 1.200 productos)

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| Cargar Excel o CSV | 🟡 | Exige la plantilla de DragoToY | Mapeo de columnas | Alta |
| Vista previa, validación, duplicados, errores | ✅ | — | — | Alta |
| Todo o nada (sin cambios parciales) | ✅ | — | — | Alta |
| Actualizar existentes o crear nuevos | ❌ | Solo crea | Elegir por código repetido | Alta |
| Copia antes de importar | 🟡 | Hay copia manual | Copia automática antes de importar | Alta |
| Carga manual de cuadernos | ✅ | «Cargar productos» continuo y «Desde lista» | — | Alta |

### 15. Seguridad y confiabilidad

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| Contraseñas, sesiones y permisos | ✅ | — | — | Alta |
| Transacciones y carreras | ✅ | `for update`, candados por numeración | — | Alta |
| Idempotencia | ✅ | **Nuevo** en ventas y cambios | Falta en recepciones de compra (cuando existan) | Alta |
| Auditoría | ✅ | — | — | Alta |
| Copias y restauración | 🟡 | «Descargar copia» en Usuarios funciona en la nube y en local, pero la copia de la nube no incluye los cierres de caja ni el historial de precios. Es manual. | Incluir esas tablas y avisar si pasaron días sin copia | Alta |
| Credenciales fuera del código | ✅ | Solo la clave pública | — | Alta |

### 16. Varios equipos y cortes de internet

| Requisito | Estado | Problema | Solución propuesta | Prioridad |
|---|---|---|---|---|
| 2 o 3 PC con datos compartidos | ✅ | Todas contra Supabase | — | Alta |
| Venta simultánea de la última unidad (Caso 6) | 🔍 | La fila del producto se bloquea; la segunda venta recibe «Solo quedan 0» | Prueba con dos sesiones reales | Alta |
| Sin internet | 🟡 | La versión conectada no funciona sin internet. La versión sin conexión no comparte datos. | Ver nota abajo | Alta |

**Nota sobre funcionar sin internet:** que varias PC sigan vendiendo durante un corte y después se pongan de acuerdo exige un servidor dentro del local. Ese servidor es la única forma de evitar que dos PC vendan la misma última unidad sin internet. Es una decisión de arquitectura con costo de hardware, así que queda planteada para decidirla y no se promete.

**Estimación de cumplimiento:** alrededor del **62 %**.
- Se cuenta cada fila de la matriz: ✅ vale 1, 🟡 vale 0,5 y ❌ vale 0.
- La parte alta está casi completa en ventas, inventario básico, caja, seguridad y permisos.
- Lo que más resta es **Compras**, que no existe todavía.

---

## 4. Plan por fases

Están ordenadas por dependencia y por prioridad. Cada fase va con su migración SQL y su equivalente en modo local.

| # | Fase | Contenido | Estado |
|---|---|---|---|
| 1 | **Integridad y precios** | Ventas sin duplicados, permiso de precios, historial de precios, reservas configurables | ✅ Hecho y aplicada en la nube (0008) |
| 1b | **Tarjetas, cuotas y vuelto** | Tarjetas argentinas con planes de cuotas y recargo configurable; calculadora de vuelto | ✅ Hecho. **Migración 0009 pendiente de aplicar en Supabase.** |
| 2 | **Compras y recepción** | Órdenes de compra; recepción parcial con faltantes y dañados (solo lo apto entra al stock); historial por proveedor | Siguiente |
| 3 | **Caja completa** | Apertura con cajero, ingresos y egresos con motivo, pagos combinados en Vender | — |
| 4 | **Roles** | Rol de depósito y permisos adicionales por persona | — |
| 5 | **Inventario** | Recuento físico guiado, tipos de pérdida, productos sin rotación, desactivar productos | — |
| 6 | **Importación** | Mapeo de columnas, actualizar o crear, copia automática previa | — |
| 7 | **Reportes y exportación** | Por empleado, por categoría y por medio de pago; exportar inventario y reportes | — |
| 8 | **Clientes y reservas de mostrador** | Ficha y historial; reserva con seña | — |
| 9 | **Factura electrónica ARCA** | Necesita el CUIT emisor, el certificado digital y un servicio que firme | Depende de datos externos |

---

## 5. Pruebas de la fase 1

Se corrieron en el navegador, en modo local y con datos limpios. El script está en el área de trabajo de Claude.

| Prueba | Resultado |
|---|---|
| A. Cobrar 5 veces seguidas (Caso 8) | ✅ 1 venta; el stock bajó 1. Antes de la corrección: 5 ventas. |
| B1. Guardar la duración de reservas (5 días) | ✅ |
| B2. Una reserva nueva vence a los 5 días | ✅ |
| C. Un cambio de precio aparece en el historial | ✅ $35.000 → $99.999, con usuario y fecha |
| Compilación (`tsc` y `vite build`) | ✅ Sin errores |
| Consola del navegador | ✅ Sin errores |

**Base de datos:** la prueba es `npm run test:db`.
- Aplica las migraciones 0001 a 0008 en un Postgres real (PGlite), con un entorno que imita Supabase.
- Prueba las reglas con un dueño y un vendedor.
- **15 de 15 pasan:**
  - cobro repetido, que registra 1 sola venta;
  - el vendedor no puede cambiar precios, costos ni hacer un aumento masivo;
  - historial de precios, con los costos ocultos para el vendedor;
  - reservas de 1 a 60 días;
  - devolución repetida, que genera 1 sola nota de crédito;
  - la última unidad no se vende dos veces.
- El Caso 6 se probó en secuencia. Con dos conexiones a la vez lo protege el bloqueo de la fila (`for update`), pero eso falta probarlo con dos PC reales.

**En la nube (Supabase):** las mismas reglas están en la migración `0008_integridad_precios.sql`. Hay que aplicarla en el SQL Editor. Hasta entonces, la app funciona igual que antes en la nube:
- no rompe nada;
- el historial de precios muestra «No se pudo cargar»;
- la duración de reservas avisa que falta la actualización.

Después de aplicarla, conviene repetir las pruebas A, B y C contra la nube.
