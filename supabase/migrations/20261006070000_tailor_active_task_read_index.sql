create index if not exists tailor_floor_active_tasks_idx
on public.tailor_floor_documents (document_id)
where collection_name = 'priority_tasks'
  and data->>'status' in ('pending', 'rejected', 'in_progress', 'awaiting_approval');