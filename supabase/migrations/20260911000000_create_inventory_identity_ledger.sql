-- Piece-level inventory identity and movement ledger.
-- Existing aggregate tables remain the compatibility source for legacy stock.

create extension if not exists pgcrypto;

create table if not exists public.inventory_units (
  id uuid primary key default gen_random_uuid(),
  barcode text not null unique,
  unit_type text not null check (unit_type in ('outfit', 'fabric_roll', 'fabric_cut', 'accessory', 'other')),
  product_id text,
  sku text,
  item_name text not null,
  size text,
  color text,
  original_quantity numeric(12,3) not null default 1 check (original_quantity > 0),
  current_quantity numeric(12,3) not null default 1 check (current_quantity >= 0),
  unit_of_measure text not null default 'piece',
  status text not null default 'available' check (status in (
    'available', 'reserved', 'in_transit', 'on_rack', 'back_room',
    'fitting_room', 'sold', 'returned', 'inspection', 'damaged', 'lost', 'finished'
  )),
  location_type text not null default 'fc',
  location_id text,
  location_name text,
  source_reference text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sold_at timestamptz,
  archived_at timestamptz
);

create index if not exists inventory_units_product_idx on public.inventory_units (product_id);
create index if not exists inventory_units_location_idx on public.inventory_units (location_type, location_id, status);
create index if not exists inventory_units_sku_idx on public.inventory_units (sku);
create index if not exists inventory_units_status_idx on public.inventory_units (status);

create table if not exists public.inventory_events (
  id uuid primary key default gen_random_uuid(),
  inventory_unit_id uuid not null references public.inventory_units(id),
  event_type text not null check (event_type in (
    'created', 'received', 'transfer_out', 'transfer_in', 'location_move',
    'rack_in', 'rack_out', 'reserve', 'release', 'packed', 'dispatched',
    'sold', 'return_received', 'inspection_passed', 'inspection_failed',
    'quantity_adjustment', 'damaged', 'lost', 'found', 'finished', 'label_reprinted'
  )),
  from_location_type text,
  from_location_id text,
  from_location_name text,
  to_location_type text,
  to_location_id text,
  to_location_name text,
  quantity_delta numeric(12,3) not null default 0,
  reference_type text,
  reference_id text,
  performed_by text,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists inventory_events_unit_time_idx
  on public.inventory_events (inventory_unit_id, occurred_at desc);
create index if not exists inventory_events_reference_idx
  on public.inventory_events (reference_type, reference_id);
create index if not exists inventory_events_type_time_idx
  on public.inventory_events (event_type, occurred_at desc);

create table if not exists public.inventory_rack_periods (
  id uuid primary key default gen_random_uuid(),
  inventory_unit_id uuid not null references public.inventory_units(id),
  location_type text not null,
  location_id text,
  location_name text,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  ended_reason text,
  created_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at)
);

create unique index if not exists inventory_one_open_rack_period_idx
  on public.inventory_rack_periods (inventory_unit_id)
  where ended_at is null;
create index if not exists inventory_rack_periods_location_idx
  on public.inventory_rack_periods (location_type, location_id, started_at);

create or replace function public.inventory_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists inventory_units_touch_updated_at on public.inventory_units;
create trigger inventory_units_touch_updated_at
before update on public.inventory_units
for each row execute function public.inventory_touch_updated_at();

