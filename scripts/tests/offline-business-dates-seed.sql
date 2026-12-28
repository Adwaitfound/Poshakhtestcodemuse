-- These rows exist before the additive migration so tests exercise real backfill.
insert into offline_orders(id,created_at,data) values
  ('business-history-known','2026-09-30T18:35:00Z','{"createdAt":"2026-09-30T18:35:00Z","advancePaid":250,"totalBill":500,"refundedAmount":50,"status":"Taken"}'),
  ('business-history-gap','2026-08-01T10:00:00Z','{"createdAt":"2026-08-01T10:00:00Z","advancePaid":200,"totalBill":500,"status":"Taken"}'),
  ('business-history-cancel','2026-10-01T10:00:00Z','{"createdAt":"2026-10-01T10:00:00Z","advancePaid":700,"totalBill":700,"refundedAmount":1000,"status":"Cancelled"}'),
  ('business-history-unverified','2026-09-01T10:00:00Z','{"createdAt":"2026-09-01T10:00:00Z","advancePaid":80,"totalBill":500,"status":"Taken"}'),
  ('business-history-undated-refund','2026-09-01T10:00:00Z','{"createdAt":"2026-09-01T10:00:00Z","advancePaid":400,"totalBill":500,"refundedAmount":400,"status":"Cancelled"}'),
  ('business-history-boundary','2026-09-30T18:29:59Z','{"createdAt":"2026-09-30T18:29:59Z","advancePaid":0,"totalBill":500,"status":"Taken"}'),
  ('business-history-invalid-time','2026-09-30T18:30:00Z','{"createdAt":"not-a-date","advancePaid":0,"totalBill":500,"status":"Taken"}');
insert into offline_order_changes(request_id,order_id,action,actor,role,request,before_data,after_data,created_at) values
  ('ba000000-0000-4000-8000-000000000001','business-history-known','create','Owner','owner','{}',null,'{"advancePaid":100,"status":"Taken"}','2026-09-30T18:35:00Z'),
  ('ba000000-0000-4000-8000-000000000002','business-history-known','workflow','Owner','owner','{}','{"advancePaid":100,"status":"Taken"}','{"advancePaid":300,"status":"Taken"}','2026-10-05T11:00:00Z'),
  ('ba000000-0000-4000-8000-000000000003','business-history-known','edit','Owner','owner','{}','{"advancePaid":300,"status":"Taken"}','{"advancePaid":250,"refundedAmount":50,"status":"Taken"}','2026-10-06T11:00:00Z'),
  ('ba000000-0000-4000-8000-000000000004','business-history-gap','workflow','Owner','owner','{}','{"advancePaid":100,"status":"Taken"}','{"advancePaid":150,"status":"Taken"}','2026-10-03T11:00:00Z'),
  ('ba000000-0000-4000-8000-000000000005','business-history-cancel','unified_checkout','Owner','owner','{}',null,'{"advancePaid":1000,"status":"Paid"}','2026-10-01T10:00:00Z'),
  ('ba000000-0000-4000-8000-000000000006','business-history-cancel','unified_edit','Owner','owner','{}','{"advancePaid":1000,"status":"Paid"}','{"advancePaid":700,"refundedAmount":300,"status":"Paid"}','2026-10-03T11:00:00Z'),
  ('ba000000-0000-4000-8000-000000000007','business-history-cancel','cancel','Owner','owner','{}','{"advancePaid":700,"refundedAmount":300,"status":"Paid"}','{"advancePaid":700,"refundedAmount":1000,"status":"Cancelled"}','2026-10-04T11:00:00Z');
begin;
select set_config('poshakh.unified_order','business-history-unified',true);
insert into offline_customers(id,data) values('business-history-customer','{"name":"History customer"}');
insert into offline_orders(id,created_at,data) values
  ('business-history-unified','2026-10-01T10:00:00Z','{"createdAt":"2026-10-01T10:00:00Z","customerId":"business-history-customer","unifiedCheckout":true,"items":[],"garments":[],"qualityChecks":{},"checkoutRevision":1,"advancePaid":100,"totalBill":500,"status":"Taken"}');
select set_config('poshakh.unified_order','',true);
commit;
update offline_orders set list_data=list_data || '{"qualityChecks":{"historicShape":"preserve-exactly"}}'
  where id='business-history-unified';
create table business_date_test_before as select id,data,created_at from offline_orders;
create table business_date_list_before as select id,list_data from offline_orders;
create table business_date_audit_before as select * from offline_order_changes;
create table business_date_customers_before as select * from offline_customers;
