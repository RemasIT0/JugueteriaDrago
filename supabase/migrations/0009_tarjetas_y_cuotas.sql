-- 0009 · Tarjetas y cuotas
--
-- La dueña configura qué tarjetas acepta (crédito y/o débito) y los planes de cuotas con su recargo.
-- La venta guarda tarjeta, cuotas y recargo; el recargo lo calcula siempre la base (nunca se confía
-- en el importe que manda la pantalla). Vale para el mostrador, la tienda online y el retiro de reservas.
--
-- No borra ni cambia datos: agrega columnas con valor por defecto y redefine funciones.
-- Las ventas anteriores quedan sin tarjeta, en 1 pago y sin recargo.

-- ── Configuración ──────────────────────────────────────────────────────────────
-- Tarjetas conocidas en Argentina con planes iniciales (la dueña ajusta los recargos). Igual que src/lib/cards.ts.
alter table public.settings add column if not exists cards jsonb not null default '[
  {"id":"visa","name":"Visa","credit":true,"debit":true,"active":true,"installments":[{"n":1,"surcharge":0},{"n":3,"surcharge":10},{"n":6,"surcharge":20},{"n":12,"surcharge":40}]},
  {"id":"mastercard","name":"Mastercard","credit":true,"debit":true,"active":true,"installments":[{"n":1,"surcharge":0},{"n":3,"surcharge":10},{"n":6,"surcharge":20},{"n":12,"surcharge":40}]},
  {"id":"amex","name":"American Express","credit":true,"debit":false,"active":true,"installments":[{"n":1,"surcharge":0},{"n":3,"surcharge":12},{"n":6,"surcharge":24}]},
  {"id":"cabal","name":"Cabal","credit":true,"debit":true,"active":true,"installments":[{"n":1,"surcharge":0},{"n":3,"surcharge":10},{"n":6,"surcharge":20}]},
  {"id":"naranja","name":"Naranja X","credit":true,"debit":false,"active":true,"installments":[{"n":1,"surcharge":0},{"n":3,"surcharge":10},{"n":6,"surcharge":20},{"n":12,"surcharge":40}]},
  {"id":"nativa","name":"Nativa","credit":true,"debit":false,"active":true,"installments":[{"n":1,"surcharge":0},{"n":3,"surcharge":10},{"n":6,"surcharge":20}]},
  {"id":"maestro","name":"Maestro","credit":false,"debit":true,"active":true,"installments":[]}
]'::jsonb;

alter table public.sales add column if not exists card text;
alter table public.sales add column if not exists installments int not null default 1;
alter table public.sales add column if not exists surcharge numeric(12, 2) not null default 0;

/** Valida la lista de tarjetas que guarda la dueña (misma regla que cardsProblem en src/lib/cards.ts). */
create or replace function public.cards_problem(p jsonb) returns text
language plpgsql immutable as $$
declare
  c jsonb;
  i jsonb;
  v_ids text[] := '{}';
  v_ns int[];
begin
  if jsonb_typeof(p) <> 'array' then return 'La lista de tarjetas es inválida'; end if;
  for c in select * from jsonb_array_elements(p) loop
    if coalesce(c ->> 'id', '') !~ '^[a-z0-9-]{2,30}$' then return 'Identificador de tarjeta inválido'; end if;
    if (c ->> 'id') = any (v_ids) then return 'La tarjeta ' || coalesce(c ->> 'name', '') || ' está repetida'; end if;
    v_ids := v_ids || (c ->> 'id');
    if coalesce(trim(c ->> 'name'), '') = '' then return 'Hay una tarjeta sin nombre'; end if;
    if not coalesce((c ->> 'credit')::boolean, false) and not coalesce((c ->> 'debit')::boolean, false) then
      return (c ->> 'name') || ': marca si es de crédito, de débito o ambas';
    end if;
    if coalesce((c ->> 'credit')::boolean, false) and jsonb_array_length(coalesce(c -> 'installments', '[]')) = 0 then
      return (c ->> 'name') || ': agrega al menos un plan de cuotas';
    end if;
    v_ns := '{}';
    for i in select * from jsonb_array_elements(coalesce(c -> 'installments', '[]')) loop
      if (i ->> 'n') is null or (i ->> 'n')::numeric <> trunc((i ->> 'n')::numeric) or (i ->> 'n')::int not between 1 and 24 then
        return (c ->> 'name') || ': las cuotas van de 1 a 24';
      end if;
      if (i ->> 'n')::int = any (v_ns) then return (c ->> 'name') || ': el plan de ' || (i ->> 'n') || ' cuotas está repetido'; end if;
      v_ns := v_ns || (i ->> 'n')::int;
      if (i ->> 'surcharge') is null or (i ->> 'surcharge')::numeric not between 0 and 300 then return (c ->> 'name') || ': el recargo va de 0 % a 300 %'; end if;
    end loop;
  end loop;
  return null;
end $$;

/**
 * Recargo (%) para un medio de pago, tarjeta y cuotas. Lanza un error claro si la combinación no es válida.
 * Misma regla que quote() en src/lib/cards.ts.
 */
create or replace function public.card_percent(p_method text, p_card text, p_n int) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare
  c jsonb;
  v_plan jsonb;
  v_n int := coalesce(p_n, 1);
