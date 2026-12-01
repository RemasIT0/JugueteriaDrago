-- 0011 · Varias cajas con sesiones, responsables y movimientos
--
-- Entidades:
--   registers          la caja física (nombre, activa/inactiva)
--   register_users     qué empleados pueden operar cada caja
--   register_sessions  una apertura de caja: un único responsable, fondo inicial, conteo a ciegas y cierre
--   cash_movements     ingresos y egresos de efectivo dentro de una sesión (con motivo y empleado)
--   sales.register_id / sales.session_id  cada venta, devolución y retiro del mostrador queda en su caja y sesión
--
-- Reglas que garantiza la base (no solo la pantalla):
--   · una sola sesión abierta por caja (índice único);
--   · solo operan la caja los empleados autorizados (el dueño y el Admin, todas);
--   · el efectivo esperado = fondo + ventas y devoluciones en EFECTIVO + ingresos − egresos
--     (tarjeta, transferencia y Mercado Pago no suman al cajón);
--   · el vendedor no ve el esperado hasta contar (conteo a ciegas); el dueño sí;
--   · una caja con historial no se borra (se desactiva);
--   · el cierre exige nota si la diferencia supera $1.000 y se confirma en pantalla.
--
-- Compatibilidad: mientras el dueño no cree ninguna caja, todo funciona como antes (cierre clásico).
-- No borra ni cambia datos existentes. NO aplicada en producción: se aplica en el SQL Editor cuando se decida.

-- ── Tablas ─────────────────────────────────────────────────────────────────────
create table if not exists public.registers (
  id text primary key,
  name text not null,
  active boolean not null default true,
  -- Fondo con el que abre la caja: lo fija el dueño; no se cambia mientras está abierta.
  opening_fund numeric(12, 2) not null default 0 check (opening_fund >= 0),
  created_at timestamptz not null default now()
);
create unique index if not exists registers_name_key on public.registers (lower(name));

