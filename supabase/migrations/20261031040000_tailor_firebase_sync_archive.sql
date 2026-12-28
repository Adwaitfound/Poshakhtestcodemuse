begin;
create table public.tailor_firebase_sync_rows (
  sync_id uuid not null,
  source text not null check(source in ('firebase','backup')),
  collection_name text not null check(collection_name in ('ledger','priority_tasks','config')),
  document_id text not null,
  data jsonb not null check(jsonb_typeof(data)='object'),
  updated_at timestamptz,
  primary key(sync_id,source,collection_name,document_id)
);
alter table public.tailor_firebase_sync_rows enable row level security;
revoke all on public.tailor_firebase_sync_rows from public,anon,authenticated;
grant select,insert on public.tailor_firebase_sync_rows to service_role;
comment on table public.tailor_firebase_sync_rows is 'Private reviewed Firebase snapshots and pre-sync backups. Never used to replay stock or costing receipts.';
commit;
