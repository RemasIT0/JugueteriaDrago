-- Retiro, prórroga y vencimiento bloquean la misma reserva.
create index if not exists sales_active_reservation_expiry_idx on public.sales(expires_at) where status = 'reservada';

create or replace function public.expire_due_reservations() returns int
language plpgsql security definer set search_path = public as $$
declare
  s sales;
  line jsonb;
  n int := 0;
begin
  for s in select * from sales where status = 'reservada' and expires_at <= clock_timestamp()
    order by expires_at, id limit 50 for update skip locked loop
    update sales set status = 'cancelada', void_reason = 'Venció sin retirar', voided_at = clock_timestamp()
      where id = s.id returning * into s;
    for line in select * from jsonb_array_elements(s.items) order by value ->> 'productId' loop
      update products set stock = stock + (line ->> 'qty')::int, updated_at = s.voided_at where id = line ->> 'productId';
      if found then
        insert into movements (product_id, date, delta, reason, note)
        values (line ->> 'productId', s.voided_at, (line ->> 'qty')::int, 'venta', reservation_label(s.reservation_code) || ' vencida');
      end if;
    end loop;
    perform log_audit('Reserva vencida', reservation_label(s.reservation_code));
    n := n + 1;
  end loop;
  if n > 0 then
    perform touch('products');
    perform touch('sales');
  end if;
  return n;
end $$;

create or replace function public.reservation_release_expired() returns int
language plpgsql security definer set search_path = public as $$
begin
  perform req('pedidos.gestionar');
  return expire_due_reservations();
end $$;

create or replace function public.reservation_extend(p_id text, p_days int, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s sales;
begin
  perform req('ventas.anular');
  if p_days is null or p_days not between 1 and 30 or length(trim(coalesce(p_reason, ''))) < 3 then
    perform api_error(400, 'Indica los días adicionales (1 a 30) y el motivo.');
  end if;
  select * into s from sales where id = p_id for update;
  if s.id is null or s.status <> 'reservada' or coalesce(s.expires_at <= clock_timestamp(), true) then
    perform api_error(409, 'Solo se puede extender una reserva vigente.');
  end if;
  update sales set expires_at = s.expires_at + interval '24 hours' * p_days where id = s.id returning * into s;
  perform log_audit('Reserva extendida', reservation_label(s.reservation_code) || ' · ' || p_days || ' días · ' || left(trim(p_reason), 200));
  perform touch('sales');
  return sale_json_safe(s);
end $$;

revoke all on function public.expire_due_reservations() from public, anon, authenticated;
revoke all on function public.reservation_extend(text,int,text) from public, anon;
grant execute on function public.reservation_extend(text,int,text) to authenticated;

-- En instalaciones sin pg_cron se mantiene la revisión por demanda.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    execute 'create extension if not exists pg_cron';
    execute $job$select cron.schedule('dragotoy-vencer-reservas', '* * * * *', 'select public.expire_due_reservations()')$job$;
  end if;
end $$;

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
    register_id = v_sess.register_id, session_id = v_sess.id
  where id = p_id returning * into s;
  perform log_audit(case when s.test then 'Reserva de prueba retirada' else 'Reserva retirada' end,
    reservation_label(s.reservation_code) || ' → ' || invoice_label(s.invoice_type, s.number) || ' · ' || fmt_price(s.total)
    || case when s.installments > 1 then ' en ' || s.installments || ' cuotas' else '' end);
  perform touch('sales');
  return sale_json_safe(s);
end $$;

create or replace function public.public_catalog() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform expire_due_reservations();
  return jsonb_build_object(
    'products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'name', p.name, 'categoryId', p.category_id, 'price', p.price,
      'stock', p.stock, 'ageMin', p.age_min, 'batteries', p.batteries, 'brand', p.brand, 'photos', to_jsonb(p.photos), 'seasons', to_jsonb(p.seasons),
      'description', p.description, 'features', to_jsonb(p.features)) order by p.name)
      from products p where p.stock > 0), '[]'),
    'categories', coalesce((select jsonb_agg(category_json(c) - 'marginTarget' order by c.name) from categories c), '[]'),
    'seasons', coalesce((select jsonb_agg(season_json(s) order by s.id) from seasons s), '[]'),
    'discounts', coalesce((select jsonb_agg(discount_json(d) order by d.created_at desc) from discounts d where d.kind <> 'cupon'), '[]'));
end $$;

create or replace function public.list_reservations() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform req('pedidos.gestionar');
  perform expire_due_reservations();
  return coalesce((select jsonb_agg(sale_json_safe(s) order by s.reserved_at desc) from sales s
    where s.reservation_code is not null and (s.status = 'reservada' or s.reserved_at > now() - interval '60 days')), '[]');
end $$;
