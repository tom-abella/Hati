-- Fill in YOUR_APP_URL and YOUR_CRON_SECRET manually before running this file.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('send-reminders', '* * * * *', $$
  select net.http_get(
   url := 'https://hatibudgeting.vercel.app/api/cron/send-reminders',
    headers := jsonb_build_object('Authorization', 'Bearer HATIBUGETING2026')
  );
$$);
