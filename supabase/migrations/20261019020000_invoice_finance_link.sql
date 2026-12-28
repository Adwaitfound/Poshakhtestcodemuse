-- Vendor invoice payments link to Finance (bank_transactions) without double counting,
-- and sale events are indexed by bill for profit-per-sale reporting.

-- Bank/UPI payments link to the imported bank statement row; cash payments create their own Finance row.
alter table public.purchase_invoice_payments add column if not exists bank_transaction_id uuid references public.bank_transactions(id) on delete set null;
alter table public.purchase_invoice_payments add column if not exists bank_previous_category text;
alter table public.purchase_invoice_payments add column if not exists bank_previous_subcategory text;
create unique index if not exists purchase_invoice_payments_bank_txn_key on public.purchase_invoice_payments (bank_transaction_id) where bank_transaction_id is not null;

create index if not exists inventory_events_reference_idx on public.inventory_events (reference_type, reference_id) where reference_id is not null;
