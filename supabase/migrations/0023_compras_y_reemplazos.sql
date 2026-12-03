-- 0023 · Compras y reemplazos, de punta a punta
--
--   expected_on                fecha en que se espera la entrega (opcional)
--   purchase_update            corregir una compra mientras no llegó nada
--   purchase_cancel / _total   al cancelar el saldo, lo que ya llegó se sigue contando como comprado
--   purchase_receive           puede aceptar unidades de más: quedan en la misma compra
--   supplier_claim_resolve     un cambio incompleto deja pendiente lo que falta
--   supplier_claim_request     el dueño decide qué pedir (cambio o reembolso)
--   supplier_claim_receive     el repositor recibe los reemplazos de un cambio pedido
-- Requiere 0018 y 0015. No borra datos. Se puede aplicar más de una vez.

alter table public.purchases add column if not exists expected_on date;

create or replace function public.purchase_json(c public.purchases) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', c.id, 'number', c.number, 'supplierId', c.supplier_id, 'supplierName', c.supplier_name, 'note', c.note,
    'status', c.status, 'userName', c.user_name, 'at', c.at, 'closedAt', c.closed_at, 'expectedOn', c.expected_on,
    'receptions', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'number', r.number, 'reference', r.reference, 'at', r.at) order by r.at) from receptions r where r.purchase_id = c.id), '[]'),
    'items', coalesce((select jsonb_agg(jsonb_build_object('productId', i.product_id, 'productName', i.product_name, 'sku', i.sku, 'qty', i.qty,
        'arrived', case when c.status <> 'recibida' or i.arrived > 0 then i.arrived end, 'damaged', case when c.status <> 'recibida' or i.arrived > 0 then i.damaged end,
        'cost', case when can('costos.ver') then i.cost end) order by i.product_name)
      from purchase_items i where i.purchase_id = c.id), '[]'))
$$;

create or replace function public.purchases_total(p_from timestamptz, p_to timestamptz) returns numeric
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('costos.ver');
  -- Abierta: lo pedido. Cerrada: lo que llegó (las recibidas antes de 0018 no lo anotaban: vale lo pedido).
  return coalesce((select sum(case when c.status in ('en camino', 'parcial') then i.qty
      when c.status = 'recibida' and not exists (select 1 from purchase_items k where k.purchase_id = c.id and k.arrived > 0) then i.qty
      else i.arrived end * i.cost)
    from purchases c join purchase_items i on i.purchase_id = c.id
    where c.at >= p_from and c.at < p_to), 0);
end $$;

