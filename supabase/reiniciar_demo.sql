-- REINICIAR PARA LA DEMO. Se ejecuta a mano en Supabase → SQL Editor. NO es una migración.
--
-- Borra: ventas, reservas, devoluciones, turnos y cierres de caja, compras, recepciones, reclamos,
--        tareas, movimientos de stock, historial de precios y actividad.
-- Conserva: productos (precio, costo, fotos), categorías, proveedores, temporadas, promociones, usuarios y roles,
--           configuración y cajas (quedan cerradas).
-- Stock: se devuelve lo vendido y reservado. El resto del stock no cambia.
-- Proveedores: crea 2 y reparte entre ellos los productos que no tienen.
--
-- Antes de borrar guarda una copia en el esquema privado «respaldo_demo». Si ya existe, conserva la primera.
-- Todo o nada: si algo falla, no cambia nada.

begin;
set local lock_timeout = '10s';

-- 1. Copia de seguridad ------------------------------------------------------------
create schema if not exists respaldo_demo;
do $$
declare
  t text;
begin
  foreach t in array array['products', 'suppliers', 'sales', 'movements', 'price_changes', 'audit', 'cash_closings', 'cash_movements',
    'register_sessions', 'purchases', 'purchase_items', 'receptions', 'reception_items', 'supplier_claims', 'stock_adjustment_requests', 'team_requests'] loop
    execute format('create table if not exists respaldo_demo.%I as table public.%I', t, t);
  end loop;
end $$;

-- 2. Devolver al stock lo vendido y reservado ----------------------------------------
update public.products p
set stock = greatest(0, p.stock - v.neto), updated_at = now()
from (select product_id, sum(delta)::int neto from public.movements where reason = 'venta' group by product_id) v
where v.product_id = p.id and v.neto <> 0;

-- 3. Borrar toda la operación --------------------------------------------------------
truncate table public.sales, public.movements, public.price_changes, public.audit, public.cash_closings, public.cash_movements,
  public.register_sessions, public.purchases, public.purchase_items, public.receptions, public.reception_items,
  public.supplier_claims, public.stock_adjustment_requests, public.team_requests restart identity;

-- Cada producto arranca con una sola línea en su historial: lo que hay.
insert into public.movements (product_id, date, delta, reason, note)
select id, now(), stock, 'alta', 'Carga inicial' from public.products where stock > 0;

-- 4. Dos proveedores para los productos que no tienen ---------------------------------
insert into public.suppliers (id, name, contact, phone, email) values
  ('prov_demo_1', 'Distribuidora El Trompo', 'Marcela Ríos', '11 0000-0001', 'ventas@eltrompo.example'),
  ('prov_demo_2', 'Mayorista Mundo Juguete', 'Pablo Sosa', '11 0000-0002', 'pedidos@mundojuguete.example')
on conflict do nothing;

with prov as (
  select (select id from public.suppliers where lower(name) = lower('Distribuidora El Trompo')) a,
         (select id from public.suppliers where lower(name) = lower('Mayorista Mundo Juguete')) b
), sin as (
  select id, row_number() over (order by category_id, name, id) n from public.products where supplier_id is null
)
update public.products p set supplier_id = case when sin.n % 2 = 1 then prov.a else prov.b end, updated_at = now()
from sin, prov where sin.id = p.id;

-- 5. Avisar a las pantallas abiertas ----------------------------------------------------
insert into public.sync_events (table_name)
select unnest(array['products', 'sales', 'suppliers', 'purchases', 'receptions', 'supplierClaims', 'stockRequests', 'teamRequests', 'movements']);

commit;

-- Resultado: ventas, caja y compras en 0, ningún producto sin proveedor.
select (select count(*) from public.sales) as ventas,
       (select count(*) from public.register_sessions) + (select count(*) from public.cash_closings) as cierres_y_turnos,
       (select count(*) from public.purchases) as compras,
       (select count(*) from public.products) as productos,
       (select count(*) from public.products where supplier_id is null) as sin_proveedor,
       (select string_agg(s.name || ': ' || (select count(*) from public.products p where p.supplier_id = s.id), ' · ' order by s.name) from public.suppliers s) as reparto,
       (select count(*) from public.profiles) as usuarios;