create table if not exists public.register_users (
  register_id text not null references public.registers (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  primary key (register_id, user_id)
);

create table if not exists public.register_sessions (
  id text primary key,
  register_id text not null references public.registers (id),
  responsible_id uuid not null,
  responsible_name text not null,
  opened_at timestamptz not null default now(),
  opening_cash numeric(12, 2) not null check (opening_cash >= 0),
  closed_at timestamptz,
  closed_by uuid,
  closed_by_name text,
  expected_cash numeric(12, 2),
  counted_cash numeric(12, 2),
  difference numeric(12, 2),
  kept_cash numeric(12, 2),
  by_method jsonb,
  note text not null default ''
);
-- Nunca dos sesiones abiertas en la misma caja (también entre dispositivos a la vez).
create unique index if not exists register_sessions_one_open on public.register_sessions (register_id) where closed_at is null;
create index if not exists register_sessions_register_idx on public.register_sessions (register_id, opened_at desc);

create table if not exists public.cash_movements (
  id bigserial primary key,
  session_id text not null references public.register_sessions (id),
  kind text not null check (kind in ('ingreso', 'egreso')),
  amount numeric(12, 2) not null check (amount > 0),
  reason text not null,
  user_id uuid,
  user_name text not null,
  at timestamptz not null default now()
);
create index if not exists cash_movements_session_idx on public.cash_movements (session_id, at);

alter table public.sales add column if not exists register_id text references public.registers (id);
alter table public.sales add column if not exists session_id text references public.register_sessions (id);
create index if not exists sales_session_idx on public.sales (session_id) where session_id is not null;

-- Sin políticas: solo se accede por las funciones de abajo.
alter table public.registers enable row level security;
alter table public.register_users enable row level security;
alter table public.register_sessions enable row level security;
alter table public.cash_movements enable row level security;

-- ── Permisos ───────────────────────────────────────────────────────────────────
create or replace function public.perm_roles(p text) returns text[]
language sql immutable as $$
  select case p
    when 'inventario.ver' then '{dueno,vendedor}'
    when 'productos.crear' then '{dueno,vendedor}'
    when 'productos.reponer' then '{dueno,vendedor}'
    when 'productos.fotos' then '{dueno,vendedor}'
    when 'stock.ajustar' then '{dueno}'
    when 'productos.eliminar' then '{dueno}'
    when 'productos.importar' then '{dueno}'
    when 'precios.editar' then '{dueno}'
    when 'proveedores.ver' then '{dueno,vendedor}'
    when 'categorias.ver' then '{dueno,vendedor}'
    when 'categorias.crear' then '{dueno,vendedor}'
    when 'categorias.editar' then '{dueno}'
    when 'proveedores.gestionar' then '{dueno}'
    when 'temporadas.ver' then '{dueno,vendedor}'
    when 'temporadas.gestionar' then '{dueno}'
    when 'descuentos.gestionar' then '{dueno}'
    when 'costos.ver' then '{dueno}'
    when 'ventas.ver' then '{dueno}'
    when 'ventas.crear' then '{dueno,vendedor}'
    when 'ventas.devolver' then '{dueno,vendedor}'
    when 'ventas.anular' then '{dueno}'
    when 'pedidos.gestionar' then '{dueno,vendedor}'
    when 'caja.cerrar' then '{dueno,vendedor}'
    when 'caja.historial' then '{dueno}'
    when 'cajas.gestionar' then '{dueno}'
    when 'facturacion.ver' then '{dueno}'
    when 'ajustes.gestionar' then '{dueno}'
    when 'reportes.ver' then '{dueno}'
    when 'usuarios.gestionar' then '{dueno}'
    when 'actividad.ver' then '{dueno}'
    when 'respaldo.gestionar' then '{dueno}'
    else '{}'
  end::text[]
$$;

-- ── Ayudantes ──────────────────────────────────────────────────────────────────
/** ¿Puede operar esta caja quien llama? El dueño y el Admin, todas; los demás, las autorizadas. */
create or replace function public.register_can_operate(p_register text) returns boolean
language sql stable security definer set search_path = public as $$
  select can('cajas.gestionar') or exists (select 1 from register_users where register_id = p_register and user_id = auth.uid())
$$;

/**
 * Sesión en la que se registra una operación del mostrador. Si la tienda no usa cajas, devuelve vacío (como antes).
 * Si las usa: exige caja elegida, abierta y autorizada.
 */
create or replace function public.sale_session(p_register text) returns public.register_sessions
language plpgsql stable security definer set search_path = public as $$
declare
  v register_sessions;
begin
  if nullif(trim(coalesce(p_register, '')), '') is null then
    if exists (select 1 from registers where active) then perform api_error(409, 'Elige en qué caja cobras (arriba del ticket).'); end if;
    return v;
  end if;
  if not register_can_operate(p_register) then perform api_error(403, 'No estás habilitado para operar esta caja.'); end if;
  select * into v from register_sessions where register_id = p_register and closed_at is null;
  if v.id is null then perform api_error(409, 'Esa caja está cerrada: ábrela en Cierre de caja para cobrar.'); end if;
  return v;
end $$;

/** Resumen de una sesión. El efectivo esperado solo para quien puede verlo (o una vez cerrada). */
create or replace function public.session_json(s public.register_sessions, p_with_expected boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  with m as (
    select payment_method pm, round(sum(total), 2) amt, count(*) filter (where credit_for is null) ns, count(*) filter (where credit_for is not null) nr
    from sales where session_id = s.id and status = 'completada' and not test group by payment_method
  ), mv as (
    select coalesce(sum(amount) filter (where kind = 'ingreso'), 0) inc, coalesce(sum(amount) filter (where kind = 'egreso'), 0) egr
    from cash_movements where session_id = s.id
  )
  select jsonb_build_object(
    'id', s.id, 'registerId', s.register_id, 'responsibleId', s.responsible_id, 'responsibleName', s.responsible_name,
    'openedAt', s.opened_at, 'openingCash', s.opening_cash, 'closedAt', s.closed_at, 'closedByName', s.closed_by_name,
    'byMethod', coalesce((select jsonb_agg(jsonb_build_object('method', pm, 'amount', amt, 'sales', ns, 'refunds', nr, 'voids', 0) order by pm) from m), '[]'),
    'cashIn', (select inc from mv), 'cashOut', (select egr from mv),
    'expectedCash', case when p_with_expected or s.closed_at is not null then
      coalesce(s.expected_cash, round(s.opening_cash + coalesce((select amt from m where pm = 'efectivo'), 0) + (select inc from mv) - (select egr from mv), 2)) end,
    'countedCash', s.counted_cash, 'difference', s.difference, 'keptCash', s.kept_cash, 'note', s.note)
$$;

-- ── Cajas ──────────────────────────────────────────────────────────────────────
/** Cajas visibles para quien llama, con su sesión abierta (si hay). El dueño ve todas, incluso inactivas. */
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
      'id', r.id, 'name', r.name, 'active', r.active, 'openingFund', r.opening_fund,
      'userIds', coalesce((select jsonb_agg(u.user_id) from register_users u where u.register_id = r.id), '[]'),
      'canOperate', register_can_operate(r.id),
      'hasHistory', exists (select 1 from register_sessions x where x.register_id = r.id) or exists (select 1 from sales x where x.register_id = r.id),
      'session', (select session_json(x, v_exp) from register_sessions x where x.register_id = r.id and x.closed_at is null)
    ) order by lower(r.name))
    from registers r
    where v_mgr or (r.active and exists (select 1 from register_users u where u.register_id = r.id and u.user_id = auth.uid()))), '[]');
