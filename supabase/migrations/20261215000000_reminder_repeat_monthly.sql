-- Hati: monthly payment reminders
-- Adds a repeat flag to payment_reminders so the iPhone app can store
-- "repeat every month" in Supabase (shared across devices) instead of only on-device.
--
-- Run this in the Supabase SQL editor (project gutqwimlrkkqrzyhaubi) or with psql.
-- Safe to re-run (idempotent).

alter table public.payment_reminders
  add column if not exists repeat_monthly boolean not null default false;

-- Migration 20261111000008 revoked INSERT/UPDATE on payment_reminders from authenticated
-- so all writes go through save_payment_reminder_v3. Grant UPDATE on just the new flag;
-- the existing RLS policy "Users can update their payment reminders" still restricts
-- rows to the owner. save_payment_reminder_v3 does not touch repeat_monthly, so the
-- flag is preserved when a reminder is saved, marked paid or undone.
grant update (repeat_monthly) on public.payment_reminders to authenticated;
--
-- Optional: verify
-- select id, title, due_date, repeat_monthly from public.payment_reminders order by due_date;
