create table public.inventory_price_guidance (
  inventory_unit_id uuid primary key references public.inventory_units(id),
  price numeric(12,2) not null check (price >= 0),
  expires_at timestamptz not null,
  active boolean not null default true,
  revision integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text not null
);

create table public.inventory_price_guidance_audit (
  request_id uuid primary key,
  inventory_unit_id uuid not null references public.inventory_units(id),
  actor text not null,
  role text not null,
  request jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.inventory_price_guidance enable row level security;
alter table public.inventory_price_guidance_audit enable row level security;
revoke all on public.inventory_price_guidance, public.inventory_price_guidance_audit from public, anon, authenticated;
grant all on public.inventory_price_guidance, public.inventory_price_guidance_audit to service_role;

create function public.set_inventory_price_guidance(p_request jsonb, p_actor text, p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  unit_id uuid := (p_request->>'unitId')::uuid;
  expected integer := (p_request->>'expectedRevision')::integer;
  prior public.inventory_price_guidance%rowtype;
  saved public.inventory_price_guidance_audit%rowtype;
  item public.inventory_units%rowtype;
  amount numeric;
  expiration timestamptz;
  result jsonb;
begin
  if coalesce(p_role, '') not in ('owner', 'admin') or nullif(trim(p_actor), '') is null then raise exception 'Administrator access required'; end if;
  if request_id is null or unit_id is null or expected is null or expected < 0
    or coalesce(p_request->>'action','') not in ('set', 'clear') then raise exception 'Invalid price guidance request'; end if;
  perform pg_advisory_xact_lock(hashtextextended('stock-guidance-request:' || request_id, 0));
  select * into saved from public.inventory_price_guidance_audit where inventory_price_guidance_audit.request_id=request_id;
  if found then
    if saved.request is distinct from p_request or saved.actor is distinct from p_actor or saved.role is distinct from p_role then
      raise exception 'Request ID belongs to another action';
    end if;
    return saved.result;
  end if;
  select * into item from public.inventory_units where id=unit_id for update;
  if not found or item.current_quantity <= 0 or item.status not in ('available','on_rack','back_room','fitting_room','reserved','inspection','returned') then
    raise exception 'Stock label is not currently in stock';
  end if;
  select * into prior from public.inventory_price_guidance where inventory_unit_id=unit_id for update;
  if coalesce(prior.revision, 0) <> expected then raise exception 'Price guidance changed; reload before saving'; end if;
  if p_request->>'action'='set' then
    if jsonb_typeof(p_request->'price') is distinct from 'number' then raise exception 'A valid price is required'; end if;
    amount := (p_request->>'price')::numeric;
    expiration := (p_request->>'expiresAt')::timestamptz;
    if amount < 0 or amount > 99999999 or round(amount,2) <> amount or expiration is null or expiration <= now()
      or expiration > now() + interval '366 days' then raise exception 'Enter a valid price and expiry within one year'; end if;
    insert into public.inventory_price_guidance(inventory_unit_id,price,expires_at,active,revision,updated_by)
      values(unit_id,amount,expiration,true,1,p_actor)
      on conflict (inventory_unit_id) do update set price=excluded.price, expires_at=excluded.expires_at,
        active=true, revision=inventory_price_guidance.revision+1, updated_at=now(), updated_by=p_actor;
  else
    if prior.inventory_unit_id is null or not prior.active then raise exception 'No active price guidance to clear'; end if;
    update public.inventory_price_guidance set active=false,revision=revision+1,updated_at=now(),updated_by=p_actor where inventory_unit_id=unit_id;
  end if;
  select jsonb_build_object('unitId', inventory_unit_id, 'price', price, 'expiresAt', expires_at,
    'active', active, 'revision', revision, 'updatedAt', updated_at) into result
    from public.inventory_price_guidance where inventory_unit_id=unit_id;
  insert into public.inventory_price_guidance_audit(request_id,inventory_unit_id,actor,role,request,result)
    values(request_id,unit_id,p_actor,p_role,p_request,result);
  return result;
end;
$$;
revoke all on function public.set_inventory_price_guidance(jsonb,text,text) from public, anon, authenticated;
grant execute on function public.set_inventory_price_guidance(jsonb,text,text) to service_role;
