-- 0024 · Control de plata, stock y cuentas
--
--   approval_limit          monto desde el que una devolución o un egreso necesita al dueño (lo fija el dueño)
--   exchange                se devuelve por el medio con que se pagó; si no, o si supera el monto, hace falta autorización
--   cash_movement_add       egresos: solo el responsable del turno y hasta el monto (sumando el turno)
--   session_json/_detail    el conteo a ciegas no muestra importes por medio ni por venta
--   register_close          quien cuenta a ciegas cierra con su conteo; la explicación se escribe después (register_explain)
--   product_undo_restock    solo deshace una reposición propia, reciente y de esa cantidad
--   supplier_claim_create   el repositor informa dañados; sacarlos del stock lo aprueba el dueño
--   stock_request_resolve   vender mientras espera no invalida el recuento
--   admin_*                 el Admin no crea ni cambia cuentas de dueño; de la configuración no toca lo que es plata
-- Requiere 0023. No borra datos. Se puede aplicar más de una vez.

alter table public.settings add column if not exists approval_limit numeric(12, 2) not null default 50000;

create or replace function public.settings_json(s public.settings) returns jsonb
language sql stable as $$
  select jsonb_build_object('fixedCosts', s.fixed_costs, 'defaultMargin', s.default_margin, 'ivaRate', s.iva_rate, 'business', s.business,
    'reservationDays', s.reservation_days, 'cards', s.cards, 'approvalLimit', s.approval_limit)
$$;

create or replace function public.settings_update(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s settings;
  v_problem text;
begin
  perform req('ajustes.gestionar');
  -- El Admin se encarga del programa: emisor y reservas. Lo que es plata lo decide el dueño.
  if not can('precios.editar') and exists (select 1 from jsonb_object_keys(p) k where k not in ('business', 'reservationDays')) then
    perform api_error(403, 'Eso lo cambia el dueño.');
  end if;
  if p ? 'approvalLimit' and ((p ->> 'approvalLimit')::numeric is null or (p ->> 'approvalLimit')::numeric not between 0 and 1000000000) then
    perform api_error(400, 'El monto tiene que ser un importe válido');
  end if;
  if p ? 'reservationDays' and ((p ->> 'reservationDays')::numeric is null or (p ->> 'reservationDays')::numeric not between 1 and 60
     or (p ->> 'reservationDays')::numeric <> trunc((p ->> 'reservationDays')::numeric)) then
    perform api_error(400, 'La duración de las reservas tiene que ser entre 1 y 60 días');
  end if;
  if p ? 'cards' then
    v_problem := cards_problem(p -> 'cards');
    if v_problem is not null then perform api_error(400, v_problem); end if;
  end if;
  update settings set
    fixed_costs = coalesce(p -> 'fixedCosts', fixed_costs), default_margin = coalesce((p ->> 'defaultMargin')::numeric, default_margin),
    iva_rate = coalesce((p ->> 'ivaRate')::numeric, iva_rate), business = coalesce(p -> 'business', business),
    reservation_days = coalesce((p ->> 'reservationDays')::int, reservation_days),
    cards = coalesce(p -> 'cards', cards),
    approval_limit = coalesce(round((p ->> 'approvalLimit')::numeric, 2), approval_limit)
  where id = 1 returning * into s;
  perform log_audit('Configuración actualizada', (select string_agg(k, ', ') from jsonb_object_keys(p) k));
  perform touch('settings');
  return settings_json(s);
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
      else coalesce((select jsonb_agg(jsonb_build_object('method', pm, 'amount', case when p_with_expected then amt end, 'sales', ns, 'refunds', nr, 'voids', nv) order by pm) from m), '[]') end,
    'cashIn', (select inc from mv), 'cashOut', (select egr from mv),
    'expectedCash', case when p_with_expected or s.closed_at is not null then
      coalesce(s.expected_cash, round(s.opening_cash + coalesce((select amt from m where pm = 'efectivo'), 0) + (select inc from mv) - (select egr from mv), 2)) end,
    'countedCash', s.counted_cash, 'difference', s.difference, 'keptCash', s.kept_cash, 'note', s.note)
