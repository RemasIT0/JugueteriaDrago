-- Solicitudes con respuesta. Compras, ajustes, reservas y reclamos siguen siendo sus propios registros.
create table public.team_requests (
  id text primary key default public.new_id('tarea'),
  kind text not null check (kind in ('recuento', 'devolucion')),
  target_id text not null,
  subject text not null,
  author_id uuid not null,
  author_name text not null,
  reason text not null,
  status text not null default 'pendiente' check (status in ('pendiente', 'aprobada', 'rechazada', 'resuelta')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text,
  resolution text
);
alter table public.team_requests enable row level security;
revoke all on public.team_requests from public, anon, authenticated;
create index team_requests_author_idx on public.team_requests(author_id, created_at desc);
create unique index team_requests_open_idx on public.team_requests(kind, target_id, author_id)
  where status in ('pendiente', 'aprobada');

create or replace function public.team_request_json(r public.team_requests) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', r.id, 'kind', r.kind, 'targetId', r.target_id, 'subject', r.subject,
    'authorId', r.author_id, 'authorName', r.author_name, 'reason', r.reason, 'status', r.status,
    'createdAt', r.created_at, 'resolvedAt', r.resolved_at, 'resolvedBy', r.resolved_by, 'resolution', r.resolution)
$$;

create or replace function public.team_requests_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('inventario.ver');
  return coalesce((select jsonb_agg(team_request_json(r) order by r.created_at desc) from team_requests r
    where (r.status in ('pendiente', 'aprobada') or r.created_at >= now() - interval '60 days')
      and (author_id = auth.uid() or can('devoluciones.excepcion') or (kind = 'recuento' and can('productos.reponer')))), '[]');
end $$;

create or replace function public.team_request_create(p_kind text, p_target text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r team_requests;
  s sales;
  v_target text;
  v_subject text;
  v_ticket text := upper(trim(coalesce(p_target, '')));
  v_reason text := left(trim(coalesce(p_reason, '')), 300);
begin
  if p_kind = 'recuento' then perform req('ventas.crear');
  elsif p_kind = 'devolucion' then perform req('ventas.devolver');
  else perform api_error(400, 'Tipo de solicitud inválido'); end if;
  if length(v_reason) < 3 then perform api_error(400, 'Indica un motivo.'); end if;
  if p_kind = 'recuento' then
    select id, name into v_target, v_subject from products where id = p_target;
  else
    if v_ticket !~ '^[ABX]-[0-9]{1,8}$' then perform api_error(400, 'Escribe el comprobante como B-12, A-34 o X-56.'); end if;
    select * into s from sales where invoice_type = left(v_ticket,1) and number = substr(v_ticket,3)::int and status = 'completada'
      and credit_for is null and at < now() - interval '180 days' order by at desc limit 1;
    v_target := s.id;
    if s.id is not null then v_subject := sale_label(s); end if;
  end if;
  if v_target is null then perform api_error(404, 'No se encontró un producto o comprobante aplicable.'); end if;
  perform pg_advisory_xact_lock(hashtext('dragotoy_team_' || p_kind || v_target || auth.uid()::text));
  select * into r from team_requests where kind = p_kind and target_id = v_target and author_id = auth.uid()
    and status in ('pendiente','aprobada');
  if r.id is not null then return team_request_json(r); end if;
  insert into team_requests(kind,target_id,subject,author_id,author_name,reason)
    values(p_kind,v_target,v_subject,auth.uid(),coalesce((select name from profiles where id = auth.uid()),'Usuario'),v_reason) returning * into r;
  perform touch('teamRequests');
  return team_request_json(r);
end $$;

create or replace function public.team_request_resolve(p_id text, p_status text, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r team_requests;
  v_note text := left(trim(coalesce(p_note,'')),300);
begin
  perform req('inventario.ver');
  select * into r from team_requests where id = p_id for update;
  if r.id is null then perform api_error(404, 'La solicitud no existe'); end if;
  if r.kind = 'devolucion' then
    perform req('devoluciones.excepcion');
    if p_status not in ('aprobada','rechazada') or p_status is null then perform api_error(400, 'Respuesta inválida'); end if;
  else
    perform req('productos.reponer');
    if p_status is distinct from 'resuelta' then perform api_error(400, 'Respuesta inválida'); end if;
  end if;
  if r.status = p_status then return team_request_json(r); end if;
  if r.status <> 'pendiente' then perform api_error(409, 'La solicitud ya fue resuelta'); end if;
  if length(v_note) < 3 then perform api_error(400, 'Indica el resultado o el motivo.'); end if;
  update team_requests set status = p_status, resolution = v_note, resolved_at = clock_timestamp(),
    resolved_by = (select name from profiles where id = auth.uid()) where id = p_id returning * into r;
  perform log_audit('Solicitud ' || p_status, r.subject || ' · ' || v_note);
  perform touch('teamRequests');
  return team_request_json(r);
end $$;

create or replace function public.team_authorized_sale(p_id text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s sales;
begin
  perform req('ventas.devolver');
  select x.* into s from team_requests r join sales x on x.id = r.target_id
    where r.id = p_id and r.kind = 'devolucion' and r.status = 'aprobada' and r.author_id = auth.uid()
      and x.status = 'completada' and x.credit_for is null;
  if s.id is null then perform api_error(404, 'La autorización no está disponible.'); end if;
  return sale_json_safe(s) || jsonb_build_object('returned', returned_qty(s.id), 'outOfWindow', true, 'authorizationId', p_id);
end $$;

revoke all on function public.team_request_json(public.team_requests), public.team_requests_list(), public.team_request_create(text,text,text),
  public.team_request_resolve(text,text,text), public.team_authorized_sale(text) from public, anon, authenticated;
grant execute on function public.team_requests_list(), public.team_request_create(text,text,text),
  public.team_request_resolve(text,text,text), public.team_authorized_sale(text) to authenticated;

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
  if o.at < now() - interval '180 days' then
    if not (coalesce((p ->> 'outOfWindow')::boolean, false) and can('devoluciones.excepcion')) then
      select * into v_authorization from team_requests where id = p ->> 'authorizationId' and author_id = auth.uid()
         and kind = 'devolucion' and target_id = o.id and status = 'aprobada' for update;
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
        coalesce(nullif(line ->> 'request', ''), 'cambio'), left(trim(line ->> 'damageNote') || ' · devuelto por un cliente (' || sale_label(n) || '): ' || trim(p ->> 'reason'), 300),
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

  if p -> 'payments' is not null or nullif(trim(p ->> 'paymentReference'), '') is not null then
    v_net := round(coalesce((v_new ->> 'total')::numeric, 0) - v_tot, 2);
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
    || case when v_exception then ' · fuera de plazo (autorizada por ' || coalesce((select name from profiles where id = auth.uid()), 'el dueño') || ')' else '' end
    || case when v_claims > 0 then ' · ' || v_claims || ' reclamo(s) al proveedor' else '' end);
  if v_authorization.id is not null then
    update team_requests set status = 'resuelta', resolution = coalesce(resolution,'') || ' · Utilizada en ' || sale_label(n), resolved_at = clock_timestamp() where id = v_authorization.id;
    perform touch('teamRequests');
  end if;
  perform touch('products');
  perform touch('sales');
  return jsonb_build_object('credit', sale_json_safe(n), 'sale', v_new);
end $$;
