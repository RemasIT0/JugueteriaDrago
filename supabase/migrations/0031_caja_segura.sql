-- Caja segura: el total cobrado es el que vio el vendedor, no sale más efectivo del que hay y las ventas se buscan por juguete.

-- 1. El cobro compara el total con el que mostraba la pantalla.
-- shortcut: agrega una línea a la función vigente en vez de repetirla entera; si checkout se reescribe, incluir esta comprobación.
do $mig$
declare
  v_def text := pg_get_functiondef('public.checkout(jsonb)'::regprocedure);
  v_mark text := '  select iva_rate, reservation_days into v_iva_rate, v_days from settings where id = 1;';
begin
  if position('expectedTotal' in v_def) > 0 then return; end if;
  if position(v_mark in v_def) = 0 then raise exception 'Aplica antes las migraciones anteriores: checkout no es la versión esperada'; end if;
  execute replace(v_def, v_mark, $add$  if (p ->> 'expectedTotal') is not null and round((p ->> 'expectedTotal')::numeric, 2) <> round(v_total + v_surcharge, 2) then
    perform api_error(409, 'El total cambió a ' || fmt_price(v_total + v_surcharge) || ' porque se actualizó un precio o una promoción. La venta no se registró: revisa el ticket y vuelve a cobrar.');
  end if;
$add$ || v_mark);
end $mig$;

-- 2. Un egreso no puede superar el efectivo de la caja.
do $mig$
declare
  v_def text := pg_get_functiondef('public.cash_movement_add(text, text, numeric, text)'::regprocedure);
  v_mark text := '  insert into cash_movements (session_id';
begin
  if position('No hay tanto efectivo' in v_def) > 0 then return; end if;
  if position(v_mark in v_def) = 0 then raise exception 'Aplica antes las migraciones anteriores: cash_movement_add no es la versión esperada'; end if;
  execute replace(v_def, v_mark, $add$  if p_kind = 'egreso' and round(p_amount, 2) > (session_json(s, true) ->> 'expectedCash')::numeric then
    perform api_error(409, 'No hay tanto efectivo en esta caja.');
  end if;
$add$ || v_mark);
end $mig$;

-- 3. Cambios y devoluciones: también se busca por el nombre del juguete (sin tildes, en cualquier orden).
create or replace function public.fold(p text) returns text language sql immutable as $$
  select translate(lower(coalesce(p, '')), 'áéíóúüÁÉÍÓÚÜ', 'aeiouuaeiouu')
$$;

create or replace function public.sales_for_return(p_q text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_q text := lower(trim(coalesce(p_q, '')));
  v_digits text := regexp_replace(coalesce(p_q, ''), '\D', '', 'g');
  v_words text[] := array_remove(regexp_split_to_array(fold(p_q), '[^a-z0-9ñ]+'), '');
  v_from interval := case when can('devoluciones.excepcion') then interval '3 years' else interval '180 days' end;
begin
  perform req('ventas.devolver');
  -- Sin escribir nada: las últimas ventas de toda la tienda.
  -- A ciegas: sin el dato del cliente no se listan las ventas (con sus importes se podría sumar lo esperado).
  if v_digits = '' and length(v_q) < 3 and not can('caja.historial') then return '[]'; end if;
  if v_digits = '' and v_q <> '' and length(v_q) < 2 then return '[]'; end if;
  return coalesce((select jsonb_agg(sale_json_safe(s) || jsonb_build_object('returned', returned_qty(s.id), 'outOfWindow', s.at < now() - interval '180 days') order by s.at desc) from (
    select * from sales s
    where s.status = 'completada' and s.credit_for is null and s.at > now() - v_from
      and ((v_digits <> '' and (s.number = nullif(ltrim(right(v_digits, 8), '0'), '')::int or s.customer ->> 'doc' = v_digits
              or s.reservation_code = nullif(ltrim(v_digits, '0'), '')::int))
        or (lower(s.customer ->> 'name') like '%' || v_q || '%' and (can('caja.historial') or lower(s.customer ->> 'name') <> 'consumidor final'))
        or (length(v_q) >= 3 and cardinality(v_words) > 0 and exists (select 1 from jsonb_array_elements(s.items) i
              where not exists (select 1 from unnest(v_words) w where fold(i ->> 'name') not like '%' || w || '%'))))
    order by s.at desc limit 10) s), '[]');
end $$;
