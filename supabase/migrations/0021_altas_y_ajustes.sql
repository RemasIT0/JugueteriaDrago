-- El precio pendiente es un estado explícito. No se cambian los productos históricos.
alter table public.products add column price_pending boolean not null default false,
  add column internal_code boolean not null default false,
  add column stock_version bigint not null default 0;
create sequence public.internal_product_code_seq maxvalue 9999999999;
revoke all on sequence public.internal_product_code_seq from public, anon, authenticated;

create or replace function public.next_internal_product_code() returns text
language plpgsql volatile set search_path = public as $$
declare
  body text;
  result text;
  checksum int;
begin
  loop
    body := '20' || lpad(nextval('public.internal_product_code_seq')::text, 10, '0');
    select sum(substr(body, i, 1)::int * case when i % 2 = 0 then 3 else 1 end) into checksum from generate_series(1, 12) as g(i);
    result := body || ((10 - checksum % 10) % 10)::text;
    exit when not exists (select 1 from products where sku = result);
  end loop;
  return result;
end $$;
revoke all on function public.next_internal_product_code() from public, anon, authenticated;

create or replace function public.update_stock_version() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.stock is distinct from old.stock then new.stock_version := old.stock_version + 1; end if;
  return new;
end $$;
create trigger products_stock_version before update of stock on public.products
  for each row execute function public.update_stock_version();

create table public.stock_adjustment_requests (
  id text primary key,
  product_id text not null,
  product_name text not null,
  author_id uuid not null,
  author_name text not null,
  counted int not null check (counted >= 0),
  observed_stock int not null,
  stock_version bigint not null,
  reason text not null,
  status text not null default 'pendiente' check (status in ('pendiente', 'revisión', 'aprobada', 'rechazada')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text,
  resolution text
);
alter table public.stock_adjustment_requests enable row level security;
revoke all on public.stock_adjustment_requests from public, anon, authenticated;
create index stock_adjustment_author_idx on public.stock_adjustment_requests(author_id, created_at desc);
create index stock_adjustment_status_idx on public.stock_adjustment_requests(status, created_at desc);

create or replace function public.stock_request_json(r public.stock_adjustment_requests) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', r.id, 'productId', r.product_id, 'productName', r.product_name, 'authorId', r.author_id, 'authorName', r.author_name,
    'counted', r.counted, 'observedStock', r.observed_stock, 'reason', r.reason, 'status', r.status, 'createdAt', r.created_at,
    'resolvedAt', r.resolved_at, 'resolvedBy', r.resolved_by, 'resolution', r.resolution)
$$;

create or replace function public.stock_requests_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('inventario.ver');
  return coalesce((select jsonb_agg(stock_request_json(r) order by r.created_at desc) from stock_adjustment_requests r
    where can('stock.ajustar') or author_id = auth.uid()), '[]');
end $$;

create or replace function public.stock_request_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r stock_adjustment_requests;
  pr products;
  v_count numeric := (p ->> 'counted')::numeric;
  v_id text := trim(coalesce(p ->> 'id', ''));
  v_reason text := left(trim(coalesce(p ->> 'reason', '')), 300);
begin
  perform req('productos.reponer');
  if length(v_id) not between 1 and 80 or v_count is null or v_count < 0 or v_count >= 2147483647 or trunc(v_count) <> v_count or length(v_reason) < 3 then
    perform api_error(400, 'Indica unidades contadas y un motivo.');
  end if;
  perform pg_advisory_xact_lock(hashtext('dragotoy_stock_request_' || v_id));
  select * into r from stock_adjustment_requests where id = v_id;
  if r.id is not null then
    if r.author_id is distinct from auth.uid() or r.product_id <> p ->> 'productId' then perform api_error(409, 'La solicitud ya existe'); end if;
    return stock_request_json(r);
  end if;
  select * into pr from products where id = p ->> 'productId' for share;
  if pr.id is null then perform api_error(404, 'El producto ya no existe'); end if;
  if pr.stock is distinct from (p ->> 'observedStock')::int or pr.stock_version is distinct from (p ->> 'stockVersion')::bigint then
    perform api_error(409, 'El stock cambió durante el recuento. Actualiza y vuelve a contar.');
  end if;
  insert into stock_adjustment_requests(id,product_id,product_name,author_id,author_name,counted,observed_stock,stock_version,reason)
  values(v_id,pr.id,pr.name,auth.uid(),coalesce((select name from profiles where id = auth.uid()),'Usuario'),v_count::int,pr.stock,pr.stock_version,v_reason)
  returning * into r;
  perform log_audit('Solicitud de ajuste', pr.name || ' · ' || v_reason);
  perform touch('stockRequests');
  return stock_request_json(r);
