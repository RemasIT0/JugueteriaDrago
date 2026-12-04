-- 0033 · Pago al reservar en la tienda online
--
--   settings.online_payments   apagado: la tienda reserva y se paga al retirar, como hasta ahora.
--                              encendido: sin pago no hay pedido (nadie aparta juguetes sin pagar).
--   Un pedido pagado no vence solo, se entrega sin cobrar de nuevo y no suma en la caja del vendedor.
--   Cancelarlo exige el permiso de anular ventas, porque hay que devolver la plata.
--
-- El cobro es de demostración: la base recibe el número de operación de la pantalla, no lo consulta con un procesador.
-- shortcut: para cobrar de verdad, confirmar la operación desde el servidor (webhook) antes de crear el pedido.
--
-- Encender:  update public.settings set online_payments = true where id = 1;
-- Apagar:    update public.settings set online_payments = false where id = 1;
-- Requiere 0032. No borra datos. Se puede aplicar más de una vez.

alter table public.settings add column if not exists online_payments boolean not null default false;

create or replace function public.settings_json(s public.settings) returns jsonb
language sql stable as $$
  select jsonb_build_object('fixedCosts', s.fixed_costs, 'defaultMargin', s.default_margin, 'ivaRate', s.iva_rate, 'business', s.business,
    'reservationDays', s.reservation_days, 'cards', s.cards, 'approvalLimit', s.approval_limit, 'onlinePayments', s.online_payments)
$$;

create or replace function public.public_settings() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('fixedCosts', '[]'::jsonb, 'defaultMargin', 0, 'ivaRate', s.iva_rate, 'business', s.business,
    'reservationDays', s.reservation_days, 'cards', s.cards, 'onlinePayments', s.online_payments)
  from settings s where id = 1
$$;

-- 1. Con el pago online encendido, la tienda no crea pedidos sin pago; el pagado no tiene vencimiento.
do $mig$
declare
  v_def text := pg_get_functiondef('public.checkout(jsonb)'::regprocedure);
  v_mark text := $m$    if not v_reserve and nullif(trim(p ->> 'paymentReference'), '') is not null then$m$;
  v_exp text := $m$case when v_reserve then now() + make_interval(days => coalesce(v_days, 3)) end$m$;
begin
  if position('online_payments' in v_def) > 0 then return; end if;
  if position(v_mark in v_def) = 0 or position(v_exp in v_def) = 0 then raise exception 'Aplica antes las migraciones anteriores: checkout no es la versión esperada'; end if;
  v_def := replace(v_def, v_exp, replace(v_exp, 'when v_reserve then', 'when v_reserve and v_parts is null then'));
  execute replace(v_def, v_mark, $add$    if v_reserve and (select online_payments from settings where id = 1) then
      if v_method not in ('debito', 'credito', 'mercadopago') or coalesce(p ->> 'paymentReference', '') !~ '^[A-Za-z]{2,4}-[0-9]{4,12}$' then
        perform api_error(402, 'El pedido se confirma con el pago.');
      end if;
      v_parts := jsonb_build_array(jsonb_build_object('method', v_method, 'amount', v_total + v_surcharge, 'card', v_card, 'installments', v_n,
        'surcharge', v_surcharge, 'reference', p ->> 'paymentReference'));
    end if;
$add$ || v_mark);
end $mig$;

-- 2. Entregar un pedido pagado: recibe su comprobante, conserva el pago online y no entra en ninguna caja.
create or replace function public.reservation_deliver(p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s sales;
  v_number int;
begin
  perform req('pedidos.gestionar');
  perform cash_guard();
  select * into s from sales where id = p_id for update;
  if s.id is null then perform api_error(404, 'La reserva ya no existe'); end if;
  if s.status <> 'reservada' then perform api_error(409, 'Esta reserva ya se resolvió'); end if;
  if s.payments is null then perform api_error(409, 'Este pedido todavía no está pagado'); end if;
  perform pg_advisory_xact_lock(hashtext('dragotoy_invoice_' || s.invoice_type));
  select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = s.invoice_type;
  update sales set status = 'completada', number = v_number, at = clock_timestamp(), user_id = auth.uid()::text where id = p_id returning * into s;
  perform log_audit('Pedido pagado online entregado',
    reservation_label(s.reservation_code) || ' → ' || invoice_label(s.invoice_type, s.number) || ' · ' || fmt_price(s.total));
  perform touch('sales');
  return sale_json_safe(s);
end $$;
revoke all on function public.reservation_deliver(text) from public, anon;
grant execute on function public.reservation_deliver(text) to authenticated;

-- 3. Un pedido pagado no se cobra otra vez, y cancelarlo implica devolver la plata.
do $mig$
declare
  v_def text;
  v_mark text := $m$  if s.status <> 'reservada' then perform api_error(409, 'Esta reserva ya se resolvió'); end if;$m$;
  f regprocedure;
begin
  foreach f in array array['public.reservation_complete(text,text,text,int,text,text,jsonb)', 'public.reservation_complete_combined(text,text,jsonb)']::regprocedure[] loop
    v_def := pg_get_functiondef(f);
    continue when position('ya está pagado' in v_def) > 0;
    if position(v_mark in v_def) = 0 then raise exception 'Aplica antes las migraciones anteriores: % no es la versión esperada', f; end if;
    execute replace(v_def, v_mark, v_mark || E'\n' || $add$  if s.payments is not null then perform api_error(409, 'Este pedido ya está pagado: solo hay que entregarlo.'); end if;$add$);
  end loop;
  v_def := pg_get_functiondef('public.reservation_cancel(text,text)'::regprocedure);
  if position('s.payments' in v_def) = 0 then
    if position(v_mark in v_def) = 0 or position($m$' · Motivo: ' || s.void_reason$m$ in v_def) = 0 then raise exception 'reservation_cancel no es la versión esperada'; end if;
    v_def := replace(v_def, v_mark, v_mark || E'\n' || $add$  if s.payments is not null and not can('ventas.anular') then perform api_error(403, 'El pedido está pagado: lo cancela el dueño, porque hay que devolver la plata.'); end if;$add$);
    v_def := replace(v_def, $m$' · Motivo: ' || s.void_reason$m$, $m$' · Motivo: ' || s.void_reason || case when s.payments is null then '' else ' · Estaba pagado online: devolver ' || fmt_price(s.total) end$m$);
    execute v_def;
  end if;
end $mig$;