begin
  if p_card is not null then
    select x into c from settings s, jsonb_array_elements(s.cards) x where s.id = 1 and x ->> 'id' = p_card;
    if c is null or not coalesce((c ->> 'active')::boolean, false) then perform api_error(400, 'Esa tarjeta no está habilitada'); end if;
    if p_method not in ('credito', 'debito') then perform api_error(400, 'La tarjeta solo va con débito o crédito'); end if;
    if p_method = 'debito' and not coalesce((c ->> 'debit')::boolean, false) then perform api_error(400, (c ->> 'name') || ' no es tarjeta de débito'); end if;
    if p_method = 'credito' and not coalesce((c ->> 'credit')::boolean, false) then perform api_error(400, (c ->> 'name') || ' no es tarjeta de crédito'); end if;
  end if;
  if p_method = 'credito' and c is not null then
    select i into v_plan from jsonb_array_elements(c -> 'installments') i where (i ->> 'n')::int = v_n;
    if v_plan is null then perform api_error(400, (c ->> 'name') || ' no tiene plan de ' || v_n || ' cuotas'); end if;
    return (v_plan ->> 'surcharge')::numeric;
  end if;
  if v_n <> 1 then perform api_error(400, 'Las cuotas son solo con tarjeta de crédito'); end if;
  return 0;
end $$;

create or replace function public.settings_json(s public.settings) returns jsonb
language sql stable as $$
  select jsonb_build_object('fixedCosts', s.fixed_costs, 'defaultMargin', s.default_margin, 'ivaRate', s.iva_rate, 'business', s.business,
    'reservationDays', s.reservation_days, 'cards', s.cards)
$$;

create or replace function public.public_settings() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('fixedCosts', '[]'::jsonb, 'defaultMargin', 0, 'ivaRate', s.iva_rate, 'business', s.business,
    'reservationDays', s.reservation_days, 'cards', s.cards)
  from settings s where id = 1
$$;

create or replace function public.settings_update(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s settings;
  v_problem text;
begin
  perform req('ajustes.gestionar');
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
    cards = coalesce(p -> 'cards', cards)
  where id = 1 returning * into s;
  perform log_audit('Configuración actualizada', (select string_agg(k, ', ') from jsonb_object_keys(p) k));
  perform touch('settings');
  return settings_json(s);
end $$;

create or replace function public.sale_json(s public.sales) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', s.id, 'number', coalesce(s.number, 0), 'invoiceType', s.invoice_type, 'at', s.at, 'channel', s.channel,
    'customer', s.customer, 'items', s.items, 'subtotal', s.subtotal, 'couponCode', s.coupon_code, 'couponPercent', s.coupon_percent,
    'discountTotal', s.discount_total, 'total', s.total, 'iva', s.iva, 'paymentMethod', s.payment_method, 'status', s.status,
    'voidedAt', s.voided_at, 'voidReason', s.void_reason, 'test', s.test, 'userId', s.user_id,
    'reservationCode', s.reservation_code, 'reservedAt', s.reserved_at, 'expiresAt', s.expires_at,
    'creditFor', s.credit_for, 'creditForLabel', (select sale_label(o) from sales o where o.id = s.credit_for),
    'card', s.card, 'installments', s.installments, 'surcharge', s.surcharge)
$$;

-- ── Cobro ──────────────────────────────────────────────────────────────────────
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
    status, reservation_code, reserved_at, expires_at, test, user_id, request_id, card, installments, surcharge)
  values (new_id('vta'), v_number, v_type, p ->> 'channel',
    jsonb_build_object('name', trim(p -> 'customer' ->> 'name'), 'email', trim(coalesce(p -> 'customer' ->> 'email', '')),
      'docType', coalesce(p -> 'customer' ->> 'docType', ''), 'doc', coalesce(p -> 'customer' ->> 'doc', '')),
    v_items, v_subtotal, v_coupon.code, v_coupon_pct, round(v_subtotal - v_total, 2), v_total + v_surcharge,
    round((v_total + v_surcharge) - (v_total + v_surcharge) / (1 + v_iva_rate / 100), 2), v_method,
    case when v_reserve then 'reservada' else 'completada' end, v_code,
    case when v_reserve then now() end, case when v_reserve then now() + make_interval(days => coalesce(v_days, 3)) end,
    coalesce((p ->> 'test')::boolean, false), auth.uid()::text, v_req, v_card, v_n, v_surcharge)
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

-- El retiro puede cambiar el medio de pago: el recargo se recalcula sobre el total sin recargo.
drop function if exists public.reservation_complete(text, text);
create or replace function public.reservation_complete(p_id text, p_payment text, p_card text default null, p_installments int default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s sales;
  v_number int;
  v_base numeric;
  v_pct numeric;
  v_surcharge numeric;
  v_rate numeric;
  v_card text := nullif(trim(coalesce(p_card, '')), '');
begin
  perform req('pedidos.gestionar');
  if p_payment not in ('efectivo', 'debito', 'credito', 'transferencia', 'mercadopago') then perform api_error(400, 'Medio de pago inválido'); end if;
  v_pct := card_percent(p_payment, v_card, coalesce(p_installments, 1));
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
    iva = round((v_base + v_surcharge) - (v_base + v_surcharge) / (1 + v_rate / 100), 2)
  where id = p_id returning * into s;
  perform log_audit(case when s.test then 'Reserva de prueba retirada' else 'Reserva retirada' end,
    reservation_label(s.reservation_code) || ' → ' || invoice_label(s.invoice_type, s.number) || ' · ' || fmt_price(s.total)
    || case when s.installments > 1 then ' en ' || s.installments || ' cuotas' else '' end);
  perform touch('sales');
  return sale_json_safe(s);
end $$;

-- ── Accesos ────────────────────────────────────────────────────────────────────
revoke all on function public.cards_problem(jsonb), public.card_percent(text, text, int) from public, anon, authenticated;
revoke all on function public.reservation_complete(text, text, text, int) from public, anon;
grant execute on function public.reservation_complete(text, text, text, int) to authenticated;
