-- 0027 · Caja simple y datos de la tarjeta
--
--   register_open            abre solo quien administra cajas (el dueño) y elige el responsable del turno
--   registers_list           quien no está habilitado en ninguna caja se entera (sin ver importes ni responsables)
--   pay_detail               banco, últimos 4 dígitos y autorización de un pago; rechaza números de tarjeta completos
--   checkout, checkout_payments, exchange, reservation_complete   guardan esos datos en el pago
-- Requiere 0026. No borra datos. Se puede aplicar más de una vez.

-- Lo único que se guarda de una tarjeta. Nunca el número completo, el código de seguridad ni el PIN.
create or replace function public.pay_detail(p_method text, p_detail jsonb, p_reference text) returns jsonb
language plpgsql immutable set search_path = public as $$
declare
  v_last4 text := nullif(trim(p_detail ->> 'last4'), '');
  v_bank text := nullif(trim(p_detail ->> 'bank'), '');
  v_ref text := nullif(left(trim(p_reference), 120), '');
begin
  if p_method in ('debito', 'credito') then
    if regexp_replace(coalesce(v_ref, ''), '\D', '', 'g') ~ '^\d{13,}$' or regexp_replace(coalesce(v_bank, ''), '[ .-]', '', 'g') ~ '\d{5,}' then
      perform api_error(400, 'No escribas el número completo de la tarjeta: solo los últimos 4 dígitos y el número de autorización.');
    end if;
    if v_last4 is not null and v_last4 !~ '^\d{4}$' then perform api_error(400, 'Escribe solo los últimos 4 dígitos de la tarjeta.'); end if;
  else
    v_last4 := null;
    v_bank := null;
  end if;
  return jsonb_strip_nulls(jsonb_build_object('reference', v_ref, 'bank', left(v_bank, 40), 'last4', v_last4));
end $$;

drop function if exists public.register_open(text, numeric);
create or replace function public.register_open(p_register text, p_opening numeric, p_responsible uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r registers;
  o register_sessions;
  s register_sessions;
  v_resp profiles;
begin
  if not can('cajas.gestionar') then perform api_error(403, 'La caja la abre el dueño. Pídele que la habilite para empezar a cobrar.'); end if;
  if p_opening is null or p_opening < 0 then perform api_error(400, 'El fondo inicial no puede ser negativo'); end if;
  select * into r from registers where id = p_register for update;
  if r.id is null then perform api_error(404, 'La caja ya no existe'); end if;
  if not r.active then perform api_error(409, 'La caja está desactivada'); end if;
  select * into v_resp from profiles where id = coalesce(p_responsible, auth.uid());
  if v_resp.id is null or not v_resp.active then perform api_error(400, 'Elige un responsable activo'); end if;
  if v_resp.id <> auth.uid() and not exists (select 1 from register_users where register_id = p_register and user_id = v_resp.id) then
    perform api_error(400, v_resp.name || ' no está habilitado en esta caja.');
  end if;
  select * into o from register_sessions where register_id = p_register and closed_at is null;
  if o.id is not null then perform api_error(409, r.name || ' ya está abierta por ' || o.responsible_name || ' desde las ' || to_char(o.opened_at at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI')); end if;
  insert into register_sessions (id, register_id, responsible_id, responsible_name, opening_cash)
  values (new_id('ses'), p_register, v_resp.id, v_resp.name, round(p_opening, 2))
  returning * into s;
  perform log_audit('Apertura de caja', r.name || ' · responsable ' || s.responsible_name || ' · fondo ' || fmt_price(s.opening_cash)
    || coalesce((select ' · recibe de ' || x.closed_by_name || ' (dejó ' || fmt_price(x.kept_cash) || ')'
       from register_sessions x where x.register_id = r.id and x.closed_at is not null order by x.closed_at desc limit 1), ''));
  perform touch('sales');
  return session_json(s, can('caja.historial'));
end $$;

create or replace function public.registers_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_mgr boolean;
  v_exp boolean;
begin
  perform req('caja.cerrar');
  v_mgr := can('cajas.gestionar');
  v_exp := can('caja.historial');
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'name', r.name, 'active', r.active, 'openingFund', case when register_can_operate(r.id) then r.opening_fund else 0 end,
      'userIds', case when v_mgr then coalesce((select jsonb_agg(u.user_id) from register_users u where u.register_id = r.id), '[]') else '[]' end,
      'canOperate', register_can_operate(r.id),
      'hasHistory', exists (select 1 from register_sessions x where x.register_id = r.id) or exists (select 1 from sales x where x.register_id = r.id),
      'session', (select session_json(x, v_exp) from register_sessions x where x.register_id = r.id and x.closed_at is null and register_can_operate(r.id)),
      -- Traspaso entre turnos: quién cerró antes y cuánto dejó de fondo en el cajón.
      'lastClosed', (select jsonb_build_object('responsibleName', x.responsible_name, 'closedByName', x.closed_by_name, 'closedAt', x.closed_at, 'keptCash', x.kept_cash)
        from register_sessions x where x.register_id = r.id and x.closed_at is not null and register_can_operate(r.id) order by x.closed_at desc limit 1)
    ) order by lower(r.name))
    from registers r
    where v_mgr or r.active), '[]');
end $$;

