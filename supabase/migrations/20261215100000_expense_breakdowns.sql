-- Hati: expense breakdowns ("Split" tab)
-- Adds three owner-scoped tables for shared bills, plus RLS + grants.
-- Safe to re-run (idempotent). Run in the Supabase SQL editor
-- (project gutqwimlrkkqrzyhaubi) or with psql.

create table if not exists public.expense_breakdowns (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  currency text not null default 'PHP',
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists public.breakdown_participants (
  id uuid primary key default gen_random_uuid(),
  breakdown_id uuid not null references public.expense_breakdowns (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists public.breakdown_expenses (
  id uuid primary key default gen_random_uuid(),
  breakdown_id uuid not null references public.expense_breakdowns (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  amount bigint not null check (amount > 0),
  payer_id uuid not null,
  participant_ids uuid[] not null default '{}',
  expense_date date not null default ((now() at time zone 'Asia/Manila')::date),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint breakdown_expenses_has_split check (array_length(participant_ids, 1) >= 1)
);

create index if not exists expense_breakdowns_user_idx
  on public.expense_breakdowns (user_id, created_at desc);
create index if not exists breakdown_participants_breakdown_idx
  on public.breakdown_participants (breakdown_id);
create index if not exists breakdown_expenses_breakdown_idx
  on public.breakdown_expenses (breakdown_id, expense_date desc);

alter table public.expense_breakdowns enable row level security;
alter table public.breakdown_participants enable row level security;
alter table public.breakdown_expenses enable row level security;

drop policy if exists "Users manage their own breakdowns" on public.expense_breakdowns;
create policy "Users manage their own breakdowns" on public.expense_breakdowns
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage their own participants" on public.breakdown_participants;
create policy "Users manage their own participants" on public.breakdown_participants
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage their own breakdown expenses" on public.breakdown_expenses;
create policy "Users manage their own breakdown expenses" on public.breakdown_expenses
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

grant select, insert, update, delete on public.expense_breakdowns to authenticated;
grant select, insert, update, delete on public.breakdown_participants to authenticated;
grant select, insert, update, delete on public.breakdown_expenses to authenticated;

-- Optional check
-- select b.name, count(distinct p.id) as people, coalesce(sum(e.amount), 0) as centavos
-- from public.expense_breakdowns b
-- left join public.breakdown_participants p on p.breakdown_id = b.id and p.deleted_at is null
-- left join public.breakdown_expenses e on e.breakdown_id = b.id and e.deleted_at is null
-- where b.deleted_at is null
-- group by b.id, b.name;
