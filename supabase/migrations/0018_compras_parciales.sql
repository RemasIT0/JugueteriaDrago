-- Compras parciales y último costo recibido. Las compras históricas conservan su estado.
alter table public.purchases drop constraint purchases_status_check, add constraint purchases_status_check check (status in ('en camino', 'parcial', 'recibida', 'cancelada'));
alter table public.purchase_items alter column cost drop not null,
  add column arrived int not null default 0, add column damaged int not null default 0,
  add constraint purchase_items_received_check check (damaged >= 0 and arrived >= damaged and arrived <= qty);
create index if not exists receptions_purchase_idx on public.receptions(purchase_id);

create or replace function public.purchase_json(c public.purchases) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', c.id, 'number', c.number, 'supplierId', c.supplier_id, 'supplierName', c.supplier_name, 'note', c.note,
    'status', c.status, 'userName', c.user_name, 'at', c.at, 'closedAt', c.closed_at,
    'receptions', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'number', r.number, 'reference', r.reference, 'at', r.at) order by r.at) from receptions r where r.purchase_id = c.id), '[]'),
    'items', coalesce((select jsonb_agg(jsonb_build_object('productId', i.product_id, 'productName', i.product_name, 'sku', i.sku, 'qty', i.qty,
        'arrived', case when c.status <> 'recibida' or i.arrived > 0 then i.arrived end, 'damaged', case when c.status <> 'recibida' or i.arrived > 0 then i.damaged end,
        'cost', case when can('costos.ver') then i.cost end) order by i.product_name)
      from purchase_items i where i.purchase_id = c.id), '[]'))
$$;

create or replace function public.purchases_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('productos.reponer');
  return coalesce((select jsonb_agg(purchase_json(c) order by (c.status in ('en camino', 'parcial')) desc, c.at desc) from purchases c
    where c.status in ('en camino', 'parcial') or c.id in (select id from purchases where status not in ('en camino', 'parcial') order by at desc limit 100)), '[]');
end $$;

create or replace function public.purchase_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_req text := nullif(trim(coalesce(p ->> 'requestId', '')), '');
  sp suppliers;
  b products;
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
    if v_cost < 0 or v_cost >= 10000000000 or v_cost = 'NaN'::numeric then perform api_error(400, 'El costo debe ser un importe válido'); end if;
    select * into b from products where id = line ->> 'productId' ;
    if b.id is null then perform api_error(404, 'Un producto de la compra ya no existe'); end if;
    if exists (select 1 from purchase_items where purchase_id = c.id and product_id = b.id) then perform api_error(400, '«' || b.name || '» está dos veces'); end if;
    insert into purchase_items (purchase_id, product_id, product_name, sku, qty, cost) values (c.id, b.id, b.name, b.sku, v_qty::int, v_cost);
  end loop;
  perform log_audit('Compra registrada', 'C-' || lpad(c.number::text, 4, '0') || ' · ' || sp.name || ' · '
    || (select sum(qty) || ' u · ' || fmt_price(sum(qty * cost)) from purchase_items where purchase_id = c.id));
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
  if c.status not in ('en camino', 'parcial') then perform api_error(409, 'Esa compra ya se cerró'); end if;
  update purchases set status = 'cancelada', closed_at = now(), note = left(trim(note || ' · cancelada: ' || trim(p_reason)), 300) where id = p_id returning * into c;
  update reception_items i set pending_settled = i.pending, pending_note = 'Saldo cancelado: ' || trim(p_reason)
    from receptions r where r.id = i.reception_id and r.purchase_id = c.id and i.pending > i.pending_settled;
  perform touch('receptions');
  perform log_audit('Compra cancelada', 'C-' || lpad(c.number::text, 4, '0') || ' · ' || c.supplier_name || ' · ' || trim(p_reason));
  perform touch('purchases');
  return purchase_json(c);
end $$;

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
          and not exists (select 1 from purchases pc where pc.id = x.purchase_id and pc.status = 'parcial')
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
  before_product products;
  after_product products;
  v_total_arr int := 0;
  v_reference text := left(trim(coalesce(p ->> 'reference', '')), 60);
