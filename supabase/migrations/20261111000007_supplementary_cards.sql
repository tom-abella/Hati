-- Supplementary activity is separate from private account transactions.
create table public.supplementary_cards (
  id uuid primary key default gen_random_uuid(),
  primary_card_id uuid not null references public.cards(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  invitee_email text not null check (char_length(invitee_email) between 3 and 254),
  holder_id uuid references auth.users(id) on delete set null,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  credit_limit bigint not null check (credit_limit between 1 and 999999999999),
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (holder_id is null or accepted_at is not null)
);
create unique index supplementary_cards_active_invite on public.supplementary_cards (primary_card_id, lower(invitee_email)) where revoked_at is null;

create table public.supplementary_transactions (
  id uuid primary key,
  supplementary_card_id uuid not null references public.supplementary_cards(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  amount bigint not null check (amount between 1 and 999999999999),
  category text not null check (char_length(btrim(category)) between 1 and 80),
  date date not null,
  note text not null default '' check (char_length(note) <= 250),
  account text not null default '' check (char_length(account) <= 80),
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);

create function public.is_confirmed_invitee(p_email text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.users where id = auth.uid() and email_confirmed_at is not null and lower(email) = lower(p_email));
$$;
revoke all on function public.is_confirmed_invitee(text) from public;
grant execute on function public.is_confirmed_invitee(text) to authenticated;

alter table public.supplementary_cards enable row level security;
alter table public.supplementary_transactions enable row level security;
revoke all on public.supplementary_cards, public.supplementary_transactions from anon, authenticated;
grant select on public.supplementary_cards, public.supplementary_transactions to authenticated;
create policy "Participants can read supplementary cards" on public.supplementary_cards for select to authenticated using (
  owner_id = (select auth.uid()) or (revoked_at is null and (holder_id = (select auth.uid()) or (holder_id is null and accepted_at is null and public.is_confirmed_invitee(invitee_email))))
);
create policy "Participants can read supplementary transactions" on public.supplementary_transactions for select to authenticated using (
  exists (select 1 from public.supplementary_cards s where s.id = supplementary_card_id and (s.owner_id = (select auth.uid()) or (s.holder_id = (select auth.uid()) and s.revoked_at is null)))
);

create function public.invite_supplementary_card(p_primary_card_id uuid, p_email text, p_name text, p_limit bigint)
returns uuid language plpgsql security definer set search_path = '' as $$
declare card public.cards%rowtype; result uuid; email text;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  email := lower(btrim(p_email));
  if email is null or char_length(email) not between 3 and 254 or email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then raise exception 'Enter a valid email'; end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 80 then raise exception 'Enter a card name'; end if;
  select * into card from public.cards where id = p_primary_card_id and user_id = auth.uid() and deleted_at is null;
  if not found then raise exception 'Card not found'; end if;
  if p_limit is null or p_limit < 1 or p_limit > card.credit_limit then raise exception 'Supplementary limit must be within the primary limit'; end if;
  if public.is_confirmed_invitee(email) then raise exception 'Invite another account'; end if;
  insert into public.supplementary_cards (primary_card_id, owner_id, invitee_email, name, credit_limit)
    values (p_primary_card_id, auth.uid(), email, btrim(p_name), p_limit) returning id into result;
  return result;
end;
$$;

create function public.accept_supplementary_card(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  update public.supplementary_cards s set holder_id = auth.uid(), accepted_at = now()
    where s.id = p_id and s.holder_id is null and s.accepted_at is null and s.revoked_at is null and public.is_confirmed_invitee(s.invitee_email)
      and exists (select 1 from public.cards c where c.id = s.primary_card_id and c.user_id = s.owner_id and c.deleted_at is null);
  if not found then raise exception 'Invitation is unavailable'; end if;
end;
$$;

create function public.revoke_supplementary_card(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  update public.supplementary_cards set revoked_at = now() where id = p_id and owner_id = auth.uid() and revoked_at is null;
  if not found then raise exception 'Card is unavailable'; end if;
end;
$$;

create function public.revoke_supplementary_on_card_removal()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.supplementary_cards set revoked_at = now() where primary_card_id = new.id and owner_id = new.user_id and revoked_at is null;
  return new;
end;
$$;
create trigger revoke_supplementary_on_card_removal after update of deleted_at on public.cards for each row when (old.deleted_at is null and new.deleted_at is not null) execute function public.revoke_supplementary_on_card_removal();
revoke all on function public.revoke_supplementary_on_card_removal() from public;

create function public.record_supplementary_transaction(p_id uuid, p_card_id uuid, p_amount bigint, p_category text, p_date date, p_note text, p_account text)
returns void language plpgsql security definer set search_path = '' as $$
declare existing public.supplementary_transactions%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  if p_id is null or p_amount is null or p_amount not between 1 and 999999999999 or p_category is null or char_length(btrim(p_category)) not between 1 and 80 or p_date is null or p_note is null or char_length(p_note) > 250 or p_account is null or char_length(p_account) > 80 then raise exception 'Invalid transaction'; end if;
  select * into existing from public.supplementary_transactions where id = p_id and created_by = auth.uid();
  if found then
    if existing.deleted_at is null and existing.supplementary_card_id = p_card_id and existing.amount = p_amount and existing.category = btrim(p_category) and existing.date = p_date and existing.note = p_note and existing.account = p_account then return; end if;
    raise exception 'Transaction conflict';
  end if;
  perform s.id from public.supplementary_cards s join public.cards c on c.id = s.primary_card_id and c.user_id = s.owner_id where s.id = p_card_id and s.accepted_at is not null and s.revoked_at is null and c.deleted_at is null and (s.owner_id = auth.uid() or s.holder_id = auth.uid()) for update of s, c;
  if not found then raise exception 'Card is unavailable'; end if;
  insert into public.supplementary_transactions (id, supplementary_card_id, created_by, amount, category, date, note, account)
    values (p_id, p_card_id, auth.uid(), p_amount, btrim(p_category), p_date, p_note, p_account) on conflict (id) do nothing;
  if not found then
    select * into existing from public.supplementary_transactions where id = p_id and created_by = auth.uid();
    if not found or existing.deleted_at is not null or existing.supplementary_card_id <> p_card_id or existing.amount <> p_amount or existing.category <> btrim(p_category) or existing.date <> p_date or existing.note <> p_note or existing.account <> p_account then raise exception 'Transaction conflict'; end if;
  end if;
end;
$$;

revoke all on function public.invite_supplementary_card(uuid, text, text, bigint), public.accept_supplementary_card(uuid), public.revoke_supplementary_card(uuid), public.record_supplementary_transaction(uuid, uuid, bigint, text, date, text, text) from public;
grant execute on function public.invite_supplementary_card(uuid, text, text, bigint), public.accept_supplementary_card(uuid), public.revoke_supplementary_card(uuid), public.record_supplementary_transaction(uuid, uuid, bigint, text, date, text, text) to authenticated;
