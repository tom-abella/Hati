alter table public.payment_reminders add column statement_closing_date date;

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
          else public.reminders.sent_at end
        where public.reminders.user_id = auth.uid();
    if not found then raise exception 'Reminder conflict: local change retained'; end if;
  end if;
end;
$$;

create table public.supplementary_statement_allocations (
  reminder_id uuid not null references public.payment_reminders(id) on delete cascade,
  transaction_id uuid not null references public.supplementary_transactions(id) on delete restrict,
  amount bigint not null check (amount between 1 and 999999999999),
  primary key (reminder_id, transaction_id),
  unique (transaction_id)
);
create table public.primary_statement_allocations (
  reminder_id uuid not null references public.payment_reminders(id) on delete cascade,
  transaction_id uuid not null references public.transactions(id) on delete restrict,
  amount bigint not null check (amount between 1 and 999999999999),
  primary key (reminder_id, transaction_id),
  unique (transaction_id)
);
alter table public.supplementary_statement_allocations enable row level security;
alter table public.primary_statement_allocations enable row level security;
revoke all on public.supplementary_statement_allocations, public.primary_statement_allocations from anon, authenticated;
grant select on public.supplementary_statement_allocations, public.primary_statement_allocations to authenticated;
create policy "Participants can read supplementary allocations" on public.supplementary_statement_allocations for select to authenticated using (
  exists (select 1 from public.supplementary_transactions t where t.id = transaction_id)
);
create policy "Owners can read primary allocations" on public.primary_statement_allocations for select to authenticated using (
  exists (select 1 from public.transactions t where t.id = transaction_id and t.user_id = (select auth.uid()))
);

create function public.protect_allocated_card_transaction()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (new.deleted_at is distinct from old.deleted_at or new.amount is distinct from old.amount or new.date is distinct from old.date or new.card_id is distinct from old.card_id or new.type is distinct from old.type)
    and exists (select 1 from public.primary_statement_allocations where transaction_id = old.id) then
    raise exception 'Undo the statement payment before changing this transaction';
  end if;
  return new;
end;
$$;
create trigger protect_allocated_card_transaction before update on public.transactions for each row execute function public.protect_allocated_card_transaction();
revoke all on function public.protect_allocated_card_transaction() from public;

