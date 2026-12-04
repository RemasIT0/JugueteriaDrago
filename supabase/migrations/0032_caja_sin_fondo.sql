-- 0032 · Caja sin fondo inicial: cuenta solo lo que se vende
--
--   La caja abre en $ 0 y al cerrar no queda fondo.
--   Quien cobra ve el total vendido de su turno por medio de pago (antes se contaba a ciegas) y el efectivo que debería tener.
-- Requiere 0031. No modifica ni borra datos: los cierres anteriores quedan como estaban. Se puede aplicar más de una vez.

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
    'openedAt', s.opened_at, 'openingCash', case when s.closed_at is null then 0 else s.opening_cash end, 'closedAt', s.closed_at, 'closedByName', s.closed_by_name,
    -- Una sesión cerrada muestra siempre lo que se guardó al cerrar: una anulación posterior no cambia el historial.
    'byMethod', case when s.closed_at is not null and s.by_method is not null then s.by_method
      else coalesce((select jsonb_agg(jsonb_build_object('method', pm, 'amount', amt, 'sales', ns, 'refunds', nr, 'voids', nv) order by pm) from m), '[]') end,
    'cashIn', (select inc from mv), 'cashOut', (select egr from mv),
    'expectedCash', coalesce(s.expected_cash, round(coalesce((select amt from m where pm = 'efectivo'), 0) + (select inc from mv) - (select egr from mv), 2)),
    'countedCash', s.counted_cash, 'difference', s.difference, 'keptCash', s.kept_cash, 'note', s.note)
$$;

create or replace function public.register_open(p_register text, p_opening numeric, p_responsible uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r registers;
  o register_sessions;
  s register_sessions;
  v_resp profiles;
  v_assigned uuid[];
begin
  perform req('caja.cerrar');
  p_opening := 0; -- sin fondo inicial: la caja cuenta solo lo que se vende
  select * into r from registers where id = p_register for update;
  if r.id is null then perform api_error(404, 'La caja ya no existe'); end if;
  if not r.active then perform api_error(409, 'La caja está desactivada'); end if;
  select coalesce(array_agg(u.user_id), '{}') into v_assigned from register_users u join profiles x on x.id = u.user_id where u.register_id = p_register and x.active;
  if not can('cajas.gestionar') then
    if not auth.uid() = any (v_assigned) then perform api_error(403, 'No estás habilitado para abrir esta caja.'); end if;
    -- El vendedor abre a su nombre.
    p_responsible := auth.uid();
  elsif cardinality(v_assigned) > 0 and not coalesce(p_responsible = any (v_assigned), false) then
    if cardinality(v_assigned) > 1 then perform api_error(400, 'Elige cuál de los vendedores asignados va a cobrar.'); end if;
    p_responsible := v_assigned[1];
  end if;
  select * into v_resp from profiles where id = coalesce(p_responsible, auth.uid());
  if v_resp.id is null or not v_resp.active then perform api_error(400, 'Elige un responsable activo'); end if;
  if v_resp.id <> auth.uid() and not exists (select 1 from register_users where register_id = p_register and user_id = v_resp.id) then
    perform api_error(400, v_resp.name || ' no está habilitado en esta caja.');
  end if;
  select * into o from register_sessions where register_id = p_register and closed_at is null;
  -- Quedó abierta a nombre de alguien que no la tiene asignada (el dueño) y sin uso: pasa al vendedor.
  if o.id is not null and v_resp.id = any (v_assigned) and not o.responsible_id = any (v_assigned) then
    if exists (select 1 from sales where session_id = o.id or void_session_id = o.id) or exists (select 1 from cash_movements where session_id = o.id) then
      perform api_error(409, o.responsible_name || ' ya hizo operaciones en esta caja: tiene que cerrarla para que la abras tú.');
    end if;
    update register_sessions set responsible_id = v_resp.id, responsible_name = v_resp.name, opening_cash = round(p_opening, 2), opened_at = now() where id = o.id returning * into s;
    perform log_audit('Apertura de caja', r.name || ' · pasa de ' || o.responsible_name || ' a ' || s.responsible_name);
    perform touch('sales');
    return session_json(s, can('caja.historial'));
  end if;
  if o.id is not null then perform api_error(409, r.name || ' ya está abierta por ' || o.responsible_name || ' desde las ' || to_char(o.opened_at at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI')); end if;
  insert into register_sessions (id, register_id, responsible_id, responsible_name, opening_cash)
  values (new_id('ses'), p_register, v_resp.id, v_resp.name, round(p_opening, 2))
  returning * into s;
  perform log_audit('Apertura de caja', r.name || ' · responsable ' || s.responsible_name
    || coalesce((select ' · recibe de ' || x.closed_by_name || ''
       from register_sessions x where x.register_id = r.id and x.closed_at is not null order by x.closed_at desc limit 1), ''));
  perform touch('sales');
  return session_json(s, can('caja.historial'));
end $$;

create or replace function public.session_detail(p_session text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s register_sessions;
begin
  perform req('caja.cerrar');
  select * into s from register_sessions where id = p_session;
  if s.id is null then perform api_error(404, 'La sesión de caja ya no existe'); end if;
  if s.responsible_id is distinct from auth.uid() and not can('cajas.gestionar') then perform api_error(403, 'Solo puedes ver tu caja.'); end if;
  return session_json(s, true) || jsonb_build_object(
    'registerName', (select name from registers where id = s.register_id),
    'movements', coalesce((select jsonb_agg(jsonb_build_object('kind', m.kind, 'amount', m.amount, 'reason', m.reason, 'userName', m.user_name, 'at', m.at) order by m.at)
      from cash_movements m where m.session_id = s.id), '[]'),
    'sales', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'label', sale_label(x), 'at', x.at, 'total', x.total, 'paymentMethod', x.payment_method, 'payments', x.payments,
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
  p_kept := 0;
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
  update register_sessions set opening_cash = 0, closed_at = now(), closed_by = auth.uid(), closed_by_name = coalesce((select name from profiles where id = auth.uid()), 'Usuario'),
    expected_cash = v_expected, counted_cash = round(p_counted, 2), difference = round(p_counted - v_expected, 2), kept_cash = round(p_kept, 2),
    by_method = v_sum -> 'byMethod', note = trim(coalesce(p_note, ''))
  where id = s.id returning * into s;
  perform log_audit('Cierre de caja', (select name from registers where id = s.register_id) || ' · responsable ' || s.responsible_name
    || ' · esperado ' || fmt_price(s.expected_cash) || ' · contado ' || fmt_price(s.counted_cash)
    || ' · ' || case when s.difference = 0 then 'sin diferencia' when s.difference > 0 then 'sobran ' || fmt_price(s.difference) else 'faltan ' || fmt_price(-s.difference) end);
  perform touch('sales');
  return session_json(s, true);
end $$;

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
  return jsonb_build_object('from', v_from, 'to', v_to, 'openingCash', 0, 'byMethod', v_methods,
    'cashNet', v_cash,
    'salesCount', (select count(*) from sales where status = 'completada' and not test and credit_for is null and at >= v_from and at < v_to),
    'refundsCount', (select count(*) from sales where status = 'completada' and not test and credit_for is not null and at >= v_from and at < v_to),
    'lastClosedBy', v_last.user_name);
end $$;

create or replace function public.cash_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('caja.cerrar');
  return cash_status_full();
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
  p_opening := 0;
  p_kept := 0;
  if p_counted is null or p_counted < 0 then perform api_error(400, 'Escribe cuánto efectivo contaste'); end if;
  perform pg_advisory_xact_lock(hashtext('dragotoy_cash'));
  st := cash_status_full();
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
