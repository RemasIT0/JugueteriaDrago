-- 0016 · Compras del dueño → entregas para el repositor
--
--   purchases / purchase_items   lo que el dueño encargó a un proveedor (cantidad y costo). Queda «en camino».
--   purchase_receive             el repositor anota lo que llegó: lo bueno entra al stock, lo dañado se informa al dueño
--                                y lo que falta se calcula solo (pedido menos llegado). Todo o nada y sin duplicar.
--   Un dañado informado por el repositor queda «sin definir»: el dueño decide qué pedirle al proveedor.
--   Cambio o devolución: sin escribir nada muestra las últimas ventas de toda la tienda.
-- El costo del producto se actualiza con la compra y queda en el historial de precios.
-- Requiere 0014 y 0015. No borra datos. Se puede aplicar más de una vez.

create table if not exists public.purchases (
  id text primary key,
  number int not null,
  supplier_id text references public.suppliers (id) on delete set null,
  supplier_name text not null,
  note text not null default '',
  status text not null default 'en camino' check (status in ('en camino', 'recibida', 'cancelada')),
  user_id uuid,
  user_name text not null,
  at timestamptz not null default now(),
  closed_at timestamptz,
  request_id text unique
);
create table if not exists public.purchase_items (
  purchase_id text not null references public.purchases (id),
  product_id text not null,
  product_name text not null,
  sku text not null default '',
  qty int not null check (qty between 1 and 9999),
  cost numeric(12, 2) not null check (cost >= 0),
  primary key (purchase_id, product_id)
);
create index if not exists purchases_at_idx on public.purchases (at desc);
alter table public.receptions add column if not exists purchase_id text references public.purchases (id);
alter table public.purchases enable row level security;
alter table public.purchase_items enable row level security;

alter table public.supplier_claims drop constraint if exists supplier_claims_request_check;
alter table public.supplier_claims add constraint supplier_claims_request_check check (request in ('reembolso', 'cambio', 'sin definir'));

create or replace function public.perm_roles(p text) returns text[]
language sql immutable as $$
  select case p
    when 'inventario.ver' then '{dueno,vendedor,repositor}'
    when 'productos.crear' then '{dueno,repositor}'
    when 'productos.reponer' then '{dueno,repositor}'
    when 'productos.editar' then '{dueno}'
    when 'productos.fotos' then '{dueno,vendedor,repositor}'
    when 'stock.ajustar' then '{dueno}'
    when 'productos.eliminar' then '{dueno}'
    when 'productos.importar' then '{dueno}'
    when 'precios.editar' then '{dueno}'
    when 'proveedores.ver' then '{dueno,vendedor,repositor}'
    when 'categorias.ver' then '{dueno,vendedor,repositor}'
    when 'categorias.crear' then '{dueno,repositor}'
    when 'categorias.editar' then '{dueno}'
    when 'proveedores.gestionar' then '{dueno}'
    when 'compras.gestionar' then '{dueno}'
    when 'temporadas.ver' then '{dueno,vendedor,repositor}'
    when 'temporadas.gestionar' then '{dueno}'
    when 'descuentos.gestionar' then '{dueno}'
    when 'costos.ver' then '{dueno}'
    when 'ventas.ver' then '{dueno}'
    when 'ventas.crear' then '{dueno,vendedor}'
    when 'ventas.devolver' then '{dueno,vendedor}'
    when 'ventas.anular' then '{dueno}'
    when 'devoluciones.excepcion' then '{dueno}'
    when 'pedidos.gestionar' then '{dueno,vendedor}'
    when 'caja.cerrar' then '{dueno,vendedor}'
    when 'caja.historial' then '{dueno}'
    when 'cajas.gestionar' then '{dueno}'
    when 'facturacion.ver' then '{dueno}'
    when 'ajustes.gestionar' then '{dueno}'
    when 'reportes.ver' then '{dueno}'
    when 'usuarios.gestionar' then '{dueno}'
    when 'actividad.ver' then '{dueno}'
    when 'respaldo.gestionar' then '{dueno}'
    else '{}'
  end::text[]
