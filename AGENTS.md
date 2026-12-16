<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Hati budget (web/PWA) — project instructions

Personal finance PWA for Philippine pesos (PHP). Next.js 16 App Router client app backed by Supabase, offline-first in the browser using Dexie (IndexedDB) with an atomic sync queue. An iOS companion repo (`hati-ios`, SwiftUI + WidgetKit) shares this Supabase project (ref `gutqwimlrkkqrzyhaubi`), schema, and deterministic UUIDs. Secrets live only in `.env.local` (git-ignored: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, VAPID/CRON values) — never commit, print, or paste them into chat or tracked files.

## Commands and verification

- `npm test` (node --test), `npm run lint`, `npm run build` (Next 16 with webpack + Serwist service worker).
- Run migrations manually in Supabase (repo copy in `supabase/migrations`); adding SQL to Git does not apply it. Live-verify sync changes with a temporary Supabase auth user created/deleted through the admin API and never log credentials.
- Keep the Next.js rules block above intact (`next dev` re-adds it; committing it keeps the tree clean).

## Architecture

- `app/page.jsx` is the monolithic client Budget UI: Overview, Plan, Accounts, Transactions, Cards, Reminders, Split tabs; sign-in/offline/sync state; header eye privacy toggle; Add transaction form (Expense / Income / Repay card). Feature components split out where practical: `app/installments.jsx`, `app/split.jsx`, `app/transaction-edit.jsx`, `app/charts.jsx`, `app/image-entry.jsx`, `app/apple-pay-entry.jsx`.
- `lib/` holds pure domain logic (`money.js`, `accounts.js`, `cards.js`, `reminders.js`, `recurrence.js`, `plans.js`, `planning.js`, `split.js`, `reports.js`, `installments.js`, `documents.js`, `supplementary.js`, `receipt-text.js`, `apple-pay.js`) plus browser data/sync (`db.js`, `sync.js`, `supabase.js`, `push*.js`).
- `lib/db.js` defines Dexie `accountDb(userId)` per account (Dexie database `hati-account-<userId>`). Current schema version 13 (`installments` added; version 1–12 include transactions, reminders, documents, cards, accounts, transfers, recurring plans, breakdowns, splitParticipants, breakdownExpenses, syncQueue, syncMeta, sharedCache). Add future local tables by appending a new `db.version(n).stores(...)`.
- Local records use camelCase; each queue/pull mapping function converts to/from Supabase snake_case (`transactionPayload`, `accountPayload`, `cardPayload`-style inline in `sync.js`, `installmentPayload`/`installmentFromRow` in `lib/installments.js`, split payloads, plan snapshots).
- Every local mutation is atomic: `db.transaction('rw', ...tables, db.syncQueue, async () => { ... })`, inserting/updating local rows and appending a queue op. `syncTransactions(db, userId, signal, client)` drains `syncQueue` oldest-first in `run()` (replaying ops with conflict checks), then pulls server rows by `user_id` and writes them locally unless the record still has a pending queue op. Pull loops for tables that may not be migrated yet (split tables, `card_installments`) swallow missing-table errors/legacy test doubles. Tombstones use `deleted_at`/`deletedAt`; server pull deletes local rows when deleted. Never physically delete synced records server-side.
- Money is stored as integer centavos everywhere; format with `money()` from `lib/money.js` (respects in-app privacy mask), parse inputs with `toCentavos`/`toNonNegativeCentavos`. Don't add floating-point arithmetic on balances.
- `lib/money.js` has a module-level privacy flag: `setMoneyHidden(true)` makes `money()` return `₱••••`; `moneyHidden()` lets chart axis labels mask too. `Budget` restores it from localStorage key `hati.hideAmounts` and renders the header "Hide amounts / Show amounts" eye button. Editing inputs keep raw numbers intentionally.

## Domain rules to preserve

- **Card repayments**: `transactions.type = 'card_payment'` with `card_id` = card repaid, `account_id`/`account` = funding account. `availableCredit` = limit − card expenses + card_payment rows + paid reminder allocations (supplementary spent subtracted separately); `accountBalance` deducts card_payment rows from the funding account; card_payment is not income or spending. Requires migration `20261215110000_card_repayment_transactions.sql` (relaxes `transactions_type_check`).
- **Installments** (`card_installments` + `transactions.installment_id`, migration `20261215120000_card_installments.sql`): local record camelCase `{id, cardId, accountId, name, principal, months, totalInterest, firstDueDate, autoPost, createdAt, updatedAt, deletedAt}`. `lib/installments.js` holds periods/paid math; principal and total interest split into months with centavo remainders on the earliest months; due dates via `addMonths(firstDueDate, index)` (clamped). Paid state is derived only from deterministic transaction ids computed with the same UUID v5 namespace as iOS (`occurrenceId` algorithm/own SHA-1 in `lib/installments.js`): payment id `installment:<planId>:<period>:pay` (`type='card_payment'`, amount = principal + interest, linked via `installment_id`), interest id `installment:<planId>:<period>:int` (`type='expense'`, category "Installment interest", linked). Creating a plan records today's purchase as an `expense` in category "Installments" linked to the plan; posting a period records payment + interest rows. `repayCard` local action: no plan = plain repayment; with plan = allocation covering consecutive unpaid periods oldest-first, remainder becomes a plain card_payment row without `installment_id`; insufficient amount throws before writing; different funding account updates the plan's `accountId` (queued `installment-update`). Auto-post in `Budget` useEffect calls `postDueInstallments` for `autoPost` plans (dates due ≤ today, dated by due date). Keep payment/interest ids synchronized with iOS `Shared/HatiInstallment.swift` / `HatiUUID`.
- **Sync queue ops**: `create`/`transaction-edit`/`delete` for transactions (payload now includes `installment_id`, nullable); `installment-create` and `installment-update` queue the local camelCase record (and `expected` snapshot for updates) — replay maps via `installmentPayload()` and verifies server row/conflict. `card_installments` has `updated_at not null`; always send a timestamp, not null.
- Monthly reminders (`reminder-save`, v4 RPC) mark monthly plans paid immediately with next-month due date and `previousDue` undo; Split tables & queue ops mirror iOS. Supplementary cards/statement allocations remain web-specific shared logic in `lib/supplementary.js`.
- SQL migrations in `supabase/migrations` are idempotent and ordered by filename; keep web and iOS migrations for shared tables (`expense_breakdowns`, `card_installments`, `transactions` constraint/column) in sync.

## Testing expectations

- Add/update `test/*.test.js` for every domain rule change; use `fake-indexeddb/auto` for sync tests with an in-memory fake Supabase client (see `test/installments-sync.test.js`, `test/split-sync.test.js`). Verify money math, validation, conflict/queue behavior and payload mapping. Run `npm test`, `npm run lint`, `npm run build` after changes and report real results. For sync/schema changes, also run a live integration check with a temporary user (admin API create/delete) and verify rows via REST.
- `test/installments.test.js` pins the UUID v5 ids against Swift's values and the centavo/date math; `test/installments-sync.test.js` covers installment sync, repayment allocation/remainder, funding-account update, update/cancel tombstones, auto-post, and plain repayments. `test/privacy.test.js` covers money masking.
