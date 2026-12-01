-- 0010 · Validaciones de estabilización (presentación del 3/12)
--
-- 1. El precio de venta tiene que ser mayor a $0 (alta, importación, edición y aumento masivo).
--    Los productos que ya estén en $0 no se tocan: solo se rechaza poner o dejar un precio nuevo en $0.
-- 2. El cierre de caja exige una nota si la diferencia supera $1.000.
--
-- Mismas reglas que ya aplica la app (pantalla y modo local). No borra ni cambia datos: redefine funciones.
-- NO está aplicada en producción: aplicarla en el SQL Editor de Supabase cuando se decida.

create or replace function public.validate_product(p jsonb) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(trim(p ->> 'sku'), '') = '' then perform api_error(400, 'Falta el código del producto'); end if;
  if coalesce(trim(p ->> 'name'), '') = '' then perform api_error(400, 'Falta el nombre del producto'); end if;
  if not exists (select 1 from categories where id = p ->> 'categoryId') then perform api_error(400, 'La categoría no existe'); end if;
  if (p ->> 'price') is null or (p ->> 'price')::numeric <= 0 then perform api_error(400, 'El precio de venta tiene que ser mayor a $0'); end if;
  if (p ->> 'cost') is not null and (p ->> 'cost') <> '' and (p ->> 'cost')::numeric < 0 then perform api_error(400, 'El precio de compra no puede ser negativo'); end if;
  if (p ->> 'stock')::numeric < 0 or (p ->> 'stock')::numeric <> trunc((p ->> 'stock')::numeric) then perform api_error(400, 'La cantidad debe ser un número entero no negativo'); end if;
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
    if (p_patch ->> 'price')::numeric <= 0 then perform api_error(400, 'El precio de venta tiene que ser mayor a $0'); end if;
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
    if (x ->> 'price') is null or (x ->> 'price')::numeric <= 0 then perform api_error(400, 'Hay un precio de venta en $0 o inválido'); end if;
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

create or replace function public.cash_close(p_opening numeric, p_counted numeric, p_kept numeric, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  st jsonb;
  c cash_closings;
  v_expected numeric;
begin
  perform req('caja.cerrar');
  if p_opening is null or p_opening < 0 then perform api_error(400, 'El fondo inicial no puede ser negativo'); end if;
  if p_counted is null or p_counted < 0 then perform api_error(400, 'Escribe cuánto efectivo contaste'); end if;
  if p_kept is null or p_kept < 0 or p_kept > p_counted then perform api_error(400, 'Lo que queda en caja tiene que estar entre 0 y lo contado'); end if;
  perform pg_advisory_xact_lock(hashtext('dragotoy_cash'));
  st := cash_status();
  v_expected := round(p_opening + (st ->> 'cashNet')::numeric, 2);
  -- Una diferencia grande tiene que quedar explicada (misma regla que src/lib/cash.ts).
  if abs(round(p_counted - v_expected, 2)) > 1000 and coalesce(trim(p_note), '') = '' then
    perform api_error(400, 'La diferencia es de más de $ 1.000: escribe en la nota qué pasó.');
  end if;
  insert into cash_closings (id, opened_at, closed_at, user_id, user_name, opening_cash, by_method, sales_count, refunds_count,
    expected_cash, counted_cash, difference, kept_cash, note)
  values (new_id('caja'), (st ->> 'from')::timestamptz, (st ->> 'to')::timestamptz, auth.uid()::text,
    coalesce((select name from profiles where id = auth.uid()), 'Usuario'), round(p_opening, 2), st -> 'byMethod',
    (select coalesce(sum((x ->> 'sales')::int), 0) from jsonb_array_elements(st -> 'byMethod') x),
    (select coalesce(sum((x ->> 'refunds')::int), 0) from jsonb_array_elements(st -> 'byMethod') x),
    v_expected, round(p_counted, 2), round(p_counted - v_expected, 2), round(p_kept, 2), trim(coalesce(p_note, '')))
  returning * into c;
  perform log_audit('Cierre de caja', 'Esperado ' || fmt_price(c.expected_cash) || ' · contado ' || fmt_price(c.counted_cash)
    || ' · ' || case when c.difference = 0 then 'sin diferencia' when c.difference > 0 then 'sobran ' || fmt_price(c.difference) else 'faltan ' || fmt_price(-c.difference) end);
  perform touch('sales');
  return closing_json(c);
end $$;