$$;

create or replace function public.reception_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_req text := nullif(trim(coalesce(p ->> 'requestId', '')), '');
  v_request text := coalesce(nullif(p ->> 'request', ''), 'cambio');
  sp suppliers;
  pr products;
  r receptions;
  c supplier_claims;
  line jsonb;
  v_ok int;
  v_dmg int;
  v_pen int;
  v_note text;
  v_claim text;
  v_left int;
  v_take int;
  old record;
  v_user text := coalesce((select name from profiles where id = auth.uid()), 'Usuario');
  v_tot_ok int := 0;
  v_tot_dmg int := 0;
  v_tot_pen int := 0;
begin
  perform req('productos.reponer');
  if v_req is not null then
    if length(v_req) > 80 then perform api_error(400, 'Identificador de operación inválido'); end if;
    perform pg_advisory_xact_lock(hashtext('dragotoy_req_' || v_req));
    select * into r from receptions where request_id = v_req;
    if r.id is not null then return reception_json(r); end if;
  end if;
  select * into sp from suppliers where id = p ->> 'supplierId';
  if sp.id is null then perform api_error(400, 'Elige de qué proveedor es la entrega'); end if;
  if v_request not in ('cambio', 'reembolso', 'sin definir') then perform api_error(400, 'Elige si pides cambio o reembolso por lo dañado'); end if;
  if jsonb_array_length(coalesce(p -> 'items', '[]')) = 0 then perform api_error(400, 'Agrega al menos un producto a la recepción'); end if;

  perform pg_advisory_xact_lock(hashtext('dragotoy_reception_number'));
  insert into receptions (id, number, supplier_id, supplier_name, reference, note, user_id, user_name, request_id)
  values (new_id('rec'), coalesce((select max(number) from receptions), 0) + 1, sp.id, sp.name,
    left(trim(coalesce(p ->> 'reference', '')), 60), left(trim(coalesce(p ->> 'note', '')), 300), auth.uid(), v_user, v_req)
  returning * into r;

  for line in select * from jsonb_array_elements(p -> 'items') loop
    v_ok := coalesce((line ->> 'ok')::int, 0);
    v_dmg := coalesce((line ->> 'damaged')::int, 0);
    v_pen := coalesce((line ->> 'pending')::int, 0);
    v_note := left(trim(coalesce(line ->> 'damageNote', '')), 300);
    if v_ok < 0 or v_dmg < 0 or v_pen < 0 or v_ok > 9999 or v_dmg > 9999 or v_pen > 9999 then perform api_error(400, 'Las cantidades tienen que ser números enteros entre 0 y 9.999'); end if;
    if v_ok + v_dmg + v_pen = 0 then perform api_error(400, 'Cada producto necesita al menos una unidad (buena, dañada o faltante)'); end if;
    select * into pr from products where id = line ->> 'productId' for update;
    if pr.id is null then perform api_error(404, 'Un producto de la recepción ya no existe'); end if;
    if v_dmg > 0 and length(v_note) < 3 then perform api_error(400, 'Cuenta qué daño tiene «' || pr.name || '»'); end if;

    -- Lo que llegó bien entra al stock vendible.
    if v_ok > 0 then
      update products set stock = stock + v_ok, updated_at = now(), supplier_id = coalesce(supplier_id, sp.id) where id = pr.id;
      insert into movements (product_id, delta, reason, user_id, note)
      values (pr.id, v_ok, 'ingreso', auth.uid()::text, 'Recepción R-' || lpad(r.number::text, 4, '0') || ' · ' || sp.name
        || case when r.reference <> '' then ' · remito ' || r.reference else '' end);
    end if;
    -- Lo dañado NO entra al stock: queda como reclamo al proveedor.
    v_claim := null;
    if v_dmg > 0 then
      insert into supplier_claims (id, supplier_id, supplier_name, product_id, product_name, qty, unit_cost, request, note, stock_discounted, user_id, user_name, reception_id)
      values (new_id('rcl'), sp.id, sp.name, pr.id, pr.name, v_dmg, pr.cost, v_request,
        v_note || ' · recepción R-' || lpad(r.number::text, 4, '0') || case when r.reference <> '' then ' (remito ' || r.reference || ')' else '' end,
        false, auth.uid(), v_user, r.id)
      returning * into c;
      v_claim := c.id;
    end if;
    -- Lo que llega ahora puede completar faltantes anteriores de este proveedor (los más viejos primero).
    if coalesce((line ->> 'settlePending')::boolean, false) and v_ok + v_dmg > 0 then
      v_left := v_ok + v_dmg;
      for old in
        select i.id, i.pending - i.pending_settled q from reception_items i join receptions x on x.id = i.reception_id
        where x.supplier_id = sp.id and i.product_id = pr.id and i.pending > i.pending_settled
        order by x.at for update of i
      loop
        exit when v_left <= 0;
        v_take := least(v_left, old.q);
        update reception_items set pending_settled = pending_settled + v_take,
          pending_note = trim(pending_note || ' · llegaron ' || v_take || ' en R-' || lpad(r.number::text, 4, '0'))
        where id = old.id;
        v_left := v_left - v_take;
      end loop;
    end if;
    insert into reception_items (reception_id, product_id, product_name, sku, ok, damaged, pending, damage_note, claim_id)
    values (r.id, pr.id, pr.name, pr.sku, v_ok, v_dmg, v_pen, v_note, v_claim);
    v_tot_ok := v_tot_ok + v_ok;
    v_tot_dmg := v_tot_dmg + v_dmg;
    v_tot_pen := v_tot_pen + v_pen;
  end loop;

  perform log_audit('Recepción de mercadería', 'R-' || lpad(r.number::text, 4, '0') || ' · ' || sp.name
    || case when r.reference <> '' then ' · remito ' || r.reference else '' end
    || ' · ' || v_tot_ok || ' u bien' || case when v_tot_dmg > 0 then ' · ' || v_tot_dmg || ' dañadas (reclamo)' else '' end
    || case when v_tot_pen > 0 then ' · faltan ' || v_tot_pen else '' end);
  perform touch('products');
  perform touch('supplierClaims');
  perform touch('receptions');
  return reception_json(r);
