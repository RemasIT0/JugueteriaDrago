-- 0008 · Integridad de ventas y control de precios
--
-- 1. Cambiar precios es solo del dueño (permiso «precios.editar»), también llamando a la base directo.
--    El precio inicial de un juguete nuevo lo sigue poniendo quien lo carga.
-- 2. Historial de precios por producto (antes solo quedaba una línea en Actividad).
-- 3. Una venta no se registra dos veces: cada cobro manda un identificador y la base lo reconoce si se repite
--    (doble clic, reintento por mala conexión).
-- 4. La duración de las reservas online es configurable (antes eran 3 días fijos).
--
-- No borra ni cambia datos existentes: agrega columnas con valor por defecto, una tabla nueva y redefine funciones.
-- Se aplica una vez, completo, en el SQL Editor de Supabase.

-- ── 1. Permiso de precios ──────────────────────────────────────────────────────
create or replace function public.perm_roles(p text) returns text[]
language sql immutable as $$
  select case p
    when 'inventario.ver' then '{dueno,vendedor}'
    when 'productos.crear' then '{dueno,vendedor}'
    when 'productos.reponer' then '{dueno,vendedor}'
    when 'productos.fotos' then '{dueno,vendedor}'
    when 'stock.ajustar' then '{dueno}'
    when 'productos.eliminar' then '{dueno}'
    when 'productos.importar' then '{dueno}'
    when 'precios.editar' then '{dueno}'
    when 'proveedores.ver' then '{dueno,vendedor}'
    when 'categorias.ver' then '{dueno,vendedor}'
    when 'categorias.crear' then '{dueno,vendedor}'
    when 'categorias.editar' then '{dueno}'
    when 'proveedores.gestionar' then '{dueno}'
    when 'temporadas.ver' then '{dueno,vendedor}'
    when 'temporadas.gestionar' then '{dueno}'
    when 'descuentos.gestionar' then '{dueno}'
    when 'costos.ver' then '{dueno}'
    when 'ventas.ver' then '{dueno}'
    when 'ventas.crear' then '{dueno,vendedor}'
    when 'ventas.devolver' then '{dueno,vendedor}'
    when 'ventas.anular' then '{dueno}'
    when 'pedidos.gestionar' then '{dueno,vendedor}'
    when 'caja.cerrar' then '{dueno,vendedor}'
    when 'caja.historial' then '{dueno}'
    when 'facturacion.ver' then '{dueno}'
    when 'ajustes.gestionar' then '{dueno}'
    when 'reportes.ver' then '{dueno}'
    when 'usuarios.gestionar' then '{dueno}'
    when 'actividad.ver' then '{dueno}'
    when 'respaldo.gestionar' then '{dueno}'
    else '{}'
  end::text[]
$$;

-- ── 2. Historial de precios ────────────────────────────────────────────────────
create table if not exists public.price_changes (
  id bigserial primary key,
  product_id text not null references public.products (id) on delete cascade,
  at timestamptz not null default now(),
  old_price numeric(12, 2) not null,
  new_price numeric(12, 2) not null,
  old_cost numeric(12, 2),
  new_cost numeric(12, 2),
  user_id text,
  user_name text not null default 'Sistema',
  note text not null default ''
);
create index if not exists price_changes_product_idx on public.price_changes (product_id, at desc);
-- Sin políticas: solo se lee y escribe a través de las funciones de abajo.
alter table public.price_changes enable row level security;

