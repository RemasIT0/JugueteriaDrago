-- 0025 · Controles, segunda parte
--
--   dañados          se apartan del stock al informarlos, enlazados a su reclamo; si el dueño los rechaza, vuelven y el reclamo se cierra
--   exchange         el límite cuenta la plata que salió de verdad (no el valor de lo cambiado) y también se suma por turno
--   cupones          tope de usos opcional; queda en Actividad quién lo aplicó en el mostrador
--   cierre a ciegas  también sin cajas; las ventas ajenas no se listan sin el número del ticket
--   recuentos        volver a contar cierra el pedido de revisión
--   contraseñas      el Admin no cambia la de un dueño que usó el sistema en los últimos 3 días
-- Requiere 0024. No borra datos. Se puede aplicar más de una vez.

alter table public.stock_adjustment_requests add column if not exists claim_id text;
alter table public.sales add column if not exists refund_authorized boolean not null default false;
alter table public.discounts add column if not exists max_uses int check (max_uses > 0);

-- Dañados ------------------------------------------------------------------------
create or replace function public.stock_request_json(r public.stock_adjustment_requests) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', r.id, 'productId', r.product_id, 'productName', r.product_name, 'authorId', r.author_id, 'authorName', r.author_name,
    'counted', r.counted, 'observedStock', r.observed_stock, 'reason', r.reason, 'status', r.status, 'createdAt', r.created_at,
    'resolvedAt', r.resolved_at, 'resolvedBy', r.resolved_by, 'resolution', r.resolution, 'claimId', r.claim_id)
$$;

create or replace function public.supplier_claim_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_qty int := (p ->> 'qty')::int;
  v_req text := p ->> 'request';
  v_disc boolean := coalesce((p ->> 'discountStock')::boolean, false);
  sp suppliers;
  pr products;
  c supplier_claims;
  v_user text := coalesce((select name from profiles where id = auth.uid()), 'Usuario');
begin
  perform req('productos.reponer');
  -- Qué pedir lo decide el dueño; el repositor informa.
  if not can('proveedores.gestionar') then v_req := 'sin definir'; end if;
  select * into sp from suppliers where id = p ->> 'supplierId';
  if sp.id is null then perform api_error(404, 'El proveedor ya no existe'); end if;
  select * into pr from products where id = p ->> 'productId' for update;
  if pr.id is null then perform api_error(404, 'El producto ya no existe'); end if;
  if v_qty is null or v_qty <= 0 then perform api_error(400, 'La cantidad dañada tiene que ser un número entero mayor a 0'); end if;
  if v_req not in ('reembolso', 'cambio', 'sin definir') then perform api_error(400, 'Elige si pides reembolso o cambio'); end if;
  if v_disc then
    if pr.stock < v_qty then perform api_error(409, 'Solo hay ' || pr.stock || ' en stock de ' || pr.name || ': no se pueden descontar ' || v_qty); end if;
    -- Se apartan al momento para que no se vendan.
    update products set stock = stock - v_qty, updated_at = now() where id = pr.id;
    insert into movements (product_id, delta, reason, user_id, note)
    values (pr.id, -v_qty, 'ajuste', auth.uid()::text, 'Llegó dañado · reclamo a ' || sp.name);
    perform touch('products');
  end if;
  insert into supplier_claims (id, supplier_id, supplier_name, product_id, product_name, qty, unit_cost, request, note, stock_discounted, user_id, user_name)
  values (new_id('rcl'), sp.id, sp.name, pr.id, pr.name, v_qty, pr.cost, v_req, left(trim(coalesce(p ->> 'note', '')), 300), v_disc, auth.uid(), v_user)
  returning * into c;
  -- Quien no ajusta stock necesita la confirmación del dueño: si la rechaza, las unidades vuelven.
  if v_disc and not can('stock.ajustar') then
    insert into stock_adjustment_requests (id, product_id, product_name, author_id, author_name, counted, observed_stock, stock_version, reason, claim_id)
    values (new_id('dmg'), pr.id, pr.name, auth.uid(), v_user, pr.stock - v_qty, pr.stock, pr.stock_version, left('Dañados · reclamo a ' || sp.name || ' · ' || trim(coalesce(p ->> 'note', '')), 300), c.id);
    perform touch('stockRequests');
  end if;
  perform log_audit('Reclamo a proveedor', sp.name || ' · ' || v_qty || '× ' || pr.name || ' dañado · pide ' || v_req || case when v_disc then ' · descontado del stock' else '' end);
  perform touch('supplierClaims');
  return claim_json(c);
