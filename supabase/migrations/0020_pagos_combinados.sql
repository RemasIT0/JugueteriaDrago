-- Los documentos históricos conservan su medio original. Los importes guardados son absolutos.
alter table public.sales add column payments jsonb check (payments is null or jsonb_typeof(payments) = 'array');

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
    card_id := case when not p_refund then nullif(trim(part ->> 'card'), '') end;
    n := case when p_refund then 1 else coalesce((part ->> 'installments')::numeric, 1) end;
    if trunc(n) <> n or n not between 1 and 99 then perform api_error(400, 'Cantidad de cuotas inválida'); end if;
    fee := case when p_refund then 0 else round(amount * card_percent(method, card_id, n::int) / 100, 2) end;
    if method <> 'efectivo' and coalesce((part ->> 'verified')::boolean, false) and nullif(trim(part ->> 'reference'),'') is null then
      perform api_error(400, 'Ingresa la referencia del pago verificado.');
    end if;
    allocated := allocated + amount;
    fees := fees + fee;
    result := result || jsonb_build_object('method', method, 'amount', amount + fee, 'card', card_id, 'installments', n, 'surcharge', fee,
      'reference', nullif(left(trim(part ->> 'reference'), 120), ''), 'verified', method <> 'efectivo' and coalesce((part ->> 'verified')::boolean, false));
  end loop;
  if allocated <> p_base then perform api_error(400, 'Los importes no coinciden con el total.'); end if;
  return jsonb_build_object('payments', result, 'surcharge', fees);
end $$;

create or replace function public.payment_entries(s public.sales)
returns table(method text, amount numeric)
language sql stable set search_path = public as $$
  select p ->> 'method', (p ->> 'amount')::numeric * case when s.total < 0 then -1 else 1 end
    from jsonb_array_elements(coalesce(s.payments, jsonb_build_array(jsonb_build_object('method', s.payment_method, 'amount', abs(s.total))))) p
$$;

revoke all on function public.checkout_payments(jsonb,numeric,boolean), public.payment_entries(public.sales) from public, anon, authenticated;

create or replace function public.sale_json(s public.sales) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', s.id, 'number', coalesce(s.number, 0), 'invoiceType', s.invoice_type, 'at', s.at, 'channel', s.channel,
    'customer', s.customer, 'items', s.items, 'subtotal', s.subtotal, 'couponCode', s.coupon_code, 'couponPercent', s.coupon_percent,
    'discountTotal', s.discount_total, 'total', s.total, 'iva', s.iva, 'paymentMethod', s.payment_method, 'payments', s.payments, 'status', s.status,
    'voidedAt', s.voided_at, 'voidReason', s.void_reason, 'test', s.test, 'userId', s.user_id,
    'reservationCode', s.reservation_code, 'reservedAt', s.reserved_at, 'expiresAt', s.expires_at,
    'creditFor', s.credit_for, 'creditForLabel', (select sale_label(o) from sales o where o.id = s.credit_for),
    'card', s.card, 'installments', s.installments, 'surcharge', s.surcharge,
    'registerId', s.register_id, 'sessionId', s.session_id)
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