create or replace function public.checkout_payments(p_parts jsonb, p_base numeric, p_refund boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  part jsonb;
  method text;
  card_id text;
  parts_count int;
  n numeric;
  amount numeric;
  fee numeric;
  allocated numeric := 0;
  fees numeric := 0;
  result jsonb := '[]';
begin
  if jsonb_typeof(p_parts) is distinct from 'array' then perform api_error(400, 'El reparto de pagos no es válido'); end if;
  parts_count := jsonb_array_length(p_parts);
  if parts_count not between 2 and 5 or (select count(distinct x ->> 'method') from jsonb_array_elements(p_parts) x) <> parts_count then
    perform api_error(400, 'Elige de dos a cinco medios distintos.');
  end if;
  for part in select * from jsonb_array_elements(p_parts) loop
    method := part ->> 'method';
    amount := (part ->> 'amount')::numeric;
    if method not in ('efectivo', 'debito', 'credito', 'transferencia', 'mercadopago') or amount is null or amount <= 0
      or amount >= 100000000000 or round(amount, 2) <> amount then
      perform api_error(400, 'Ingresa un importe válido, mayor a cero, por medio de pago.');
    end if;
    card_id := case when not p_refund then nullif(trim(part ->> 'card'), '') when method in ('debito', 'credito') then nullif(left(trim(part ->> 'card'), 30), '') end;
    n := case when p_refund then 1 else coalesce((part ->> 'installments')::numeric, 1) end;
    if trunc(n) <> n or n not between 1 and 99 then perform api_error(400, 'Cantidad de cuotas inválida'); end if;
    fee := case when p_refund then 0 else round(amount * card_percent(method, card_id, n::int) / 100, 2) end;
    if method <> 'efectivo' and coalesce((part ->> 'verified')::boolean, false) and nullif(trim(part ->> 'reference'),'') is null then
      perform api_error(400, 'Ingresa la referencia del pago verificado.');
    end if;
    allocated := allocated + amount;
    fees := fees + fee;
    result := result || (jsonb_build_object('method', method, 'amount', amount + fee, 'card', card_id, 'installments', n, 'surcharge', fee,
      'reference', null, 'verified', method <> 'efectivo' and coalesce((part ->> 'verified')::boolean, false)) || pay_detail(method, part, part ->> 'reference'));
  end loop;
  if allocated <> p_base then perform api_error(400, 'Los importes no coinciden con el total.'); end if;
  return jsonb_build_object('payments', result, 'surcharge', fees);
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
      v_parts := jsonb_build_array(jsonb_build_object('method', v_method, 'amount', v_total + v_surcharge, 'card', v_card, 'installments', v_n, 'surcharge', v_surcharge)
        || pay_detail(v_method, p -> 'cardDetail', p ->> 'paymentReference'));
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
      v_parts := jsonb_build_array(jsonb_build_object('method', v_pay, 'amount', abs(v_net), 'card', case when v_pay in ('debito', 'credito') then nullif(left(trim(p ->> 'card'), 30), '') end)
        || pay_detail(v_pay, p -> 'cardDetail', p ->> 'paymentReference'));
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

drop function if exists public.reservation_complete(text, text, text, int, text);
create or replace function public.reservation_complete(p_id text, p_payment text, p_card text default null, p_installments int default null, p_register text default null, p_reference text default null, p_detail jsonb default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s sales;
  v_number int;
  v_base numeric;
  v_pct numeric;
  v_surcharge numeric;
  v_rate numeric;
  v_card text := nullif(trim(coalesce(p_card, '')), '');
  v_sess register_sessions;
begin
  perform req('pedidos.gestionar');
  if p_payment not in ('efectivo', 'debito', 'credito', 'transferencia', 'mercadopago') then perform api_error(400, 'Medio de pago inválido'); end if;
  v_pct := card_percent(p_payment, v_card, coalesce(p_installments, 1));
  perform cash_guard();
  v_sess := sale_session(p_register);
  select * into s from sales where id = p_id for update;
  if s.id is null then perform api_error(404, 'La reserva ya no existe'); end if;
  if s.status <> 'reservada' then perform api_error(409, 'Esta reserva ya se resolvió'); end if;
  if s.expires_at <= clock_timestamp() then perform api_error(409, 'La reserva venció. Vuelve a consultar el stock.'); end if;
  v_base := s.total - s.surcharge;
  v_surcharge := round(v_base * v_pct / 100, 2);
  select iva_rate into v_rate from settings where id = 1;
  perform pg_advisory_xact_lock(hashtext('dragotoy_invoice_' || s.invoice_type));
  select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = s.invoice_type;
  update sales set status = 'completada', number = v_number, at = clock_timestamp(), payment_method = p_payment, user_id = auth.uid()::text,
    card = v_card, installments = coalesce(p_installments, 1), surcharge = v_surcharge, total = v_base + v_surcharge,
    iva = round((v_base + v_surcharge) - (v_base + v_surcharge) / (1 + v_rate / 100), 2),
    payments = case when nullif(trim(p_reference), '') is null then payments else jsonb_build_array(jsonb_build_object('method', p_payment, 'amount', v_base + v_surcharge, 'card', v_card, 'installments', coalesce(p_installments, 1), 'surcharge', v_surcharge)
      || pay_detail(p_payment, p_detail, p_reference)) end,
    register_id = v_sess.register_id, session_id = v_sess.id
  where id = p_id returning * into s;
  perform log_audit(case when s.test then 'Reserva de prueba retirada' else 'Reserva retirada' end,
    reservation_label(s.reservation_code) || ' → ' || invoice_label(s.invoice_type, s.number) || ' · ' || fmt_price(s.total)
    || case when s.installments > 1 then ' en ' || s.installments || ' cuotas' else '' end);
  perform touch('sales');
  return sale_json_safe(s);
end $$;

revoke all on function public.pay_detail(text, jsonb, text) from public, anon, authenticated;
revoke all on function public.register_open(text, numeric, uuid), public.reservation_complete(text, text, text, int, text, text, jsonb) from public, anon;
grant execute on function public.register_open(text, numeric, uuid), public.reservation_complete(text, text, text, int, text, text, jsonb) to authenticated;
