alter table public.supplementary_cards add column if not exists removed_at timestamptz;

create or replace function public.remove_supplementary_card(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  update public.supplementary_cards
    set revoked_at = coalesce(revoked_at, now()), removed_at = coalesce(removed_at, now())
    where id = p_id and owner_id = auth.uid();
  if not found then raise exception 'Card is unavailable'; end if;
end;
$$;
revoke all on function public.remove_supplementary_card(uuid) from public;
grant execute on function public.remove_supplementary_card(uuid) to authenticated;