end $$;

create or replace function public.sales_for_return(p_q text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_q text := lower(trim(coalesce(p_q, '')));
  v_digits text := regexp_replace(coalesce(p_q, ''), '\D', '', 'g');
  v_from interval := case when can('devoluciones.excepcion') then interval '3 years' else interval '180 days' end;
begin
  perform req('ventas.devolver');
  -- Sin escribir nada: las últimas ventas de toda la tienda.
  if v_digits = '' and v_q <> '' and length(v_q) < 2 then return '[]'; end if;
  return coalesce((select jsonb_agg(sale_json_safe(s) || jsonb_build_object('returned', returned_qty(s.id), 'outOfWindow', s.at < now() - interval '180 days') order by s.at desc) from (
    select * from sales s
    where s.status = 'completada' and s.credit_for is null and s.at > now() - v_from
      and ((v_digits <> '' and (s.number = nullif(ltrim(right(v_digits, 8), '0'), '')::int or s.customer ->> 'doc' = v_digits
              or s.reservation_code = nullif(ltrim(v_digits, '0'), '')::int))
        or lower(s.customer ->> 'name') like '%' || v_q || '%')
    order by s.at desc limit 10) s), '[]');
end $$;

create or replace function public.purchase_json(c public.purchases) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', c.id, 'number', c.number, 'supplierId', c.supplier_id, 'supplierName', c.supplier_name, 'note', c.note,
    'status', c.status, 'userName', c.user_name, 'at', c.at, 'closedAt', c.closed_at,
    'items', coalesce((select jsonb_agg(jsonb_build_object('productId', i.product_id, 'productName', i.product_name, 'sku', i.sku, 'qty', i.qty,
        'cost', case when can('costos.ver') then i.cost end) order by i.product_name)
      from purchase_items i where i.purchase_id = c.id), '[]'))
