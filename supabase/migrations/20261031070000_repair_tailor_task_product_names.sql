do $$
declare task record;
begin
  for task in
    select document.document_id, product.id::text as product_id, product.name
    from public.tailor_floor_documents document
    join public.fabrics product on product.id::text = document.data->>'product'
    where document.collection_name = 'priority_tasks'
      and product.type = 'outfit' and nullif(trim(product.name), '') is not null
      and document.data->>'status' in ('pending', 'rejected', 'awaiting_approval')
      and not document.data ? 'deletedAt'
      and nullif(document.data->>'productId', '') is null
      and nullif(document.data->>'linkedOrderId', '') is null
      and nullif(document.data->>'productionBatchId', '') is null
      and nullif(document.data->>'costingBatchId', '') is null
      and coalesce(document.data->>'createdBy', '') not in ('Order demand', 'Cut workflow')
    order by document.document_id
  loop
    perform public.tailor_manage_task(
      task.document_id, 'edit',
      jsonb_build_object('productId', task.product_id, 'product', task.name),
      'Task product-name repair'
    );
  end loop;
end;
$$;
