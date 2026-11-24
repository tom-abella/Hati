import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { accountDb } from '../lib/db.js';
import { addTransaction, syncTransactions, updateTransaction } from '../lib/sync.js';

const entry = { id: 'entry', type: 'expense', amount: 10000, category: 'Food', date: '2026-11-01', account: 'Cash', account_id: 'cash', note: '', card_id: '' };
test('editing a transaction atomically stores and queues the previous and new values', async () => {
  const db = accountDb(crypto.randomUUID());
  try {
    await db.transactions.add(entry);
    await updateTransaction(db, entry.id, { ...entry, amount: 12500, category: 'Lunch' });
    assert.equal((await db.transactions.get(entry.id)).amount, 12500);
    const [operation] = await db.syncQueue.toArray();
    assert.equal(operation.kind, 'transaction-edit');
    assert.equal(operation.previous.amount, 10000);
    assert.equal(operation.record.category, 'Lunch');
    await assert.rejects(updateTransaction(db, 'missing', entry));
    assert.equal(await db.syncQueue.count(), 1);
  } finally { await db.delete(); }
});


test('transaction edits sync between devices and preserve conflicts', async () => {
  const first = accountDb(crypto.randomUUID()), second = accountDb(crypto.randomUUID());
  const remote = { transactions: [], cards: [], documents: [], payment_reminders: [], accounts: [], transfers: [], recurring_plans: [] };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user' } } } }) },
    from(table) {
      let filters = [], inserted, changes, single = false;
      return {
        select() { return this; }, upsert(value) { inserted = value; return this; }, update(value) { changes = value; return this; },
        eq(key, value) { filters.push(row => row[key] === value); return this; }, is(key, value) { filters.push(row => (row[key] ?? null) === value); return this; },
        order() { return this; }, limit() { return this; }, abortSignal() { return this; }, maybeSingle() { single = true; return this; },
        then(resolve, reject) {
          const rows = remote[table];
          if (inserted && !rows.some(row => row.id === inserted.id)) rows.push({ ...inserted });
          const found = rows.filter(row => filters.every(filter => filter(row)));
          if (changes) found.forEach(row => Object.assign(row, changes));
          return Promise.resolve({ data: single ? found[0] || null : found, error: null }).then(resolve, reject);
        },
      };
    },
  };
  const sync = db => syncTransactions(db, 'user', new AbortController().signal, client);
  try {
    await addTransaction(first, entry); await sync(first); await sync(second);
    await updateTransaction(first, entry.id, { amount: 22000, category: 'Lunch' });
    await sync(first); await sync(second);
    assert.equal((await second.transactions.get(entry.id)).amount, 22000);
    await updateTransaction(second, entry.id, { category: 'Local' });
    await updateTransaction(first, entry.id, { category: 'Remote' }); await sync(first);
    await assert.rejects(sync(second), /changed on another device/);
    assert.equal((await second.transactions.get(entry.id)).category, 'Local');
    assert.equal(await second.syncQueue.count(), 1);
  } finally { await first.delete(); await second.delete(); }
});
