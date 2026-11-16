create table public.documents (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  type text not null check (type in ('expense', 'bill', 'statement')),
  merchant text not null check (char_length(btrim(merchant)) between 1 and 80),
  date date not null,
  due_date text not null default '',
  amount bigint not null check (amount > 0 and amount <= 999999999999),
  currency text not null check (currency = 'PHP'),
  name text not null default ''
);
alter table public.documents enable row level security;
revoke all on public.documents from anon, authenticated;
grant select, insert on public.documents to authenticated;
create policy "Users can read their documents" on public.documents for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can add their documents" on public.documents for insert to authenticated with check ((select auth.uid()) = user_id);