$$;

/** Compras: todas las que están en camino y las últimas 100 cerradas. El repositor las ve sin costos. */
create or replace function public.purchases_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('productos.reponer');
  return coalesce((select jsonb_agg(purchase_json(c) order by (c.status = 'en camino') desc, c.at desc) from purchases c
    where c.status = 'en camino' or c.id in (select id from purchases where status <> 'en camino' order by at desc limit 100)), '[]');
end $$;

/** Cuánto se compró en un período (sin las canceladas). */
create or replace function public.purchases_total(p_from timestamptz, p_to timestamptz) returns numeric
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('costos.ver');
  return coalesce((select sum(i.qty * i.cost) from purchases c join purchase_items i on i.purchase_id = c.id
    where c.status <> 'cancelada' and c.at >= p_from and c.at < p_to), 0);
end $$;

/** p = { requestId, supplierId, note, items: [{ productId, qty, cost }] } */
create or replace function public.purchase_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_req text := nullif(trim(coalesce(p ->> 'requestId', '')), '');
  sp suppliers;
  b products;
  r products;
  c purchases;
  line jsonb;
  v_qty numeric;
  v_cost numeric;
begin
  perform req('compras.gestionar');
  if v_req is null or length(v_req) > 80 then perform api_error(400, 'Identificador de operación inválido'); end if;
  perform pg_advisory_xact_lock(hashtext('dragotoy_req_' || v_req));
  select * into c from purchases where request_id = v_req;
  if c.id is not null then return purchase_json(c); end if;
  select * into sp from suppliers where id = p ->> 'supplierId';
  if sp.id is null then perform api_error(400, 'Elige a qué proveedor le compras'); end if;
  if jsonb_array_length(coalesce(p -> 'items', '[]')) = 0 then perform api_error(400, 'Agrega al menos un producto'); end if;
  perform pg_advisory_xact_lock(hashtext('dragotoy_purchase_number'));
  insert into purchases (id, number, supplier_id, supplier_name, note, user_id, user_name, request_id)
  values (new_id('com'), coalesce((select max(number) from purchases), 0) + 1, sp.id, sp.name, left(trim(coalesce(p ->> 'note', '')), 300),
    auth.uid(), coalesce((select name from profiles where id = auth.uid()), 'Usuario'), v_req)
  returning * into c;
  for line in select * from jsonb_array_elements(p -> 'items') loop
    v_qty := (line ->> 'qty')::numeric;
    v_cost := round((line ->> 'cost')::numeric, 2);
    if v_qty is null or v_qty <> trunc(v_qty) or v_qty < 1 or v_qty > 9999 then perform api_error(400, 'Las cantidades van de 1 a 9.999'); end if;
    if v_cost is null or v_cost < 0 then perform api_error(400, 'Escribe el costo de cada producto (puede ser 0)'); end if;
    select * into b from products where id = line ->> 'productId' for update;
    if b.id is null then perform api_error(404, 'Un producto de la compra ya no existe'); end if;
    if exists (select 1 from purchase_items where purchase_id = c.id and product_id = b.id) then perform api_error(400, '«' || b.name || '» está dos veces'); end if;
    insert into purchase_items (purchase_id, product_id, product_name, sku, qty, cost) values (c.id, b.id, b.name, b.sku, v_qty::int, v_cost);
    if v_cost > 0 and v_cost is distinct from b.cost then
      update products set cost = v_cost, updated_at = now() where id = b.id returning * into r;
      perform log_price_change(b, r, 'Compra C-' || lpad(c.number::text, 4, '0'));
    end if;
  end loop;
  perform log_audit('Compra registrada', 'C-' || lpad(c.number::text, 4, '0') || ' · ' || sp.name || ' · '
    || (select sum(qty) || ' u · ' || fmt_price(sum(qty * cost)) from purchase_items where purchase_id = c.id));
  perform touch('products');
  perform touch('purchases');
  return purchase_json(c);
end $$;