create function public.save_payment_reminder_v3(p_id uuid, p_title text, p_due_date date, p_paid boolean, p_card_id text, p_amount bigint, p_send_at timestamptz, p_version uuid, p_previous_version uuid, p_deleted boolean, p_statement_closing_date date, p_supplementary_ids uuid[], p_primary_ids uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare current_row public.payment_reminders%rowtype; total bigint; primary_total bigint; found_count bigint; selected_count bigint;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  select * into current_row from public.payment_reminders where id = p_id and user_id = auth.uid() for update;
  if found and current_row.version = p_version then return; end if;
  if found and current_row.paid and p_paid and not p_deleted and (current_row.card_id is distinct from p_card_id or current_row.amount is distinct from p_amount or current_row.statement_closing_date is distinct from p_statement_closing_date) then
    raise exception 'Undo payment before changing its card, amount or statement date';
  end if;
  if current_row.paid is not true and p_paid and not p_deleted and exists (select 1 from public.supplementary_cards where primary_card_id::text = p_card_id and owner_id = auth.uid() and accepted_at is not null) and p_statement_closing_date is null then raise exception 'Enter a statement closing date for this shared card'; end if;
  if p_paid and p_statement_closing_date > (now() at time zone 'Asia/Manila')::date then raise exception 'Statement closing date cannot be in the future'; end if;
  if p_statement_closing_date is null and (coalesce(cardinality(p_supplementary_ids), 0) > 0 or coalesce(cardinality(p_primary_ids), 0) > 0) then raise exception 'Enter a statement closing date'; end if;
  if p_statement_closing_date is not null and (p_card_id = '' or not exists (select 1 from public.cards where id::text = p_card_id and user_id = auth.uid() and deleted_at is null)) then raise exception 'Select your primary card'; end if;

  perform public.save_payment_reminder_v2(p_id, p_title, p_due_date, p_paid, p_card_id, p_amount, p_send_at, p_version, p_previous_version, p_deleted);
  update public.payment_reminders set statement_closing_date = p_statement_closing_date where id = p_id and user_id = auth.uid();

  if p_deleted or not p_paid then
    delete from public.supplementary_statement_allocations where reminder_id = p_id;
    delete from public.primary_statement_allocations where reminder_id = p_id;
  elsif current_row.paid is not true and p_statement_closing_date is not null then
    selected_count := coalesce(cardinality(p_supplementary_ids), 0);
    perform t.id from public.supplementary_transactions t join public.supplementary_cards s on s.id = t.supplementary_card_id where t.id = any(coalesce(p_supplementary_ids, '{}'::uuid[])) and s.owner_id = auth.uid() and s.primary_card_id::text = p_card_id order by t.id for update of t;
    select count(*), coalesce(sum(t.amount), 0) into found_count, total
      from public.supplementary_transactions t join public.supplementary_cards s on s.id = t.supplementary_card_id
      where t.id = any(coalesce(p_supplementary_ids, '{}'::uuid[])) and s.owner_id = auth.uid() and s.primary_card_id::text = p_card_id and t.date <= p_statement_closing_date and t.deleted_at is null
        and not exists (select 1 from public.supplementary_statement_allocations a where a.transaction_id = t.id);
    if found_count <> selected_count then raise exception 'Statement selection changed'; end if;
    selected_count := coalesce(cardinality(p_primary_ids), 0);
    perform t.id from public.transactions t where t.id = any(coalesce(p_primary_ids, '{}'::uuid[])) and t.user_id = auth.uid() and t.card_id = p_card_id order by t.id for update of t;
    select count(*), coalesce(sum(t.amount), 0) into found_count, primary_total from public.transactions t
      where t.id = any(coalesce(p_primary_ids, '{}'::uuid[])) and t.user_id = auth.uid() and t.card_id = p_card_id and t.type = 'expense' and t.deleted_at is null and t.date <= p_statement_closing_date
        and not exists (select 1 from public.primary_statement_allocations a where a.transaction_id = t.id);
    if found_count <> selected_count or total + primary_total > p_amount then raise exception 'Statement selection changed or exceeds the payment amount'; end if;
    insert into public.supplementary_statement_allocations (reminder_id, transaction_id, amount)
      select p_id, t.id, t.amount from public.supplementary_transactions t where t.id = any(coalesce(p_supplementary_ids, '{}'::uuid[]));
    insert into public.primary_statement_allocations (reminder_id, transaction_id, amount)
      select p_id, t.id, t.amount from public.transactions t where t.id = any(coalesce(p_primary_ids, '{}'::uuid[]));
  elsif current_row.paid is true and p_paid and not p_deleted then
    select coalesce((select sum(amount) from public.supplementary_statement_allocations where reminder_id = p_id), 0) + coalesce((select sum(amount) from public.primary_statement_allocations where reminder_id = p_id), 0) into total;
    if total > p_amount then raise exception 'Payment cannot be less than its supplementary allocations'; end if;
  end if;
end;
$$;

create function public.supplementary_balance(p_id uuid)
returns table(primary_limit bigint, shared_available bigint, supplementary_available bigint)
language plpgsql stable security definer set search_path = '' as $$
declare share public.supplementary_cards%rowtype; card public.cards%rowtype; main_spent numeric; all_supp_spent numeric; all_paid numeric; own_spent numeric; own_paid numeric; shared numeric;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  select * into share from public.supplementary_cards where id = p_id and (owner_id = auth.uid() or (holder_id = auth.uid() and revoked_at is null));
  if not found or share.accepted_at is null then raise exception 'Card is unavailable'; end if;
  select * into card from public.cards where id = share.primary_card_id and user_id = share.owner_id and deleted_at is null;
  if not found then raise exception 'Card is unavailable'; end if;
  select coalesce(sum(amount), 0) into main_spent from public.transactions where user_id = card.user_id and card_id = card.id::text and type = 'expense' and deleted_at is null;
  select coalesce(sum(t.amount), 0) into all_supp_spent from public.supplementary_transactions t join public.supplementary_cards s on s.id = t.supplementary_card_id where s.primary_card_id = card.id and s.owner_id = card.user_id and t.deleted_at is null;
  select coalesce(sum(amount), 0) into all_paid from public.payment_reminders where user_id = card.user_id and card_id = card.id::text and paid and deleted_at is null and statement_closing_date is null;
  select all_paid + coalesce((select sum(a.amount) from public.primary_statement_allocations a join public.payment_reminders r on r.id = a.reminder_id where r.user_id = card.user_id and r.card_id = card.id::text and r.paid and r.deleted_at is null), 0) + coalesce((select sum(a.amount) from public.supplementary_statement_allocations a join public.payment_reminders r on r.id = a.reminder_id where r.user_id = card.user_id and r.card_id = card.id::text and r.paid and r.deleted_at is null), 0) into all_paid;
  select coalesce(sum(amount), 0) into own_spent from public.supplementary_transactions where supplementary_card_id = share.id and deleted_at is null;
  select coalesce(sum(a.amount), 0) into own_paid from public.supplementary_statement_allocations a join public.supplementary_transactions t on t.id = a.transaction_id join public.payment_reminders r on r.id = a.reminder_id where t.supplementary_card_id = share.id and r.paid and r.deleted_at is null;
  shared := greatest(0, least(card.credit_limit, card.credit_limit - main_spent - all_supp_spent + all_paid));
  return query select card.credit_limit, shared::bigint, greatest(0, least(shared, share.credit_limit - own_spent + own_paid))::bigint;
end;
$$;

create function public.delete_supplementary_transaction(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare entry public.supplementary_transactions%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  select t.* into entry from public.supplementary_transactions t join public.supplementary_cards s on s.id = t.supplementary_card_id
    where t.id = p_id and (s.owner_id = auth.uid() or (s.holder_id = auth.uid() and s.revoked_at is null and t.created_by = auth.uid())) for update of t;
  if not found then raise exception 'Transaction is unavailable'; end if;
  if entry.deleted_at is not null then return; end if;
  if exists (select 1 from public.supplementary_statement_allocations where transaction_id = p_id) then raise exception 'Undo the statement payment before deleting this transaction'; end if;
  update public.supplementary_transactions set deleted_at = now() where id = p_id;
end;
$$;

revoke all on function public.save_payment_reminder_v3(uuid, text, date, boolean, text, bigint, timestamptz, uuid, uuid, boolean, date, uuid[], uuid[]), public.supplementary_balance(uuid), public.delete_supplementary_transaction(uuid) from public;
grant execute on function public.save_payment_reminder_v3(uuid, text, date, boolean, text, bigint, timestamptz, uuid, uuid, boolean, date, uuid[], uuid[]), public.supplementary_balance(uuid), public.delete_supplementary_transaction(uuid) to authenticated;
revoke execute on function public.save_payment_reminder_v2(uuid, text, date, boolean, text, bigint, timestamptz, uuid, uuid, boolean) from authenticated;
revoke execute on function public.save_payment_reminder(uuid, text, date, boolean, text, bigint, timestamptz, uuid, uuid) from authenticated;
revoke insert, update on public.payment_reminders from authenticated;
