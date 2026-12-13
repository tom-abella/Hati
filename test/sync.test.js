import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { accountDb } from '../lib/db.js';
import { accountBalance } from '../lib/accounts.js';
import { addAccount, addCard, addPlan, addReminder, addSupplementaryTransaction, addTransaction, addTransfer, deleteTransaction, deleteTransfer, documentPayload, setReminderPaid, syncTransactions, updateAccount, updateCard, updatePlan, updateReminder } from '../lib/sync.js';
import { cancelBillPush, scheduleBillPush } from '../lib/planning.js';

const entry = { id: 'a', type: 'expense', amount: 123, category: 'Food', date: '2026-11-10', account: '', note: '' };

test('transaction writes and deletes are queued atomically', async () => {
  const db = accountDb(crypto.randomUUID());
  try {
    await addTransaction(db, entry);
    await assert.rejects(addTransaction(db, entry));
    assert.equal(await db.transactions.count(), 1);
    assert.equal(await db.syncQueue.count(), 1);
    await deleteTransaction(db, entry.id);
    assert.equal(await db.transactions.count(), 0);
    assert.deepEqual((await db.syncQueue.toArray()).map(op => op.kind), ['create', 'delete']);
  } finally { await db.delete(); }
});

test('upgrading preserves and queues existing local transactions', async () => {
  const id = crypto.randomUUID();
  const old = new Dexie(`hati-account-${id}`);
  old.version(3).stores({ transactions: 'id,date,type,category', reminders: 'id,dueDate,paid', imageDrafts: 'id,createdAt', documents: 'id,type,date,dueDate' });
  await old.transactions.add(entry);
  old.close();
  const db = accountDb(id);
  try {
    assert.deepEqual(await db.transactions.get(entry.id), entry);
    assert.equal((await db.syncQueue.toArray())[0].recordId, entry.id);
  } finally { await db.delete(); }
});

test('upgrading queues existing cards and new cards are queued atomically', async () => {
  const id = crypto.randomUUID();
  const old = new Dexie(`hati-account-${id}`);
  old.version(5).stores({ transactions: 'id,date,type,category', reminders: 'id,dueDate,paid', imageDrafts: 'id,createdAt', documents: 'id,type,date,dueDate', syncQueue: '++seq,recordId', syncMeta: 'key', cards: 'id' });
  const card = { id: 'old', name: 'Visa', limit: 100000 };
  await old.cards.add(card);
  old.close();
  const db = accountDb(id);
  try {
    assert.deepEqual(await db.cards.get(card.id), card);
    assert.deepEqual((await db.syncQueue.toArray()).map(op => op.kind), ['card-create']);
    await addCard(db, { id: 'new', name: 'New card', limit: 50000 });
    await assert.rejects(addCard(db, card));
    assert.equal(await db.syncQueue.count(), 2);
  } finally { await db.delete(); }
});

