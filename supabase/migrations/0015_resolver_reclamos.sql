-- 0015 · Resolver un reclamo con su resultado real
--
-- Al marcar «Resuelto», si el proveedor mandó productos nuevos, entran al stock en la misma operación
-- (todo o nada), con su movimiento. Como mucho, las unidades reclamadas. Sin p_restock funciona como antes.
-- Requiere 0014. No borra ni cambia datos existentes. Se puede aplicar más de una vez.

drop function if exists public.supplier_claim_resolve(text, text, text);
create or replace function public.supplier_claim_resolve(p_id text, p_status text, p_resolution text default '', p_restock int default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c supplier_claims;
  v_n int := coalesce(p_restock, 0);
begin
  perform req('proveedores.gestionar');
  if p_status is null or p_status not in ('resuelto', 'rechazado') then perform api_error(400, 'Estado inválido'); end if;
  select * into c from supplier_claims where id = p_id for update;
  if c.id is null then perform api_error(404, 'El reclamo ya no existe'); end if;
  if c.status <> 'pendiente' then perform api_error(409, 'Ese reclamo ya estaba cerrado'); end if;
  if v_n < 0 or v_n > c.qty or (v_n > 0 and p_status <> 'resuelto') then
    perform api_error(400, 'Pueden entrar al stock entre 0 y ' || c.qty || ' unidades');
  end if;
  if v_n > 0 then
    update products set stock = stock + v_n, updated_at = now() where id = c.product_id;
    if not found then perform api_error(404, 'El producto ya no existe: no se puede sumar al stock'); end if;
    insert into movements (product_id, delta, reason, user_id, note)
    values (c.product_id, v_n, 'ingreso', auth.uid()::text, 'Cambio de ' || c.supplier_name || ' por dañados');
    perform touch('products');
  end if;
  update supplier_claims set status = p_status, resolution = left(trim(coalesce(p_resolution, '')), 300), resolved_at = now(),
    resolved_by_name = coalesce((select name from profiles where id = auth.uid()), 'Usuario')
  where id = p_id returning * into c;
  perform log_audit('Reclamo ' || p_status, c.supplier_name || ' · ' || c.qty || '× ' || c.product_name
    || case when c.resolution <> '' then ' · ' || c.resolution else '' end);
  perform touch('supplierClaims');
  return claim_json(c);
end $$;

revoke all on function public.supplier_claim_resolve(text, text, text, int) from public, anon;
grant execute on function public.supplier_claim_resolve(text, text, text, int) to authenticated;