end $$;

/** Cerrar el reclamo confirma el daño: la solicitud enlazada no queda pendiente. */
create or replace function public.claim_closes_request() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'pendiente' and new.status <> 'pendiente' then
    update stock_adjustment_requests set status = 'aprobada', resolved_at = clock_timestamp(), resolved_by = new.resolved_by_name, resolution = 'Reclamo cerrado'
    where claim_id = new.id and status = 'pendiente';
    if found then perform touch('stockRequests'); end if;
  end if;
  return new;
end $$;
drop trigger if exists supplier_claims_close_request on public.supplier_claims;
create trigger supplier_claims_close_request after update of status on public.supplier_claims for each row execute function public.claim_closes_request();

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
  if r.claim_id is not null then
    -- Dañados ya apartados: aprobar confirma; rechazar devuelve las unidades y cierra el reclamo.
    if p_status = 'revisión' then perform api_error(400, 'Los dañados se aprueban o se rechazan.'); end if;
    if p_status = 'rechazada' then
      update stock_adjustment_requests set status = 'rechazada' where id = p_id;
      update products set stock = stock + r.observed_stock - r.counted, updated_at = clock_timestamp() where id = r.product_id;
      if found then
        insert into movements (product_id, delta, reason, user_id, note)
          values (r.product_id, r.observed_stock - r.counted, 'ajuste', auth.uid()::text, 'No estaba dañado · vuelve al stock');
      end if;
      update supplier_claims set status = 'rechazado', resolution = left('El dueño no confirmó el daño: ' || v_note, 300), stock_discounted = false, resolved_at = now(),
        resolved_by_name = (select name from profiles where id = auth.uid()) where id = r.claim_id and status = 'pendiente';
      perform touch('products');
      perform touch('supplierClaims');
    end if;
  elsif p_status = 'aprobada' then
    select * into pr from products where id = r.product_id for update;
    -- Vender mientras espera no cambia la diferencia encontrada. Un ingreso u otro ajuste sí: hay que contar de nuevo.
    if pr.id is null or pr.stock + r.counted - r.observed_stock < 0 or (r.id not like 'dmg%' and exists (
        select 1 from movements m where m.product_id = r.product_id and m.reason <> 'venta' and m.date > r.created_at)) then
      perform api_error(409, 'El stock cambió desde el recuento. Solicita una nueva revisión.');
    end if;
    if r.observed_stock <> r.counted then
      update products set stock = stock + r.counted - r.observed_stock, updated_at = clock_timestamp() where id = pr.id;
      insert into movements (product_id, delta, reason, user_id, note)
        values (pr.id, r.counted - r.observed_stock, 'ajuste', auth.uid()::text, 'Solicitud ' || r.id || ' · ' || r.reason);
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
  -- Volver a contar responde el pedido de revisión.
  update stock_adjustment_requests set status = 'rechazada', resolution = left(coalesce(resolution || ' · ', '') || 'Se volvió a contar', 300)
  where product_id = pr.id and status = 'revisión';
  perform log_audit('Solicitud de ajuste', pr.name || ' · ' || v_reason);
  perform touch('stockRequests');
  return stock_request_json(r);
end $$;

update public.stock_adjustment_requests r set status = 'rechazada', resolution = left(coalesce(resolution || ' · ', '') || 'Se volvió a contar', 300)
where status = 'revisión' and exists (select 1 from public.stock_adjustment_requests n where n.product_id = r.product_id and n.claim_id is null and n.created_at > coalesce(r.resolved_at, r.created_at));

-- Devoluciones -------------------------------------------------------------------
/** Plata que salió con una nota de crédito: lo devuelto menos lo que se llevó a cambio. */
create or replace function public.credit_cash_out(c public.sales) returns numeric
language sql stable set search_path = public as $$
  select greatest(0, -c.total - coalesce((select v.total from sales v where v.request_id = c.request_id || ':venta'), 0))
