-- Hati: credit card repayments recorded in transactions (type = 'card_payment')
--
-- A repayment row uses card_id = the card being paid and account_id/account = the
-- funding account. It deducts from that account's balance and adds back to the card's
-- available credit, and is not counted as income or spending (the card purchases
-- were already counted when they were made).
--
-- Run in the Supabase SQL editor (project gutqwimlrkkqrzyhaubi) or psql. Safe to re-run.

alter table public.transactions drop constraint if exists transactions_type_check;

alter table public.transactions
  add constraint transactions_type_check
  check (type in ('income', 'expense', 'card_payment'));

-- Verify:
-- select conname, pg_get_constraintdef(oid) from pg_constraint
-- where conrelid = 'public.transactions'::regclass and contype = 'c';
