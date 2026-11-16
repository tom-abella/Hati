alter table public.payment_reminders add column if not exists deleted_at timestamptz;

create or replace function public.save_payment_reminder_v2(p_id uuid, p_title text, p_due_date date, p_paid boolean, p_card_id text, p_amount bigint, p_send_at timestamptz, p_version uuid, p_previous_version uuid, p_deleted boolean)
returns void language plpgsql set search_path = public as $$
declare current_row public.payment_reminders%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in to sync reminders'; end if;
  if p_version is null or p_deleted is null then raise exception 'Missing reminder version or deletion state'; end if;
  select * into current_row from public.payment_reminders where id = p_id and user_id = auth.uid() for update;
  if not found then
    if p_previous_version is not null then raise exception 'Reminder conflict: local change retained'; end if;
    insert into public.payment_reminders (id, user_id, title, due_date, paid, card_id, amount, send_at, version, deleted_at)
      values (p_id, auth.uid(), p_title, p_due_date, p_paid, p_card_id, p_amount, p_send_at, p_version, case when p_deleted then now() else null end)
      on conflict (id) do nothing;
    if not found then raise exception 'Reminder conflict: local change retained'; end if;
  elsif current_row.version = p_version then
    return;
  elsif current_row.version is distinct from p_previous_version or (current_row.deleted_at is not null and not p_deleted) then
    raise exception 'Reminder conflict: local change retained';
  else
    update public.payment_reminders set title = p_title, due_date = p_due_date, paid = p_paid, card_id = p_card_id, amount = p_amount, send_at = p_send_at, version = p_version, deleted_at = case when p_deleted then coalesce(current_row.deleted_at, now()) else null end where id = p_id and user_id = auth.uid();
  end if;

  if p_deleted or p_send_at is null then
    update public.reminders set sent_at = coalesce(sent_at, now()) where id = p_id and user_id = auth.uid();
  else
    insert into public.reminders (id, user_id, title, body, url, send_at, sent_at)
      values (p_id, auth.uid(), 'Payment reminder', p_title || ' is due today.', '/?section=reminders', p_send_at, case when p_paid then now() else null end)
      on conflict (id) do update set body = excluded.body, send_at = excluded.send_at,
        sent_at = case when p_paid then coalesce(public.reminders.sent_at, now())
          when (current_row.paid or current_row.send_at is distinct from p_send_at) and p_send_at > now() then null
          else public.reminders.sent_at end;
  end if;
end;
$$;
revoke all on function public.save_payment_reminder_v2(uuid, text, date, boolean, text, bigint, timestamptz, uuid, uuid, boolean) from public;
grant execute on function public.save_payment_reminder_v2(uuid, text, date, boolean, text, bigint, timestamptz, uuid, uuid, boolean) to authenticated;