create or replace function public.reservation_complete_combined(p_id text, p_register text, p_payments jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s sales;
  v_number int;
  v_base numeric;
  v_surcharge numeric;
  v_rate numeric;
  v_split jsonb;
  v_sess register_sessions;
begin
  perform req('pedidos.gestionar');
  perform cash_guard();
  v_sess := sale_session(p_register);
  select * into s from sales where id = p_id for update;
  if s.id is null then perform api_error(404, 'La reserva ya no existe'); end if;
  if s.status <> 'reservada' then perform api_error(409, 'Esta reserva ya se resolvió'); end if;
  if s.expires_at <= clock_timestamp() then perform api_error(409, 'La reserva venció. Vuelve a consultar el stock.'); end if;
  v_base := s.total - s.surcharge;
  v_split := checkout_payments(p_payments, v_base);
  v_surcharge := (v_split ->> 'surcharge')::numeric;
  select iva_rate into v_rate from settings where id = 1;
  perform pg_advisory_xact_lock(hashtext('dragotoy_invoice_' || s.invoice_type));
  select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = s.invoice_type;
  update sales set status = 'completada', number = v_number, at = clock_timestamp(), payment_method = p_payments -> 0 ->> 'method', payments = v_split -> 'payments', user_id = auth.uid()::text,
    card = null, installments = 1, surcharge = v_surcharge, total = v_base + v_surcharge,
    iva = round((v_base + v_surcharge) - (v_base + v_surcharge) / (1 + v_rate / 100), 2),
    register_id = v_sess.register_id, session_id = v_sess.id
  where id = p_id returning * into s;
  perform log_audit(case when s.test then 'Reserva de prueba retirada' else 'Reserva retirada' end,
    reservation_label(s.reservation_code) || ' → ' || invoice_label(s.invoice_type, s.number) || ' · ' || fmt_price(s.total)
    || case when s.installments > 1 then ' en ' || s.installments || ' cuotas' else '' end);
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
      perform api_error(403, 'La venta tiene más de 180 días: solo el dueño puede autorizar esta devolución.');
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
  perform touch('products');
  perform touch('sales');
  return jsonb_build_object('credit', sale_json_safe(n), 'sale', v_new);
end $$;

create or replace function public.session_json(s public.register_sessions, p_with_expected boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  with mov as (
    -- Cobrado en esta sesión: cuenta aunque después se anule desde otra sesión (la plata entró acá).
    select pe.method pm, pe.amount amt, credit_for is null is_sale, credit_for is not null is_refund, false is_void
    from sales x cross join lateral payment_entries(x) pe where session_id = s.id and not test
      and (status = 'completada' or (status = 'anulada' and void_session_id is distinct from s.id))
    union all
    -- Anulado desde esta sesión una venta cobrada en otra: la plata salió de acá.
    select pe.method, -pe.amount, false, false, true from sales x cross join lateral payment_entries(x) pe where void_session_id = s.id and session_id is distinct from s.id and status = 'anulada' and not test
  ), m as (
    select pm, round(sum(amt), 2) amt, count(*) filter (where is_sale) ns, count(*) filter (where is_refund) nr, count(*) filter (where is_void) nv
    from mov group by pm
  ), mv as (
    select coalesce(sum(amount) filter (where kind = 'ingreso'), 0) inc, coalesce(sum(amount) filter (where kind = 'egreso'), 0) egr
    from cash_movements where session_id = s.id
  )
  select jsonb_build_object(
    'id', s.id, 'registerId', s.register_id, 'responsibleId', s.responsible_id, 'responsibleName', s.responsible_name,
    'openedAt', s.opened_at, 'openingCash', s.opening_cash, 'closedAt', s.closed_at, 'closedByName', s.closed_by_name,
    -- Una sesión cerrada muestra siempre lo que se guardó al cerrar: una anulación posterior no cambia el historial.
    'byMethod', case when s.closed_at is not null and s.by_method is not null then s.by_method
      else coalesce((select jsonb_agg(jsonb_build_object('method', pm, 'amount', amt, 'sales', ns, 'refunds', nr, 'voids', nv) order by pm) from m), '[]') end,
    'cashIn', (select inc from mv), 'cashOut', (select egr from mv),
    'expectedCash', case when p_with_expected or s.closed_at is not null then
      coalesce(s.expected_cash, round(s.opening_cash + coalesce((select amt from m where pm = 'efectivo'), 0) + (select inc from mv) - (select egr from mv), 2)) end,
    'countedCash', s.counted_cash, 'difference', s.difference, 'keptCash', s.kept_cash, 'note', s.note)
$$;

create or replace function public.cash_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_last cash_closings;
  v_from timestamptz;
  v_to timestamptz := now();
  v_methods jsonb;
  v_cash numeric;
begin
  perform req('caja.cerrar');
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

create or replace function public.session_detail(p_session text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s register_sessions;
begin
  perform req('caja.cerrar');
  select * into s from register_sessions where id = p_session;
  if s.id is null then perform api_error(404, 'La sesión de caja ya no existe'); end if;
  if not register_can_operate(s.register_id) then perform api_error(403, 'No estás habilitado para ver esta caja.'); end if;
  return session_json(s, can('caja.historial') or s.closed_at is not null) || jsonb_build_object(
    'registerName', (select name from registers where id = s.register_id),
    'movements', coalesce((select jsonb_agg(jsonb_build_object('kind', m.kind, 'amount', m.amount, 'reason', m.reason, 'userName', m.user_name, 'at', m.at) order by m.at)
      from cash_movements m where m.session_id = s.id), '[]'),
    'sales', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'label', sale_label(x), 'at', x.at, 'total', x.total, 'paymentMethod', x.payment_method, 'payments', x.payments,
        'status', x.status, 'userName', coalesce((select name from profiles where id::text = x.user_id), 'Usuario'),
        'voidedHere', x.void_session_id = s.id and x.session_id is distinct from s.id, 'voidedAt', x.voided_at) order by coalesce(case when x.session_id is distinct from s.id then x.voided_at end, x.at))
      from sales x where (x.session_id = s.id or (x.void_session_id = s.id and x.status = 'anulada')) and not x.test), '[]'));