create or replace function public.create_inventory_unit(
  p_barcode text,
  p_unit_type text,
  p_item_name text,
  p_product_id text default null,
  p_sku text default null,
  p_size text default null,
  p_color text default null,
  p_original_quantity numeric default 1,
  p_unit_of_measure text default 'piece',
  p_location_type text default 'fc',
  p_location_id text default null,
  p_location_name text default null,
  p_performed_by text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns public.inventory_units
language plpgsql
security definer
set search_path = public
as $$
declare
  v_unit public.inventory_units;
begin
  if nullif(trim(p_barcode), '') is null then raise exception 'barcode is required'; end if;
  if nullif(trim(p_item_name), '') is null then raise exception 'item name is required'; end if;
  if p_original_quantity is null or p_original_quantity <= 0 then raise exception 'original quantity must be positive'; end if;

  insert into public.inventory_units (
    barcode, unit_type, product_id, sku, item_name, size, color,
    original_quantity, current_quantity, unit_of_measure,
    location_type, location_id, location_name, metadata
  ) values (
    trim(p_barcode), p_unit_type, p_product_id, p_sku, trim(p_item_name), p_size, p_color,
    p_original_quantity, p_original_quantity, coalesce(nullif(trim(p_unit_of_measure), ''), 'piece'),
    coalesce(nullif(trim(p_location_type), ''), 'fc'), p_location_id, p_location_name, coalesce(p_metadata, '{}'::jsonb)
  ) returning * into v_unit;

  insert into public.inventory_events (
    inventory_unit_id, event_type, to_location_type, to_location_id, to_location_name,
    quantity_delta, performed_by, metadata
  ) values (
    v_unit.id, 'created', v_unit.location_type, v_unit.location_id, v_unit.location_name,
    v_unit.current_quantity, p_performed_by, jsonb_build_object('source', 'create_inventory_unit')
  );

  return v_unit;
exception
  when unique_violation then
    raise exception 'barcode already exists: %', trim(p_barcode) using errcode = '23505';
end;
$$;

create or replace function public.record_inventory_event(
  p_barcode text,
  p_event_type text,
  p_to_location_type text default null,
  p_to_location_id text default null,
  p_to_location_name text default null,
  p_quantity_delta numeric default 0,
  p_reference_type text default null,
  p_reference_id text default null,
  p_performed_by text default null,
  p_reason text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns public.inventory_units
language plpgsql
security definer
set search_path = public
as $$
declare
  v_unit public.inventory_units;
  v_event public.inventory_events;
  v_from_location_type text;
  v_from_location_id text;
  v_from_location_name text;
  v_now timestamptz := now();
  v_new_quantity numeric(12,3);
  v_new_status text;
  v_new_location_type text;
  v_new_location_id text;
  v_new_location_name text;
begin
  select * into v_unit from public.inventory_units where barcode = trim(p_barcode) for update;
  if not found then raise exception 'inventory unit not found: %', trim(p_barcode); end if;
  v_from_location_type := v_unit.location_type;
  v_from_location_id := v_unit.location_id;
  v_from_location_name := v_unit.location_name;

  if p_quantity_delta is null then p_quantity_delta := 0; end if;
  v_new_quantity := v_unit.current_quantity + p_quantity_delta;
  if v_new_quantity < 0 then raise exception 'quantity cannot become negative for barcode %', v_unit.barcode; end if;
  if v_unit.unit_type in ('outfit', 'accessory', 'other') and v_new_quantity > 1 then
    raise exception 'piece quantity cannot exceed one for barcode %', v_unit.barcode;
  end if;

  v_new_location_type := coalesce(nullif(trim(p_to_location_type), ''), v_unit.location_type);
  v_new_location_id := coalesce(p_to_location_id, v_unit.location_id);
  v_new_location_name := coalesce(p_to_location_name, v_unit.location_name);
  v_new_status := case p_event_type
    when 'transfer_out' then 'in_transit'
    when 'transfer_in' then 'available'
    when 'rack_in' then 'on_rack'
    when 'rack_out' then 'back_room'
    when 'reserve' then 'reserved'
    when 'release' then 'available'
    when 'packed' then 'reserved'
    when 'dispatched' then 'in_transit'
    when 'sold' then 'sold'
    when 'return_received' then 'inspection'
    when 'inspection_passed' then 'available'
    when 'inspection_failed' then 'damaged'
    when 'damaged' then 'damaged'
    when 'lost' then 'lost'
    when 'found' then 'available'
    when 'finished' then 'finished'
    else v_unit.status
  end;

  update public.inventory_units
  set current_quantity = v_new_quantity,
      status = v_new_status,
      location_type = v_new_location_type,
      location_id = v_new_location_id,
      location_name = v_new_location_name,
      sold_at = case when p_event_type = 'sold' then v_now else sold_at end
  where id = v_unit.id
  returning * into v_unit;

  insert into public.inventory_events (
    inventory_unit_id, event_type,
    from_location_type, from_location_id, from_location_name,
    to_location_type, to_location_id, to_location_name,
    quantity_delta, reference_type, reference_id, performed_by, reason, metadata, occurred_at
  ) values (
    v_unit.id, p_event_type,
    v_from_location_type, v_from_location_id, v_from_location_name,
    v_new_location_type, v_new_location_id, v_new_location_name,
    p_quantity_delta, p_reference_type, p_reference_id, p_performed_by, p_reason,
    coalesce(p_metadata, '{}'::jsonb), v_now
  ) returning * into v_event;

  if p_event_type = 'rack_in' then
    insert into public.inventory_rack_periods (inventory_unit_id, location_type, location_id, location_name, started_at)
    values (v_unit.id, v_new_location_type, v_new_location_id, v_new_location_name, v_now);
  elsif p_event_type = 'rack_out' or p_event_type in ('sold', 'return_received', 'damaged', 'lost') then
    update public.inventory_rack_periods
    set ended_at = v_now, ended_reason = p_event_type
    where inventory_unit_id = v_unit.id and ended_at is null;
  end if;

  return v_unit;
end;
$$;

revoke all on function public.create_inventory_unit(text, text, text, text, text, text, text, numeric, text, text, text, text, text, jsonb) from public;
revoke all on function public.record_inventory_event(text, text, text, text, text, numeric, text, text, text, text, jsonb) from public;
grant execute on function public.create_inventory_unit(text, text, text, text, text, text, text, numeric, text, text, text, text, text, jsonb) to service_role;
grant execute on function public.record_inventory_event(text, text, text, text, text, numeric, text, text, text, text, jsonb) to service_role;

alter table public.inventory_units enable row level security;
alter table public.inventory_events enable row level security;
alter table public.inventory_rack_periods enable row level security;