create or replace function public.log_price_change(b public.products, r public.products, p_note text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if r.price is distinct from b.price or r.cost is distinct from b.cost then
    insert into price_changes (product_id, old_price, new_price, old_cost, new_cost, user_id, user_name, note)
    values (r.id, b.price, r.price, b.cost, r.cost, auth.uid()::text,
      coalesce((select name from profiles where id = auth.uid()), 'Sistema'), coalesce(trim(p_note), ''));
  end if;
end $$;

/** Historial de precios de un producto. El costo solo lo ve quien tiene permiso. */
create or replace function public.list_price_changes(p_product_id text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_costs boolean;
begin
  perform req('inventario.ver');
  v_costs := can('costos.ver');
  return coalesce((select jsonb_agg(jsonb_build_object('at', c.at, 'oldPrice', c.old_price, 'newPrice', c.new_price,
      'oldCost', case when v_costs then c.old_cost end, 'newCost', case when v_costs then c.new_cost end,
      'userName', c.user_name, 'note', c.note) order by c.at desc)
    from (select * from price_changes where product_id = p_product_id order by at desc limit 200) c), '[]');
end $$;

create or replace function public.product_update(p_id text, p_patch jsonb, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  b products;
  r products;
  v_stock int := (p_patch ->> 'stock')::int;
  v_changes boolean;
begin
  select * into b from products where id = p_id for update;
  if b.id is null then perform api_error(404, 'El producto ya no existe'); end if;
  v_changes := p_patch ? 'stock' and v_stock is distinct from b.stock;
  if v_changes then
    perform req('stock.ajustar');
    if coalesce(trim(p_reason), '') = '' then perform api_error(400, 'Indica el motivo del ajuste de stock'); end if;
    if v_stock < 0 then perform api_error(400, 'El stock debe ser un número entero no negativo'); end if;
  else
    perform req('productos.crear');
  end if;
  -- Regla del negocio: los precios los cambia solo el dueño.
  if p_patch ? 'price' and (p_patch ->> 'price')::numeric is distinct from b.price then
    perform req('precios.editar');
    if (p_patch ->> 'price')::numeric < 0 then perform api_error(400, 'El precio no puede ser negativo'); end if;
  end if;
  if p_patch ? 'sku' and exists (select 1 from products where sku = trim(p_patch ->> 'sku') and id <> p_id) then
    perform api_error(409, 'Ya existe un producto con el código ' || trim(p_patch ->> 'sku'));
  end if;
  if p_patch ? 'categoryId' and not exists (select 1 from categories where id = p_patch ->> 'categoryId') then perform api_error(400, 'La categoría no existe'); end if;

  update products set
    sku = case when p_patch ? 'sku' then trim(p_patch ->> 'sku') else sku end,
    name = case when p_patch ? 'name' then trim(p_patch ->> 'name') else name end,
    category_id = coalesce(p_patch ->> 'categoryId', category_id),
    supplier_id = case when p_patch ? 'supplierId' then nullif(p_patch ->> 'supplierId', '') else supplier_id end,
    price = coalesce((p_patch ->> 'price')::numeric, price),
    -- El costo solo lo cambia quien puede verlo: así un vendedor no lo borra sin querer.
    cost = case when p_patch ? 'cost' and can('costos.ver') then nullif(p_patch ->> 'cost', '')::numeric else cost end,
    seasons = case when p_patch ? 'seasons' then coalesce((select array_agg(x) from jsonb_array_elements_text(p_patch -> 'seasons') x), '{}') else seasons end,
    stock = case when v_changes then v_stock else stock end,
    min_stock = coalesce((p_patch ->> 'minStock')::int, min_stock),
    age_min = coalesce((p_patch ->> 'ageMin')::int, age_min),
    batteries = coalesce((p_patch ->> 'batteries')::boolean, batteries),
    brand = coalesce(p_patch ->> 'brand', brand),
    photos = case when p_patch ? 'photos' then coalesce((select array_agg(x) from jsonb_array_elements_text(p_patch -> 'photos') x), '{}') else photos end,
    updated_at = now()
  where id = p_id returning * into r;

  if v_changes then
    insert into movements (product_id, delta, reason, user_id, note) values (p_id, v_stock - b.stock, 'ajuste', auth.uid()::text, trim(p_reason));
    perform log_audit('Ajuste de stock', b.name || ': ' || b.stock || ' → ' || v_stock || ' (' || case when v_stock > b.stock then '+' else '' end || (v_stock - b.stock) || '). Motivo: ' || trim(p_reason));
  end if;
  if r.price <> b.price then perform log_audit('Cambio de precio', b.name || ': ' || fmt_price(b.price) || ' → ' || fmt_price(r.price)); end if;
  perform log_price_change(b, r, '');
  perform touch('products');
  return product_json(r);
end $$;

create or replace function public.products_set_prices(p_items jsonb, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  x jsonb;
  n int := 0;
  v_out jsonb := '[]';
  b products;
  r products;
begin
  perform req('precios.editar');
  if jsonb_array_length(coalesce(p_items, '[]')) = 0 then perform api_error(400, 'No hay productos para cambiar'); end if;
  if jsonb_array_length(p_items) > 5000 then perform api_error(400, 'Demasiados productos de una vez'); end if;
  for x in select * from jsonb_array_elements(p_items) loop
    if (x ->> 'price') is null or (x ->> 'price')::numeric < 0 then perform api_error(400, 'Hay un precio inválido'); end if;
    if x ? 'cost' and (x ->> 'cost') is not null and (x ->> 'cost')::numeric < 0 then perform api_error(400, 'Hay un costo inválido'); end if;
    select * into b from products where id = x ->> 'id' for update;
    if b.id is null then perform api_error(404, 'Un producto ya no existe: vuelve a abrir el aumento'); end if;
    update products set
      price = round((x ->> 'price')::numeric, 2),
      cost = case when x ? 'cost' and can('costos.ver') then round(nullif(x ->> 'cost', '')::numeric, 2) else cost end,
      updated_at = now()
    where id = b.id returning * into r;
    perform log_price_change(b, r, coalesce(nullif(trim(p_note), ''), 'Aumento masivo'));
    v_out := v_out || product_json(r);
    n := n + 1;
  end loop;
  perform log_audit('Cambio de precios masivo', coalesce(nullif(trim(p_note), ''), 'Precios actualizados') || ' · ' || n || ' producto' || case when n = 1 then '' else 's' end);
  perform touch('products');
  return v_out;
end $$;

-- ── 3 y 4. Ventas sin duplicados · reservas configurables ──────────────────────
alter table public.sales add column if not exists request_id text;
create unique index if not exists sales_request_id_key on public.sales (request_id) where request_id is not null;
alter table public.settings add column if not exists reservation_days int not null default 3;
alter table public.settings drop constraint if exists settings_reservation_days_check;
alter table public.settings add constraint settings_reservation_days_check check (reservation_days between 1 and 60);

create or replace function public.settings_json(s public.settings) returns jsonb
language sql stable as $$
  select jsonb_build_object('fixedCosts', s.fixed_costs, 'defaultMargin', s.default_margin, 'ivaRate', s.iva_rate, 'business', s.business,
    'reservationDays', s.reservation_days)
$$;

create or replace function public.public_settings() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('fixedCosts', '[]'::jsonb, 'defaultMargin', 0, 'ivaRate', s.iva_rate, 'business', s.business, 'reservationDays', s.reservation_days)
  from settings s where id = 1
$$;

create or replace function public.settings_update(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s settings;
begin
  perform req('ajustes.gestionar');
  if p ? 'reservationDays' and ((p ->> 'reservationDays')::numeric is null or (p ->> 'reservationDays')::numeric not between 1 and 60
     or (p ->> 'reservationDays')::numeric <> trunc((p ->> 'reservationDays')::numeric)) then
    perform api_error(400, 'La duración de las reservas tiene que ser entre 1 y 60 días');
  end if;
  update settings set
    fixed_costs = coalesce(p -> 'fixedCosts', fixed_costs), default_margin = coalesce((p ->> 'defaultMargin')::numeric, default_margin),
    iva_rate = coalesce((p ->> 'ivaRate')::numeric, iva_rate), business = coalesce(p -> 'business', business),
    reservation_days = coalesce((p ->> 'reservationDays')::int, reservation_days)
  where id = 1 returning * into s;
  perform log_audit('Configuración actualizada', (select string_agg(k, ', ') from jsonb_object_keys(p) k));
  perform touch('settings');
  return settings_json(s);
end $$;

create or replace function public.checkout(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  line jsonb;
  pr products;
  v_items jsonb := '[]';
  v_subtotal numeric := 0;
  v_after numeric := 0;
  v_pct numeric;
  v_final numeric;
  v_coupon discounts;
  v_coupon_pct numeric := 0;
  v_total numeric;
  v_type text := p ->> 'invoiceType';
  v_reserve boolean := p ->> 'channel' = 'tienda';
  v_number int;
  v_code int;
  v_iva_rate numeric;
  v_days int;
  s sales;
  v_doc text := regexp_replace(coalesce(p -> 'customer' ->> 'doc', ''), '\D', '', 'g');
  v_label text;
  v_req text := nullif(trim(coalesce(p ->> 'requestId', '')), '');
begin
  if p ->> 'channel' = 'mostrador' then perform req('ventas.crear');
  elsif not v_reserve then perform api_error(400, 'Canal inválido'); end if;

  -- El mismo cobro enviado dos veces (doble clic, reintento) devuelve la venta ya hecha, sin repetirla.
  if v_req is not null then
    if length(v_req) > 80 then perform api_error(400, 'Identificador de operación inválido'); end if;
    perform pg_advisory_xact_lock(hashtext('dragotoy_req_' || v_req));
    select * into s from sales where request_id = v_req;
    if s.id is not null then return sale_json_safe(s); end if;
  end if;

  if v_type not in ('A', 'B', 'X') then perform api_error(400, 'Tipo de comprobante inválido'); end if;
  if coalesce(p ->> 'paymentMethod', 'efectivo') not in ('efectivo', 'debito', 'credito', 'transferencia', 'mercadopago') then perform api_error(400, 'Medio de pago inválido'); end if;
  if jsonb_array_length(coalesce(p -> 'items', '[]')) = 0 then perform api_error(400, 'El carrito está vacío'); end if;
  if coalesce(trim(p -> 'customer' ->> 'name'), '') = '' then perform api_error(400, 'Escribe el nombre de quien compra'); end if;
  if v_type = 'A' and v_doc !~ '^\d{11}$' then perform api_error(400, 'Para factura A hace falta un CUIT de 11 dígitos'); end if;

  for line in select * from jsonb_array_elements(p -> 'items') loop
    select * into pr from products where id = line ->> 'productId' for update;
    if pr.id is null then perform api_error(404, 'Un producto del carrito ya no existe'); end if;
    if (line ->> 'qty')::numeric <= 0 or (line ->> 'qty')::numeric <> trunc((line ->> 'qty')::numeric) then perform api_error(400, 'Cantidad inválida'); end if;
    if (line ->> 'qty')::int > pr.stock then perform api_error(409, 'Solo quedan ' || pr.stock || ' de «' || pr.name || '»'); end if;
    v_pct := best_discount_percent(pr);
    v_final := round(pr.price * (1 - v_pct / 100), 2);
    v_items := v_items || jsonb_build_object('productId', pr.id, 'sku', pr.sku, 'name', pr.name, 'qty', (line ->> 'qty')::int, 'unitPrice', pr.price,
      'discountPercent', v_pct, 'unitFinal', v_final, 'unitCost', pr.cost);
    v_subtotal := v_subtotal + pr.price * (line ->> 'qty')::int;
    v_after := v_after + v_final * (line ->> 'qty')::int;
  end loop;

  if coalesce(trim(p ->> 'couponCode'), '') <> '' then
    select * into v_coupon from discounts d where d.kind = 'cupon' and upper(d.code) = upper(trim(p ->> 'couponCode')) and discount_live(d);
    if v_coupon.id is null then perform api_error(400, 'El cupón no existe o ya venció'); end if;
    v_coupon_pct := v_coupon.percent;
  end if;
  v_subtotal := round(v_subtotal, 2);
  v_total := round(round(v_after, 2) * (1 - v_coupon_pct / 100), 2);
  select iva_rate, reservation_days into v_iva_rate, v_days from settings where id = 1;

  if v_reserve then
    perform pg_advisory_xact_lock(hashtext('dragotoy_reservation'));
    select coalesce(max(reservation_code), 0) + 1 into v_code from sales;
  else
    perform pg_advisory_xact_lock(hashtext('dragotoy_invoice_' || v_type));
    select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = v_type;
  end if;

  insert into sales (id, number, invoice_type, channel, customer, items, subtotal, coupon_code, coupon_percent, discount_total, total, iva, payment_method,
    status, reservation_code, reserved_at, expires_at, test, user_id, request_id)
  values (new_id('vta'), v_number, v_type, p ->> 'channel',
    jsonb_build_object('name', trim(p -> 'customer' ->> 'name'), 'email', trim(coalesce(p -> 'customer' ->> 'email', '')),
      'docType', coalesce(p -> 'customer' ->> 'docType', ''), 'doc', coalesce(p -> 'customer' ->> 'doc', '')),
    v_items, v_subtotal, v_coupon.code, v_coupon_pct, round(v_subtotal - v_total, 2), v_total,
    round(v_total - v_total / (1 + v_iva_rate / 100), 2), coalesce(p ->> 'paymentMethod', 'efectivo'),
    case when v_reserve then 'reservada' else 'completada' end, v_code,
    case when v_reserve then now() end, case when v_reserve then now() + make_interval(days => coalesce(v_days, 3)) end,
    coalesce((p ->> 'test')::boolean, false), auth.uid()::text, v_req)
  returning * into s;

  v_label := case when v_reserve then reservation_label(s.reservation_code) else invoice_label(s.invoice_type, s.number) end;
  for line in select * from jsonb_array_elements(v_items) loop
    update products set stock = stock - (line ->> 'qty')::int, updated_at = s.at where id = line ->> 'productId';
    insert into movements (product_id, date, delta, reason, user_id, note)
    values (line ->> 'productId', s.at, -(line ->> 'qty')::int, 'venta', s.user_id, v_label || case when s.test then ' (prueba)' else '' end);
  end loop;

  perform log_audit(
    case when v_reserve then case when s.test then 'Reserva de prueba' else 'Reserva online' end when s.test then 'Venta de prueba' else 'Venta' end,
    v_label || ' · ' || s.channel || ' · ' || fmt_price(s.total) || case when v_reserve then ' · ' || (s.customer ->> 'name') else '' end);
  perform touch('products');
  perform touch('sales');
  return sale_json_safe(s);
end $$;

/** Cambio o devolución: con el mismo identificador repetido devuelve lo ya registrado (no devuelve dos veces). */
create or replace function public.exchange(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o sales;
  n sales;
  line jsonb;
  item jsonb;
  v_items jsonb := '[]';
  v_sub numeric := 0;
  v_after numeric := 0;
  v_tot numeric;
  v_qty int;
  v_left int;
  v_returned jsonb;
  v_number int;
  v_rate numeric;
  v_new jsonb;
  v_prev sales;
  v_pay text := coalesce(p ->> 'paymentMethod', 'efectivo');
  v_has_returns boolean := jsonb_array_length(coalesce(p -> 'returns', '[]')) > 0;
  v_has_items boolean := jsonb_array_length(coalesce(p -> 'items', '[]')) > 0;
  v_req text := nullif(trim(coalesce(p ->> 'requestId', '')), '');
begin
  perform req('ventas.devolver');
  if v_req is not null then
    if length(v_req) > 80 then perform api_error(400, 'Identificador de operación inválido'); end if;
    perform pg_advisory_xact_lock(hashtext('dragotoy_req_' || v_req));
    select * into n from sales where request_id = v_req;
    if n.id is not null then
      select * into v_prev from sales where request_id = v_req || ':venta';
      return jsonb_build_object('credit', sale_json_safe(n), 'sale', case when v_prev.id is null then null else sale_json_safe(v_prev) end);
    end if;
  end if;
  if v_pay not in ('efectivo', 'debito', 'credito', 'transferencia', 'mercadopago') then perform api_error(400, 'Medio de pago inválido'); end if;
  if not v_has_returns then perform api_error(400, 'Elige qué devuelve el cliente'); end if;
  select * into o from sales where id = p ->> 'saleId' for update;
  if o.id is null then perform api_error(404, 'La venta original ya no existe'); end if;
  if o.status <> 'completada' or o.credit_for is not null then perform api_error(409, 'Solo se puede devolver de una venta cobrada'); end if;
  v_returned := returned_qty(o.id);

  for line in select * from jsonb_array_elements(p -> 'returns') loop
    if (line ->> 'qty')::numeric <= 0 or (line ->> 'qty')::numeric <> trunc((line ->> 'qty')::numeric) then perform api_error(400, 'Cantidad inválida'); end if;
    v_qty := (line ->> 'qty')::int;
    item := null;
    select i into item from jsonb_array_elements(o.items) i where i ->> 'productId' = line ->> 'productId';
    if item is null then perform api_error(400, 'Ese producto no está en la venta original'); end if;
    v_left := (item ->> 'qty')::int - coalesce((v_returned ->> (line ->> 'productId'))::int, 0);
    if v_qty > v_left then perform api_error(409, 'De «' || (item ->> 'name') || '» se pueden devolver ' || v_left); end if;
    v_items := v_items || (item || jsonb_build_object('qty', -v_qty, 'restock', coalesce((line ->> 'restock')::boolean, true),
      -- Dañado: el costo no se recupera (queda como pérdida en el margen).
      'unitCost', case when coalesce((line ->> 'restock')::boolean, true) then item -> 'unitCost' else '0'::jsonb end));
    v_sub := v_sub + (item ->> 'unitPrice')::numeric * v_qty;
    v_after := v_after + (item ->> 'unitFinal')::numeric * v_qty;
  end loop;

  v_tot := round(round(v_after, 2) * (1 - o.coupon_percent / 100), 2);
  select iva_rate into v_rate from settings where id = 1;
  perform pg_advisory_xact_lock(hashtext('dragotoy_credit_' || o.invoice_type));
  select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = o.invoice_type and credit_for is not null;
  insert into sales (id, number, invoice_type, channel, customer, items, subtotal, coupon_code, coupon_percent, discount_total, total, iva, payment_method,
    status, test, user_id, credit_for, void_reason, request_id)
  values (new_id('nc'), v_number, o.invoice_type, 'mostrador', o.customer, v_items, -round(v_sub, 2), o.coupon_code, o.coupon_percent,
    -round(v_sub - v_tot, 2), -v_tot, -round(v_tot - v_tot / (1 + v_rate / 100), 2), v_pay, 'completada', o.test, auth.uid()::text, o.id,
    nullif(trim(coalesce(p ->> 'reason', '')), ''), v_req)
  returning * into n;

  for line in select * from jsonb_array_elements(v_items) loop
    if (line ->> 'restock')::boolean then
      update products set stock = stock - (line ->> 'qty')::int, updated_at = n.at where id = line ->> 'productId';
      if found then
        insert into movements (product_id, date, delta, reason, user_id, note)
        values (line ->> 'productId', n.at, -(line ->> 'qty')::int, 'venta', n.user_id, 'Devolución ' || sale_label(n));
      end if;
    end if;
  end loop;

  if v_has_items then
    v_new := checkout(jsonb_build_object('channel', 'mostrador', 'items', p -> 'items', 'customer', o.customer, 'invoiceType', o.invoice_type,
      'paymentMethod', v_pay, 'test', o.test, 'requestId', case when v_req is null then null else v_req || ':venta' end));
  end if;

  perform log_audit(case when v_has_items then 'Cambio' else 'Devolución' end,
    sale_label(n) || ' sobre ' || sale_label(o) || ' · ' || fmt_price(-n.total)
    || case when v_has_items then ' · se lleva ' || invoice_label(o.invoice_type, (v_new ->> 'number')::int) || ' por ' || fmt_price((v_new ->> 'total')::numeric) else '' end
    || coalesce(' · Motivo: ' || n.void_reason, ''));
  perform touch('products');
  perform touch('sales');
  return jsonb_build_object('credit', sale_json_safe(n), 'sale', v_new);
end $$;

-- ── Accesos ────────────────────────────────────────────────────────────────────
revoke all on function public.log_price_change(public.products, public.products, text) from public, anon, authenticated;
revoke all on function public.list_price_changes(text) from public, anon;
grant execute on function public.list_price_changes(text) to authenticated;
