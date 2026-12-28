begin;
set local lock_timeout = '5s';

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('offline-order-media', 'offline-order-media', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=false, file_size_limit=10485760,
  allowed_mime_types=array['image/jpeg','image/png','image/webp'];

create table if not exists public.offline_order_media_assets (
  id uuid primary key default gen_random_uuid(),
  order_id text not null,
  object_path text not null,
  content_type text not null check (content_type in ('image/jpeg','image/png','image/webp')),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size bigint not null check (byte_size between 1 and 10485760),
  created_at timestamptz not null default now(),
  unique(order_id, sha256)
);
alter table public.offline_order_media_assets enable row level security;
revoke all on public.offline_order_media_assets from public, anon, authenticated;
grant all on public.offline_order_media_assets to service_role;

create or replace function public.guard_offline_order_media_migration()
returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op='UPDATE' and current_setting('poshakh.order_media_migration',true)=old.id then return new; end if;
  if new.data::text like '%data:image/%' then
    raise exception 'Order photos must be uploaded to private media storage before saving';
  end if;
  return new;
end;
$$;

create or replace function public.guard_offline_order_media_history()
returns trigger language plpgsql set search_path=public as $$
begin
  if new.request::text like '%data:image/%'
    or coalesce(new.before_data,'null'::jsonb)::text like '%data:image/%'
    or coalesce(new.after_data,'null'::jsonb)::text like '%data:image/%' then
    raise exception 'Order photos must be stored outside the audit history';
  end if;
  return new;
end;
$$;

create or replace function public.offline_order_audit_final_state()
returns trigger language plpgsql set search_path=public as $$
declare persisted jsonb;
begin
  if current_setting('poshakh.order_media_migration',true)=new.order_id then return new; end if;
  select data into persisted from public.offline_orders where id=new.order_id;
  if persisted is not null then new.after_data := persisted; end if;
  return new;
end;
$$;

do $migration$
declare
  target record;
  original text;
  replacement text;
begin
  for target in
    select * from (values
      ('public.guard_offline_cancellation()'::regprocedure,
        E'  if tg_op=''UPDATE'' and current_setting(''poshakh.order_media_migration'',true)=old.id then return new; end if;\n'),
      ('public.guard_offline_order_business_dates()'::regprocedure,
        E'  if tg_op=''UPDATE'' and current_setting(''poshakh.order_media_migration'',true)=old.id then new.created_at:=old.created_at; return new; end if;\n'),
      ('public.guard_offline_tailoring_stage_writes()'::regprocedure,
        E'  if tg_op=''UPDATE'' and current_setting(''poshakh.order_media_migration'',true)=old.id then return new; end if;\n'),
      ('public.guard_unified_order_changes()'::regprocedure,
        E'  if tg_op=''UPDATE'' and current_setting(''poshakh.order_media_migration'',true)=old.id then return new; end if;\n'),
      ('public.sync_unified_offline_customer_address()'::regprocedure,
        E'  if tg_op=''UPDATE'' and current_setting(''poshakh.order_media_migration'',true)=old.id then return new; end if;\n'),
      ('public.stamp_offline_receipt_mode()'::regprocedure,
        E'  if tg_op=''UPDATE'' and current_setting(''poshakh.order_media_migration'',true)=old.id then return new; end if;\n'),
      ('public.sync_order_customer_measurements()'::regprocedure,
        E'  if tg_op=''UPDATE'' and current_setting(''poshakh.order_media_migration'',true)=old.id then return new; end if;\n')
    ) as functions(signature, injected)
  loop
    select pg_get_functiondef(target.signature) into original;
    replacement := replace(original, E'\nbegin\n', E'\nbegin\n' || target.injected);
    if replacement=original then
      raise exception 'Could not add media-migration guard to %', target.signature;
    end if;
    execute replacement;
  end loop;
end;
$migration$;

create or replace function public.migrate_offline_order_media(p_order_id text,p_data jsonb)
returns void language plpgsql security definer set search_path=public as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service role required'; end if;
  if p_data is null or p_data::text like '%data:image/%' then raise exception 'Migrated order data still contains inline images'; end if;
  perform set_config('poshakh.order_media_migration',p_order_id,true);
  perform set_config('poshakh.unified_order',p_order_id,true);
  update public.offline_orders set data=p_data where id=p_order_id;
  if not found then raise exception 'Order not found'; end if;
  perform set_config('poshakh.order_media_migration','',true);
  perform set_config('poshakh.unified_order','',true);
end;
$$;

create or replace function public.migrate_offline_order_history_media(
  p_request_id uuid,p_request jsonb,p_before_data jsonb,p_after_data jsonb
)
returns void language plpgsql security definer set search_path=public as $$
declare order_id text;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service role required'; end if;
  if coalesce(p_request,'null'::jsonb)::text like '%data:image/%'
    or coalesce(p_before_data,'null'::jsonb)::text like '%data:image/%'
    or coalesce(p_after_data,'null'::jsonb)::text like '%data:image/%' then
    raise exception 'Migrated history still contains inline images';
  end if;
  select c.order_id into order_id from public.offline_order_changes c where c.request_id=p_request_id;
  if not found then raise exception 'Order history entry not found'; end if;
  perform set_config('poshakh.order_media_migration',order_id,true);
  update public.offline_order_changes set request=p_request,before_data=p_before_data,after_data=p_after_data
    where request_id=p_request_id;
  perform set_config('poshakh.order_media_migration','',true);
end;
$$;

create or replace function public.migrate_offline_tailoring_action_media(
  p_request_id uuid,p_request jsonb,p_before_data jsonb,p_after_data jsonb
)
returns void language plpgsql security definer set search_path=public as $$
declare order_id text;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service role required'; end if;
  if coalesce(p_request,'null'::jsonb)::text like '%data:image/%'
    or coalesce(p_before_data,'null'::jsonb)::text like '%data:image/%'
    or coalesce(p_after_data,'null'::jsonb)::text like '%data:image/%' then
    raise exception 'Migrated history still contains inline images';
  end if;
  select a.order_id into order_id from public.offline_tailoring_actions a where a.request_id=p_request_id;
  if not found then raise exception 'Tailoring action entry not found'; end if;
  perform set_config('poshakh.order_media_migration',order_id,true);
  update public.offline_tailoring_actions set request=p_request,before_data=p_before_data,after_data=p_after_data
    where request_id=p_request_id;
  perform set_config('poshakh.order_media_migration','',true);
end;
$$;

revoke all on function public.migrate_offline_order_media(text,jsonb) from public,anon,authenticated;
revoke all on function public.migrate_offline_order_history_media(uuid,jsonb,jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.migrate_offline_tailoring_action_media(uuid,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.migrate_offline_order_media(text,jsonb) to service_role;
grant execute on function public.migrate_offline_order_history_media(uuid,jsonb,jsonb,jsonb) to service_role;
grant execute on function public.migrate_offline_tailoring_action_media(uuid,jsonb,jsonb,jsonb) to service_role;

revoke all on function public.guard_offline_order_media_migration() from public,anon,authenticated;
revoke all on function public.guard_offline_order_media_history() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
