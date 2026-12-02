-- 0017 · El Admin se encarga del programa, no del local
--
-- El Admin queda con Usuarios, Actividad y Configuración. Ventas, cajas, inventario, costos y reportes son del Dueño.
-- Seguro contra quedarse afuera: si no hay ningún Dueño activo, el Admin conserva todos los permisos
-- (instalación nueva o descuido) hasta que exista uno.
-- No borra ni cambia datos. Se puede aplicar más de una vez. Requiere 0016.
--
-- Para volver atrás, alcanza con ejecutar:
--   create or replace function public.can(p text) returns boolean language sql stable security definer set search_path = public as
--   $$ select coalesce(my_role() = 'admin' or my_role() = any (perm_roles(p)), false) $$;

create or replace function public.admin_is_full() returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from profiles where role = 'dueno' and active and approved)
$$;

create or replace function public.can(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(case when my_role() = 'admin'
    then p in ('usuarios.gestionar', 'actividad.ver', 'ajustes.gestionar') or admin_is_full()
    else my_role() = any (perm_roles(p)) end, false)
$$;

/** Dueños activos (sin contar al Admin, que ya no maneja el local): no se puede quitar el último. */
create or replace function public.active_owners(except_id uuid default null) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from profiles where role = 'dueno' and active and approved and id is distinct from except_id
$$;

/** fullAdmin: le dice a la pantalla si este Admin conserva todo porque no hay Dueño. */
create or replace function public.profile_json(u public.profiles) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', u.id, 'username', u.username, 'name', u.name, 'role', u.role, 'active', u.active,
    'approved', u.approved, 'createdAt', u.created_at, 'lastLoginAt', u.last_login_at,
    'fullAdmin', u.role = 'admin' and public.admin_is_full())
$$;

/** La configuración la lee quien ve el inventario o quien la administra. */
create or replace function public.get_settings() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not can('ajustes.gestionar') then perform req('inventario.ver'); end if;
  return (select settings_json(s) from settings s where id = 1);
end $$;

revoke all on function public.admin_is_full() from public, anon, authenticated;
