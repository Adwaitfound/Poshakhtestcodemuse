create table if not exists public.tailor_floor_documents (
  collection_name text not null check (collection_name in ('ledger', 'priority_tasks', 'config')),
  document_id text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (collection_name, document_id)
);

create index if not exists tailor_floor_documents_ledger_date_idx
  on public.tailor_floor_documents ((data ->> 'date') desc)
  where collection_name = 'ledger';

create index if not exists tailor_floor_documents_tasks_status_idx
  on public.tailor_floor_documents ((data ->> 'status'))
  where collection_name = 'priority_tasks';

alter table public.tailor_floor_documents enable row level security;
revoke all on table public.tailor_floor_documents from anon, authenticated;
grant all on table public.tailor_floor_documents to service_role;
