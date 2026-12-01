-- 0013 · Rol Repositor y el vendedor deja de cambiar el stock
--
--   repositor  carga la mercadería: repone stock, da de alta productos nuevos, crea categorías al cargar,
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