end $$;

revoke all on function public.reservation_complete_combined(text,text,jsonb) from public, anon;
grant execute on function public.reservation_complete_combined(text,text,jsonb) to authenticated;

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
    coalesce((st ->> 'salesCount')::int, 0),
    coalesce((st ->> 'refundsCount')::int, 0),
    v_expected, round(p_counted, 2), round(p_counted - v_expected, 2), round(p_kept, 2), trim(coalesce(p_note, '')))
  returning * into c;
  perform log_audit('Cierre de caja', 'Esperado ' || fmt_price(c.expected_cash) || ' · contado ' || fmt_price(c.counted_cash)
    || ' · ' || case when c.difference = 0 then 'sin diferencia' when c.difference > 0 then 'sobran ' || fmt_price(c.difference) else 'faltan ' || fmt_price(-c.difference) end);
  perform touch('sales');
  return closing_json(c);
end $$;

create or replace function public.sale_void(p_id text, p_reason text, p_register text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s sales;
  line jsonb;
  v_sess register_sessions;
begin
  perform req('ventas.anular');
  if coalesce(trim(p_reason), '') = '' then perform api_error(400, 'Indica el motivo de la anulación'); end if;
  perform cash_guard();
  select * into s from sales where id = p_id for update;
  if s.id is null then perform api_error(404, 'La venta ya no existe'); end if;
  if s.status = 'anulada' then perform api_error(409, 'La venta ya estaba anulada'); end if;
  if s.status <> 'completada' then perform api_error(409, 'Las reservas se cancelan desde Pedidos'); end if;
  if s.payments is not null and s.credit_for is null and (select coalesce(sum((p ->> 'amount')::numeric),0) from jsonb_array_elements(s.payments) p) < s.total then
    perform api_error(409, 'Esta venta se compensó en un cambio. Usa Cambio o devolución e indica cómo se hará el reintegro completo.');
  end if;
  if s.credit_for is not null then perform api_error(409, 'Una nota de crédito no se anula'); end if;
  if exists (select 1 from sales where credit_for = s.id) then perform api_error(409, 'Esta venta ya tuvo devoluciones: devuelve el resto desde Vender → Cambio o devolución'); end if;
  -- Las compras de prueba no mueven plata real: no necesitan caja.
  if not s.test then v_sess := sale_session(p_register); end if;
  update sales set status = 'anulada', voided_at = clock_timestamp(), void_reason = trim(p_reason), void_session_id = v_sess.id
  where id = p_id returning * into s;
  for line in select * from jsonb_array_elements(s.items) loop
    update products set stock = stock + (line ->> 'qty')::int, updated_at = s.voided_at where id = line ->> 'productId';
    if found then
      insert into movements (product_id, date, delta, reason, user_id, note)
      values (line ->> 'productId', s.voided_at, (line ->> 'qty')::int, 'venta', auth.uid()::text, 'Anulación ' || invoice_label(s.invoice_type, s.number));
    end if;
  end loop;
  perform log_audit('Venta anulada', invoice_label(s.invoice_type, s.number) || ' · ' || fmt_price(s.total) || ' · Motivo: ' || s.void_reason
    || case when v_sess.id is not null and v_sess.id is distinct from s.session_id
         then ' · devuelto desde ' || (select name from registers where id = v_sess.register_id) || ' (sesión de ' || v_sess.responsible_name || ')' else '' end);
  perform touch('products');
  perform touch('sales');
  return sale_json(s);
end $$;