end $$;

/** Crear o editar una caja (nombre, activa, empleados autorizados). */
create or replace function public.register_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id text := nullif(p ->> 'id', '');
  v_name text := trim(coalesce(p ->> 'name', ''));
  v_active boolean := coalesce((p ->> 'active')::boolean, true);
  v_fund numeric := (p ->> 'openingFund')::numeric;
  u text;
  r registers;
begin
  perform req('cajas.gestionar');
  if length(v_name) < 2 or length(v_name) > 40 then perform api_error(400, 'El nombre de la caja tiene que tener entre 2 y 40 letras'); end if;
  if v_fund is not null and v_fund < 0 then perform api_error(400, 'El fondo inicial no puede ser negativo'); end if;
  if exists (select 1 from registers where lower(name) = lower(v_name) and id is distinct from v_id) then perform api_error(409, 'Ya hay una caja llamada «' || v_name || '»'); end if;
  if v_id is null then
    insert into registers (id, name, active, opening_fund) values (new_id('cja'), v_name, v_active, round(coalesce(v_fund, 0), 2)) returning * into r;
    perform log_audit('Caja creada', v_name);
  else
    select * into r from registers where id = v_id for update;
    if r.id is null then perform api_error(404, 'La caja ya no existe'); end if;
    if not v_active and exists (select 1 from register_sessions where register_id = v_id and closed_at is null) then
      perform api_error(409, 'Cierra la caja antes de desactivarla');
    end if;
    if v_fund is not null and v_fund is distinct from r.opening_fund
       and exists (select 1 from register_sessions where register_id = v_id and closed_at is null) then
      perform api_error(409, 'La caja está abierta: el fondo inicial se cambia cuando esté cerrada');
    end if;
    update registers set name = v_name, active = v_active, opening_fund = round(coalesce(v_fund, opening_fund), 2) where id = v_id returning * into r;
    perform log_audit('Caja editada', v_name || case when v_active then '' else ' (desactivada)' end);
  end if;
  if p ? 'userIds' then
    delete from register_users where register_id = r.id;
    for u in select * from jsonb_array_elements_text(coalesce(p -> 'userIds', '[]')) loop
      if not exists (select 1 from profiles where id = u::uuid) then perform api_error(400, 'Un empleado elegido ya no existe'); end if;
      insert into register_users (register_id, user_id) values (r.id, u::uuid) on conflict do nothing;
    end loop;
  end if;
  perform touch('sales');
  return jsonb_build_object('id', r.id, 'name', r.name, 'active', r.active, 'openingFund', r.opening_fund);
