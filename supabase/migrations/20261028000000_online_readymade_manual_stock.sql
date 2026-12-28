begin;
set local lock_timeout = '5s';

-- Only online piece adjustments bypass barcode receipt and reconciliation gates.
do $$
declare
  definition text := pg_get_functiondef('public.manual_inventory_adjustment(uuid,text,text,numeric,text,text)'::regprocedure);
  anchor text := '  if p_quantity>0 then';
begin
  if position('Online readymade quantity correction' in definition)>0 then return; end if;
  if position(anchor in definition)=0 then raise exception 'Manual inventory adjustment anchor not found'; end if;
  definition := replace(definition, anchor, $new$
  if not fabric then
    physical := coalesce((product."stockBreakdown"->>p_size)::numeric,0);
    if physical+p_quantity<0 then raise exception 'Cannot remove more than physical stock'; end if;
    perform 1 from public.inventory_units
      where product_id=p_product_id and location_type='online' order by id for update;
    update public.fabrics set "stockBreakdown"=jsonb_set(coalesce("stockBreakdown",'{}'),
      array[p_size],to_jsonb((physical+p_quantity)::integer),true) where id::text=p_product_id;
    -- Retire available online labels on removal, including stale excess labels.
    -- Reserved, in-transit and branch labels are not changed or used as blockers.
    if p_quantity<0 then
      select coalesce(sum(current_quantity),0) into tracked from public.inventory_units
        where product_id=p_product_id and location_type='online' and coalesce(size,'quantity')=p_size
          and unit_type not in ('fabric_roll','fabric_cut') and current_quantity>0
          and status in ('available','back_room','on_rack')
          and coalesce((metadata->>'stockExcludedUntilInspection')::boolean,false)=false;
      remaining := greatest(-p_quantity,tracked-(physical+p_quantity));
      for unit in select * from public.inventory_units
        where product_id=p_product_id and location_type='online' and coalesce(size,'quantity')=p_size
          and unit_type not in ('fabric_roll','fabric_cut') and current_quantity>0
          and status in ('available','back_room','on_rack')
          and coalesce((metadata->>'stockExcludedUntilInspection')::boolean,false)=false
        order by created_at,id
      loop
        exit when remaining<=0;
        amount := least(remaining,unit.current_quantity);
        result := result || jsonb_build_array(to_jsonb(public.record_inventory_event(unit.barcode,
          case when amount=unit.current_quantity then 'lost' else 'quantity_adjustment' end,
          null,null,null,-amount,'inventory_operation',p_id::text,p_actor,
          'Online readymade quantity correction',jsonb_build_object('aggregateSynced',true))));
        remaining := remaining-amount;
      end loop;
    end if;
    insert into public.inventory_operations(id,request,result,performed_by) values(p_id,request_data,result,p_actor);
    return result;
  end if;
  if p_quantity>0 then
$new$);
  execute definition;
end;
$$;

commit;