$$;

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
  v_sess register_sessions;
  v_cond text;
  v_exception boolean := false;
  v_sup text;
  v_claims int := 0;
  pr products;
  v_net numeric;
  v_parts jsonb;
  v_new_sale sales;
  v_authorization team_requests;
  v_limit numeric := (select approval_limit from settings where id = 1);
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
  -- Motivo breve obligatorio: queda en la nota de crédito y en Actividad.
  if coalesce(trim(p ->> 'reason'), '') = '' then perform api_error(400, 'Escribe el motivo de la devolución'); end if;
  perform cash_guard();
  v_sess := sale_session(p ->> 'registerId');
  if not v_has_returns then perform api_error(400, 'Elige qué devuelve el cliente'); end if;
  select * into o from sales where id = p ->> 'saleId' for update;
  if o.id is null then perform api_error(404, 'La venta original ya no existe'); end if;
  if o.status <> 'completada' or o.credit_for is not null then perform api_error(409, 'Solo se puede devolver de una venta cobrada'); end if;
  -- Plazo habitual: 180 días. Fuera de plazo, solo el dueño la autoriza (queda registrado).
  select * into v_authorization from team_requests where id = p ->> 'authorizationId' and author_id = auth.uid()
     and kind = 'devolucion' and target_id = o.id and status = 'aprobada' for update;
  if o.at < now() - interval '180 days' then
    if not (coalesce((p ->> 'outOfWindow')::boolean, false) and can('devoluciones.excepcion')) then
      if v_authorization.id is null then perform api_error(403, 'La venta tiene más de 180 días: solicita autorización al dueño.'); end if;
    end if;
    v_exception := true;
  end if;
  if exists (select 1 from jsonb_array_elements(p -> 'returns') x group by x ->> 'productId' having count(*) > 1) then
    perform api_error(400, 'Hay productos repetidos en la devolución');
  end if;
  v_returned := returned_qty(o.id);

  for line in select * from jsonb_array_elements(p -> 'returns') loop
    if (line ->> 'qty')::numeric <= 0 or (line ->> 'qty')::numeric <> trunc((line ->> 'qty')::numeric) then perform api_error(400, 'Cantidad inválida'); end if;
    v_qty := (line ->> 'qty')::int;
    item := null;
    select i into item from jsonb_array_elements(o.items) i where i ->> 'productId' = line ->> 'productId';
    if item is null then perform api_error(400, 'Ese producto no está en la venta original'); end if;
    v_left := (item ->> 'qty')::int - coalesce((v_returned ->> (line ->> 'productId'))::int, 0);
    if v_qty > v_left then perform api_error(409, 'De «' || (item ->> 'name') || '» se pueden devolver ' || v_left); end if;
    -- Estado del producto devuelto: solo «apto» vuelve al stock vendible (sin estado: como antes, según restock).
    v_cond := coalesce(nullif(line ->> 'condition', ''), case when coalesce((line ->> 'restock')::boolean, true) then 'apto' else 'danado' end);
    if v_cond not in ('apto', 'danado', 'defectuoso') then perform api_error(400, 'Estado del producto devuelto inválido'); end if;
    v_items := v_items || (item || jsonb_build_object('qty', -v_qty, 'restock', v_cond = 'apto', 'condition', v_cond,
      'damageNote', case when v_cond = 'apto' then null else nullif(left(trim(coalesce(line ->> 'damageNote', '')), 300), '') end,
      -- Dañado o defectuoso: el costo no se recupera (queda como pérdida en el margen, o se reclama al proveedor).
      'unitCost', case when v_cond = 'apto' then item -> 'unitCost' else '0'::jsonb end));
    v_sub := v_sub + (item ->> 'unitPrice')::numeric * v_qty;
    v_after := v_after + (item ->> 'unitFinal')::numeric * v_qty;
  end loop;

  v_tot := round(round(v_after, 2) * (1 - o.coupon_percent / 100), 2);
  select iva_rate into v_rate from settings where id = 1;
  perform pg_advisory_xact_lock(hashtext('dragotoy_credit_' || o.invoice_type));
  select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = o.invoice_type and credit_for is not null;
  insert into sales (id, number, invoice_type, channel, customer, items, subtotal, coupon_code, coupon_percent, discount_total, total, iva, payment_method,
    status, test, user_id, credit_for, void_reason, request_id, register_id, session_id, at)
  values (new_id('nc'), v_number, o.invoice_type, 'mostrador', o.customer, v_items, -round(v_sub, 2), o.coupon_code, o.coupon_percent,
    -round(v_sub - v_tot, 2), -v_tot, -round(v_tot - v_tot / (1 + v_rate / 100), 2), v_pay, 'completada', o.test, auth.uid()::text, o.id,
    nullif(trim(coalesce(p ->> 'reason', '')), ''), v_req, v_sess.register_id, v_sess.id, clock_timestamp())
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

  -- Defectuoso con reclamo: se registra el reclamo al proveedor vinculado a esta nota de crédito.
  for line in select * from jsonb_array_elements(p -> 'returns') loop
    if coalesce((line ->> 'claim')::boolean, false) and coalesce(line ->> 'condition', '') in ('danado', 'defectuoso') then
      select * into pr from products where id = line ->> 'productId';
      v_sup := coalesce(nullif(line ->> 'supplierId', ''), pr.supplier_id);
      if v_sup is null or not exists (select 1 from suppliers where id = v_sup) then
        perform api_error(400, 'Elige a qué proveedor se le reclama «' || coalesce(pr.name, 'el producto') || '»');
      end if;
      if length(trim(coalesce(line ->> 'damageNote', ''))) < 3 then
        perform api_error(400, 'Marca qué daño tiene «' || coalesce(pr.name, 'el producto') || '» para reclamarlo');
      end if;
      insert into supplier_claims (id, supplier_id, supplier_name, product_id, product_name, qty, unit_cost, request, note, stock_discounted, user_id, user_name, credit_sale_id)
      values (new_id('rcl'), v_sup, (select name from suppliers where id = v_sup), pr.id, coalesce(pr.name, line ->> 'productId'), (line ->> 'qty')::int, pr.cost,
        case when can('proveedores.gestionar') then coalesce(nullif(line ->> 'request', ''), 'cambio') else 'sin definir' end, left(trim(line ->> 'damageNote') || ' · devuelto por un cliente (' || sale_label(n) || '): ' || trim(p ->> 'reason'), 300),
        false, auth.uid(), coalesce((select name from profiles where id = auth.uid()), 'Usuario'), n.id);
      v_claims := v_claims + 1;
    end if;
  end loop;
  if v_claims > 0 then perform touch('supplierClaims'); end if;

  if v_has_items then
    v_new := checkout(jsonb_build_object('channel', 'mostrador', 'items', p -> 'items', 'customer', o.customer, 'invoiceType', o.invoice_type,
      'paymentMethod', v_pay, 'test', o.test, 'requestId', case when v_req is null then null else v_req || ':venta' end,
      'registerId', p ->> 'registerId'));
  end if;

  v_net := round(coalesce((v_new ->> 'total')::numeric, 0) - v_tot, 2);
  if v_net < 0 and not o.test then
    v_parts := case when p -> 'payments' is not null then p -> 'payments' else jsonb_build_array(jsonb_build_object('method', v_pay, 'amount', -v_net)) end;
    if not can('devoluciones.excepcion') and v_authorization.id is null then
      perform pg_advisory_xact_lock(hashtext('dragotoy_refund_' || auth.uid()::text));
      if -v_net + coalesce((select sum(credit_cash_out(c)) from sales c where c.credit_for = o.id and c.id <> n.id and not c.refund_authorized), 0) > v_limit then
        perform api_error(403, 'Devolver más de ' || fmt_price(v_limit) || ' de una venta necesita la autorización del dueño.');
      end if;
      -- El mismo tope para todo el turno: varias devoluciones chicas no lo esquivan. Sin cajas, el día.
      if -v_net + coalesce((select sum(credit_cash_out(c)) from sales c where c.credit_for is not null and c.user_id = auth.uid()::text and c.id <> n.id and not c.test and not c.refund_authorized
          and case when v_sess.id is not null then c.session_id = v_sess.id
            else c.at >= date_trunc('day', now() at time zone 'America/Argentina/Buenos_Aires') at time zone 'America/Argentina/Buenos_Aires' end), 0) > v_limit then
        perform api_error(403, 'Con esta, las devoluciones del turno pasan de ' || fmt_price(v_limit) || ': necesita la autorización del dueño.');
      end if;
      -- Por el mismo medio y hasta lo que se pagó con él. Una venta que salió de un cambio no dice con qué se pagó en realidad.
      if coalesce(o.request_id, '') like '%:venta' or exists (
        select 1 from jsonb_array_elements(v_parts) x
        where (x ->> 'amount')::numeric > coalesce((select sum(e.amount) from payment_entries(o) e where e.method = x ->> 'method'), 0)
          - coalesce((select sum(case when c.payments is null then credit_cash_out(c) else (select coalesce(sum(abs(e.amount)), 0) from payment_entries(c) e where e.method = x ->> 'method') end)
              from sales c where c.credit_for = o.id and c.id <> n.id and (c.payments is not null or c.payment_method = x ->> 'method')), 0)) then
        perform api_error(403, 'Devolver por un medio distinto al que se pagó necesita la autorización del dueño.');
      end if;
    end if;
    if v_sess.id is not null and v_sess.responsible_id is distinct from auth.uid() and not can('cajas.gestionar')
        and exists (select 1 from jsonb_array_elements(v_parts) x where x ->> 'method' = 'efectivo') then
      perform api_error(403, 'El efectivo lo devuelve ' || v_sess.responsible_name || ', responsable del turno, o el dueño.');
    end if;
    v_parts := null;
  end if;

  if p -> 'payments' is not null or nullif(trim(p ->> 'paymentReference'), '') is not null then
    if p -> 'payments' is not null then
      v_parts := checkout_payments(p -> 'payments', abs(v_net), true) -> 'payments';
    else
      v_parts := jsonb_build_array(jsonb_build_object('method', v_pay, 'amount', abs(v_net), 'reference', left(trim(p ->> 'paymentReference'), 120)));
    end if;
    update sales set payments = case when v_net < 0 then v_parts else '[]'::jsonb end where id = n.id returning * into n;
    if v_has_items then
      update sales set payments = case when v_net > 0 then v_parts else '[]'::jsonb end where id = v_new ->> 'id' returning * into v_new_sale;
      v_new := sale_json_safe(v_new_sale);
    end if;
  end if;

  perform log_audit(case when v_has_items then 'Cambio' else 'Devolución' end,
    sale_label(n) || ' sobre ' || sale_label(o) || ' · ' || fmt_price(-n.total)
    || case when v_has_items then ' · se lleva ' || invoice_label(o.invoice_type, (v_new ->> 'number')::int) || ' por ' || fmt_price((v_new ->> 'total')::numeric) else '' end
    || coalesce(' · Motivo: ' || n.void_reason, '')
    || case when v_exception then ' · fuera de plazo' else '' end
    || case when v_authorization.id is not null then ' · autorizada por ' || coalesce(v_authorization.resolved_by, 'el dueño')
         when v_exception then ' · autorizada por ' || coalesce((select name from profiles where id = auth.uid()), 'el dueño') else '' end
    || case when v_claims > 0 then ' · ' || v_claims || ' reclamo(s) al proveedor' else '' end);
  if v_authorization.id is not null then
    update sales set refund_authorized = true where id = n.id;
    update team_requests set status = 'resuelta', resolution = coalesce(resolution,'') || ' · Utilizada en ' || sale_label(n), resolved_at = clock_timestamp() where id = v_authorization.id;
    perform touch('teamRequests');
  end if;
  perform touch('products');
  perform touch('sales');
  return jsonb_build_object('credit', sale_json_safe(n), 'sale', v_new);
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
  -- A ciegas: sin el dato del cliente no se listan las ventas (con sus importes se podría sumar lo esperado).
  if v_digits = '' and length(v_q) < 3 and not can('caja.historial') then return '[]'; end if;
  if v_digits = '' and v_q <> '' and length(v_q) < 2 then return '[]'; end if;
  return coalesce((select jsonb_agg(sale_json_safe(s) || jsonb_build_object('returned', returned_qty(s.id), 'outOfWindow', s.at < now() - interval '180 days') order by s.at desc) from (
    select * from sales s
    where s.status = 'completada' and s.credit_for is null and s.at > now() - v_from
      and ((v_digits <> '' and (s.number = nullif(ltrim(right(v_digits, 8), '0'), '')::int or s.customer ->> 'doc' = v_digits
              or s.reservation_code = nullif(ltrim(v_digits, '0'), '')::int))
        or (lower(s.customer ->> 'name') like '%' || v_q || '%' and (can('caja.historial') or lower(s.customer ->> 'name') <> 'consumidor final')))
    order by s.at desc limit 10) s), '[]');
