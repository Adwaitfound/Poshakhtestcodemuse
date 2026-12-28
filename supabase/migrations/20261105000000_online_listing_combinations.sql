begin;
set local lock_timeout='5s';

create table public.online_listing_links (
  listing_id text primary key,
  title text not null,
  product_id text not null,
  updated_at timestamptz not null default now(),
  updated_by text not null
);
create index on public.online_listing_links(title);
create table public.online_listing_variant_links (
  variant_id text primary key,
  listing_id text not null references public.online_listing_links(listing_id),
  sku text not null,
  sku_key text generated always as (upper(btrim(sku))) stored,
  size text not null,
  product_id text not null
);
create index on public.online_listing_variant_links(sku_key) where sku_key<>'';
create table public.online_listing_decisions (
  id text primary key,
  listing_ids jsonb not null,
  decision text not null check(decision in ('combine','separate')),
  actor text not null,
  updated_at timestamptz not null default now()
);
create table public.online_listing_audit (
  id uuid primary key default gen_random_uuid(),
  actor text not null,
  request jsonb not null,
  previous_links jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.online_listing_links enable row level security;
alter table public.online_listing_variant_links enable row level security;
alter table public.online_listing_decisions enable row level security;
alter table public.online_listing_audit enable row level security;
revoke all on public.online_listing_links,public.online_listing_variant_links,public.online_listing_decisions,public.online_listing_audit from public,anon,authenticated,service_role;
grant select on public.online_listing_links,public.online_listing_variant_links,public.online_listing_decisions,public.online_listing_audit to service_role;

create function public.review_online_listings(p_request jsonb,p_actor text,p_apply boolean default false,p_revision text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare listing jsonb; variant jsonb; ids jsonb; revision text; product fabrics%rowtype;
  previous_links jsonb; decision text:=p_request->>'decision'; selected_ids text[];
begin
  if nullif(btrim(p_actor),'') is null or decision not in ('combine','separate') or decision is null
    or jsonb_typeof(p_request->'listings') is distinct from 'array' or jsonb_array_length(p_request->'listings') not between 1 and 50
    then raise exception 'Select 1 to 50 listings and a review decision'; end if;
  select array_agg(value->>'id' order by value->>'id'),jsonb_agg(value->>'id' order by value->>'id')
    into selected_ids,ids from jsonb_array_elements(p_request->'listings');
  if cardinality(selected_ids)<>(select count(distinct value) from unnest(selected_ids) value) then raise exception 'Duplicate listing'; end if;
  perform pg_advisory_xact_lock(hashtextextended('online-sku-master',0));
  if decision='combine' then
    select * into product from fabrics where id::text=p_request->>'productId' and type='outfit' for update;
    if not found then raise exception 'Select an existing Online Readymade outfit'; end if;
  end if;
  select coalesce(jsonb_agg(to_jsonb(l) order by listing_id),'[]'::jsonb) into previous_links from online_listing_links l;
  revision:=md5(p_request::text||coalesce(to_jsonb(product)::text,'')||previous_links::text||
    coalesce((select jsonb_agg(to_jsonb(v) order by variant_id)::text from online_listing_variant_links v),'[]')||
    coalesce((select jsonb_agg(to_jsonb(v) order by sku)::text from online_sku_variants v),'[]')||
    coalesce((select jsonb_agg(to_jsonb(d) order by id)::text from online_listing_decisions d),'[]'));
  for listing in select value from jsonb_array_elements(p_request->'listings') loop
    if coalesce(listing->>'id','') !~ '^gid://shopify/Product/[0-9]+$' or nullif(btrim(listing->>'title'),'') is null
      or jsonb_typeof(listing->'variants') is distinct from 'array' or jsonb_array_length(listing->'variants') not between 1 and 500
      then raise exception 'Invalid verified Shopify listing'; end if;
    if decision='combine' then
      if exists(select 1 from online_listing_links l where l.listing_id=listing->>'id' and l.product_id<>product.id::text)
        or exists(select 1 from online_listing_links l where l.title=listing->>'title' and l.product_id<>product.id::text)
        or exists(select 1 from online_sku_variants v where v.shopify_product_id=listing->>'id' and v.product_id<>product.id::text)
        then raise exception 'Listing or identical title already belongs to a different inventory item; keep separate and review its existing mapping'; end if;
      for variant in select value from jsonb_array_elements(listing->'variants') loop
        if coalesce(variant->>'id','') !~ '^gid://shopify/ProductVariant/[0-9]+$'
          or coalesce(variant->>'size','') not in ('XXS','XS','S','M','L','XL','XXL','XXXL','FREE')
          or variant->>'sku' is null then raise exception 'Each listing variant needs a supported size'; end if;
        if exists(select 1 from online_sku_variants v where
          (v.shopify_variant_id=variant->>'id' or (btrim(variant->>'sku')<>'' and v.sku_key=upper(btrim(variant->>'sku'))))
          and (v.product_id<>product.id::text or v.size<>variant->>'size'))
          or exists(select 1 from online_listing_variant_links v where
          (v.variant_id=variant->>'id' or (btrim(variant->>'sku')<>'' and v.sku_key=upper(btrim(variant->>'sku'))))
          and (v.product_id<>product.id::text or v.size<>variant->>'size'))
          then raise exception 'Variant or SKU already identifies different stock or size'; end if;
      end loop;
      if exists(select 1 from jsonb_array_elements(p_request->'listings') a cross join lateral jsonb_array_elements(a->'variants') av
        cross join jsonb_array_elements(p_request->'listings') b cross join lateral jsonb_array_elements(b->'variants') bv
        where nullif(btrim(av->>'sku'),'') is not null and upper(btrim(av->>'sku'))=upper(btrim(bv->>'sku')) and av->>'size'<>bv->>'size')
        then raise exception 'Selected listings use the same SKU for different sizes'; end if;
    end if;
  end loop;
  if not p_apply then return jsonb_build_object('revision',revision,'decision',decision,'listings',p_request->'listings',
    'productId',product.id,'mainName',product.name,'stockBreakdown',product."stockBreakdown",'stockChanged',false); end if;
  if p_revision is distinct from revision then raise exception 'Stock, listings or mappings changed since preview. Preview again.'; end if;
  if decision='combine' then
    for listing in select value from jsonb_array_elements(p_request->'listings') loop
      insert into online_listing_links(listing_id,title,product_id,updated_by) values(listing->>'id',listing->>'title',product.id::text,p_actor)
        on conflict on constraint online_listing_links_pkey do update set title=excluded.title,updated_by=excluded.updated_by,updated_at=now();
      delete from online_listing_variant_links v where v.listing_id=listing->>'id';
      for variant in select value from jsonb_array_elements(listing->'variants') loop
        insert into online_listing_variant_links(variant_id,listing_id,sku,size,product_id)
          values(variant->>'id',listing->>'id',btrim(variant->>'sku'),variant->>'size',product.id::text);
      end loop;
    end loop;
  end if;
  insert into online_listing_decisions(id,listing_ids,decision,actor) values(md5(ids::text),ids,decision,p_actor)
    on conflict(id) do update set decision=excluded.decision,actor=excluded.actor,updated_at=now();
  insert into online_listing_audit(actor,request,previous_links) values(p_actor,p_request,previous_links);
  return jsonb_build_object('applied',true,'decision',decision,'stockChanged',false,'mainName',product.name);
end;
$$;
revoke all on function public.review_online_listings(jsonb,text,boolean,text) from public,anon,authenticated;
grant execute on function public.review_online_listings(jsonb,text,boolean,text) to service_role;

create function public.guard_reviewed_listing_sku() returns trigger language plpgsql set search_path=public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('online-sku-master',0));
  if exists(select 1 from online_listing_variant_links v where
    (v.variant_id=new.shopify_variant_id or (v.sku_key<>'' and v.sku_key=upper(btrim(new.sku))))
    and (v.product_id<>new.product_id or v.size<>new.size))
    or exists(select 1 from online_listing_links l where l.listing_id=new.shopify_product_id and l.product_id<>new.product_id)
    then raise exception 'SKU Master mapping conflicts with a reviewed listing combination'; end if;
  return new;
end;
$$;
create trigger guard_reviewed_listing_sku before insert or update on public.online_sku_variants
  for each row execute function public.guard_reviewed_listing_sku();

-- Resolve only explicit, unambiguous aliases when approval has no saved product ID.
do $$
declare definition text; anchor text:=E'      if destination=''online'' then\n';
begin
  definition:=pg_get_functiondef('public.tailor_write_task_document(text,text,jsonb,boolean,text)'::regprocedure);
  if position(anchor in definition)=0 then raise exception 'QC listing identity anchor missing'; end if;
  definition:=replace(definition,anchor,anchor||E'        if nullif(document->>''productId'','''') is null and\n          (select count(distinct product_id) from online_listing_links where title=document->>''product'')=1 then\n          document:=document||jsonb_build_object(''productId'',(select min(product_id) from online_listing_links where title=document->>''product''));\n        end if;\n');
  execute definition;
end;
$$;
notify pgrst,'reload schema';
commit;
