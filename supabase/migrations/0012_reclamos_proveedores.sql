-- 0012 · Proveedores: lo que se les compra y reclamos por mercadería dañada
--
--   supplier_claims   juguetes que llegaron dañados: cuántos, de qué producto y proveedor, qué se pide
--                     (reembolso o cambio) y cómo terminó (pendiente → resuelto / rechazado).
--   supplier_purchases(p_supplier)  por producto del proveedor: unidades recibidas (altas + reposiciones),
--                     vendidas, en stock, dañadas y última entrada.
--
-- Reglas en la base:
--   · registra un reclamo quien puede reponer stock (dueño y vendedor); lo resuelve solo el dueño;
--   · si se descuentan del stock, queda un ajuste en el historial del producto y no puede quedar stock negativo;
--   · el reclamo guarda el nombre del proveedor y del producto aunque después se borren.
-- No borra ni cambia datos existentes. NO aplicada en producción: se aplica en el SQL Editor cuando se decida.

create table if not exists public.supplier_claims (
  id text primary key,
  supplier_id text references public.suppliers (id) on delete set null,
  supplier_name text not null,
  product_id text,
  product_name text not null,
  qty int not null check (qty > 0),
  unit_cost numeric(12, 2),
  request text not null check (request in ('reembolso', 'cambio')),
  note text not null default '',
  stock_discounted boolean not null default false,
  status text not null default 'pendiente' check (status in ('pendiente', 'resuelto', 'rechazado')),
  resolution text not null default '',
  created_at timestamptz not null default now(),
  user_id uuid,
  user_name text not null,
  resolved_at timestamptz,
  resolved_by_name text
);
create index if not exists supplier_claims_supplier_idx on public.supplier_claims (supplier_id, created_at desc);
alter table public.supplier_claims enable row level security;

create or replace function public.claim_json(c public.supplier_claims) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', c.id, 'supplierId', c.supplier_id, 'supplierName', c.supplier_name, 'productId', c.product_id, 'productName', c.product_name,
    'qty', c.qty, 'unitCost', case when can('costos.ver') then c.unit_cost end, 'request', c.request, 'note', c.note,
    'stockDiscounted', c.stock_discounted, 'status', c.status, 'resolution', c.resolution, 'createdAt', c.created_at,
    'userName', c.user_name, 'resolvedAt', c.resolved_at, 'resolvedByName', c.resolved_by_name)
$$;

