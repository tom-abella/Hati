alter table public.cards add column deleted_at timestamptz;
grant update on public.cards to authenticated;
create policy "Users can update their cards" on public.cards for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
