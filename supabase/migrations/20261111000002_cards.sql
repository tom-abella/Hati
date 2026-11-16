create table public.cards (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  credit_limit bigint not null check (credit_limit > 0 and credit_limit <= 999999999999)
);

alter table public.cards enable row level security;
revoke all on public.cards from anon, authenticated;
grant select, insert on public.cards to authenticated;
create policy "Users can read their cards" on public.cards for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can add their cards" on public.cards for insert to authenticated with check ((select auth.uid()) = user_id);
