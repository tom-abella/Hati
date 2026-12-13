-- Monthly reminder recurrence. A reminder with repeat_day between 1 and 31 is
-- re-created for the next month after it is paid; series_id links occurrences.

alter table public.payment_reminders add column repeat_day integer not null default 0 check (repeat_day between 0 and 31);
alter table public.payment_reminders add column series_id uuid;

create function public.save_payment_reminder_v4(p_id uuid, p_title text, p_due_date date, p_paid boolean, p_card_id text, p_amount bigint, p_send_at timestamptz, p_version uuid, p_previous_version uuid, p_deleted boolean, p_statement_closing_date date, p_supplementary_ids uuid[], p_primary_ids uuid[], p_repeat_day integer, p_series_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.save_payment_reminder_v3(p_id, p_title, p_due_date, p_paid, p_card_id, p_amount, p_send_at, p_version, p_previous_version, p_deleted, p_statement_closing_date, p_supplementary_ids, p_primary_ids);
  update public.payment_reminders set repeat_day = coalesce(p_repeat_day, 0), series_id = p_series_id where id = p_id and user_id = auth.uid();
end;
$$;

revoke all on function public.save_payment_reminder_v4(uuid, text, date, boolean, text, bigint, timestamptz, uuid, uuid, boolean, date, uuid[], uuid[], integer, uuid) from public;
grant execute on function public.save_payment_reminder_v4(uuid, text, date, boolean, text, bigint, timestamptz, uuid, uuid, boolean, date, uuid[], uuid[], integer, uuid) to authenticated;
