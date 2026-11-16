-- Recurring bills and salary schedules. Bills create expenses on confirmation;
-- salary plans post income on or after their cutoff date.

create table public.recurring_plans (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('bill', 'income')),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  amount bigint not null check (amount between 1 and 999999999999),
  category text not null check (char_length(btrim(category)) between 1 and 80),
  account_id uuid,
  card_id text not null default '',
  frequency text not null check (frequency in ('monthly', 'semimonthly', 'weekly')),
  day_one integer not null default 1 check (day_one between 1 and 31),
  day_two integer not null default 0 check (day_two between 0 and 31),
  weekday integer check (weekday is null or weekday between 0 and 6),
  start_date date not null,
  end_date date,
  next_date date not null,
  send_time text not null default '' check (send_time = '' or send_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  auto_post boolean not null default false,
  paused boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  constraint recurring_plans_account_owner_fkey foreign key (account_id, user_id) references public.accounts(id, user_id),
  constraint recurring_plans_income_account check (kind <> 'income' or account_id is not null),
  constraint recurring_plans_income_no_card check (kind <> 'income' or card_id = ''),
  constraint recurring_plans_bill_funding check (kind <> 'bill' or ((account_id is null) <> (card_id = ''))),
  constraint recurring_plans_bill_no_auto_post check (kind <> 'bill' or auto_post = false),
  constraint recurring_plans_end_date check (end_date is null or end_date >= start_date),
  constraint recurring_plans_weekday check (frequency <> 'weekly' or weekday is not null),
  constraint recurring_plans_monthly_days check (frequency <> 'monthly' or day_two = 0),
  constraint recurring_plans_semimonthly_days check (frequency <> 'semimonthly' or day_two between 1 and 31)
);

alter table public.recurring_plans enable row level security;
revoke all on public.recurring_plans from anon, authenticated;
grant select, insert, update, delete on public.recurring_plans to authenticated;

create policy "Users can read their recurring plans" on public.recurring_plans
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can add their recurring plans" on public.recurring_plans
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update their recurring plans" on public.recurring_plans
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete their recurring plans" on public.recurring_plans
  for delete to authenticated using ((select auth.uid()) = user_id);

create index if not exists recurring_plans_user_next_idx on public.recurring_plans (user_id, next_date);