end $$;

create or replace function public.stock_request_resolve(p_id text, p_status text, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r stock_adjustment_requests;
  pr products;
  v_note text := left(trim(coalesce(p_note, '')), 300);
begin
  perform req('stock.ajustar');
  if p_status not in ('aprobada', 'rechazada', 'revisión') or p_status is null then perform api_error(400, 'Resolución inválida'); end if;
  if p_status <> 'aprobada' and length(v_note) < 3 then perform api_error(400, 'Indica el motivo de la decisión.'); end if;
  select * into r from stock_adjustment_requests where id = p_id for update;
  if r.id is null then perform api_error(404, 'La solicitud no existe'); end if;
  if r.status <> 'pendiente' then
    if r.status = p_status then return stock_request_json(r); end if;
    perform api_error(409, 'La solicitud ya fue resuelta');
  end if;
  if p_status = 'aprobada' then
    select * into pr from products where id = r.product_id for update;
    if pr.id is null or pr.stock_version <> r.stock_version or pr.stock <> r.observed_stock then
      perform api_error(409, 'El stock cambió desde el recuento. Solicita una nueva revisión.');
    end if;
    if pr.stock <> r.counted then
      update products set stock = r.counted, updated_at = clock_timestamp() where id = pr.id;
      insert into movements (product_id, delta, reason, user_id, note)
        values (pr.id, r.counted - pr.stock, 'ajuste', auth.uid()::text, 'Solicitud ' || r.id || ' · ' || r.reason);
      perform touch('products');
    end if;
  end if;
  update stock_adjustment_requests set status = p_status, resolved_at = clock_timestamp(),
    resolved_by = (select name from profiles where id = auth.uid()), resolution = nullif(v_note, '')
    where id = p_id returning * into r;
  perform log_audit('Solicitud de ajuste ' || p_status, r.product_name || ' · ' || r.reason || ' · ' || v_note);
  perform touch('stockRequests');
  return stock_request_json(r);
end $$;

revoke all on function public.stock_request_json(public.stock_adjustment_requests),
  public.stock_requests_list(), public.stock_request_create(jsonb), public.stock_request_resolve(text,text,text) from public, anon, authenticated;
grant execute on function public.stock_requests_list(), public.stock_request_create(jsonb), public.stock_request_resolve(text,text,text) to authenticated;

create or replace function public.product_json(p public.products) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', p.id, 'sku', p.sku, 'name', p.name, 'categoryId', p.category_id, 'supplierId', p.supplier_id,
    'price', p.price, 'cost', case when public.can('costos.ver') then p.cost end,
    'seasons', to_jsonb(p.seasons), 'pricePending', p.price_pending, 'internalCode', p.internal_code, 'stockVersion', p.stock_version, 'stock', p.stock, 'minStock', p.min_stock, 'ageMin', p.age_min,
    'batteries', p.batteries, 'brand', p.brand, 'photos', to_jsonb(p.photos), 'loteId', p.lote_id,
    'description', p.description, 'features', to_jsonb(p.features),
    'createdAt', p.created_at, 'updatedAt', p.updated_at)
$$;

create or replace function public.insert_product(p jsonb, p_note text) returns public.products
language plpgsql security definer set search_path = public as $$
declare
  r products;
  v_generate boolean := coalesce((p ->> 'internalCode')::boolean, false) and nullif(trim(p ->> 'sku'), '') is null;
