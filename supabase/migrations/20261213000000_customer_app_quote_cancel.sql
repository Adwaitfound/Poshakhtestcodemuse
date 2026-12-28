begin;
set local lock_timeout = '5s';

-- Unpaid Customer App quote requests can be cancelled by staff or by the customer; nothing was charged, so no refund is needed.
create or replace function public.guard_customer_app_bill_financials()
returns trigger language plpgsql set search_path=public as $$
begin
  if old.data->>'source'='customer-app'
    and old.data->>'appIntakeKind'='quote' and new.data->>'appIntakeKind'='payment'
    and current_setting('poshakh.app_quote_payment',true) = old.data->>'appOrderRef'
    and (new.data->>'appOrderRef') is not distinct from (old.data->>'appOrderRef')
    and (new.data->>'billKind') is not distinct from (old.data->>'billKind')
    and (new.data->>'customerId') is not distinct from (old.data->>'customerId') then
    return new;
  end if;
  if old.data->>'source'='customer-app' and (
    (new.data->>'source') is distinct from (old.data->>'source')
    or (new.data->>'appOrderRef') is distinct from (old.data->>'appOrderRef')
    or (new.data->>'appIntakeKind') is distinct from (old.data->>'appIntakeKind')
    or (new.data->>'billKind') is distinct from (old.data->>'billKind')
    or (new.data->>'customerId') is distinct from (old.data->>'customerId')
    or (new.data->'totalBill') is distinct from (old.data->'totalBill')
    or (new.data->'advancePaid') is distinct from (old.data->'advancePaid')
    or (new.data->'discountTotal') is distinct from (old.data->'discountTotal')
    or (new.data->'refundedAmount') is distinct from (old.data->'refundedAmount')
    or (new.data->>'status'='Cancelled' and old.data->>'status'<>'Cancelled'
      and not (old.data->>'appIntakeKind'='quote' and current_setting('poshakh.app_quote_cancel',true) = old.data->>'appOrderRef'))
  ) then raise exception 'Customer App finances must be reconciled with Shopify / Razorpay; no store payment or sale was changed'; end if;
  return new;
end;
$$;
revoke all on function public.guard_customer_app_bill_financials() from public,anon,authenticated,service_role;

-- p_phone is set when the customer cancels from the app, and must match the phone the request was made with.
create or replace function public.cancel_customer_app_quote(p_ref text, p_reason text, p_by text, p_phone text default null)
returns integer language plpgsql security definer set search_path=public as $$
declare
  intake public.customer_app_intakes%rowtype;
  row record;
  updated integer := 0;
begin
  select * into intake from public.customer_app_intakes where ref=p_ref for update;
  if not found then raise exception 'Quote request not found'; end if;
  if p_phone is not null and intake.intake->'customer'->>'phone' is distinct from p_phone then raise exception 'Quote request not found'; end if;
  if intake.kind <> 'quote' then raise exception 'This quote has already been paid'; end if;
  perform set_config('poshakh.app_quote_cancel',p_ref,true);
  for row in select id, data from public.offline_orders
    where data->>'source'='customer-app' and data->>'appOrderRef'=p_ref and coalesce(data->>'status','')<>'Cancelled' order by id for update loop
    if row.data->>'appIntakeKind' is distinct from 'quote' then raise exception 'This quote has already been paid'; end if;
    perform set_config('poshakh.unified_order',row.id,true);
    perform set_config('poshakh.tailoring_stage_write',row.id,true);
    perform set_config('poshakh.cancelling_order',row.id,true);
    update public.offline_orders set data = data || jsonb_build_object('status','Cancelled',
      'cancellationReason',coalesce(nullif(left(trim(p_reason),300),''),'Cancelled'),'cancelledBy',left(coalesce(p_by,''),120),'cancelledAt',now(),
      'checkoutRevision',coalesce((data->>'checkoutRevision')::int,1)+1,'updatedAt',now()) where id=row.id;
    updated := updated + 1;
  end loop;
  perform set_config('poshakh.unified_order','',true);
  perform set_config('poshakh.tailoring_stage_write','',true);
  perform set_config('poshakh.cancelling_order','',true);
  perform set_config('poshakh.app_quote_cancel','',true);
  return updated;
end;
$$;
revoke all on function public.cancel_customer_app_quote(text,text,text,text) from public,anon,authenticated;
grant execute on function public.cancel_customer_app_quote(text,text,text,text) to service_role;

notify pgrst,'reload schema';
commit;
