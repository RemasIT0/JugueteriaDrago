-- 0013 · Rol Repositor y el vendedor deja de cambiar el stock
--
--   repositor  carga la mercadería: repone stock, da de alta productos nuevos (no edita los existentes), crea categorías al cargar,
--              registra lo que llegó dañado (reclamos de la 0012) y ve proveedores. No vende ni ve dinero.
--   vendedor   vende, entrega pedidos, hace cambios y cierra su caja; ya NO repone ni da de alta productos.
--
-- Los avisos de stock bajo se calculan con el inventario, que siguen viendo dueño, vendedor y repositor.
-- No borra ni cambia datos existentes. Requiere 0012 aplicada antes. NO aplicada en producción.

-- 1) El rol nuevo en la tabla de perfiles.
do $$
declare
  c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.profiles'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table public.profiles drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.profiles add constraint profiles_role_check check (role in ('admin', 'dueno', 'vendedor', 'repositor'));

-- 2) Permisos por rol (misma matriz que src/lib/permissions.ts).
create or replace function public.perm_roles(p text) returns text[]
language sql immutable as $$
  select case p
    when 'inventario.ver' then '{dueno,vendedor,repositor}'
    when 'productos.crear' then '{dueno,repositor}'
    when 'productos.reponer' then '{dueno,repositor}'
    when 'productos.editar' then '{dueno}'
    when 'productos.fotos' then '{dueno,vendedor,repositor}'
    when 'stock.ajustar' then '{dueno}'
    when 'productos.eliminar' then '{dueno}'
    when 'productos.importar' then '{dueno}'
    when 'precios.editar' then '{dueno}'
    when 'proveedores.ver' then '{dueno,vendedor,repositor}'
    when 'categorias.ver' then '{dueno,vendedor,repositor}'
    when 'categorias.crear' then '{dueno,repositor}'
    when 'categorias.editar' then '{dueno}'
    when 'proveedores.gestionar' then '{dueno}'
    when 'temporadas.ver' then '{dueno,vendedor,repositor}'
    when 'temporadas.gestionar' then '{dueno}'
    when 'descuentos.gestionar' then '{dueno}'
    when 'costos.ver' then '{dueno}'
    when 'ventas.ver' then '{dueno}'
    when 'ventas.crear' then '{dueno,vendedor}'
    when 'ventas.devolver' then '{dueno,vendedor}'
    when 'ventas.anular' then '{dueno}'
    when 'devoluciones.excepcion' then '{dueno}'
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

create or replace function public.role_label(p_role text) returns text
language sql immutable as $$
  select case p_role when 'admin' then 'Admin' when 'dueno' then 'Dueño' when 'repositor' then 'Repositor' else 'Vendedor' end
$$;

