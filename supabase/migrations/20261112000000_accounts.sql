-- Accounts (cash, e-wallets, banks, savings) and transfers between them.

create table public.accounts (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  type text not null check (type in ('cash', 'ewallet', 'bank', 'savings')),
  opening_balance bigint not null default 0 check (opening_balance >= 0 and opening_balance <= 999999999999),
  target_amount bigint check (target_amount is null or (target_amount > 0 and target_amount <= 999999999999)),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  constraint accounts_savings_target check (type = 'savings' or target_amount is null),
  constraint accounts_id_user_id_key unique (id, user_id)
);

alter table public.accounts enable row level security;
revoke all on public.accounts from anon, authenticated;
grant select, insert, update, delete on public.accounts to authenticated;

create policy "Users can read their accounts" on public.accounts
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can add their accounts" on public.accounts
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update their accounts" on public.accounts
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete their accounts" on public.accounts
  for delete to authenticated using ((select auth.uid()) = user_id);

-- A transaction may only reference an account owned by the same user.
alter table public.transactions add column if not exists account_id uuid;
alter table public.transactions
  add constraint transactions_account_owner_fkey
  foreign key (account_id, user_id) references public.accounts(id, user_id);
create index if not exists transactions_account_id_idx on public.transactions (account_id);

create table public.transfers (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  from_account_id uuid not null,
  to_account_id uuid not null,
  amount bigint not null check (amount > 0 and amount <= 999999999999),
  date date not null,
  note text not null default '' check (char_length(note) <= 250),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  constraint transfers_distinct_accounts check (from_account_id <> to_account_id),
  constraint transfers_from_owner_fkey foreign key (from_account_id, user_id) references public.accounts(id, user_id),
  constraint transfers_to_owner_fkey foreign key (to_account_id, user_id) references public.accounts(id, user_id)
);

alter table public.transfers enable row level security;
revoke all on public.transfers from anon, authenticated;
grant select, insert, update, delete on public.transfers to authenticated;

create policy "Users can read their transfers" on public.transfers
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can add their transfers" on public.transfers
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update their transfers" on public.transfers
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete their transfers" on public.transfers
  for delete to authenticated using ((select auth.uid()) = user_id);

create index if not exists transfers_user_date_idx on public.transfers (user_id, date);
create index if not exists transfers_from_account_idx on public.transfers (from_account_id);
create index if not exists transfers_to_account_idx on public.transfers (to_account_id);
