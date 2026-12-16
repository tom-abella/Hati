-- Hati: credit card installments
--
-- card_installments describes a purchase on a card split over N monthly payments.
--   principal / months            = principal share per month (centavo remainder on early months)
--   total_interest / months       = interest share per month (charged as an "Installment interest"
--                                   card expense each time a monthly payment is posted)
--   account_id                    = funding account the monthly payment is taken from
--   auto_post                     = post due monthly payments automatically on refresh
-- Each monthly payment is a transaction of type 'card_payment' whose id is deterministic
-- ("v5(installment:<plan>:<period>:pay)"), and its interest row is an expense with id
-- "v5(installment:<plan>:<period>:int)"; both carry installment_id = plan id.
--
-- Requires 20261215110000_card_repayment_transactions.sql to have been applied first
-- (transactions.type must allow 'card_payment').
--
-- Run in the Supabase SQL editor (project gutqwimlrkkqrzyhaubi) or psql. Safe to re-run.

create table if not exists public.card_installments (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  card_id uuid not null,
  account_id uuid,
  name text not null,
  principal bigint not null check (principal > 0 and principal <= 999999999999),
  months integer not null check (months between 1 and 120),
  total_interest bigint not null default 0 check (total_interest >= 0),
  first_due_date date not null,
  auto_post boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

alter table public.transactions add column if not exists installment_id uuid;

create index if not exists card_installments_user_idx
  on public.card_installments (user_id, created_at desc);
create index if not exists card_installments_card_idx
  on public.card_installments (card_id);

alter table public.card_installments enable row level security;

drop policy if exists "Users manage their own installments" on public.card_installments;
create policy "Users manage their own installments" on public.card_installments
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

grant select, insert, update, delete on public.card_installments to authenticated;

-- Verify:
-- select conname, pg_get_constraintdef(oid) from pg_constraint
-- where conrelid = 'public.transactions'::regclass and contype = 'c';
-- select column_name from information_schema.columns
-- where table_schema = 'public' and table_name = 'transactions' and column_name = 'installment_id';
