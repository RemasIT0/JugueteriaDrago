-- 0034 · El pedido pagado online es venta desde que se paga
--
--   Al pagar: se descuenta el stock, se numera la factura y entra en los reportes ese día (no en ninguna caja).
--   En el local solo se entrega (to_deliver pasa a false).
--   Cancelar un pedido pagado lo anula: vuelve el stock y queda anotado cuánto devolver. Solo el dueño.
-- Requiere 0033. No borra datos. Se puede aplicar más de una vez.

alter table public.sales add column if not exists to_deliver boolean not null default false;

create or replace function public.sale_json(s public.sales) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', s.id, 'number', coalesce(s.number, 0), 'invoiceType', s.invoice_type, 'at', s.at, 'channel', s.channel,
    'customer', s.customer, 'items', s.items, 'subtotal', s.subtotal, 'couponCode', s.coupon_code, 'couponPercent', s.coupon_percent,
    'discountTotal', s.discount_total, 'total', s.total, 'iva', s.iva, 'paymentMethod', s.payment_method, 'payments', s.payments, 'status', s.status,
    'voidedAt', s.voided_at, 'voidReason', s.void_reason, 'test', s.test, 'userId', s.user_id,
    'reservationCode', s.reservation_code, 'reservedAt', s.reserved_at, 'expiresAt', s.expires_at,
    'creditFor', s.credit_for, 'creditForLabel', (select sale_label(o) from sales o where o.id = s.credit_for),
    'card', s.card, 'installments', s.installments, 'surcharge', s.surcharge,
    'registerId', s.register_id, 'sessionId', s.session_id, 'toDeliver', s.to_deliver)
$$;

-- 1. checkout: con pago online, la reserva nace como venta numerada y pendiente de entrega.
do $mig$
declare
  v_def text := pg_get_functiondef('public.checkout(jsonb)'::regprocedure);
  v_code text := $m$    select coalesce(max(reservation_code), 0) + 1 into v_code from sales;$m$;
  v_status text := $m$case when v_reserve then 'reservada' else 'completada' end$m$;
  v_ret text := $m$  returning * into s;$m$;
begin
  if position('to_deliver' in v_def) > 0 then return; end if;
  if position(v_code in v_def) = 0 or position(v_status in v_def) = 0 or position(v_ret in v_def) = 0 or position('online_payments' in v_def) = 0 then
    raise exception 'Aplica antes las migraciones anteriores: checkout no es la versión esperada';
  end if;
  v_def := replace(v_def, v_code, v_code || $add$
    if v_parts is not null then
      perform pg_advisory_xact_lock(hashtext('dragotoy_invoice_' || v_type));
      select coalesce(max(number), 0) + 1 into v_number from sales where invoice_type = v_type;
    end if;$add$);
  v_def := replace(v_def, v_status, $m$case when v_reserve and v_parts is null then 'reservada' else 'completada' end$m$);
  execute replace(v_def, v_ret, v_ret || $add$
  if v_reserve and v_parts is not null then update sales set to_deliver = true where id = s.id returning * into s; end if;$add$);
end $mig$;

-- 2. Entregar: ya es venta; solo se marca entregado.
create or replace function public.reservation_deliver(p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s sales;
begin
  perform req('pedidos.gestionar');
  select * into s from sales where id = p_id for update;
  if s.id is null then perform api_error(404, 'El pedido ya no existe'); end if;
  if not s.to_deliver or s.status <> 'completada' then perform api_error(409, 'Este pedido ya se resolvió'); end if;
  update sales set to_deliver = false where id = p_id returning * into s;
  perform log_audit('Pedido pagado online entregado', reservation_label(s.reservation_code) || ' · ' || invoice_label(s.invoice_type, s.number));
  perform touch('sales');
  return sale_json_safe(s);
end $$;

-- 3. Cancelar: una reserva sin pagar vuelve al stock; un pedido pagado se anula (solo el dueño).
create or replace function public.reservation_cancel(p_id text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s sales;
  line jsonb;
  v_paid boolean;
begin
  perform req('pedidos.gestionar');
  if coalesce(trim(p_reason), '') = '' then perform api_error(400, 'Indica por qué se cancela'); end if;
  select * into s from sales where id = p_id for update;
  if s.id is null then perform api_error(404, 'La reserva ya no existe'); end if;
  v_paid := s.to_deliver and s.status = 'completada';
  if s.status <> 'reservada' and not v_paid then perform api_error(409, 'Esta reserva ya se resolvió'); end if;
  if v_paid and not can('ventas.anular') then perform api_error(403, 'El pedido está pagado: lo cancela el dueño, porque hay que devolver la plata.'); end if;
  update sales set status = case when v_paid then 'anulada' else 'cancelada' end, to_deliver = false, voided_at = now(), void_reason = trim(p_reason)
    where id = p_id returning * into s;
  for line in select * from jsonb_array_elements(s.items) loop
    update products set stock = stock + (line ->> 'qty')::int, updated_at = s.voided_at where id = line ->> 'productId';
    if found then
      insert into movements (product_id, date, delta, reason, user_id, note)
      values (line ->> 'productId', s.voided_at, (line ->> 'qty')::int, 'venta', auth.uid()::text, reservation_label(s.reservation_code) || ' cancelada');
    end if;
  end loop;
  perform log_audit('Reserva cancelada', reservation_label(s.reservation_code) || ' · ' || (s.customer ->> 'name') || ' · Motivo: ' || s.void_reason
    || case when v_paid then ' · Estaba pagado online: devolver ' || fmt_price(s.total) else '' end);
  perform touch('products');
  perform touch('sales');
  return sale_json_safe(s);
end $$;