-- 3) Habilitar una cuenta y cambiar el rol: ahora también como Repositor (el rol Admin sigue sin asignarse).
create or replace function public.admin_approve_user(p_id uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u profiles;
begin
  perform req('usuarios.gestionar');
  if p_role not in ('dueno', 'vendedor', 'repositor') then perform api_error(400, 'Rol inválido'); end if;
  if exists (select 1 from profiles where id = p_id and role = 'admin') then perform api_error(400, 'Al Admin no se le puede cambiar el rol.'); end if;
  update profiles set role = p_role, active = true, approved = true where id = p_id returning * into u;
  if u.id is null then perform api_error(404, 'El usuario ya no existe'); end if;
  perform log_audit('Usuario creado', '«' || u.username || '» como ' || role_label(p_role));
  return profile_json(u);
end $$;

create or replace function public.admin_set_role(p_id uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u profiles;
begin
  perform req('usuarios.gestionar');
  if p_role not in ('dueno', 'vendedor', 'repositor') then perform api_error(400, 'El rol Admin no se puede asignar.'); end if;
  select * into u from profiles where id = p_id;
  if u.id is null then perform api_error(404, 'El usuario ya no existe'); end if;
  if u.role = 'admin' then perform api_error(400, 'Al Admin no se le puede cambiar el rol.'); end if;
  if u.role = 'dueno' and p_role <> 'dueno' and active_owners(p_id) < 1 then perform api_error(400, 'Debe quedar al menos un dueño activo.'); end if;
  update profiles set role = p_role where id = p_id returning * into u;
  perform log_audit('Cambio de rol', '«' || u.username || '» → ' || role_label(p_role));
  return profile_json(u);
end $$;

-- 4) Editar un juguete que ya existe es del dueño (permiso propio): el repositor da de alta pero no edita.
--    Mismas funciones que antes (0010 y 0003); solo cambia el permiso que exigen.
create or replace function public.product_update(p_id text, p_patch jsonb, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  b products;
  r products;
  v_stock int := (p_patch ->> 'stock')::int;
  v_changes boolean;
begin
  select * into b from products where id = p_id for update;
  if b.id is null then perform api_error(404, 'El producto ya no existe'); end if;
  v_changes := p_patch ? 'stock' and v_stock is distinct from b.stock;
  if v_changes then
    perform req('stock.ajustar');
    if coalesce(trim(p_reason), '') = '' then perform api_error(400, 'Indica el motivo del ajuste de stock'); end if;
    if v_stock < 0 then perform api_error(400, 'El stock debe ser un número entero no negativo'); end if;
  else
    perform req('productos.editar');
  end if;
  -- Regla del negocio: los precios los cambia solo el dueño.
  if p_patch ? 'price' and (p_patch ->> 'price')::numeric is distinct from b.price then
    perform req('precios.editar');
    if (p_patch ->> 'price')::numeric <= 0 then perform api_error(400, 'El precio de venta tiene que ser mayor a $0'); end if;
  end if;
  if p_patch ? 'sku' and exists (select 1 from products where sku = trim(p_patch ->> 'sku') and id <> p_id) then
    perform api_error(409, 'Ya existe un producto con el código ' || trim(p_patch ->> 'sku'));
  end if;
  if p_patch ? 'categoryId' and not exists (select 1 from categories where id = p_patch ->> 'categoryId') then perform api_error(400, 'La categoría no existe'); end if;

  update products set
    sku = case when p_patch ? 'sku' then trim(p_patch ->> 'sku') else sku end,
    name = case when p_patch ? 'name' then trim(p_patch ->> 'name') else name end,
    category_id = coalesce(p_patch ->> 'categoryId', category_id),
    supplier_id = case when p_patch ? 'supplierId' then nullif(p_patch ->> 'supplierId', '') else supplier_id end,
    price = coalesce((p_patch ->> 'price')::numeric, price),
    -- El costo solo lo cambia quien puede verlo: así un vendedor no lo borra sin querer.
    cost = case when p_patch ? 'cost' and can('costos.ver') then nullif(p_patch ->> 'cost', '')::numeric else cost end,
    seasons = case when p_patch ? 'seasons' then coalesce((select array_agg(x) from jsonb_array_elements_text(p_patch -> 'seasons') x), '{}') else seasons end,
    stock = case when v_changes then v_stock else stock end,
    min_stock = coalesce((p_patch ->> 'minStock')::int, min_stock),
    age_min = coalesce((p_patch ->> 'ageMin')::int, age_min),
    batteries = coalesce((p_patch ->> 'batteries')::boolean, batteries),
    brand = coalesce(p_patch ->> 'brand', brand),
    photos = case when p_patch ? 'photos' then coalesce((select array_agg(x) from jsonb_array_elements_text(p_patch -> 'photos') x), '{}') else photos end,
    updated_at = now()
  where id = p_id returning * into r;

  if v_changes then
    insert into movements (product_id, delta, reason, user_id, note) values (p_id, v_stock - b.stock, 'ajuste', auth.uid()::text, trim(p_reason));
    perform log_audit('Ajuste de stock', b.name || ': ' || b.stock || ' → ' || v_stock || ' (' || case when v_stock > b.stock then '+' else '' end || (v_stock - b.stock) || '). Motivo: ' || trim(p_reason));
  end if;
  if r.price <> b.price then perform log_audit('Cambio de precio', b.name || ': ' || fmt_price(b.price) || ' → ' || fmt_price(r.price)); end if;
  perform log_price_change(b, r, '');
  perform touch('products');
  return product_json(r);
end $$;

create or replace function public.product_set_details(p_id text, p_description text, p_features jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r products;
  v_desc text := trim(coalesce(p_description, ''));
  v_feats text[];
begin
  perform req('productos.editar');
  if char_length(v_desc) > 1500 then perform api_error(400, 'La descripción puede tener hasta 1500 letras'); end if;
  select coalesce(array_agg(trim(x)), '{}') into v_feats
    from jsonb_array_elements_text(coalesce(p_features, '[]')) x where trim(x) <> '';
  if cardinality(v_feats) > 12 then perform api_error(400, 'Pon hasta 12 características'); end if;
  if exists (select 1 from unnest(v_feats) f where char_length(f) > 120) then perform api_error(400, 'Cada característica puede tener hasta 120 letras'); end if;

  update products set description = v_desc, features = v_feats, updated_at = now() where id = p_id returning * into r;
  if r.id is null then perform api_error(404, 'El producto ya no existe'); end if;
  perform log_audit('Ficha de tienda editada', r.name);
  perform touch('products');
  return product_json(r);
end $$;