begin
  perform req('productos.reponer');
  if v_req is null or length(v_req) > 80 then perform api_error(400, 'Identificador de operación inválido'); end if;
  perform pg_advisory_xact_lock(hashtext('dragotoy_req_' || v_req));
  select * into c from purchases where id = p ->> 'purchaseId' for update;
  if c.id is null then perform api_error(404, 'La compra ya no existe'); end if;
  select * into r from receptions where request_id = v_req;
  if r.id is not null then
    if r.purchase_id is distinct from c.id then perform api_error(409, 'Ese identificador pertenece a otra recepción'); end if;
    return reception_json(r);
  end if;
  if c.status not in ('en camino', 'parcial') then perform api_error(409, 'Esa compra ya se recibió o se canceló'); end if;
  if c.supplier_id is null then perform api_error(409, 'El proveedor de esa compra ya no existe'); end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p -> 'items', '[]')) x
      where not exists (select 1 from purchase_items k where k.purchase_id = c.id and k.product_id = x ->> 'productId')) then
    perform api_error(400, 'Hay un producto que no está en esa compra');
  end if;
  if v_reference <> '' and exists(select 1 from receptions where purchase_id = c.id and reference = v_reference) then
    perform api_error(409, 'Ya se registró este remito para la compra');
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p -> 'items', '[]')) x group by x ->> 'productId' having count(*) > 1) then
    perform api_error(400, 'Hay un producto repetido en la recepción');
  end if;
  for i in select * from purchase_items where purchase_id = c.id order by product_id loop
    line := null;
    select x into line from jsonb_array_elements(coalesce(p -> 'items', '[]')) x where x ->> 'productId' = i.product_id limit 1;
    v_arr := coalesce((line ->> 'arrived')::int, 0);
    v_dmg := coalesce((line ->> 'damaged')::int, 0);
    if v_arr < 0 or v_arr > i.qty - i.arrived or v_dmg < 0 or v_dmg > v_arr then
      perform api_error(400, 'Revisa lo recibido y dañado de «' || i.product_name || '»');
    end if;
    v_total_arr := v_total_arr + v_arr;
    if i.qty = i.arrived then continue; end if;
    v_items := v_items || jsonb_build_object('productId', i.product_id, 'ok', v_arr - v_dmg, 'damaged', v_dmg,
      'pending', i.qty - i.arrived - v_arr, 'damageNote', coalesce(line ->> 'damageNote', ''), 'settlePending', false);
  end loop;
  if v_total_arr = 0 then perform api_error(400, 'Anota al menos una unidad recibida'); end if;
  v_out := reception_create(jsonb_build_object('requestId', v_req, 'supplierId', c.supplier_id, 'reference', coalesce(p ->> 'reference', ''),
    'note', coalesce(p ->> 'note', ''), 'request', 'sin definir', 'items', v_items));
  update receptions set purchase_id = c.id where id = v_out ->> 'id' returning * into r;
  update reception_items ri set pending_settled = ri.pending, pending_note = 'Saldo actualizado en R-' || lpad(r.number::text, 4, '0')
    from receptions previous where previous.id = ri.reception_id and previous.purchase_id = c.id and previous.id <> r.id and ri.pending > ri.pending_settled;
  for line in select * from jsonb_array_elements(v_items) loop
    v_arr := (line ->> 'ok')::int;
    v_dmg := (line ->> 'damaged')::int;
    update purchase_items set arrived = arrived + v_arr + v_dmg, damaged = damaged + v_dmg
      where purchase_id = c.id and product_id = line ->> 'productId' returning * into i;
    update supplier_claims set unit_cost = i.cost where reception_id = r.id and product_id = i.product_id;
    if v_arr > 0 and i.cost is not null then
      select * into before_product from products where id = i.product_id for update;
      if i.cost is distinct from before_product.cost then
        update products set cost = i.cost, updated_at = clock_timestamp() where id = i.product_id returning * into after_product;
        perform log_price_change(before_product, after_product, 'Recepción R-' || lpad(r.number::text, 4, '0'));
      end if;
    end if;
  end loop;
  if exists (select 1 from purchase_items where purchase_id = c.id and arrived < qty) then
    update purchases set status = 'parcial', closed_at = null where id = c.id;
  else
    update purchases set status = 'recibida', closed_at = r.at where id = c.id;
  end if;
  perform touch('purchases');
  return reception_json(r);
end $$;

create or replace function public.reception_json(r public.receptions) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', r.id, 'purchaseId', r.purchase_id, 'number', r.number, 'supplierId', r.supplier_id, 'supplierName', r.supplier_name, 'reference', r.reference,
    'note', r.note, 'userName', r.user_name, 'at', r.at,
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'productId', i.product_id, 'productName', i.product_name, 'sku', i.sku,
        'ok', i.ok, 'damaged', i.damaged, 'pending', i.pending, 'pendingSettled', i.pending_settled, 'pendingNote', i.pending_note,
        'damageNote', i.damage_note, 'claimId', i.claim_id) order by i.id)
      from reception_items i where i.reception_id = r.id), '[]'))
$$;

create or replace function public.reception_pending(p_supplier text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('inventario.ver');
  return coalesce((select jsonb_agg(jsonb_build_object('itemId', i.id, 'receptionId', r.id, 'purchaseId', r.purchase_id, 'receptionNumber', r.number, 'reference', r.reference,
      'supplierId', r.supplier_id, 'supplierName', r.supplier_name, 'productId', i.product_id, 'productName', i.product_name,
      'qty', i.pending - i.pending_settled, 'at', r.at) order by r.at)
    from reception_items i join receptions r on r.id = i.reception_id
    where i.pending > i.pending_settled and (p_supplier is null or r.supplier_id = p_supplier)), '[]');
end $$;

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
  if exists (select 1 from receptions r join purchases c on c.id = r.purchase_id where r.id = i.reception_id and c.status = 'parcial') then
    perform api_error(409, 'Resuelve el faltante desde Compras.');
  end if;
  if i.pending <= i.pending_settled then perform api_error(409, 'Ese faltante ya estaba resuelto'); end if;
  select * into r from receptions where id = i.reception_id;
  perform log_audit('Faltante dado por perdido', 'R-' || lpad(r.number::text, 4, '0') || ' · ' || r.supplier_name || ' · '
    || (i.pending - i.pending_settled) || '× ' || i.product_name || ' · ' || trim(p_note));
  update reception_items set pending_settled = pending, pending_note = trim(pending_note || ' · no llega: ' || trim(p_note)) where id = p_item;
  perform touch('receptions');
  return reception_json(r);
end $$;
