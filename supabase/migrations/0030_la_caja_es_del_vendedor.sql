-- 0030 · La caja es del vendedor asignado
--
--   register_open    el vendedor asignado abre su caja con el fondo que fijó el dueño; con vendedores asignados nunca queda a nombre
--                    del dueño, y si ya había quedado así (sin operaciones) pasa al vendedor
--   registers_list   el vendedor ve su caja aunque el dueño la haya abierto por error
-- El dueño la puede abrir a nombre del vendedor, verla y cerrarla. Requiere 0029. No borra datos. Se puede aplicar más de una vez.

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
  if p_opening is null or p_opening < 0 then perform api_error(400, 'El fondo inicial no puede ser negativo'); end if;
  select * into r from registers where id = p_register for update;
  if r.id is null then perform api_error(404, 'La caja ya no existe'); end if;
  if not r.active then perform api_error(409, 'La caja está desactivada'); end if;
  select coalesce(array_agg(u.user_id), '{}') into v_assigned from register_users u join profiles x on x.id = u.user_id where u.register_id = p_register and x.active;
  if not can('cajas.gestionar') then
    if not auth.uid() = any (v_assigned) then perform api_error(403, 'No estás habilitado para abrir esta caja.'); end if;
    -- El vendedor abre a su nombre y con el fondo que fijó el dueño.
    p_responsible := auth.uid();
    p_opening := r.opening_fund;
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
    perform log_audit('Apertura de caja', r.name || ' · pasa de ' || o.responsible_name || ' a ' || s.responsible_name || ' · fondo ' || fmt_price(s.opening_cash));
    perform touch('sales');
    return session_json(s, can('caja.historial'));
  end if;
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
      'session', (select session_json(x, v_exp) from register_sessions x where x.register_id = r.id and x.closed_at is null and register_can_operate(r.id) and (v_mgr or x.responsible_id = auth.uid())),
      -- Traspaso entre turnos: quién cerró antes y cuánto dejó de fondo en el cajón.
      'lastClosed', case when v_mgr then (select jsonb_build_object('responsibleName', x.responsible_name, 'closedByName', x.closed_by_name, 'closedAt', x.closed_at, 'keptCash', x.kept_cash)
        from register_sessions x where x.register_id = r.id and x.closed_at is not null order by x.closed_at desc limit 1) end
    ) order by lower(r.name))
    from registers r
    where v_mgr or (r.active and register_can_operate(r.id) and not exists (
      select 1 from register_sessions x where x.register_id = r.id and x.closed_at is null and x.responsible_id is distinct from auth.uid()
        and exists (select 1 from register_users u where u.register_id = r.id and u.user_id = x.responsible_id)))),
    -- Hay cajas pero ninguna suya: la pantalla se entera sin saber cuáles son.
    case when not v_mgr and exists (select 1 from registers where active) then
      '[{"id": "ajena", "name": "", "active": true, "openingFund": 0, "userIds": [], "canOperate": false, "hasHistory": true, "session": null, "lastClosed": null}]'::jsonb
    else '[]'::jsonb end);
end $$;