test('card sync uploads queued cards, downloads cards, and keeps conflicts queued', async () => {
  const db = accountDb(crypto.randomUUID());
  const remote = [{ id: 'remote', user_id: 'user', name: 'Remote', credit_limit: 30000 }];
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user' } } } }) },
    from(table) {
      let id, row, single = false;
      const query = {
        select() { return this; }, upsert(value) { row = value; return this; },
        eq(key, value) { if (key === 'id') id = value; return this; },
        order() { return this; }, limit() { return this; }, abortSignal() { return this; }, maybeSingle() { single = true; return this; },
        then(resolve, reject) {
          if (table === 'cards' && row && !remote.some(card => card.id === row.id)) remote.push(row);
          const cards = remote.filter(card => card.user_id === 'user' && (!id || card.id === id));
          return Promise.resolve({ data: table === 'cards' ? (single ? cards[0] || null : cards) : [], error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  try {
    await addCard(db, { id: 'local', name: 'Local', limit: 50000 });
    await syncTransactions(db, 'user', new AbortController().signal, client);
    assert.equal(await db.syncQueue.count(), 0);
    assert.deepEqual(await db.cards.get('remote'), { id: 'remote', name: 'Remote', limit: 30000 });
    assert.equal(remote.find(card => card.id === 'local').credit_limit, 50000);
    await addCard(db, { id: 'conflict', name: 'Local version', limit: 100 });
    remote.push({ id: 'conflict', user_id: 'user', name: 'Other version', credit_limit: 100 });
    await assert.rejects(syncTransactions(db, 'user', new AbortController().signal, client), /conflicts/);
    assert.equal(await db.syncQueue.count(), 1);
    assert.equal((await db.cards.get('conflict')).name, 'Local version');
  } finally { await db.delete(); }
});

test('card edits and removals sync without deleting linked transactions', async () => {
  const first = accountDb(crypto.randomUUID());
  const second = accountDb(crypto.randomUUID());
  const remote = { cards: [], transactions: [], documents: [], payment_reminders: [], accounts: [], transfers: [], recurring_plans: [] };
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
  const signal = new AbortController().signal;
  try {
    await addCard(first, { id: 'c', name: 'Visa', limit: 10000 });
    await syncTransactions(first, 'user', signal, client);
    await syncTransactions(second, 'user', signal, client);
    await updateCard(first, 'c', { name: 'Updated', limit: 20000 });
    await syncTransactions(first, 'user', signal, client);
    await syncTransactions(second, 'user', signal, client);
    assert.equal((await second.cards.get('c')).name, 'Updated');
    await second.transactions.add({ ...entry, card_id: 'c' });
    await updateCard(second, 'c', { deletedAt: '2026-11-11T00:00:00.000Z' });
    await syncTransactions(second, 'user', signal, client);
    await syncTransactions(first, 'user', signal, client);
    assert.ok((await first.cards.get('c')).deletedAt);
    assert.equal((await second.transactions.get('a')).card_id, 'c');
    await assert.rejects(updateCard(second, 'c', { name: 'Again' }), /no longer available/);
  } finally { await first.delete(); await second.delete(); }
});

test('upgrading queues reminders and document details without image data', async () => {
  const id = crypto.randomUUID();
  const old = new Dexie(`hati-account-${id}`);
  old.version(6).stores({ transactions: 'id,date,type,category', reminders: 'id,dueDate,paid', imageDrafts: 'id,createdAt', documents: 'id,type,date,dueDate', syncQueue: '++seq,recordId', syncMeta: 'key', cards: 'id' });
  await old.reminders.add({ id: 'r', title: 'Payment', dueDate: '2026-11-10', paid: false });
  await old.documents.add({ id: 'd', type: 'bill', merchant: 'Store', date: '2026-11-01', dueDate: '2026-11-10', amount: 100, currency: 'PHP', image: new Blob(['image']) });
  old.close();
  const db = accountDb(id);
  try {
    const ops = await db.syncQueue.toArray();
    assert.equal(ops.length, 2);
    const document = ops.find(op => op.kind === 'document-create').record;
    assert.equal('image' in document, false);
    assert.equal(documentPayload(document).due_date, '2026-11-10');
    assert.ok((await db.documents.get('d')).image);
    const reminder = ops.find(op => op.kind === 'reminder-save');
    assert.equal(reminder.previousVersion, null);
    assert.equal(reminder.record.syncVersion, (await db.reminders.get('r')).syncVersion);
  } finally { await db.delete(); }
});

test('payment and undo queue ordered versions and repeated actions are idempotent', async () => {
  const db = accountDb(crypto.randomUUID());
  try {
    await addReminder(db, { id: 'r', title: 'Card', dueDate: '2026-11-10', paid: false, cardId: 'c', amount: 100 });
    await setReminderPaid(db, 'r', true);
    await setReminderPaid(db, 'r', true);
    await setReminderPaid(db, 'r', false);
    const ops = await db.syncQueue.toArray();
    assert.equal(ops.length, 3);
    assert.equal(ops[1].previousVersion, ops[0].record.syncVersion);
    assert.equal(ops[2].previousVersion, ops[1].record.syncVersion);
    assert.equal((await db.reminders.get('r')).paid, false);
  } finally { await db.delete(); }
});

test('supplementary purchases and statement selections retain IDs through the sync queue', async () => {
  const db = accountDb(crypto.randomUUID());
  const calls = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user' } } } }) },
    rpc(name, args) { calls.push({ name, args }); return { abortSignal: async () => ({ error: null }) }; },
    from() { return { select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return this; }, abortSignal: async () => ({ data: [], error: null }) }; },
  };
  try {
    await addSupplementaryTransaction(db, { id: 'shared', card_id: 'share', amount: 100, category: 'Food', date: '2026-11-01', note: '', account: 'Wallet' });
    await addReminder(db, { id: 'bill', title: 'Bill', dueDate: '2026-11-20', paid: false, cardId: 'main', amount: 200, statementDate: '2026-11-10' });
    await setReminderPaid(db, 'bill', true, [{ transactionId: 'shared', card: 'supplementary', amount: 100 }, { transactionId: 'own', card: 'primary', amount: 100 }]);
    await syncTransactions(db, 'user', new AbortController().signal, client);
    assert.equal(calls[0].args.p_id, 'shared');
    assert.equal(calls[0].args.p_account, 'Wallet');
    assert.deepEqual(calls[2].args.p_supplementary_ids, ['shared']);
    assert.deepEqual(calls[2].args.p_primary_ids, ['own']);
    assert.equal(calls[2].args.p_statement_closing_date, '2026-11-10');
    assert.equal(await db.syncQueue.count(), 0);
  } finally { await db.delete(); }
});

test('failed supplementary upload keeps the pending transaction for retry', async () => {
  const db = accountDb(crypto.randomUUID());
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user' } } } }) },
    rpc() { return { abortSignal: async () => ({ error: new Error('Connection failed') }) }; },
  };
  try {
    await addSupplementaryTransaction(db, { id: 'shared', card_id: 'share', amount: 100, category: 'Food', date: '2026-11-01', note: '' });
    await assert.rejects(syncTransactions(db, 'user', new AbortController().signal, client), /Connection failed/);
    assert.equal((await db.syncQueue.orderBy('seq').first()).record.id, 'shared');
  } finally { await db.delete(); }
});

test('cached shared activity remains isolated by account', async () => {
  const first = accountDb(crypto.randomUUID());
  const second = accountDb(crypto.randomUUID());
  try {
    await first.sharedCache.put({ key: 'records', data: { cards: [{ id: 'private-share' }] } });
    assert.equal(await second.sharedCache.get('records'), undefined);
  } finally { await first.delete(); await second.delete(); }
});

test('reminders and document details sync across devices and retain conflicting local changes', async () => {
  const first = accountDb(crypto.randomUUID());
  const second = accountDb(crypto.randomUUID());
  const third = accountDb(crypto.randomUUID());
  const remote = { documents: [], payment_reminders: [], cards: [], transactions: [], accounts: [], transfers: [], recurring_plans: [] };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user' } } } }) },
    from(table) {
      let id, row, single = false;
      return {
        select() { return this; }, upsert(value) { row = value; return this; },
        eq(key, value) { if (key === 'id') id = value; return this; }, order() { return this; }, limit() { return this; }, abortSignal() { return this; }, maybeSingle() { single = true; return this; },
        then(resolve, reject) {
          const records = remote[table];
          if (row && !records.some(record => record.id === row.id)) records.push(row);
          const found = records.filter(record => !id || record.id === id);
          return Promise.resolve({ data: single ? found[0] || null : found, error: null }).then(resolve, reject);
        },
      };
    },
    rpc(_name, p) {
      const current = remote.payment_reminders.find(item => item.id === p.p_id);
      const conflict = current && current.version !== p.p_version && current.version !== p.p_previous_version;
      if (!conflict && (!current || current.version !== p.p_version)) {
        const next = { id: p.p_id, title: p.p_title, due_date: p.p_due_date, paid: p.p_paid, card_id: p.p_card_id, amount: p.p_amount, send_at: p.p_send_at, version: p.p_version, deleted_at: p.p_deleted ? '2026-11-11T00:00:00Z' : null, repeat_day: p.p_repeat_day || 0, series_id: p.p_series_id || null };
        if (current) Object.assign(current, next); else remote.payment_reminders.push(next);
      }
      return { abortSignal: async () => ({ error: conflict ? new Error('Reminder conflict') : null }) };
    },
  };
  const signal = new AbortController().signal;
  try {
    const document = { id: 'document', type: 'bill', merchant: 'Store', date: '2026-11-01', dueDate: '2026-11-10', amount: 100, currency: 'PHP', name: 'receipt' };
    await first.documents.add(document);
    await first.syncQueue.add({ recordId: document.id, kind: 'document-create', record: documentPayload(document) });
    await addReminder(first, { id: 'reminder', title: 'Card', dueDate: '2026-11-10', paid: false, cardId: 'card', amount: 100, sendAt: '', repeatDay: 15, seriesId: 'series' });
    await syncTransactions(first, 'user', signal, client);
    await syncTransactions(second, 'user', signal, client);
    assert.deepEqual(await second.documents.get('document'), document);
    assert.equal((await second.reminders.get('reminder')).paid, false);
    assert.equal((await second.reminders.get('reminder')).repeatDay, 15);
    assert.equal((await second.reminders.get('reminder')).seriesId, 'series');
    const originalVersion = (await first.reminders.get('reminder')).syncVersion;
    await updateReminder(first, 'reminder', { title: 'Updated card', amount: 200 }, originalVersion);
    await syncTransactions(first, 'user', signal, client);
    await syncTransactions(second, 'user', signal, client);
    assert.equal((await second.reminders.get('reminder')).title, 'Updated card');
    await assert.rejects(updateReminder(first, 'reminder', { title: 'Old edit' }, originalVersion), /changed/);
    await setReminderPaid(first, 'reminder', true);
    await syncTransactions(first, 'user', signal, client);
    await setReminderPaid(second, 'reminder', true);
    await assert.rejects(syncTransactions(second, 'user', signal, client), /conflict/);
    assert.equal((await second.reminders.get('reminder')).paid, true);
    assert.equal(await second.syncQueue.count(), 1);
    await updateReminder(first, 'reminder', { deleted: true });
    await syncTransactions(first, 'user', signal, client);
    await syncTransactions(third, 'user', signal, client);
    assert.equal((await third.reminders.get('reminder')).deleted, true);
    await assert.rejects(updateReminder(first, 'reminder', { title: 'Again' }), /no longer exists/);
  } finally { await first.delete(); await second.delete(); await third.delete(); }
});

test('upgrading imports legacy payment account names and queues links', async () => {
  const id = crypto.randomUUID();
  const old = new Dexie(`hati-account-${id}`);
  old.version(9).stores({ transactions: 'id,date,type,category', reminders: 'id,dueDate,paid', imageDrafts: 'id,createdAt', documents: 'id,type,date,dueDate', syncQueue: '++seq,recordId', syncMeta: 'key', cards: 'id', sharedCache: 'key' });
  await old.transactions.bulkAdd([
    { ...entry, id: 'food', account: 'Maya' },
    { ...entry, id: 'fare', account: 'maya' },
    { ...entry, id: 'bill', account: 'Maribank Bank' },
    { ...entry, id: 'cashless', account: '' },
  ]);
  old.close();
  const db = accountDb(id);
  try {
    const accounts = await db.accounts.toArray();
    assert.equal(accounts.length, 2);
    const maya = accounts.find(account => account.name === 'Maya');
    assert.equal(maya.type, 'ewallet');
    assert.equal(maya.imported, true);
    assert.equal(accounts.find(account => account.name === 'Maribank Bank').type, 'bank');
    assert.equal((await db.transactions.get('food')).account_id, maya.id);
    assert.equal((await db.transactions.get('fare')).account_id, maya.id);
    assert.equal((await db.transactions.get('cashless')).account_id, undefined);
    const operations = await db.syncQueue.toArray();
    assert.equal(operations.filter(op => op.kind === 'account-create').length, 2);
    assert.equal(operations.filter(op => op.kind === 'transaction-update').length, 3);
  } finally { await db.delete(); }
});

test('accounts and transfers sync across devices and keep conflicts queued', async () => {
  const remote = { accounts: [], transfers: [], transactions: [], cards: [], documents: [], payment_reminders: [] };
  const client = memoryClient(remote);
  const first = accountDb(crypto.randomUUID());
  const second = accountDb(crypto.randomUUID());
  const signal = new AbortController().signal;
  try {
    await addAccount(first, { id: 'maya', name: 'Maya', type: 'ewallet', openingBalance: 50000, target: null });
    await addAccount(first, { id: 'savings', name: 'Maribank Savings', type: 'savings', openingBalance: 100000, target: 500000 });
    await addTransaction(first, { id: 'coffee', type: 'expense', amount: 15000, category: 'Food', date: '2026-11-12', account: 'Maya', account_id: 'maya', note: '', card_id: '' });
    await addTransfer(first, { id: 'move', fromAccountId: 'maya', toAccountId: 'savings', amount: 10000, date: '2026-11-12', note: 'Save' });
    await syncTransactions(first, 'user', signal, client);
    assert.equal(await first.syncQueue.count(), 0);
    assert.equal(remote.accounts.length, 2);
    assert.equal(remote.transfers.length, 1);
    assert.equal(remote.transactions.find(transaction => transaction.id === 'coffee').account_id, 'maya');

    await syncTransactions(second, 'user', signal, client);
    const maya = await second.accounts.get('maya');
    assert.equal(maya.openingBalance, 50000);
    assert.equal((await second.transfers.get('move')).amount, 10000);
    assert.equal(accountBalance(maya, await second.transactions.toArray(), await second.transfers.toArray()), 25000);

    await updateAccount(first, 'maya', { name: 'Maya Wallet' });
    await syncTransactions(first, 'user', signal, client);
    await syncTransactions(second, 'user', signal, client);
    assert.equal((await second.accounts.get('maya')).name, 'Maya Wallet');

    await deleteTransfer(second, 'move');
    await syncTransactions(second, 'user', signal, client);
    await syncTransactions(first, 'user', signal, client);
    assert.equal(await first.transfers.get('move'), undefined);

    await updateAccount(first, 'maya', { name: 'Maya Personal' });
    remote.accounts.find(account => account.id === 'maya').name = 'Server edit';
    await assert.rejects(syncTransactions(first, 'user', signal, client), /changed on another device/);
    assert.equal((await first.accounts.get('maya')).name, 'Maya Personal');
    assert.equal(await first.syncQueue.count(), 1);
  } finally { await first.delete(); await second.delete(); }
});

function memoryClient(remote, userId = 'user') {
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id: userId } } } }) },
    from(table) {
      const state = { filters: [], single: false, insert: null, update: null, remove: false, ignoreDuplicates: false, order: null, limit: null };
      const rows = () => (remote[table] ||= []);
      const query = {
        select() { return query; },
        insert(value) { state.insert = value; return query; },
        upsert(value, options = {}) { state.insert = value; state.ignoreDuplicates = Boolean(options.ignoreDuplicates); return query; },
        update(value) { state.update = value; return query; },
        delete() { state.remove = true; return query; },
        eq(key, value) { state.filters.push(row => row[key] === value); return query; },
        is(key, value) { state.filters.push(row => (row[key] ?? null) === value); return query; },
        gt(key, value) { state.filters.push(row => row[key] > value); return query; },
        order(key) { state.order = key; return query; },
        limit(value) { state.limit = value; return query; },
        abortSignal() { return query; },
        maybeSingle() { state.single = true; return query; },
        then(resolve, reject) {
          const list = rows();
          if (state.insert) {
            for (const item of Array.isArray(state.insert) ? state.insert : [state.insert]) {
              const index = list.findIndex(row => row.id === item.id);
              if (index >= 0) { if (!state.ignoreDuplicates) Object.assign(list[index], item); }
              else list.push({ ...item });
            }
          }
          let found = list.filter(row => state.filters.every(filter => filter(row)));
          if (state.update) {
            for (const row of found) Object.assign(row, state.update);
            found = list.filter(row => state.filters.every(filter => filter(row)));
          }
          if (state.remove) {
            for (const row of found) {
              const index = list.indexOf(row);
              if (index >= 0) list.splice(index, 1);
            }
            found = [];
          }
          if (state.order) found = [...found].sort((left, right) => String(left[state.order]).localeCompare(String(right[state.order])));
          if (state.limit) found = found.slice(0, state.limit);
          return Promise.resolve({ data: state.single ? found[0] || null : found, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

test('recurring plans and bill pushes sync across devices', async () => {
  const remote = { recurring_plans: [], reminders: [], transactions: [], accounts: [], transfers: [], cards: [], documents: [], payment_reminders: [] };
  const client = memoryClient(remote);
  const first = accountDb(crypto.randomUUID());
  const second = accountDb(crypto.randomUUID());
  const signal = new AbortController().signal;
  const plan = { id: 'salary', kind: 'income', name: 'Salary', amount: 500000, category: 'Salary', accountId: 'maya', cardId: '', frequency: 'semimonthly', dayOne: 15, dayTwo: 31, weekday: null, startDate: '2026-11-01', endDate: '', nextDate: '2026-11-15', sendTime: '', autoPost: true, paused: false };
  try {
    await addAccount(first, { id: 'maya', name: 'Maya', type: 'ewallet', openingBalance: 0, target: null });
    await addPlan(first, plan);
    await syncTransactions(first, 'user', signal, client);
    assert.equal(await first.syncQueue.count(), 0);
    assert.equal(remote.recurring_plans[0].name, 'Salary');

    await syncTransactions(second, 'user', signal, client);
    assert.deepEqual(await second.recurringPlans.get('salary'), plan);

    await updatePlan(first, 'salary', { nextDate: '2026-12-15' });
    await syncTransactions(first, 'user', signal, client);
    await syncTransactions(second, 'user', signal, client);
    assert.equal((await second.recurringPlans.get('salary')).nextDate, '2026-12-15');

    const bill = { ...plan, id: 'bill', kind: 'bill', name: 'Internet', autoPost: false, nextDate: '2026-11-20', sendTime: '08:00' };
    await addPlan(second, bill);
    await scheduleBillPush(second, bill);
    await syncTransactions(second, 'user', signal, client);
    assert.equal(remote.reminders.length, 1);
    assert.equal(remote.reminders[0].user_id, 'user');
    assert.equal(remote.reminders[0].title, 'Internet');
    await cancelBillPush(second, bill);
    await syncTransactions(second, 'user', signal, client);
    assert.equal(remote.reminders.length, 0);

    await updatePlan(second, 'bill', { deletedAt: '2026-11-21T00:00:00.000Z' }, bill);
    await syncTransactions(second, 'user', signal, client);
    assert.ok(remote.recurring_plans.find(item => item.id === 'bill').deleted_at);
    await syncTransactions(first, 'user', signal, client);
    assert.ok((await first.recurringPlans.get('bill')).deletedAt);

    await updatePlan(first, 'salary', { name: 'Salary Updated' });
    remote.recurring_plans.find(item => item.id === 'salary').name = 'Server salary';
    await assert.rejects(syncTransactions(first, 'user', signal, client), /changed on another device/);
    assert.equal((await first.recurringPlans.get('salary')).name, 'Salary Updated');
    assert.equal(await first.syncQueue.count(), 1);
  } finally { await first.delete(); await second.delete(); }
});
