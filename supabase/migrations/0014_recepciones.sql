-- 0014 · Recepción de mercadería (con dañados y faltantes) y compras por proveedor
--
--   receptions        una entrega de un proveedor: número R-0001, remito, quién la recibió, cuándo y observaciones.
--   reception_items   por producto: unidades que llegaron bien (entran al stock), dañadas (reclamo al proveedor,
--                     NUNCA al stock vendible) y faltantes (quedan pendientes hasta que lleguen o se den por perdidas).
--   supplier_claims   (0012) se vincula con la recepción que lo originó o con la devolución de un cliente.
--
-- Reglas en la base:
--   · todo o nada: stock, movimientos, reclamos y la recepción se guardan en una sola transacción;
--   · la misma recepción enviada dos veces (reintento, doble clic) devuelve la ya guardada, sin duplicar stock;
--   · un dañado necesita el detalle del daño; una recepción necesita proveedor;
--   · registra quien puede reponer stock (dueño y repositor); dar por perdido un faltante, solo el dueño.
-- Requiere 0012 aplicada antes. No borra ni cambia datos existentes. NO aplicada en producción.

create table if not exists public.receptions (
  id text primary key,
  number int not null,
  supplier_id text references public.suppliers (id) on delete set null,
  supplier_name text not null,
  reference text not null default '',
  note text not null default '',
  user_id uuid,
  user_name text not null,
  at timestamptz not null default now(),
  request_id text unique
);
create index if not exists receptions_supplier_idx on public.receptions (supplier_id, at desc);

create table if not exists public.reception_items (
  id bigserial primary key,
  reception_id text not null references public.receptions (id),
  product_id text not null,
  product_name text not null,
  sku text not null default '',
  ok int not null default 0 check (ok >= 0),
  damaged int not null default 0 check (damaged >= 0),
  pending int not null default 0 check (pending >= 0),
  -- Cuántos de los faltantes ya llegaron (en una recepción posterior) o se dieron por perdidos.
  pending_settled int not null default 0 check (pending_settled >= 0 and pending_settled <= pending),
  pending_note text not null default '',
  damage_note text not null default '',
  claim_id text references public.supplier_claims (id)
);
create index if not exists reception_items_product_idx on public.reception_items (product_id);
create index if not exists reception_items_reception_idx on public.reception_items (reception_id);

alter table public.supplier_claims add column if not exists reception_id text references public.receptions (id);
-- Devolución de un cliente que originó el reclamo (nota de crédito).
alter table public.supplier_claims add column if not exists credit_sale_id text;

alter table public.receptions enable row level security;
alter table public.reception_items enable row level security;

-- ── Lectura ────────────────────────────────────────────────────────────────────
/** Reclamo con su origen: la recepción donde llegó dañado o la devolución del cliente. */
create or replace function public.claim_json(c public.supplier_claims) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', c.id, 'supplierId', c.supplier_id, 'supplierName', c.supplier_name, 'productId', c.product_id, 'productName', c.product_name,
    'qty', c.qty, 'unitCost', case when can('costos.ver') then c.unit_cost end, 'request', c.request, 'note', c.note,
    'stockDiscounted', c.stock_discounted, 'status', c.status, 'resolution', c.resolution, 'createdAt', c.created_at,
    'userName', c.user_name, 'resolvedAt', c.resolved_at, 'resolvedByName', c.resolved_by_name,
    'receptionId', c.reception_id, 'creditSaleId', c.credit_sale_id)
$$;

create or replace function public.reception_json(r public.receptions) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', r.id, 'number', r.number, 'supplierId', r.supplier_id, 'supplierName', r.supplier_name, 'reference', r.reference,
    'note', r.note, 'userName', r.user_name, 'at', r.at,
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'productId', i.product_id, 'productName', i.product_name, 'sku', i.sku,
        'ok', i.ok, 'damaged', i.damaged, 'pending', i.pending, 'pendingSettled', i.pending_settled, 'pendingNote', i.pending_note,
        'damageNote', i.damage_note, 'claimId', i.claim_id) order by i.id)
      from reception_items i where i.reception_id = r.id), '[]'))
$$;

