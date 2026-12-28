do $$
declare
  definition text;
begin
  definition := pg_get_functiondef('public.fc_sell_online_stock(uuid,text,text,jsonb,numeric,text,text)'::regprocedure);
  definition := replace(definition, 'where id = p_order_id;', 'where id::text = p_order_id::text;');
  definition := replace(definition, 'where id = requested.product_id for update;', 'where id::text = requested.product_id for update;');
  definition := replace(definition, 'where product_id = product.id and', 'where product_id = product.id::text and');
  execute definition;
end;
$$;