end $$;

-- Cupones ------------------------------------------------------------------------
/** Veces que se usó un cupón: cobros y reservas vigentes desde que se creó. */
create or replace function public.coupon_uses(d public.discounts) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from sales s where upper(s.coupon_code) = upper(d.code) and s.credit_for is null and not s.test and s.status in ('completada', 'reservada') and s.at >= d.created_at
$$;

create or replace function public.discount_json(d public.discounts) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', d.id, 'name', d.name, 'kind', d.kind, 'targetId', d.target_id, 'targetIds', to_jsonb(d.target_ids),
    'code', d.code, 'percent', d.percent, 'startsAt', d.starts_at, 'endsAt', d.ends_at, 'active', d.active, 'createdAt', d.created_at)
    || case when d.kind = 'cupon' then jsonb_build_object('maxUses', d.max_uses, 'uses', coupon_uses(d)) else '{}'::jsonb end
$$;

create or replace function public.discount_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  d discounts;
begin
  perform req('descuentos.gestionar');
  perform validate_discount(p);
  if p ->> 'kind' = 'cupon' and exists (select 1 from discounts where kind = 'cupon' and upper(code) = upper(p ->> 'code')) then
    perform api_error(409, 'Ya existe el cupón ' || upper(p ->> 'code'));
  end if;
  insert into discounts (id, name, kind, target_id, target_ids, code, percent, starts_at, ends_at, active, max_uses)
  values (coalesce(nullif(p ->> 'id', ''), new_id('dto')), trim(p ->> 'name'), p ->> 'kind', nullif(p ->> 'targetId', ''),
    case when jsonb_typeof(p -> 'targetIds') = 'array' then (select array_agg(x) from jsonb_array_elements_text(p -> 'targetIds') x) end,
    upper(nullif(p ->> 'code', '')), (p ->> 'percent')::numeric, (p ->> 'startsAt')::timestamptz, (p ->> 'endsAt')::timestamptz, coalesce((p ->> 'active')::boolean, true), case when p ->> 'kind' = 'cupon' then (p ->> 'maxUses')::int end)
  returning * into d;
  perform log_audit('Descuento creado', d.name || ' (' || d.percent || '%)');
  perform touch('discounts');
  return discount_json(d);