/** Reclamos (de un proveedor o de todos), los pendientes primero. */
create or replace function public.supplier_claims_list(p_supplier text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('proveedores.ver');
  return coalesce((select jsonb_agg(claim_json(c) order by (c.status = 'pendiente') desc, c.created_at desc)
    from supplier_claims c where p_supplier is null or c.supplier_id = p_supplier), '[]');
end $$;

/** Registrar juguetes dañados. Opcionalmente se descuentan del stock (ajuste con motivo). */
create or replace function public.supplier_claim_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_qty int := (p ->> 'qty')::int;
  v_req text := p ->> 'request';
  v_disc boolean := coalesce((p ->> 'discountStock')::boolean, false);
  sp suppliers;
  pr products;
  c supplier_claims;
  v_user text := coalesce((select name from profiles where id = auth.uid()), 'Usuario');
begin
  perform req('productos.reponer');
  select * into sp from suppliers where id = p ->> 'supplierId';
  if sp.id is null then perform api_error(404, 'El proveedor ya no existe'); end if;
  select * into pr from products where id = p ->> 'productId' for update;
  if pr.id is null then perform api_error(404, 'El producto ya no existe'); end if;
  if v_qty is null or v_qty <= 0 then perform api_error(400, 'La cantidad dañada tiene que ser un número entero mayor a 0'); end if;
  if v_req not in ('reembolso', 'cambio') then perform api_error(400, 'Elige si pides reembolso o cambio'); end if;
  if v_disc then
    if pr.stock < v_qty then perform api_error(409, 'Solo hay ' || pr.stock || ' en stock de ' || pr.name || ': no se pueden descontar ' || v_qty); end if;
    update products set stock = stock - v_qty, updated_at = now() where id = pr.id;
    insert into movements (product_id, delta, reason, user_id, note)
    values (pr.id, -v_qty, 'ajuste', auth.uid()::text, 'Llegó dañado · reclamo a ' || sp.name);
    perform touch('products');
  end if;
  insert into supplier_claims (id, supplier_id, supplier_name, product_id, product_name, qty, unit_cost, request, note, stock_discounted, user_id, user_name)
  values (new_id('rcl'), sp.id, sp.name, pr.id, pr.name, v_qty, pr.cost, v_req, left(trim(coalesce(p ->> 'note', '')), 300), v_disc, auth.uid(), v_user)
  returning * into c;
  perform log_audit('Reclamo a proveedor', sp.name || ' · ' || v_qty || '× ' || pr.name || ' dañado · pide ' || v_req || case when v_disc then ' · descontado del stock' else '' end);
  perform touch('supplierClaims');
  return claim_json(c);
end $$;

/** Cerrar un reclamo: resuelto (llegó el reembolso o el cambio) o rechazado. Solo el dueño. */
create or replace function public.supplier_claim_resolve(p_id text, p_status text, p_resolution text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c supplier_claims;
begin
  perform req('proveedores.gestionar');
  if p_status not in ('resuelto', 'rechazado') then perform api_error(400, 'Estado inválido'); end if;
  select * into c from supplier_claims where id = p_id for update;
  if c.id is null then perform api_error(404, 'El reclamo ya no existe'); end if;
  if c.status <> 'pendiente' then perform api_error(409, 'Ese reclamo ya estaba cerrado'); end if;
  update supplier_claims set status = p_status, resolution = left(trim(coalesce(p_resolution, '')), 300), resolved_at = now(),
    resolved_by_name = coalesce((select name from profiles where id = auth.uid()), 'Usuario')
  where id = p_id returning * into c;
  perform log_audit('Reclamo ' || p_status, c.supplier_name || ' · ' || c.qty || '× ' || c.product_name || case when c.resolution <> '' then ' · ' || c.resolution else '' end);
  perform touch('supplierClaims');
  return claim_json(c);
end $$;

/** Lo que se le compra a un proveedor: por producto, recibido, vendido, en stock y dañado. */
create or replace function public.supplier_purchases(p_supplier text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform req('proveedores.ver');
  return coalesce((select jsonb_agg(x order by x ->> 'name') from (
    select jsonb_build_object(
      'productId', pr.id, 'sku', pr.sku, 'name', pr.name, 'stock', pr.stock,
      'cost', case when can('costos.ver') then pr.cost end,
      'received', coalesce((select sum(m.delta) from movements m where m.product_id = pr.id and m.reason in ('alta', 'ingreso')), 0),
      'sold', coalesce((select -sum(m.delta) from movements m where m.product_id = pr.id and m.reason = 'venta'), 0),
      'damaged', coalesce((select sum(c.qty) from supplier_claims c where c.product_id = pr.id and c.supplier_id = p_supplier), 0),
      'lastIn', (select max(m.date) from movements m where m.product_id = pr.id and m.reason in ('alta', 'ingreso'))) x
    from products pr where pr.supplier_id = p_supplier) t), '[]');
end $$;

revoke all on function public.claim_json(public.supplier_claims) from public, anon, authenticated;
revoke all on function public.supplier_claims_list(text), public.supplier_claim_create(jsonb), public.supplier_claim_resolve(text, text, text), public.supplier_purchases(text) from public, anon;
grant execute on function public.supplier_claims_list(text), public.supplier_claim_create(jsonb), public.supplier_claim_resolve(text, text, text), public.supplier_purchases(text) to authenticated;