begin
  if v_generate then
    p := p || jsonb_build_object('sku', next_internal_product_code());
  end if;
  if coalesce((p ->> 'pricePending')::boolean, false) then
    perform validate_product(p || jsonb_build_object('price', 1));
  else
    perform validate_product(p);
  end if;
  if exists (select 1 from products where sku = trim(p ->> 'sku')) then perform api_error(409, 'Ya existe un producto con el código ' || trim(p ->> 'sku')); end if;
  insert into products (id, sku, name, category_id, supplier_id, price, cost, seasons, stock, min_stock, age_min, batteries, brand, photos, lote_id, created_by, price_pending, internal_code)
  values (
    coalesce(nullif(p ->> 'id', ''), new_id('prd')), trim(p ->> 'sku'), trim(p ->> 'name'), p ->> 'categoryId', nullif(p ->> 'supplierId', ''),
    case when coalesce((p ->> 'pricePending')::boolean, false) then 0 else (p ->> 'price')::numeric end, nullif(p ->> 'cost', '')::numeric,
    coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p -> 'seasons', '[]')) x), '{}'),
    (p ->> 'stock')::int, coalesce((p ->> 'minStock')::int, 0), coalesce((p ->> 'ageMin')::int, 0), coalesce((p ->> 'batteries')::boolean, false),
    coalesce(p ->> 'brand', ''), coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p -> 'photos', '[]')) x), '{}'),
    nullif(p ->> 'loteId', ''), auth.uid()::text, coalesce((p ->> 'pricePending')::boolean, false), v_generate)
  returning * into r;
  insert into movements (product_id, delta, reason, user_id, note) values (r.id, r.stock, 'alta', auth.uid()::text, p_note);
  if r.price_pending then perform log_audit('Producto con precio pendiente', r.name); end if;
  return r;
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
    perform req('productos.editar');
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
    price_pending = case when coalesce((p_patch ->> 'price')::numeric > 0, false) then false else price_pending end,
    internal_code = case when p_patch ? 'sku' and trim(p_patch ->> 'sku') <> sku then false else internal_code end,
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
  if b.price_pending and not r.price_pending then perform log_audit('Precio aprobado', r.name || ' · ' || fmt_price(r.price)); end if;
  perform log_price_change(b, r, '');
  perform touch('products');
  return product_json(r);
end $$;