create or replace function public.purchase_cancel(p_id text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c purchases;
begin
  perform req('compras.gestionar');
  if coalesce(trim(p_reason), '') = '' then perform api_error(400, 'Escribe por qué se cancela'); end if;
  select * into c from purchases where id = p_id for update;
  if c.id is null then perform api_error(404, 'La compra ya no existe'); end if;
  if c.status <> 'en camino' then perform api_error(409, 'Esa compra ya se cerró'); end if;
  update purchases set status = 'cancelada', closed_at = now(), note = left(trim(note || ' · cancelada: ' || trim(p_reason)), 300) where id = p_id returning * into c;
  perform log_audit('Compra cancelada', 'C-' || lpad(c.number::text, 4, '0') || ' · ' || c.supplier_name || ' · ' || trim(p_reason));
  perform touch('purchases');
  return purchase_json(c);
end $$;

/**
 * Recibir una compra. p = { requestId, purchaseId, reference, note, items: [{ productId, arrived, damaged, damageNote }] }
 * arrived es lo que llegó en total (incluye lo dañado). Lo que no se anota cuenta como que no llegó.
 */
create or replace function public.purchase_receive(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_req text := nullif(trim(coalesce(p ->> 'requestId', '')), '');
  c purchases;
  i purchase_items;
  line jsonb;
  v_arr int;
  v_dmg int;
  v_items jsonb := '[]';
  v_out jsonb;
  r receptions;
begin
  perform req('productos.reponer');
  if v_req is null then perform api_error(400, 'Identificador de operación inválido'); end if;
  select * into c from purchases where id = p ->> 'purchaseId' for update;
  if c.id is null then perform api_error(404, 'La compra ya no existe'); end if;
  select * into r from receptions where request_id = v_req;
  if r.id is not null then return reception_json(r); end if;
  if c.status <> 'en camino' then perform api_error(409, 'Esa compra ya se recibió o se canceló'); end if;
  if c.supplier_id is null then perform api_error(409, 'El proveedor de esa compra ya no existe'); end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p -> 'items', '[]')) x
      where not exists (select 1 from purchase_items k where k.purchase_id = c.id and k.product_id = x ->> 'productId')) then
    perform api_error(400, 'Hay un producto que no está en esa compra');
  end if;
  for i in select * from purchase_items where purchase_id = c.id loop
    line := null;
    select x into line from jsonb_array_elements(coalesce(p -> 'items', '[]')) x where x ->> 'productId' = i.product_id limit 1;
    v_arr := coalesce((line ->> 'arrived')::int, 0);
    v_dmg := coalesce((line ->> 'damaged')::int, 0);
    if v_arr < 0 or v_arr > 9999 or v_dmg < 0 or v_dmg > v_arr then
      perform api_error(400, '«' || i.product_name || '»: los dañados no pueden ser más que los que llegaron');
    end if;
    v_items := v_items || jsonb_build_object('productId', i.product_id, 'ok', v_arr - v_dmg, 'damaged', v_dmg,
      'pending', greatest(0, i.qty - v_arr), 'damageNote', coalesce(line ->> 'damageNote', ''), 'settlePending', false);
  end loop;
  v_out := reception_create(jsonb_build_object('requestId', v_req, 'supplierId', c.supplier_id, 'reference', coalesce(p ->> 'reference', ''),
    'note', coalesce(p ->> 'note', ''), 'request', 'sin definir', 'items', v_items));
  update receptions set purchase_id = c.id where id = v_out ->> 'id';
  update purchases set status = 'recibida', closed_at = now() where id = c.id;
  perform touch('purchases');
  return v_out;
end $$;

revoke all on function public.purchase_json(public.purchases) from public, anon, authenticated;
revoke all on function public.purchases_list(), public.purchases_total(timestamptz, timestamptz), public.purchase_create(jsonb), public.purchase_cancel(text, text), public.purchase_receive(jsonb) from public, anon;
grant execute on function public.purchases_list(), public.purchases_total(timestamptz, timestamptz), public.purchase_create(jsonb), public.purchase_cancel(text, text), public.purchase_receive(jsonb) to authenticated;
