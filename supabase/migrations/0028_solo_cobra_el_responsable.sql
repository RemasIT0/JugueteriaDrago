-- 0028 · En una caja abierta solo cobra el responsable del turno
--
--   sale_session   ventas, retiros, cambios y anulaciones entran a la caja de quien las hace: ni el dueño ni otro vendedor usan la ajena
-- El dueño sigue viendo, cerrando y anotando movimientos con motivo en cualquier caja. Requiere 0027. No borra datos. Se puede aplicar más de una vez.

create or replace function public.sale_session(p_register text) returns public.register_sessions
language plpgsql volatile security definer set search_path = public as $$
declare
  v register_sessions;
begin
  if nullif(trim(coalesce(p_register, '')), '') is null then
    if exists (select 1 from registers where active) then perform api_error(409, 'Elige en qué caja cobras (arriba del ticket).'); end if;
    return v;
  end if;
  if not register_can_operate(p_register) then perform api_error(403, 'No estás habilitado para operar esta caja.'); end if;
  select * into v from register_sessions where register_id = p_register and closed_at is null for share;
  if v.id is null then perform api_error(409, 'Esa caja está cerrada: ábrela en Caja para cobrar.'); end if;
  if v.responsible_id is distinct from auth.uid() then
    perform api_error(403, 'Esa caja está a nombre de ' || v.responsible_name || ': solo cobra su responsable. Usa una caja abierta a tu nombre.');
  end if;
  return v;
end $$;
