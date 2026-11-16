create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create table public.reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  body text not null,
  url text not null default '/',
  send_at timestamptz not null,
  sent_at timestamptz
);

create index reminders_unsent_send_at on public.reminders (send_at) where sent_at is null;

alter table public.push_subscriptions enable row level security;
alter table public.reminders enable row level security;
grant select, insert, update, delete on public.push_subscriptions, public.reminders to authenticated;
create policy "Users manage their subscriptions" on public.push_subscriptions for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Users manage their reminders" on public.reminders for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
