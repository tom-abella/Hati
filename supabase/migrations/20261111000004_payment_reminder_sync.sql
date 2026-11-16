create table public.payment_reminders (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 80),
  due_date date not null,
  paid boolean not null,
  card_id text not null default '',
  amount bigint not null default 0 check (amount between 0 and 999999999999),
  send_at timestamptz,
  version uuid not null
);
alter table public.payment_reminders enable row level security;
revoke all on public.payment_reminders from anon, authenticated;
grant select, insert, update on public.payment_reminders to authenticated;
create policy "Users can read their payment reminders" on public.payment_reminders for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can add their payment reminders" on public.payment_reminders for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update their payment reminders" on public.payment_reminders for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create function public.save_payment_reminder(p_id uuid, p_title text, p_due_date date, p_paid boolean, p_card_id text, p_amount bigint, p_send_at timestamptz, p_version uuid, p_previous_version uuid)
returns void language plpgsql set search_path = public as $$
declare current_row public.payment_reminders%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in to sync reminders'; end if;
  if p_version is null then raise exception 'Missing reminder version'; end if;
  select * into current_row from public.payment_reminders where id = p_id and user_id = auth.uid() for update;
  if not found then
    if p_previous_version is not null then raise exception 'Reminder conflict: local change retained'; end if;
    insert into public.payment_reminders (id, user_id, title, due_date, paid, card_id, amount, send_at, version)
      values (p_id, auth.uid(), p_title, p_due_date, p_paid, p_card_id, p_amount, p_send_at, p_version)
      on conflict (id) do nothing;
    if not found then raise exception 'Reminder conflict: local change retained'; end if;
  elsif current_row.version = p_version then
    return;
  elsif current_row.version is distinct from p_previous_version then
    raise exception 'Reminder conflict: local change retained';
  else
    update public.payment_reminders set title = p_title, due_date = p_due_date, paid = p_paid, card_id = p_card_id, amount = p_amount, send_at = p_send_at, version = p_version where id = p_id and user_id = auth.uid();
  end if;

  if p_send_at is not null then
    insert into public.reminders (id, user_id, title, body, url, send_at, sent_at)
      values (p_id, auth.uid(), 'Payment reminder', p_title || ' is due today.', '/?section=reminders', p_send_at, case when p_paid then now() else null end)
      on conflict (id) do update set body = excluded.body, send_at = excluded.send_at,
        sent_at = case when p_paid then coalesce(public.reminders.sent_at, now())
          when current_row.paid and not p_paid and p_send_at > now() then null
          else public.reminders.sent_at end;
  end if;
end;
$$;
revoke all on function public.save_payment_reminder(uuid, text, date, boolean, text, bigint, timestamptz, uuid, uuid) from public;
grant execute on function public.save_payment_reminder(uuid, text, date, boolean, text, bigint, timestamptz, uuid, uuid) to authenticated;