create or replace function public.public_catalog() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform expire_due_reservations();
  return jsonb_build_object(
    'products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'name', p.name, 'categoryId', p.category_id, 'price', p.price,
      'stock', p.stock, 'ageMin', p.age_min, 'batteries', p.batteries, 'brand', p.brand, 'photos', to_jsonb(p.photos), 'seasons', to_jsonb(p.seasons),
      'description', p.description, 'features', to_jsonb(p.features)) order by p.name)
      from products p where p.stock > 0 and not p.price_pending), '[]'),
    'categories', coalesce((select jsonb_agg(category_json(c) - 'marginTarget' order by c.name) from categories c), '[]'),
    'seasons', coalesce((select jsonb_agg(season_json(s) order by s.id) from seasons s), '[]'),
    'discounts', coalesce((select jsonb_agg(discount_json(d) order by d.created_at desc) from discounts d where d.kind <> 'cupon'), '[]'));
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
  v_method text := coalesce(p ->> 'paymentMethod', 'efectivo');
  v_card text := nullif(trim(coalesce(p ->> 'card', '')), '');
  v_n int;
  v_card_pct numeric;
  v_surcharge numeric;
  v_sess register_sessions;
  v_split jsonb;
  v_parts jsonb;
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

  perform cash_guard();
  if p ->> 'channel' = 'mostrador' then v_sess := sale_session(p ->> 'registerId'); end if;
  if v_type not in ('A', 'B', 'X') then perform api_error(400, 'Tipo de comprobante inválido'); end if;
  if v_method not in ('efectivo', 'debito', 'credito', 'transferencia', 'mercadopago') then perform api_error(400, 'Medio de pago inválido'); end if;
  if (p ->> 'installments') is not null and ((p ->> 'installments')::numeric <> trunc((p ->> 'installments')::numeric)) then perform api_error(400, 'Cantidad de cuotas inválida'); end if;
  v_n := coalesce((p ->> 'installments')::int, 1);
  if p -> 'payments' is null then v_card_pct := card_percent(v_method, v_card, v_n); end if;
  if jsonb_array_length(coalesce(p -> 'items', '[]')) = 0 then perform api_error(400, 'El carrito está vacío'); end if;
  if coalesce(trim(p -> 'customer' ->> 'name'), '') = '' then perform api_error(400, 'Escribe el nombre de quien compra'); end if;
  if v_type = 'A' and v_doc !~ '^\d{11}$' then perform api_error(400, 'Para factura A hace falta un CUIT de 11 dígitos'); end if;

  if exists (select 1 from jsonb_array_elements(p -> 'items') x group by x ->> 'productId' having count(*) > 1) then
    perform api_error(400, 'El carrito tiene productos repetidos');
  end if;
  for line in select * from jsonb_array_elements(p -> 'items') order by value ->> 'productId' loop
    select * into pr from products where id = line ->> 'productId' for update;
    if pr.price_pending then perform api_error(409, 'El producto tiene precio pendiente'); end if;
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
  -- Recargo por cuotas sobre el total con descuentos (lo calcula la base, no la pantalla).
  if p -> 'payments' is not null then
    if v_reserve then perform api_error(400, 'El pago se registra al retirar la reserva'); end if;
    v_split := checkout_payments(p -> 'payments', v_total);
    v_parts := v_split -> 'payments';
    v_surcharge := (v_split ->> 'surcharge')::numeric;
    v_card := null;
    v_n := 1;
  else
    v_surcharge := round(v_total * v_card_pct / 100, 2);
    if not v_reserve and nullif(trim(p ->> 'paymentReference'), '') is not null then
      v_parts := jsonb_build_array(jsonb_build_object('method', v_method, 'amount', v_total + v_surcharge, 'reference', left(trim(p ->> 'paymentReference'), 120)));
    end if;
  end if;
  select iva_rate, reservation_days into v_iva_rate, v_days from settings where id = 1;

  if v_reserve then
    perform pg_advisory_xact_lock(hashtext('dragotoy_reservation'));
    select coalesce(max(reservation_code), 0) + 1 into v_code from sales;
  else
    perform pg_advisory_xact_lock(hashtext('dragotoy_invoice_' || v_type));
    select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = v_type;
  end if;

  insert into sales (id, number, invoice_type, channel, customer, items, subtotal, coupon_code, coupon_percent, discount_total, total, iva, payment_method,
    status, reservation_code, reserved_at, expires_at, test, user_id, request_id, card, installments, surcharge, register_id, session_id, at, payments)
  values (new_id('vta'), v_number, v_type, p ->> 'channel',
    jsonb_build_object('name', trim(p -> 'customer' ->> 'name'), 'email', trim(coalesce(p -> 'customer' ->> 'email', '')),
      'docType', coalesce(p -> 'customer' ->> 'docType', ''), 'doc', coalesce(p -> 'customer' ->> 'doc', '')),
    v_items, v_subtotal, v_coupon.code, v_coupon_pct, round(v_subtotal - v_total, 2), v_total + v_surcharge,
    round((v_total + v_surcharge) - (v_total + v_surcharge) / (1 + v_iva_rate / 100), 2), v_method,
    case when v_reserve then 'reservada' else 'completada' end, v_code,
    case when v_reserve then now() end, case when v_reserve then now() + make_interval(days => coalesce(v_days, 3)) end,
    coalesce((p ->> 'test')::boolean, false), auth.uid()::text, v_req, v_card, v_n, v_surcharge, v_sess.register_id, v_sess.id, clock_timestamp(), v_parts)
  returning * into s;

  v_label := case when v_reserve then reservation_label(s.reservation_code) else invoice_label(s.invoice_type, s.number) end;
  for line in select * from jsonb_array_elements(v_items) loop
    update products set stock = stock - (line ->> 'qty')::int, updated_at = s.at where id = line ->> 'productId';
    insert into movements (product_id, date, delta, reason, user_id, note)
    values (line ->> 'productId', s.at, -(line ->> 'qty')::int, 'venta', s.user_id, v_label || case when s.test then ' (prueba)' else '' end);
  end loop;

  perform log_audit(
    case when v_reserve then case when s.test then 'Reserva de prueba' else 'Reserva online' end when s.test then 'Venta de prueba' else 'Venta' end,
    v_label || ' · ' || s.channel || ' · ' || fmt_price(s.total)
    || case when s.installments > 1 then ' en ' || s.installments || ' cuotas' else '' end
    || case when v_reserve then ' · ' || (s.customer ->> 'name') else '' end);
  perform touch('products');
  perform touch('sales');
  return sale_json_safe(s);
end $$;

create or replace function public.list_discounts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('inventario.ver');
  return coalesce((select jsonb_agg(case when d.kind = 'cupon' and not can('descuentos.gestionar') then discount_json(d) || jsonb_build_object('code', null) else discount_json(d) end order by d.created_at desc) from discounts d), '[]');
end $$;
