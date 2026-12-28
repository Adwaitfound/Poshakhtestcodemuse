begin;
set local lock_timeout = '5s';

drop trigger if exists offline_order_media_inline_guard on public.offline_orders;
create trigger offline_order_media_inline_guard before insert or update of data on public.offline_orders
for each row execute function public.guard_offline_order_media_migration();
drop trigger if exists offline_order_change_media_inline_guard on public.offline_order_changes;
create trigger offline_order_change_media_inline_guard before insert or update on public.offline_order_changes
for each row execute function public.guard_offline_order_media_history();
drop trigger if exists offline_tailoring_action_media_inline_guard on public.offline_tailoring_actions;
create trigger offline_tailoring_action_media_inline_guard before insert or update on public.offline_tailoring_actions
for each row execute function public.guard_offline_order_media_history();

notify pgrst,'reload schema';
commit;