create or replace function public.purchase_items_set(p_purchase text, p_items jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  b products;
  line jsonb;
  v_qty numeric;
  v_cost numeric;
begin
  for line in select * from jsonb_array_elements(coalesce(p_items, '[]')) loop
    v_qty := (line ->> 'qty')::numeric;
    v_cost := round((line ->> 'cost')::numeric, 2);
    if v_qty is null or v_qty <> trunc(v_qty) or v_qty < 1 or v_qty > 9999 then perform api_error(400, 'Las cantidades van de 1 a 9.999'); end if;
    if v_cost < 0 or v_cost >= 10000000000 or v_cost = 'NaN'::numeric then perform api_error(400, 'El costo debe ser un importe válido'); end if;
    select * into b from products where id = line ->> 'productId' ;
    if b.id is null then perform api_error(404, 'Un producto de la compra ya no existe'); end if;
    if exists (select 1 from purchase_items where purchase_id = p_purchase and product_id = b.id) then perform api_error(400, '«' || b.name || '» está dos veces'); end if;
    insert into purchase_items (purchase_id, product_id, product_name, sku, qty, cost) values (p_purchase, b.id, b.name, b.sku, v_qty::int, v_cost);
  end loop;
end $$;

create or replace function public.purchase_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_req text := nullif(trim(coalesce(p ->> 'requestId', '')), '');
  sp suppliers;
  c purchases;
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
  insert into purchases (id, number, supplier_id, supplier_name, note, user_id, user_name, request_id, expected_on)
  values (new_id('com'), coalesce((select max(number) from purchases), 0) + 1, sp.id, sp.name, left(trim(coalesce(p ->> 'note', '')), 300),
    auth.uid(), coalesce((select name from profiles where id = auth.uid()), 'Usuario'), v_req, nullif(p ->> 'expectedOn', '')::date)
  returning * into c;
  perform purchase_items_set(c.id, p -> 'items');
  perform log_audit('Compra registrada', 'C-' || lpad(c.number::text, 4, '0') || ' · ' || sp.name || ' · '
    || (select sum(qty) || ' u · ' || coalesce(fmt_price(sum(qty * cost)), 'sin costos') from purchase_items where purchase_id = c.id));
  perform touch('purchases');
  return purchase_json(c);
end $$;

/** p = { purchaseId, note, expectedOn, items } · solo mientras no llegó nada. */
create or replace function public.purchase_update(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c purchases;
begin
  perform req('compras.gestionar');
  select * into c from purchases where id = p ->> 'purchaseId' for update;
  if c.id is null then perform api_error(404, 'La compra ya no existe'); end if;
  if c.status <> 'en camino' then perform api_error(409, 'Esa compra ya empezó a recibirse o se cerró: no se puede cambiar'); end if;
  if jsonb_array_length(coalesce(p -> 'items', '[]')) = 0 then perform api_error(400, 'Agrega al menos un producto'); end if;
  delete from purchase_items where purchase_id = c.id;
  perform purchase_items_set(c.id, p -> 'items');
  update purchases set note = left(trim(coalesce(p ->> 'note', '')), 300), expected_on = nullif(p ->> 'expectedOn', '')::date
    where id = c.id returning * into c;
  perform log_audit('Compra modificada', 'C-' || lpad(c.number::text, 4, '0') || ' · ' || c.supplier_name);
  perform touch('purchases');
  return purchase_json(c);
end $$;

create or replace function public.purchase_cancel(p_id text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c purchases;
  v_some boolean;
begin
  perform req('compras.gestionar');
  if coalesce(trim(p_reason), '') = '' then perform api_error(400, 'Escribe por qué se cancela'); end if;
  select * into c from purchases where id = p_id for update;
  if c.id is null then perform api_error(404, 'La compra ya no existe'); end if;
  if c.status not in ('en camino', 'parcial') then perform api_error(409, 'Esa compra ya se cerró'); end if;
  -- Si ya llegó algo, lo recibido se sigue contando como comprado: solo se cierra el saldo.
  v_some := exists (select 1 from purchase_items where purchase_id = c.id and arrived > 0);
  update purchases set status = case when v_some then 'recibida' else 'cancelada' end, closed_at = now(),
    note = left(trim(both ' ·' from note || case when v_some then ' · saldo cancelado: ' else ' · cancelada: ' end || trim(p_reason)), 300)
    where id = p_id returning * into c;
  update reception_items i set pending_settled = i.pending, pending_note = 'Saldo cancelado: ' || trim(p_reason)
    from receptions r where r.id = i.reception_id and r.purchase_id = c.id and i.pending > i.pending_settled;
  perform touch('receptions');
  perform log_audit(case when v_some then 'Saldo de compra cancelado' else 'Compra cancelada' end, 'C-' || lpad(c.number::text, 4, '0') || ' · ' || c.supplier_name || ' · ' || trim(p_reason));
  perform touch('purchases');
  return purchase_json(c);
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
  v_extra text;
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
  -- Llegó de más y se aceptó: la compra pasa a lo que realmente vino (así lo ve y lo paga el dueño), con el detalle en la nota.
  if coalesce((p ->> 'acceptExtra')::boolean, false) then
    select string_agg((i2.arrived + (x ->> 'arrived')::int - i2.qty) || '× ' || i2.product_name, ', ') into v_extra
      from purchase_items i2 join jsonb_array_elements(coalesce(p -> 'items', '[]')) x on x ->> 'productId' = i2.product_id
      where i2.purchase_id = c.id and i2.arrived + (x ->> 'arrived')::int > i2.qty;
    if v_extra is not null then
      if exists (select 1 from purchase_items i2 join jsonb_array_elements(p -> 'items') x on x ->> 'productId' = i2.product_id
          where i2.purchase_id = c.id and i2.arrived + (x ->> 'arrived')::int > 9999) then
        perform api_error(400, 'Las cantidades van de 1 a 9.999');
      end if;
      update purchase_items i2 set qty = i2.arrived + (x ->> 'arrived')::int
        from jsonb_array_elements(p -> 'items') x
        where i2.purchase_id = c.id and x ->> 'productId' = i2.product_id and i2.arrived + (x ->> 'arrived')::int > i2.qty;
      update purchases set note = left(trim(both ' ·' from note || ' · llegaron de más: ' || v_extra), 300) where id = c.id;
      perform log_audit('Compra con unidades de más', 'C-' || lpad(c.number::text, 4, '0') || ' · ' || c.supplier_name || ' · ' || v_extra);
    end if;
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

/** Cierra un reclamo pendiente. Interna: los permisos los revisa quien la llama. */
create or replace function public.supplier_claim_close(p_id text, p_status text, p_resolution text, p_restock int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c supplier_claims;
  v_n int := coalesce(p_restock, 0);
begin
  if p_status is null or p_status not in ('resuelto', 'rechazado') then perform api_error(400, 'Estado inválido'); end if;
  select * into c from supplier_claims where id = p_id for update;
  if c.id is null then perform api_error(404, 'El reclamo ya no existe'); end if;
  if c.status <> 'pendiente' then perform api_error(409, 'Ese reclamo ya estaba cerrado'); end if;
  if v_n < 0 or v_n > c.qty or (v_n > 0 and p_status <> 'resuelto') then
    perform api_error(400, 'Pueden entrar al stock entre 0 y ' || c.qty || ' unidades');
  end if;
  if v_n > 0 then
    update products set stock = stock + v_n, updated_at = now() where id = c.product_id;
    if not found then perform api_error(404, 'El producto ya no existe: no se puede sumar al stock'); end if;
    insert into movements (product_id, delta, reason, user_id, note)
    values (c.product_id, v_n, 'ingreso', auth.uid()::text, 'Cambio de ' || c.supplier_name || ' por dañados');
    perform touch('products');
  end if;
  -- Llegó solo una parte del cambio: lo que falta sigue pendiente en un reclamo aparte.
  if v_n > 0 and v_n < c.qty then
    insert into supplier_claims (id, supplier_id, supplier_name, product_id, product_name, qty, unit_cost, request, note, stock_discounted, created_at, user_id, user_name, reception_id, credit_sale_id)
    values (new_id('rcl'), c.supplier_id, c.supplier_name, c.product_id, c.product_name, c.qty - v_n, c.unit_cost, 'cambio', c.note, c.stock_discounted, c.created_at, c.user_id, c.user_name, c.reception_id, c.credit_sale_id);
    c.qty := v_n;
  end if;
  update supplier_claims set status = p_status, qty = c.qty, resolution = left(trim(coalesce(p_resolution, '')), 300), resolved_at = now(),
    resolved_by_name = coalesce((select name from profiles where id = auth.uid()), 'Usuario')
  where id = p_id returning * into c;
  perform log_audit('Reclamo ' || p_status, c.supplier_name || ' · ' || c.qty || '× ' || c.product_name
    || case when c.resolution <> '' then ' · ' || c.resolution else '' end);
  perform touch('supplierClaims');
  return claim_json(c);
end $$;

create or replace function public.supplier_claim_resolve(p_id text, p_status text, p_resolution text default '', p_restock int default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform req('proveedores.gestionar');
  return supplier_claim_close(p_id, p_status, p_resolution, p_restock);
end $$;

create or replace function public.supplier_claim_request(p_id text, p_request text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c supplier_claims;
begin
  perform req('proveedores.gestionar');
  if p_request is null or p_request not in ('cambio', 'reembolso') then perform api_error(400, 'Elige si pides reembolso o cambio'); end if;
  select * into c from supplier_claims where id = p_id for update;
  if c.id is null then perform api_error(404, 'El reclamo ya no existe'); end if;
  if c.status <> 'pendiente' then perform api_error(409, 'Ese reclamo ya estaba cerrado'); end if;
  update supplier_claims set request = p_request where id = p_id returning * into c;
  perform log_audit('Reclamo a proveedor', c.supplier_name || ' · ' || c.qty || '× ' || c.product_name || ' · pide ' || p_request);
  perform touch('supplierClaims');
  return claim_json(c);
end $$;

create or replace function public.supplier_claim_receive(p_id text, p_units int) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform req('productos.reponer');
  if coalesce(p_units, 0) < 1 then perform api_error(400, 'Anota al menos una unidad'); end if;
  -- El bloqueo evita que el dueño cambie el pedido entre esta revisión y el cierre.
  if not exists (select 1 from supplier_claims where id = p_id and (request = 'cambio' or status <> 'pendiente') for update) then
    perform api_error(409, 'Ese reclamo no espera un cambio');
  end if;
  return supplier_claim_close(p_id, 'resuelto', 'Cambio: entraron ' || p_units || ' al stock', p_units);
end $$;

revoke all on function public.purchase_items_set(text, jsonb), public.supplier_claim_close(text, text, text, int) from public, anon, authenticated;
revoke all on function public.purchase_update(jsonb), public.supplier_claim_request(text, text), public.supplier_claim_receive(text, int) from public, anon;
grant execute on function public.purchase_update(jsonb), public.supplier_claim_request(text, text), public.supplier_claim_receive(text, int) to authenticated;
