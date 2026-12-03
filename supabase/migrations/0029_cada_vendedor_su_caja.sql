-- 0029 · El vendedor solo ve su caja
--
--   registers_list      quien no administra cajas ve la que tiene abierta a su nombre y las suyas cerradas; de las demás, nada
--   session_detail, cash_movement_add   solo el responsable del turno o el dueño
-- Requiere 0028. No borra datos. Se puede aplicar más de una vez.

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
      'lastClosed', case when v_mgr then (select jsonb_build_object('responsibleName', x.responsible_name, 'closedByName', x.closed_by_name, 'closedAt', x.closed_at, 'keptCash', x.kept_cash)
        from register_sessions x where x.register_id = r.id and x.closed_at is not null order by x.closed_at desc limit 1) end
    ) order by lower(r.name))
    from registers r
    where v_mgr or (r.active and register_can_operate(r.id) and not exists (
      select 1 from register_sessions x where x.register_id = r.id and x.closed_at is null and x.responsible_id is distinct from auth.uid()))),
    -- Hay cajas pero ninguna suya: la pantalla se entera sin saber cuáles son.
    case when not v_mgr and exists (select 1 from registers where active) then
      '[{"id": "ajena", "name": "", "active": true, "openingFund": 0, "userIds": [], "canOperate": false, "hasHistory": true, "session": null, "lastClosed": null}]'::jsonb
    else '[]'::jsonb end);
end $$;

create or replace function public.session_detail(p_session text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s register_sessions;
  v_blind boolean;
begin
  perform req('caja.cerrar');
  select * into s from register_sessions where id = p_session;
  if s.id is null then perform api_error(404, 'La sesión de caja ya no existe'); end if;
  if s.responsible_id is distinct from auth.uid() and not can('cajas.gestionar') then perform api_error(403, 'Solo puedes ver tu caja.'); end if;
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
  if s.responsible_id is distinct from auth.uid() and not can('cajas.gestionar') then perform api_error(403, 'Solo puedes registrar movimientos en tu caja.'); end if;
  if p_kind = 'egreso' and not can('cajas.gestionar') then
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

create or replace function public.sale_session(p_register text) returns public.register_sessions
language plpgsql volatile security definer set search_path = public as $$
declare
  v register_sessions;
begin
  if nullif(trim(coalesce(p_register, '')), '') is null then
    if exists (select 1 from registers where active) then perform api_error(409, 'Elige en qué caja cobras (arriba del ticket).'); end if;
    return v;
  end if;
  if not register_can_operate(p_register) then perform api_error(403, 'No estás habilitado para operar esta caja.'); end if;
  select * into v from register_sessions where register_id = p_register and closed_at is null for share;
  if v.id is null then perform api_error(409, 'Esa caja está cerrada: ábrela en Caja para cobrar.'); end if;
  if v.responsible_id is distinct from auth.uid() then
    perform api_error(403, 'Esa caja es de otra persona: solo cobra su responsable. Usa una caja abierta a tu nombre.');
  end if;
  return v;
end $$;