/** Recepciones recientes, de un proveedor o de un producto (las últimas 100). */
create or replace function public.receptions_list(p_supplier text default null, p_product text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('proveedores.ver');
  return coalesce((select jsonb_agg(reception_json(r) order by r.at desc) from (
    select * from receptions r
    where (p_supplier is null or r.supplier_id = p_supplier)
      and (p_product is null or exists (select 1 from reception_items i where i.reception_id = r.id and i.product_id = p_product))
    order by r.at desc limit 100) r), '[]');
end $$;

/** Mercadería que falta recibir (faltantes de recepciones anteriores todavía no resueltos). */
create or replace function public.reception_pending(p_supplier text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('inventario.ver');
  return coalesce((select jsonb_agg(jsonb_build_object('itemId', i.id, 'receptionId', r.id, 'receptionNumber', r.number, 'reference', r.reference,
      'supplierId', r.supplier_id, 'supplierName', r.supplier_name, 'productId', i.product_id, 'productName', i.product_name,
      'qty', i.pending - i.pending_settled, 'at', r.at) order by r.at)
    from reception_items i join receptions r on r.id = i.reception_id
    where i.pending > i.pending_settled and (p_supplier is null or r.supplier_id = p_supplier)), '[]');
end $$;

-- ── Registrar una recepción ────────────────────────────────────────────────────
/**
 * p = { requestId, supplierId, reference, note, request ('cambio'|'reembolso'),
 *       items: [{ productId, ok, damaged, pending, damageNote, settlePending }] }
 * settlePending: lo que llega ahora completa faltantes anteriores de ese proveedor y producto (los más viejos primero).
 */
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
  if v_request not in ('cambio', 'reembolso') then perform api_error(400, 'Elige si pides cambio o reembolso por lo dañado'); end if;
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

/** Dar por perdido un faltante que ya no va a llegar (solo el dueño). Queda registrado. */
create or replace function public.reception_pending_cancel(p_item bigint, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  i reception_items;
  r receptions;
begin
  perform req('proveedores.gestionar');
  if coalesce(trim(p_note), '') = '' then perform api_error(400, 'Escribe por qué ya no llega'); end if;
  select * into i from reception_items where id = p_item for update;
  if i.id is null then perform api_error(404, 'Ese faltante ya no existe'); end if;
  if i.pending <= i.pending_settled then perform api_error(409, 'Ese faltante ya estaba resuelto'); end if;
  select * into r from receptions where id = i.reception_id;
  perform log_audit('Faltante dado por perdido', 'R-' || lpad(r.number::text, 4, '0') || ' · ' || r.supplier_name || ' · '
    || (i.pending - i.pending_settled) || '× ' || i.product_name || ' · ' || trim(p_note));
  update reception_items set pending_settled = pending, pending_note = trim(pending_note || ' · no llega: ' || trim(p_note)) where id = p_item;
  perform touch('receptions');
  return reception_json(r);
end $$;

-- ── Compras por proveedor, atribuidas por recepciones ──────────────────────────
/**
 * Por producto del proveedor (asignado al producto o recibido de él): unidades recibidas bien en sus recepciones,
 * dañadas (recepciones y reclamos), faltantes pendientes, alta inicial (stock con el que se cargó el producto),
 * vendidas, en stock, mínimo y última entrega.
 */
create or replace function public.supplier_purchases(p_supplier text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('proveedores.ver');
  return coalesce((select jsonb_agg(x order by x ->> 'name') from (
    select jsonb_build_object(
      'productId', pr.id, 'sku', pr.sku, 'name', pr.name, 'stock', pr.stock, 'minStock', pr.min_stock,
      'cost', case when can('costos.ver') then pr.cost end,
      'received', coalesce((select sum(i.ok) from reception_items i join receptions r on r.id = i.reception_id where r.supplier_id = p_supplier and i.product_id = pr.id), 0),
      'initial', case when pr.supplier_id = p_supplier then coalesce((select sum(m.delta) from movements m where m.product_id = pr.id and m.reason = 'alta'), 0) else 0 end,
      'pending', coalesce((select sum(i.pending - i.pending_settled) from reception_items i join receptions r on r.id = i.reception_id where r.supplier_id = p_supplier and i.product_id = pr.id), 0),
      'sold', coalesce((select -sum(m.delta) from movements m where m.product_id = pr.id and m.reason = 'venta'), 0),
      'damaged', coalesce((select sum(c.qty) from supplier_claims c where c.product_id = pr.id and c.supplier_id = p_supplier), 0),
      'lastIn', (select max(r.at) from reception_items i join receptions r on r.id = i.reception_id where r.supplier_id = p_supplier and i.product_id = pr.id)) x
    from products pr
    where pr.supplier_id = p_supplier
       or exists (select 1 from reception_items i join receptions r on r.id = i.reception_id where r.supplier_id = p_supplier and i.product_id = pr.id)) t), '[]');
end $$;

-- ── Promociones: no nacer vencidas (M14) ───────────────────────────────────────
/** Misma validación de siempre, más: una promoción nueva no puede tener la fecha de fin ya pasada. */
create or replace function public.validate_discount(d jsonb) returns void
language plpgsql stable as $$
begin
  if coalesce(trim(d ->> 'name'), '') = '' then perform public.api_error(400, 'Ponle un nombre al descuento'); end if;
  if not ((d ->> 'percent')::numeric > 0 and (d ->> 'percent')::numeric <= 90) then perform public.api_error(400, 'El porcentaje debe estar entre 1 y 90'); end if;
  if d ->> 'kind' = 'cupon' and coalesce(d ->> 'code', '') !~* '^[A-Z0-9-]{3,20}$' then perform public.api_error(400, 'El código del cupón: 3 a 20 letras o números, sin espacios'); end if;
  if d ->> 'kind' = 'producto' and jsonb_typeof(d -> 'targetIds') = 'array' and jsonb_array_length(d -> 'targetIds') = 0 then perform public.api_error(400, 'Elige al menos un producto'); end if;
  if d ->> 'kind' <> 'cupon' and coalesce(d ->> 'targetId', '') = '' then perform public.api_error(400, 'Elige a qué aplica el descuento'); end if;
  if d ->> 'startsAt' is not null and d ->> 'endsAt' is not null and (d ->> 'startsAt')::timestamptz > (d ->> 'endsAt')::timestamptz then
    perform public.api_error(400, 'La fecha de fin es anterior a la de inicio');
  end if;
  -- Al crear (sin createdAt todavía): una fecha de fin pasada daría una promoción que nace vencida.
  if d ->> 'createdAt' is null and d ->> 'endsAt' is not null and (d ->> 'endsAt')::timestamptz < now() then
    perform public.api_error(400, 'La fecha de fin ya pasó: la promoción nacería vencida');
  end if;
end $$;

-- ── Devoluciones fuera de plazo (M15) ──────────────────────────────────────────
/**
 * Ventas para cambio o devolución: las de los últimos 180 días; el dueño también ve las más viejas (hasta 3 años)
 * marcadas como fuera de plazo, para autorizarlas como excepción.
 */
create or replace function public.sales_for_return(p_q text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_q text := lower(trim(coalesce(p_q, '')));
  v_digits text := regexp_replace(coalesce(p_q, ''), '\D', '', 'g');
  v_from interval := case when can('devoluciones.excepcion') then interval '3 years' else interval '180 days' end;
begin
  perform req('ventas.devolver');
  if v_digits = '' and length(v_q) < 2 then return '[]'; end if;
  return coalesce((select jsonb_agg(sale_json_safe(s) || jsonb_build_object('returned', returned_qty(s.id), 'outOfWindow', s.at < now() - interval '180 days') order by s.at desc) from (
    select * from sales s
    where s.status = 'completada' and s.credit_for is null and s.at > now() - v_from
      and ((v_digits <> '' and (s.number = nullif(ltrim(right(v_digits, 8), '0'), '')::int or s.customer ->> 'doc' = v_digits
              or s.reservation_code = nullif(ltrim(v_digits, '0'), '')::int))
        or lower(s.customer ->> 'name') like '%' || v_q || '%')
    order by s.at desc limit 10) s), '[]');
end $$;

revoke all on function public.reception_json(public.receptions) from public, anon, authenticated;
revoke all on function public.receptions_list(text, text), public.reception_pending(text), public.reception_create(jsonb), public.reception_pending_cancel(bigint, text) from public, anon;
grant execute on function public.receptions_list(text, text), public.reception_pending(text), public.reception_create(jsonb), public.reception_pending_cancel(bigint, text) to authenticated;
