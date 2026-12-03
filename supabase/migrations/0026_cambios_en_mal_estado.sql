-- 0026 · Cambios por mercadería en mal estado
--
--   supplier_claim_request   elegir cambio o reembolso confirma el daño (no hay que aprobarlo aparte)
--   supplier_claim_receive   el repositor anota cuántos reemplazos llegaron bien (entran al stock) y cuántos mal (vuelven al dueño)
--   reception_create         lo dañado que informa el repositor siempre lo decide el dueño
-- Requiere 0025. No borra datos. Se puede aplicar más de una vez.

create or replace function public.supplier_claim_request(p_id text, p_request text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c supplier_claims;
begin
  perform req('proveedores.gestionar');
  if p_request is null or p_request not in ('cambio', 'reembolso') then perform api_error(400, 'Elige si pides reembolso o cambio'); end if;
  select * into c from supplier_claims where id = p_id for update;
  if c.id is null then perform api_error(404, 'El reclamo ya no existe'); end if;
  if c.status <> 'pendiente' then perform api_error(409, 'Ese reclamo ya estaba cerrado'); end if;
  update supplier_claims set request = p_request where id = p_id returning * into c;
  update stock_adjustment_requests set status = 'aprobada', resolved_at = clock_timestamp(), resolved_by = (select name from profiles where id = auth.uid()), resolution = 'Pide ' || p_request
  where claim_id = c.id and status = 'pendiente';
  if found then perform touch('stockRequests'); end if;
  perform log_audit('Reclamo a proveedor', c.supplier_name || ' · ' || c.qty || '× ' || c.product_name || ' · pide ' || p_request);
  perform touch('supplierClaims');
  return claim_json(c);
end $$;

drop function if exists public.supplier_claim_receive(text, int);
create or replace function public.supplier_claim_receive(p_id text, p_units int, p_damaged int default 0, p_damage_note text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c supplier_claims;
  v_ok int := coalesce(p_units, 0);
  v_bad int := coalesce(p_damaged, 0);
  v_note text;
begin
  perform req('productos.reponer');
  if v_ok < 0 or v_bad < 0 or v_ok + v_bad < 1 then perform api_error(400, 'Anota al menos una unidad'); end if;
  -- El bloqueo evita que el dueño cambie el pedido entre esta revisión y el cierre.
  select * into c from supplier_claims where id = p_id for update;
  if c.id is null then perform api_error(404, 'El reclamo ya no existe'); end if;
  if c.status <> 'pendiente' then perform api_error(409, 'Ese reclamo ya estaba cerrado'); end if;
  if c.request <> 'cambio' then perform api_error(409, 'Ese reclamo no espera un cambio'); end if;
  if v_ok + v_bad > c.qty then perform api_error(400, 'Pueden llegar entre 1 y ' || c.qty || ' unidades'); end if;
  if v_bad > 0 then
    if length(trim(coalesce(p_damage_note, ''))) < 3 then perform api_error(400, 'Marca qué daño tiene el reemplazo'); end if;
    v_note := left('El cambio también llegó mal: ' || trim(p_damage_note), 300);
    if v_bad = c.qty then
      update supplier_claims set request = 'sin definir', note = v_note where id = c.id returning * into c;
    else
      -- Lo que llegó mal va en un reclamo aparte para que el dueño vuelva a decidir.
      insert into supplier_claims (id, supplier_id, supplier_name, product_id, product_name, qty, unit_cost, request, note, stock_discounted, user_id, user_name, reception_id, credit_sale_id)
      values (new_id('rcl'), c.supplier_id, c.supplier_name, c.product_id, c.product_name, v_bad, c.unit_cost, 'sin definir', v_note, c.stock_discounted, auth.uid(),
        coalesce((select name from profiles where id = auth.uid()), 'Usuario'), c.reception_id, c.credit_sale_id);
      update supplier_claims set qty = qty - v_bad where id = c.id returning * into c;
    end if;
    perform log_audit('Reemplazo en mal estado', c.supplier_name || ' · ' || v_bad || '× ' || c.product_name || ' · ' || trim(p_damage_note));
    perform touch('supplierClaims');
  end if;
  if v_ok = 0 then return claim_json(c); end if;
  return supplier_claim_close(p_id, 'resuelto', 'Cambio: entraron ' || v_ok || ' al stock', v_ok);
end $$;

create or replace function public.reception_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_req text := nullif(trim(coalesce(p ->> 'requestId', '')), '');
  v_request text := coalesce(nullif(p ->> 'request', ''), 'cambio');
  sp suppliers;
  pr products;
  r receptions;
  c supplier_claims;
  line jsonb;
  v_ok int;
  v_dmg int;
  v_pen int;
  v_note text;
  v_claim text;
  v_left int;
  v_take int;
  old record;
  v_user text := coalesce((select name from profiles where id = auth.uid()), 'Usuario');
  v_tot_ok int := 0;
  v_tot_dmg int := 0;
  v_tot_pen int := 0;
begin
  perform req('productos.reponer');
  if v_req is not null then
    if length(v_req) > 80 then perform api_error(400, 'Identificador de operación inválido'); end if;
    perform pg_advisory_xact_lock(hashtext('dragotoy_req_' || v_req));
    select * into r from receptions where request_id = v_req;
    if r.id is not null then return reception_json(r); end if;
  end if;
  select * into sp from suppliers where id = p ->> 'supplierId';
  if sp.id is null then perform api_error(400, 'Elige de qué proveedor es la entrega'); end if;
  if not can('proveedores.gestionar') then v_request := 'sin definir'; end if;
  if v_request not in ('cambio', 'reembolso', 'sin definir') then perform api_error(400, 'Elige si pides cambio o reembolso por lo dañado'); end if;
  if jsonb_array_length(coalesce(p -> 'items', '[]')) = 0 then perform api_error(400, 'Agrega al menos un producto a la recepción'); end if;

  perform pg_advisory_xact_lock(hashtext('dragotoy_reception_number'));
  insert into receptions (id, number, supplier_id, supplier_name, reference, note, user_id, user_name, request_id)
  values (new_id('rec'), coalesce((select max(number) from receptions), 0) + 1, sp.id, sp.name,
    left(trim(coalesce(p ->> 'reference', '')), 60), left(trim(coalesce(p ->> 'note', '')), 300), auth.uid(), v_user, v_req)
  returning * into r;

  for line in select * from jsonb_array_elements(p -> 'items') loop
    v_ok := coalesce((line ->> 'ok')::int, 0);
    v_dmg := coalesce((line ->> 'damaged')::int, 0);
    v_pen := coalesce((line ->> 'pending')::int, 0);
    v_note := left(trim(coalesce(line ->> 'damageNote', '')), 300);
    if v_ok < 0 or v_dmg < 0 or v_pen < 0 or v_ok > 9999 or v_dmg > 9999 or v_pen > 9999 then perform api_error(400, 'Las cantidades tienen que ser números enteros entre 0 y 9.999'); end if;
    if v_ok + v_dmg + v_pen = 0 then perform api_error(400, 'Cada producto necesita al menos una unidad (buena, dañada o faltante)'); end if;
    select * into pr from products where id = line ->> 'productId' for update;
    if pr.id is null then perform api_error(404, 'Un producto de la recepción ya no existe'); end if;
    if v_dmg > 0 and length(v_note) < 3 then perform api_error(400, 'Cuenta qué daño tiene «' || pr.name || '»'); end if;

    -- Lo que llegó bien entra al stock vendible.
    if v_ok > 0 then
      update products set stock = stock + v_ok, updated_at = now(), supplier_id = coalesce(supplier_id, sp.id) where id = pr.id;
      insert into movements (product_id, delta, reason, user_id, note)
      values (pr.id, v_ok, 'ingreso', auth.uid()::text, 'Recepción R-' || lpad(r.number::text, 4, '0') || ' · ' || sp.name
        || case when r.reference <> '' then ' · remito ' || r.reference else '' end);
    end if;
    -- Lo dañado NO entra al stock: queda como reclamo al proveedor.
    v_claim := null;
    if v_dmg > 0 then
      insert into supplier_claims (id, supplier_id, supplier_name, product_id, product_name, qty, unit_cost, request, note, stock_discounted, user_id, user_name, reception_id)
      values (new_id('rcl'), sp.id, sp.name, pr.id, pr.name, v_dmg, pr.cost, v_request,
        v_note || ' · recepción R-' || lpad(r.number::text, 4, '0') || case when r.reference <> '' then ' (remito ' || r.reference || ')' else '' end,
        false, auth.uid(), v_user, r.id)
      returning * into c;
      v_claim := c.id;
    end if;
    -- Lo que llega ahora puede completar faltantes anteriores de este proveedor (los más viejos primero).
    if coalesce((line ->> 'settlePending')::boolean, false) and v_ok + v_dmg > 0 then
      v_left := v_ok + v_dmg;
      for old in
        select i.id, i.pending - i.pending_settled q from reception_items i join receptions x on x.id = i.reception_id
        where x.supplier_id = sp.id and i.product_id = pr.id and i.pending > i.pending_settled
          and not exists (select 1 from purchases pc where pc.id = x.purchase_id and pc.status = 'parcial')
        order by x.at for update of i
      loop
        exit when v_left <= 0;
        v_take := least(v_left, old.q);
        update reception_items set pending_settled = pending_settled + v_take,
          pending_note = trim(pending_note || ' · llegaron ' || v_take || ' en R-' || lpad(r.number::text, 4, '0'))
        where id = old.id;
        v_left := v_left - v_take;
      end loop;
    end if;
    insert into reception_items (reception_id, product_id, product_name, sku, ok, damaged, pending, damage_note, claim_id)
    values (r.id, pr.id, pr.name, pr.sku, v_ok, v_dmg, v_pen, v_note, v_claim);
    v_tot_ok := v_tot_ok + v_ok;
    v_tot_dmg := v_tot_dmg + v_dmg;
    v_tot_pen := v_tot_pen + v_pen;
  end loop;

  perform log_audit('Recepción de mercadería', 'R-' || lpad(r.number::text, 4, '0') || ' · ' || sp.name
    || case when r.reference <> '' then ' · remito ' || r.reference else '' end
    || ' · ' || v_tot_ok || ' u bien' || case when v_tot_dmg > 0 then ' · ' || v_tot_dmg || ' dañadas (reclamo)' else '' end
    || case when v_tot_pen > 0 then ' · faltan ' || v_tot_pen else '' end);
  perform touch('products');
  perform touch('supplierClaims');
  perform touch('receptions');
  return reception_json(r);
end $$;

revoke all on function public.supplier_claim_receive(text, int, int, text) from public, anon;
grant execute on function public.supplier_claim_receive(text, int, int, text) to authenticated;