end $$;

/** Borrar solo cajas sin historial; con historial se desactivan. */
create or replace function public.register_delete(p_id text) returns void
language plpgsql security definer set search_path = public as $$
declare
  r registers;
begin
  perform req('cajas.gestionar');
  select * into r from registers where id = p_id for update;
  if r.id is null then return; end if;
  if exists (select 1 from register_sessions where register_id = p_id) or exists (select 1 from sales where register_id = p_id) then
    perform api_error(409, 'La caja tiene historial: no se puede borrar. Desactívala.');
  end if;
  delete from registers where id = p_id;
  perform log_audit('Caja eliminada', r.name);
  perform touch('sales');
end $$;

-- ── Sesiones ───────────────────────────────────────────────────────────────────
/** Abrir la caja con un fondo (el dueño lo puede ajustar; el vendedor usa el fijado): quien la abre queda como único responsable. */
create or replace function public.register_open(p_register text, p_opening numeric) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r registers;
  o register_sessions;
  s register_sessions;
begin
  perform req('caja.cerrar');
  if p_opening is null or p_opening < 0 then perform api_error(400, 'El fondo inicial no puede ser negativo'); end if;
  select * into r from registers where id = p_register for update;
  if r.id is null then perform api_error(404, 'La caja ya no existe'); end if;
  if not r.active then perform api_error(409, 'La caja está desactivada'); end if;
  if not register_can_operate(p_register) then perform api_error(403, 'No estás habilitado para abrir esta caja.'); end if;
  -- El fondo lo fija el dueño: quien no administra cajas abre con ese monto.
  if not can('cajas.gestionar') then p_opening := r.opening_fund; end if;
  select * into o from register_sessions where register_id = p_register and closed_at is null;
  if o.id is not null then perform api_error(409, r.name || ' ya está abierta por ' || o.responsible_name || ' desde las ' || to_char(o.opened_at at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI')); end if;
  insert into register_sessions (id, register_id, responsible_id, responsible_name, opening_cash)
  values (new_id('ses'), p_register, auth.uid(), coalesce((select name from profiles where id = auth.uid()), 'Usuario'), round(p_opening, 2))
  returning * into s;
  perform log_audit('Apertura de caja', r.name || ' · fondo ' || fmt_price(s.opening_cash));
  perform touch('sales');
  return session_json(s, can('caja.historial'));
end $$;

/** Ingreso o egreso de efectivo (p. ej. pago de un flete). Queda con motivo y empleado. */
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
  insert into cash_movements (session_id, kind, amount, reason, user_id, user_name)
  values (s.id, p_kind, round(p_amount, 2), trim(p_reason), auth.uid(), coalesce((select name from profiles where id = auth.uid()), 'Usuario'));
  perform log_audit(case when p_kind = 'ingreso' then 'Ingreso de caja' else 'Egreso de caja' end,
    (select name from registers where id = s.register_id) || ' · ' || fmt_price(p_amount) || ' · ' || trim(p_reason));
  perform touch('sales');
  return session_json(s, can('caja.historial'));
end $$;

/**
 * Cierre con conteo a ciegas: se manda lo contado y recién la respuesta trae el esperado y la diferencia.
 * Cierra el responsable de la sesión o el dueño (que así puede reasignar la caja).
 */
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
  if abs(round(p_counted - v_expected, 2)) > 1000 and coalesce(trim(p_note), '') = '' then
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

/** Detalle de una sesión: resumen, movimientos de efectivo y comprobantes (quién hizo cada uno). */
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
    'sales', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'label', sale_label(x), 'at', x.at, 'total', x.total, 'paymentMethod', x.payment_method,
        'status', x.status, 'userName', coalesce((select name from profiles where id::text = x.user_id), 'Usuario')) order by x.at)
      from sales x where x.session_id = s.id and not x.test), '[]'));