end $$;

create or replace function public.discount_update(p_id text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  d discounts;
begin
  perform req('descuentos.gestionar');
  select * into d from discounts where id = p_id;
  if d.id is null then perform api_error(404, 'El descuento ya no existe'); end if;
  perform validate_discount(discount_json(d) || p);
  update discounts set
    name = coalesce(trim(p ->> 'name'), name), percent = coalesce((p ->> 'percent')::numeric, percent),
    target_id = case when p ? 'targetId' then nullif(p ->> 'targetId', '') else target_id end,
    starts_at = case when p ? 'startsAt' then (p ->> 'startsAt')::timestamptz else starts_at end,
    ends_at = case when p ? 'endsAt' then (p ->> 'endsAt')::timestamptz else ends_at end,
    active = coalesce((p ->> 'active')::boolean, active),
    max_uses = case when p ? 'maxUses' then (p ->> 'maxUses')::int else max_uses end
  where id = p_id returning * into d;
  perform log_audit(case when p ->> 'active' = 'false' then 'Descuento pausado' when p ->> 'active' = 'true' then 'Descuento activado' else 'Descuento editado' end, d.name || ' (' || d.percent || '%)');
  perform touch('discounts');
  return discount_json(d);
end $$;

create or replace function public.validate_discount(d jsonb) returns void
language plpgsql stable as $$
begin
  if coalesce(trim(d ->> 'name'), '') = '' then perform public.api_error(400, 'Ponle un nombre al descuento'); end if;
  if not ((d ->> 'percent')::numeric > 0 and (d ->> 'percent')::numeric <= 90) then perform public.api_error(400, 'El porcentaje debe estar entre 1 y 90'); end if;
  if d ->> 'kind' = 'cupon' and coalesce(d ->> 'code', '') !~* '^[A-Z0-9-]{3,20}$' then perform public.api_error(400, 'El código del cupón: 3 a 20 letras o números, sin espacios'); end if;
  if d ->> 'kind' = 'producto' and jsonb_typeof(d -> 'targetIds') = 'array' and jsonb_array_length(d -> 'targetIds') = 0 then perform public.api_error(400, 'Elige al menos un producto'); end if;
  if d ->> 'maxUses' is not null and ((d ->> 'maxUses')::numeric < 1 or (d ->> 'maxUses')::numeric > 1000000 or trunc((d ->> 'maxUses')::numeric) <> (d ->> 'maxUses')::numeric) then perform public.api_error(400, 'Los usos del cupón tienen que ser un número entero mayor a 0'); end if;
  if d ->> 'kind' <> 'cupon' and coalesce(d ->> 'targetId', '') = '' then perform public.api_error(400, 'Elige a qué aplica el descuento'); end if;
  if d ->> 'startsAt' is not null and d ->> 'endsAt' is not null and (d ->> 'startsAt')::timestamptz > (d ->> 'endsAt')::timestamptz then
    perform public.api_error(400, 'La fecha de fin es anterior a la de inicio');
  end if;
  -- Al crear (sin createdAt todavía): una fecha de fin pasada daría una promoción que nace vencida.
  if d ->> 'createdAt' is null and d ->> 'endsAt' is not null and (d ->> 'endsAt')::timestamptz < now() then
    perform public.api_error(400, 'La fecha de fin ya pasó: la promoción nacería vencida');
  end if;
end $$;

create or replace function public.check_coupon(p_code text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('code', d.code, 'percent', d.percent)
  from discounts d
  where d.kind = 'cupon' and upper(d.code) = upper(trim(p_code)) and discount_live(d) and (d.max_uses is null or coupon_uses(d) < d.max_uses)
  limit 1
$$;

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
    select * into v_coupon from discounts d where d.kind = 'cupon' and upper(d.code) = upper(trim(p ->> 'couponCode')) and discount_live(d) for update;
    if v_coupon.id is null then perform api_error(400, 'El cupón no existe o ya venció'); end if;
    if v_coupon.max_uses is not null and coupon_uses(v_coupon) >= v_coupon.max_uses then perform api_error(409, 'El cupón ya se usó todas las veces permitidas'); end if;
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

  if v_coupon.id is not null and not v_reserve and not s.test then
    perform log_audit('Cupón aplicado', v_coupon.code || ' (−' || v_coupon_pct || '%) · ' || invoice_label(s.invoice_type, s.number) || ' · ' || fmt_price(s.total));
  end if;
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

-- Cierre a ciegas sin cajas --------------------------------------------------------
create or replace function public.cash_status_full() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_last cash_closings;
  v_from timestamptz;
  v_to timestamptz := now();
  v_methods jsonb;
  v_cash numeric;
begin
  select * into v_last from cash_closings order by closed_at desc limit 1;
  v_from := coalesce(v_last.closed_at, date_trunc('day', now() at time zone 'America/Argentina/Buenos_Aires') at time zone 'America/Argentina/Buenos_Aires');
  with moves as (
    select pe.method m, pe.amount amt, credit_for is null and total >= 0 is_sale, credit_for is not null is_refund, false is_void
    from sales x cross join lateral payment_entries(x) pe where status = 'completada' and not test and at >= v_from and at < v_to
    union all
    -- Anulada ahora, cobrada en un turno anterior: esa plata sale de esta caja.
    select pe.method, -pe.amount, false, false, true from sales x cross join lateral payment_entries(x) pe
    where status = 'anulada' and not test and voided_at >= v_from and voided_at < v_to and at < v_from
  )
  select coalesce(jsonb_agg(jsonb_build_object('method', m, 'amount', amt, 'sales', ns, 'refunds', nr, 'voids', nv) order by m), '[]')
  into v_methods
  from (select m, round(sum(amt), 2) amt, count(*) filter (where is_sale) ns, count(*) filter (where is_refund) nr, count(*) filter (where is_void) nv
        from moves group by m) t;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_cash from jsonb_array_elements(v_methods) x where x ->> 'method' = 'efectivo';
  return jsonb_build_object('from', v_from, 'to', v_to, 'openingCash', coalesce(v_last.kept_cash, 0), 'byMethod', v_methods,
    'cashNet', v_cash,
    'salesCount', (select count(*) from sales where status = 'completada' and not test and credit_for is null and at >= v_from and at < v_to),
    'refundsCount', (select count(*) from sales where status = 'completada' and not test and credit_for is not null and at >= v_from and at < v_to),
    'lastClosedBy', v_last.user_name);
end $$;

create or replace function public.cash_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('caja.cerrar');
  if can('caja.historial') then return cash_status_full(); end if;
  return cash_status_full() || jsonb_build_object('byMethod', '[]'::jsonb, 'cashNet', null);
end $$;

create or replace function public.cash_close(p_opening numeric, p_counted numeric, p_kept numeric, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  st jsonb;
  c cash_closings;
  v_expected numeric;
begin
  perform req('caja.cerrar');
  if exists (select 1 from registers where active) then
    perform api_error(409, 'La tienda trabaja con cajas: cierra cada caja desde Mostrador → Caja (actualiza la página).');
  end if;
  if p_opening is null or p_opening < 0 then perform api_error(400, 'El fondo inicial no puede ser negativo'); end if;
  if p_counted is null or p_counted < 0 then perform api_error(400, 'Escribe cuánto efectivo contaste'); end if;
  if p_kept is null or p_kept < 0 or p_kept > p_counted then perform api_error(400, 'Lo que queda en caja tiene que estar entre 0 y lo contado'); end if;
  perform pg_advisory_xact_lock(hashtext('dragotoy_cash'));
  st := cash_status_full();
  -- El fondo es lo que dejó el último cierre: quien no ve el historial no lo cambia.
  if not can('caja.historial') then p_opening := coalesce((select kept_cash from cash_closings order by closed_at desc limit 1), p_opening); end if;
  v_expected := round(p_opening + (st ->> 'cashNet')::numeric, 2);
  -- Una diferencia grande tiene que quedar explicada (misma regla que src/lib/cash.ts).
  if abs(round(p_counted - v_expected, 2)) > 1000 and coalesce(trim(p_note), '') = '' and can('caja.historial') then
    perform api_error(400, 'La diferencia es de más de $ 1.000: escribe en la nota qué pasó.');
  end if;
  insert into cash_closings (id, opened_at, closed_at, user_id, user_name, opening_cash, by_method, sales_count, refunds_count,
    expected_cash, counted_cash, difference, kept_cash, note)
  values (new_id('caja'), (st ->> 'from')::timestamptz, (st ->> 'to')::timestamptz, auth.uid()::text,
    coalesce((select name from profiles where id = auth.uid()), 'Usuario'), round(p_opening, 2), st -> 'byMethod',
    coalesce((st ->> 'salesCount')::int, 0),
    coalesce((st ->> 'refundsCount')::int, 0),
    v_expected, round(p_counted, 2), round(p_counted - v_expected, 2), round(p_kept, 2), trim(coalesce(p_note, '')))
  returning * into c;
  perform log_audit('Cierre de caja', 'Esperado ' || fmt_price(c.expected_cash) || ' · contado ' || fmt_price(c.counted_cash)
    || ' · ' || case when c.difference = 0 then 'sin diferencia' when c.difference > 0 then 'sobran ' || fmt_price(c.difference) else 'faltan ' || fmt_price(-c.difference) end);
  perform touch('sales');
  return closing_json(c);
end $$;

/** Explicar la diferencia después de un cierre a ciegas (una sola vez). */
create or replace function public.cash_explain(p_id text, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c cash_closings;
begin
  perform req('caja.cerrar');
  if length(trim(coalesce(p_note, ''))) < 3 then perform api_error(400, 'Escribe qué pasó'); end if;
  select * into c from cash_closings where id = p_id for update;
  if c.id is null then perform api_error(404, 'Ese cierre no existe'); end if;
  if c.user_id is distinct from auth.uid()::text then perform api_error(403, 'Lo explica quien cerró la caja.'); end if;
  if c.note <> '' then perform api_error(409, 'Ese cierre ya tiene una nota'); end if;
  update cash_closings set note = left(trim(p_note), 200) where id = c.id returning * into c;
  perform log_audit('Diferencia de caja explicada', c.note);
  return closing_json(c);
end $$;

-- Contraseñas --------------------------------------------------------------------
create or replace function public.admin_set_password(p_id uuid, p_password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_problem text := password_problem(p_password);
  v_username text;
  v_role text;
begin
  perform req('usuarios.gestionar');
  if v_problem is not null then perform api_error(400, v_problem); end if;
  select username, role into v_username, v_role from profiles where id = p_id;
  if v_username is null then perform api_error(404, 'El usuario ya no existe'); end if;
  if v_role = 'admin' and p_id <> auth.uid() then perform api_error(403, 'La contraseña del Admin solo la puede cambiar el Admin.'); end if;
  -- Recuperar sí; entrar en lugar de un dueño que está usando el sistema, no.
  if v_role = 'dueno' and my_role() = 'admin' and not admin_is_full() and (
      exists (select 1 from profiles where id = p_id and last_login_at > now() - interval '3 days')
      or exists (select 1 from audit where user_id = p_id::text and at > now() - interval '3 days')) then
    perform api_error(403, 'Ese dueño usó el sistema en los últimos 3 días: puede cambiarla esa persona u otro dueño. Si la olvidó, vuelve a intentar cuando pasen 3 días sin uso.');
  end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now() where id = p_id;
  perform log_audit('Contraseña restablecida', '«' || v_username || '»');
end $$;

revoke all on function public.claim_closes_request(), public.credit_cash_out(public.sales), public.coupon_uses(public.discounts), public.cash_status_full() from public, anon, authenticated;
revoke all on function public.cash_explain(text, text) from public, anon;
grant execute on function public.cash_explain(text, text) to authenticated;