$$;

create or replace function public.session_detail(p_session text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s register_sessions;
  v_blind boolean;
begin
  perform req('caja.cerrar');
  select * into s from register_sessions where id = p_session;
  if s.id is null then perform api_error(404, 'La sesión de caja ya no existe'); end if;
  if not register_can_operate(s.register_id) then perform api_error(403, 'No estás habilitado para ver esta caja.'); end if;
  -- A ciegas: con los importes de cada venta se podría sumar lo esperado.
  v_blind := s.closed_at is null and not can('caja.historial');
  return session_json(s, can('caja.historial') or s.closed_at is not null) || jsonb_build_object(
    'registerName', (select name from registers where id = s.register_id),
    'movements', coalesce((select jsonb_agg(jsonb_build_object('kind', m.kind, 'amount', m.amount, 'reason', m.reason, 'userName', m.user_name, 'at', m.at) order by m.at)
      from cash_movements m where m.session_id = s.id), '[]'),
    'sales', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'label', sale_label(x), 'at', x.at, 'total', case when not v_blind then x.total end, 'paymentMethod', x.payment_method, 'payments', case when not v_blind then x.payments end,
        'status', x.status, 'userName', coalesce((select name from profiles where id::text = x.user_id), 'Usuario'),
        'voidedHere', x.void_session_id = s.id and x.session_id is distinct from s.id, 'voidedAt', x.voided_at) order by coalesce(case when x.session_id is distinct from s.id then x.voided_at end, x.at))
      from sales x where (x.session_id = s.id or (x.void_session_id = s.id and x.status = 'anulada')) and not x.test), '[]'));
end $$;

