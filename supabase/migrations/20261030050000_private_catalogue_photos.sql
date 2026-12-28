begin;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('catalogue-photos', 'catalogue-photos', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists catalogue_photos_service_only on storage.objects;
create policy catalogue_photos_service_only on storage.objects as restrictive
for all to anon, authenticated
using (bucket_id <> 'catalogue-photos') with check (bucket_id <> 'catalogue-photos');

create table if not exists public.catalogue_photo_assets (
  scope text not null check (scope in ('online','fc','br')),
  product_id text not null,
  object_path text not null,
  created_at timestamptz not null default now(),
  primary key(scope, product_id)
);
alter table public.catalogue_photo_assets enable row level security;
revoke all on public.catalogue_photo_assets from public, anon, authenticated;
grant select, insert, update, delete on public.catalogue_photo_assets to service_role;

create or replace function public.invalidate_catalogue_photo_asset()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_table_name = 'fabrics' then
    if tg_op = 'DELETE' then
      delete from public.catalogue_photo_assets where scope = 'online' and product_id = old.id::text;
    elsif old."imageUrl" is distinct from new."imageUrl" then
      delete from public.catalogue_photo_assets where scope = 'online' and product_id = old.id::text;
    end if;
  else
    if tg_op = 'DELETE' then
      delete from public.catalogue_photo_assets where scope = old.store_id and product_id = old.id::text;
    elsif old.data->>'imageUrl' is distinct from new.data->>'imageUrl' or old.store_id is distinct from new.store_id then
      delete from public.catalogue_photo_assets where scope = old.store_id and product_id = old.id::text;
    end if;
  end if;
  return null;
end $$;
revoke all on function public.invalidate_catalogue_photo_asset() from public, anon, authenticated;

drop trigger if exists invalidate_catalogue_photo on public.fabrics;
create trigger invalidate_catalogue_photo after update or delete on public.fabrics
for each row execute function public.invalidate_catalogue_photo_asset();
drop trigger if exists invalidate_catalogue_photo on public.fc_fabrics;
create trigger invalidate_catalogue_photo after update or delete on public.fc_fabrics
for each row execute function public.invalidate_catalogue_photo_asset();

create or replace function public.register_catalogue_photo_asset(
  p_scope text, p_product_id text, p_source_image text, p_object_path text
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare source_image text;
begin
  if p_scope not in ('online','fc','br') or p_scope is null
    or p_object_path is null or p_object_path !~ ('^' || p_scope || '/[0-9a-f]{64}\.(jpg|png|webp)$') then
    raise exception 'Invalid catalogue photo asset';
  end if;
  if p_scope = 'online' then
    select "imageUrl" into source_image from public.fabrics where id::text = p_product_id for update;
  else
    select data->>'imageUrl' into source_image from public.fc_fabrics
    where id::text = p_product_id and store_id = p_scope for update;
  end if;
  if not found or source_image is null or source_image is distinct from p_source_image then return false; end if;
  insert into public.catalogue_photo_assets(scope, product_id, object_path)
  values(p_scope, p_product_id, p_object_path)
  on conflict(scope, product_id) do update set object_path = excluded.object_path, created_at = now();
  return true;
end $$;
revoke all on function public.register_catalogue_photo_asset(text,text,text,text) from public, anon, authenticated;
grant execute on function public.register_catalogue_photo_asset(text,text,text,text) to service_role;

commit;