end $$;

/** Historial de sesiones cerradas (responsables anteriores incluidos). Solo el dueño. */
create or replace function public.register_history(p_register text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('caja.historial');
  return coalesce((select jsonb_agg(session_json(x, true) || jsonb_build_object('registerName', (select name from registers where id = x.register_id)) order by x.closed_at desc)
    from (select * from register_sessions where closed_at is not null and (p_register is null or register_id = p_register) order by closed_at desc limit 200) x), '[]');
end $$;

-- ── Operaciones existentes, ahora vinculadas a caja y sesión ───────────────────
create or replace function public.sale_json(s public.sales) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', s.id, 'number', coalesce(s.number, 0), 'invoiceType', s.invoice_type, 'at', s.at, 'channel', s.channel,
    'customer', s.customer, 'items', s.items, 'subtotal', s.subtotal, 'couponCode', s.coupon_code, 'couponPercent', s.coupon_percent,
    'discountTotal', s.discount_total, 'total', s.total, 'iva', s.iva, 'paymentMethod', s.payment_method, 'status', s.status,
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

  if p ->> 'channel' = 'mostrador' then v_sess := sale_session(p ->> 'registerId'); end if;
  if v_type not in ('A', 'B', 'X') then perform api_error(400, 'Tipo de comprobante inválido'); end if;
  if v_method not in ('efectivo', 'debito', 'credito', 'transferencia', 'mercadopago') then perform api_error(400, 'Medio de pago inválido'); end if;
  if (p ->> 'installments') is not null and ((p ->> 'installments')::numeric <> trunc((p ->> 'installments')::numeric)) then perform api_error(400, 'Cantidad de cuotas inválida'); end if;
  v_n := coalesce((p ->> 'installments')::int, 1);
  v_card_pct := card_percent(v_method, v_card, v_n);
  if jsonb_array_length(coalesce(p -> 'items', '[]')) = 0 then perform api_error(400, 'El carrito está vacío'); end if;
  if coalesce(trim(p -> 'customer' ->> 'name'), '') = '' then perform api_error(400, 'Escribe el nombre de quien compra'); end if;
  if v_type = 'A' and v_doc !~ '^\d{11}$' then perform api_error(400, 'Para factura A hace falta un CUIT de 11 dígitos'); end if;

  for line in select * from jsonb_array_elements(p -> 'items') loop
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
  v_surcharge := round(v_total * v_card_pct / 100, 2);
  select iva_rate, reservation_days into v_iva_rate, v_days from settings where id = 1;

  if v_reserve then
    perform pg_advisory_xact_lock(hashtext('dragotoy_reservation'));
    select coalesce(max(reservation_code), 0) + 1 into v_code from sales;
  else
    perform pg_advisory_xact_lock(hashtext('dragotoy_invoice_' || v_type));
    select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = v_type;
  end if;

  insert into sales (id, number, invoice_type, channel, customer, items, subtotal, coupon_code, coupon_percent, discount_total, total, iva, payment_method,
    status, reservation_code, reserved_at, expires_at, test, user_id, request_id, card, installments, surcharge, register_id, session_id)
  values (new_id('vta'), v_number, v_type, p ->> 'channel',
    jsonb_build_object('name', trim(p -> 'customer' ->> 'name'), 'email', trim(coalesce(p -> 'customer' ->> 'email', '')),
      'docType', coalesce(p -> 'customer' ->> 'docType', ''), 'doc', coalesce(p -> 'customer' ->> 'doc', '')),
    v_items, v_subtotal, v_coupon.code, v_coupon_pct, round(v_subtotal - v_total, 2), v_total + v_surcharge,
    round((v_total + v_surcharge) - (v_total + v_surcharge) / (1 + v_iva_rate / 100), 2), v_method,
    case when v_reserve then 'reservada' else 'completada' end, v_code,
    case when v_reserve then now() end, case when v_reserve then now() + make_interval(days => coalesce(v_days, 3)) end,
    coalesce((p ->> 'test')::boolean, false), auth.uid()::text, v_req, v_card, v_n, v_surcharge, v_sess.register_id, v_sess.id)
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
  v_sess := sale_session(p ->> 'registerId');
  if not v_has_returns then perform api_error(400, 'Elige qué devuelve el cliente'); end if;
  select * into o from sales where id = p ->> 'saleId' for update;
  if o.id is null then perform api_error(404, 'La venta original ya no existe'); end if;
  if o.status <> 'completada' or o.credit_for is not null then perform api_error(409, 'Solo se puede devolver de una venta cobrada'); end if;
  v_returned := returned_qty(o.id);

  for line in select * from jsonb_array_elements(p -> 'returns') loop
    if (line ->> 'qty')::numeric <= 0 or (line ->> 'qty')::numeric <> trunc((line ->> 'qty')::numeric) then perform api_error(400, 'Cantidad inválida'); end if;
    v_qty := (line ->> 'qty')::int;
    item := null;
    select i into item from jsonb_array_elements(o.items) i where i ->> 'productId' = line ->> 'productId';
    if item is null then perform api_error(400, 'Ese producto no está en la venta original'); end if;
    v_left := (item ->> 'qty')::int - coalesce((v_returned ->> (line ->> 'productId'))::int, 0);
    if v_qty > v_left then perform api_error(409, 'De «' || (item ->> 'name') || '» se pueden devolver ' || v_left); end if;
    v_items := v_items || (item || jsonb_build_object('qty', -v_qty, 'restock', coalesce((line ->> 'restock')::boolean, true),
      -- Dañado: el costo no se recupera (queda como pérdida en el margen).
      'unitCost', case when coalesce((line ->> 'restock')::boolean, true) then item -> 'unitCost' else '0'::jsonb end));
    v_sub := v_sub + (item ->> 'unitPrice')::numeric * v_qty;
    v_after := v_after + (item ->> 'unitFinal')::numeric * v_qty;
  end loop;

  v_tot := round(round(v_after, 2) * (1 - o.coupon_percent / 100), 2);
  select iva_rate into v_rate from settings where id = 1;
  perform pg_advisory_xact_lock(hashtext('dragotoy_credit_' || o.invoice_type));
  select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = o.invoice_type and credit_for is not null;
  insert into sales (id, number, invoice_type, channel, customer, items, subtotal, coupon_code, coupon_percent, discount_total, total, iva, payment_method,
    status, test, user_id, credit_for, void_reason, request_id, register_id, session_id)
  values (new_id('nc'), v_number, o.invoice_type, 'mostrador', o.customer, v_items, -round(v_sub, 2), o.coupon_code, o.coupon_percent,
    -round(v_sub - v_tot, 2), -v_tot, -round(v_tot - v_tot / (1 + v_rate / 100), 2), v_pay, 'completada', o.test, auth.uid()::text, o.id,
    nullif(trim(coalesce(p ->> 'reason', '')), ''), v_req, v_sess.register_id, v_sess.id)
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

  if v_has_items then
    v_new := checkout(jsonb_build_object('channel', 'mostrador', 'items', p -> 'items', 'customer', o.customer, 'invoiceType', o.invoice_type,
      'paymentMethod', v_pay, 'test', o.test, 'requestId', case when v_req is null then null else v_req || ':venta' end,
      'registerId', p ->> 'registerId'));
  end if;

  perform log_audit(case when v_has_items then 'Cambio' else 'Devolución' end,
    sale_label(n) || ' sobre ' || sale_label(o) || ' · ' || fmt_price(-n.total)
    || case when v_has_items then ' · se lleva ' || invoice_label(o.invoice_type, (v_new ->> 'number')::int) || ' por ' || fmt_price((v_new ->> 'total')::numeric) else '' end
    || coalesce(' · Motivo: ' || n.void_reason, ''));
  perform touch('products');
  perform touch('sales');
  return jsonb_build_object('credit', sale_json_safe(n), 'sale', v_new);
end $$;

drop function if exists public.reservation_complete(text, text, text, int);
create or replace function public.reservation_complete(p_id text, p_payment text, p_card text default null, p_installments int default null, p_register text default null) returns jsonb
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
  v_sess := sale_session(p_register);
  select * into s from sales where id = p_id for update;
  if s.id is null then perform api_error(404, 'La reserva ya no existe'); end if;
  if s.status <> 'reservada' then perform api_error(409, 'Esta reserva ya se resolvió'); end if;
  v_base := s.total - s.surcharge;
  v_surcharge := round(v_base * v_pct / 100, 2);
  select iva_rate into v_rate from settings where id = 1;
  perform pg_advisory_xact_lock(hashtext('dragotoy_invoice_' || s.invoice_type));
  select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = s.invoice_type;
  update sales set status = 'completada', number = v_number, at = now(), payment_method = p_payment, user_id = auth.uid()::text,
    card = v_card, installments = coalesce(p_installments, 1), surcharge = v_surcharge, total = v_base + v_surcharge,
    iva = round((v_base + v_surcharge) - (v_base + v_surcharge) / (1 + v_rate / 100), 2),
    register_id = v_sess.register_id, session_id = v_sess.id
  where id = p_id returning * into s;
  perform log_audit(case when s.test then 'Reserva de prueba retirada' else 'Reserva retirada' end,
    reservation_label(s.reservation_code) || ' → ' || invoice_label(s.invoice_type, s.number) || ' · ' || fmt_price(s.total)
    || case when s.installments > 1 then ' en ' || s.installments || ' cuotas' else '' end);
  perform touch('sales');
  return sale_json_safe(s);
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
    perform api_error(409, 'La tienda trabaja con cajas: cierra cada caja desde Cierre de caja (actualiza la página).');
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
    (select coalesce(sum((x ->> 'sales')::int), 0) from jsonb_array_elements(st -> 'byMethod') x),
    (select coalesce(sum((x ->> 'refunds')::int), 0) from jsonb_array_elements(st -> 'byMethod') x),
    v_expected, round(p_counted, 2), round(p_counted - v_expected, 2), round(p_kept, 2), trim(coalesce(p_note, '')))
  returning * into c;
  perform log_audit('Cierre de caja', 'Esperado ' || fmt_price(c.expected_cash) || ' · contado ' || fmt_price(c.counted_cash)
    || ' · ' || case when c.difference = 0 then 'sin diferencia' when c.difference > 0 then 'sobran ' || fmt_price(c.difference) else 'faltan ' || fmt_price(-c.difference) end);
  perform touch('sales');
  return closing_json(c);
end $$;

-- ── Accesos ────────────────────────────────────────────────────────────────────
revoke all on function public.register_can_operate(text), public.sale_session(text), public.session_json(public.register_sessions, boolean) from public, anon, authenticated;
revoke all on function public.registers_list(), public.register_save(jsonb), public.register_delete(text), public.register_open(text, numeric),
  public.cash_movement_add(text, text, numeric, text), public.register_close(text, numeric, numeric, text), public.session_detail(text),
  public.register_history(text), public.reservation_complete(text, text, text, int, text) from public, anon;
grant execute on function public.registers_list(), public.register_save(jsonb), public.register_delete(text), public.register_open(text, numeric),
  public.cash_movement_add(text, text, numeric, text), public.register_close(text, numeric, numeric, text), public.session_detail(text),
  public.register_history(text), public.reservation_complete(text, text, text, int, text) to authenticated;