create or replace function public.register_close(p_session text, p_counted numeric, p_kept numeric, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s register_sessions;
  v_expected numeric;
  v_sum jsonb;
begin
  perform req('caja.cerrar');
  if p_counted is null or p_counted < 0 then perform api_error(400, 'Escribe cuánto efectivo contaste'); end if;
  if p_kept is null or p_kept < 0 or p_kept > p_counted then perform api_error(400, 'Lo que queda en caja tiene que estar entre 0 y lo contado'); end if;
  select * into s from register_sessions where id = p_session for update;
  if s.id is null then perform api_error(404, 'La sesión de caja ya no existe'); end if;
  if s.closed_at is not null then perform api_error(409, 'Esa caja ya se cerró'); end if;
  if s.responsible_id is distinct from auth.uid() and not can('cajas.gestionar') then
    perform api_error(403, 'Solo ' || s.responsible_name || ' (responsable) o el dueño pueden cerrar esta caja.');
  end if;
  v_sum := session_json(s, true);
  v_expected := (v_sum ->> 'expectedCash')::numeric;
  if abs(round(p_counted - v_expected, 2)) > 1000 and coalesce(trim(p_note), '') = '' and can('caja.historial') then
    perform api_error(400, 'La diferencia es de más de $ 1.000: escribe en la nota qué pasó.');
  end if;
  update register_sessions set closed_at = now(), closed_by = auth.uid(), closed_by_name = coalesce((select name from profiles where id = auth.uid()), 'Usuario'),
    expected_cash = v_expected, counted_cash = round(p_counted, 2), difference = round(p_counted - v_expected, 2), kept_cash = round(p_kept, 2),
    by_method = v_sum -> 'byMethod', note = trim(coalesce(p_note, ''))
  where id = s.id returning * into s;
  perform log_audit('Cierre de caja', (select name from registers where id = s.register_id) || ' · responsable ' || s.responsible_name
    || ' · esperado ' || fmt_price(s.expected_cash) || ' · contado ' || fmt_price(s.counted_cash)
    || ' · ' || case when s.difference = 0 then 'sin diferencia' when s.difference > 0 then 'sobran ' || fmt_price(s.difference) else 'faltan ' || fmt_price(-s.difference) end);
  perform touch('sales');
  return session_json(s, true);
end $$;

/** Explicar la diferencia después de un cierre a ciegas (una sola vez). */
create or replace function public.register_explain(p_session text, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s register_sessions;
begin
  perform req('caja.cerrar');
  if length(trim(coalesce(p_note, ''))) < 3 then perform api_error(400, 'Escribe qué pasó'); end if;
  select * into s from register_sessions where id = p_session for update;
  if s.id is null or s.closed_at is null then perform api_error(404, 'Ese cierre no existe'); end if;
  if s.closed_by is distinct from auth.uid() then perform api_error(403, 'Lo explica quien cerró la caja.'); end if;
  if s.note <> '' then perform api_error(409, 'Ese cierre ya tiene una nota'); end if;
  update register_sessions set note = left(trim(p_note), 200) where id = s.id returning * into s;
  perform log_audit('Diferencia de caja explicada', (select name from registers where id = s.register_id) || ' · ' || s.note);
  perform touch('sales');
  return session_json(s, true);
end $$;

create or replace function public.cash_movement_add(p_session text, p_kind text, p_amount numeric, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s register_sessions;
begin
  perform req('caja.cerrar');
  if p_kind not in ('ingreso', 'egreso') then perform api_error(400, 'Tipo de movimiento inválido'); end if;
  if p_amount is null or p_amount <= 0 then perform api_error(400, 'El monto tiene que ser mayor a $0'); end if;
  if coalesce(trim(p_reason), '') = '' then perform api_error(400, 'Escribe el motivo del movimiento'); end if;
  select * into s from register_sessions where id = p_session for update;
  if s.id is null then perform api_error(404, 'La sesión de caja ya no existe'); end if;
  if s.closed_at is not null then perform api_error(409, 'Esa caja ya se cerró'); end if;
  if not register_can_operate(s.register_id) then perform api_error(403, 'No estás habilitado para operar esta caja.'); end if;
  if p_kind = 'egreso' and not can('cajas.gestionar') then
    if s.responsible_id is distinct from auth.uid() then
      perform api_error(403, 'Los egresos los registra ' || s.responsible_name || ', responsable del turno, o el dueño.');
    end if;
    if p_amount + coalesce((select sum(amount) from cash_movements where session_id = s.id and kind = 'egreso' and user_id = auth.uid()), 0)
        > (select approval_limit from settings where id = 1) then
      perform api_error(403, 'Los egresos de más de ' || fmt_price((select approval_limit from settings where id = 1)) || ' en el turno los registra el dueño.');
    end if;
  end if;
  insert into cash_movements (session_id, kind, amount, reason, user_id, user_name)
  values (s.id, p_kind, round(p_amount, 2), trim(p_reason), auth.uid(), coalesce((select name from profiles where id = auth.uid()), 'Usuario'));
  perform log_audit(case when p_kind = 'ingreso' then 'Ingreso de caja' else 'Egreso de caja' end,
    (select name from registers where id = s.register_id) || ' · ' || fmt_price(p_amount) || ' · ' || trim(p_reason));
  perform touch('sales');
  return session_json(s, can('caja.historial'));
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
      if -v_net + coalesce((select -sum(c.total) from sales c where c.credit_for = o.id and c.id <> n.id), 0) > v_limit then
        perform api_error(403, 'Devolver más de ' || fmt_price(v_limit) || ' de una venta necesita la autorización del dueño.');
      end if;
      -- Por el mismo medio y hasta lo que se pagó con él. Una venta que salió de un cambio no dice con qué se pagó en realidad.
      if coalesce(o.request_id, '') like '%:venta' or exists (
        select 1 from jsonb_array_elements(v_parts) x
        where (x ->> 'amount')::numeric > coalesce((select sum(e.amount) from payment_entries(o) e where e.method = x ->> 'method'), 0)
          + coalesce((select sum(e.amount) from sales c cross join lateral payment_entries(c) e where c.credit_for = o.id and c.id <> n.id and e.method = x ->> 'method'), 0)) then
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
    update team_requests set status = 'resuelta', resolution = coalesce(resolution,'') || ' · Utilizada en ' || sale_label(n), resolved_at = clock_timestamp() where id = v_authorization.id;
    perform touch('teamRequests');
  end if;
  perform touch('products');
  perform touch('sales');
  return jsonb_build_object('credit', sale_json_safe(n), 'sale', v_new);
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
    -- Desde la devolución se pide por la venta elegida; escribiendo el comprobante, solo fuera de plazo.
    select * into s from sales where id = p_target and status = 'completada' and credit_for is null;
    if s.id is null and v_ticket !~ '^[ABX]-[0-9]{1,8}$' then perform api_error(400, 'Escribe el comprobante como B-12, A-34 o X-56.'); end if;
    if s.id is null then select * into s from sales where invoice_type = left(v_ticket,1) and number = substr(v_ticket,3)::int and status = 'completada'
      and credit_for is null and at < now() - interval '180 days' order by at desc limit 1; end if;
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
  return sale_json_safe(s) || jsonb_build_object('returned', returned_qty(s.id), 'outOfWindow', s.at < now() - interval '180 days', 'authorizationId', p_id);
end $$;

create or replace function public.product_restock(p_id text, p_qty int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r products;
begin
  perform req('productos.reponer');
  if p_qty is null or p_qty <= 0 then perform api_error(400, 'La cantidad debe ser un número entero mayor a 0'); end if;
  update products set stock = stock + p_qty, updated_at = now() where id = p_id returning * into r;
  if r.id is null then perform api_error(404, 'El producto ya no existe'); end if;
  insert into movements (product_id, delta, reason, user_id, note) values (r.id, p_qty, 'ingreso', auth.uid()::text, 'Reposición');
  perform log_audit('Ingreso sin recepción', r.name || ': +' || p_qty || ' u');
  perform touch('products');
  return product_json(r);
end $$;

create or replace function public.product_undo_restock(p_id text, p_qty int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r products;
begin
  perform req('productos.reponer');
  select * into r from products where id = p_id for update;
  if r.id is null then perform api_error(404, 'El producto ya no existe'); end if;
  if p_qty is null or p_qty <= 0 or (
      select count(*) filter (where note = 'Reposición' and delta = p_qty) - count(*) filter (where note = 'Reposición deshecha' and delta = -p_qty)
      from movements where product_id = p_id and user_id = auth.uid()::text and reason = 'ingreso' and date > now() - interval '30 minutes') < 1 then
    perform api_error(409, 'Solo se deshace una reposición tuya de los últimos 30 minutos.');
  end if;
  if r.stock < p_qty then perform api_error(409, 'Ya no quedan esas unidades: pide un ajuste al dueño.'); end if;
  update products set stock = stock - p_qty, updated_at = now() where id = p_id returning * into r;
  insert into movements (product_id, delta, reason, user_id, note) values (p_id, -p_qty, 'ingreso', auth.uid()::text, 'Reposición deshecha');
  perform log_audit('Reposición deshecha', r.name || ': −' || p_qty || ' u');
  perform touch('products');
  return product_json(r);
end $$;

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
    if can('stock.ajustar') then
    update products set stock = stock - v_qty, updated_at = now() where id = pr.id;
    insert into movements (product_id, delta, reason, user_id, note)
    values (pr.id, -v_qty, 'ajuste', auth.uid()::text, 'Llegó dañado · reclamo a ' || sp.name);
    perform touch('products');
    end if;
  end if;
  if v_disc and not can('stock.ajustar') then
    -- Sacar unidades del stock lo aprueba el dueño (queda en su bandeja).
    insert into stock_adjustment_requests (id, product_id, product_name, author_id, author_name, counted, observed_stock, stock_version, reason)
    values (new_id('dmg'), pr.id, pr.name, auth.uid(), v_user, pr.stock - v_qty, pr.stock, pr.stock_version, left('Dañados · reclamo a ' || sp.name || ' · ' || trim(coalesce(p ->> 'note', '')), 300));
    perform touch('stockRequests');
    v_disc := false;
  end if;
  insert into supplier_claims (id, supplier_id, supplier_name, product_id, product_name, qty, unit_cost, request, note, stock_discounted, user_id, user_name)
  values (new_id('rcl'), sp.id, sp.name, pr.id, pr.name, v_qty, pr.cost, v_req, left(trim(coalesce(p ->> 'note', '')), 300), v_disc, auth.uid(), v_user)
  returning * into c;
  perform log_audit('Reclamo a proveedor', sp.name || ' · ' || v_qty || '× ' || pr.name || ' dañado · pide ' || v_req || case when v_disc then ' · descontado del stock' else '' end);
  perform touch('supplierClaims');
  return claim_json(c);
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

create or replace function public.admin_set_role(p_id uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u profiles;
begin
  perform req('usuarios.gestionar');
  if p_role not in ('dueno', 'vendedor', 'repositor') then perform api_error(400, 'El rol Admin no se puede asignar.'); end if;
  select * into u from profiles where id = p_id;
  if u.id is null then perform api_error(404, 'El usuario ya no existe'); end if;
  if u.role = 'admin' then perform api_error(400, 'Al Admin no se le puede cambiar el rol.'); end if;
  if my_role() = 'admin' and not admin_is_full() and (u.role = 'dueno' or p_role = 'dueno') then perform api_error(403, 'Las cuentas de dueño las maneja un dueño.'); end if;
  if u.role = 'dueno' and p_role <> 'dueno' and active_owners(p_id) < 1 then perform api_error(400, 'Debe quedar al menos un dueño activo.'); end if;
  update profiles set role = p_role where id = p_id returning * into u;
  perform log_audit('Cambio de rol', '«' || u.username || '» → ' || role_label(p_role));
  return profile_json(u);
end $$;

create or replace function public.admin_set_active(p_id uuid, p_active boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u profiles;
begin
  perform req('usuarios.gestionar');
  select * into u from profiles where id = p_id;
  if u.id is null then perform api_error(404, 'El usuario ya no existe'); end if;
  if p_id = auth.uid() then perform api_error(400, 'No puedes desactivar tu propio usuario.'); end if;
  if u.role = 'admin' then perform api_error(400, 'El Admin no se puede desactivar.'); end if;
  if my_role() = 'admin' and not admin_is_full() and (u.role = 'dueno') then perform api_error(403, 'Las cuentas de dueño las maneja un dueño.'); end if;
  if not p_active and u.role = 'dueno' and active_owners(p_id) < 1 then perform api_error(400, 'Debe quedar al menos un dueño activo.'); end if;
  update profiles set active = p_active, approved = approved or p_active where id = p_id returning * into u;
  perform log_audit(case when p_active then 'Usuario reactivado' else 'Usuario desactivado' end, '«' || u.username || '»');
  return profile_json(u);
end $$;

create or replace function public.admin_approve_user(p_id uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u profiles;
begin
  perform req('usuarios.gestionar');
  if p_role not in ('dueno', 'vendedor', 'repositor') then perform api_error(400, 'Rol inválido'); end if;
  if exists (select 1 from profiles where id = p_id and role = 'admin') then perform api_error(400, 'Al Admin no se le puede cambiar el rol.'); end if;
  if my_role() = 'admin' and not admin_is_full() and (p_role = 'dueno' or exists (select 1 from profiles where id = p_id and role = 'dueno')) then perform api_error(403, 'Las cuentas de dueño las maneja un dueño.'); end if;
  update profiles set role = p_role, active = true, approved = true where id = p_id returning * into u;
  if u.id is null then perform api_error(404, 'El usuario ya no existe'); end if;
  perform log_audit('Usuario creado', '«' || u.username || '» como ' || role_label(p_role));
  return profile_json(u);
end $$;

revoke all on function public.register_explain(text, text) from public, anon;
grant execute on function public.register_explain(text, text) to authenticated;
