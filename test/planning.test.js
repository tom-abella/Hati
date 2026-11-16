import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountDb } from '../lib/db.js';
import { addAccount, addPlan } from '../lib/sync.js';
import { cancelBillPush, forecastPlans, postDueIncome, recordBillPayment, scheduleBillPush } from '../lib/planning.js';

const account = { id: 'maya', name: 'Maya', type: 'ewallet', openingBalance: 100000 };
const salary = { id: 'salary', kind: 'income', name: 'Salary', amount: 500000, category: 'Salary', accountId: 'maya', cardId: '', frequency: 'semimonthly', dayOne: 15, dayTwo: 31, weekday: null, startDate: '2026-10-01', endDate: '', nextDate: '2026-10-15', sendTime: '', autoPost: true, paused: false };

test('salary auto-posts every due cutoff once and advances the plan', async () => {
  const db = accountDb(crypto.randomUUID());
  try {
    await addAccount(db, account);
    await addPlan(db, salary);
    assert.equal(await postDueIncome(db, await db.recurringPlans.toArray(), await db.accounts.toArray(), '2026-11-30'), 4);
    const transactions = (await db.transactions.toArray()).sort((left, right) => left.date.localeCompare(right.date));
    assert.deepEqual(transactions.map(entry => [entry.date, entry.amount, entry.note]), [['2026-10-15', 500000, 'Auto-posted salary'], ['2026-10-31', 500000, 'Auto-posted salary'], ['2026-11-15', 500000, 'Auto-posted salary'], ['2026-11-30', 500000, 'Auto-posted salary']]);
    assert.equal((await db.recurringPlans.get('salary')).nextDate, '2026-12-15');
    assert.equal(await postDueIncome(db, await db.recurringPlans.toArray(), await db.accounts.toArray(), '2026-11-30'), 0);
    assert.equal(await db.transactions.count(), 4);
  } finally { await db.delete(); }
});

test('paused or past-end salary plans do not post', async () => {
  const db = accountDb(crypto.randomUUID());
  try {
    await addAccount(db, account);
    await addPlan(db, { ...salary, id: 'paused', paused: true });
    await addPlan(db, { ...salary, id: 'ended', endDate: '2026-10-31', nextDate: '2026-11-15' });
    assert.equal(await postDueIncome(db, await db.recurringPlans.toArray(), await db.accounts.toArray(), '2026-11-30'), 0);
    assert.equal(await db.transactions.count(), 0);
  } finally { await db.delete(); }
});

test('bill payments create one expense and advance the plan', async () => {
  const bill = { id: 'bill', kind: 'bill', name: 'Internet', amount: 150000, category: 'Bills', accountId: 'maya', cardId: '', frequency: 'monthly', dayOne: 20, dayTwo: 0, weekday: null, startDate: '2026-01-01', endDate: '', nextDate: '2026-11-20', sendTime: '08:00', autoPost: false, paused: false };
  const db = accountDb(crypto.randomUUID());
  try {
    await addAccount(db, account);
    await addPlan(db, bill);
    await recordBillPayment(db, bill, { date: '2026-11-21', occurrenceDate: '2026-11-20', amount: 150000, note: 'Internet', account, card: null });
    const transactions = await db.transactions.toArray();
    assert.equal(transactions.length, 1);
    assert.equal(transactions[0].date, '2026-11-21');
    assert.equal(transactions[0].account_id, 'maya');
    assert.equal((await db.recurringPlans.get('bill')).nextDate, '2026-12-20');
    await recordBillPayment(db, bill, { date: '2026-11-21', occurrenceDate: '2026-11-20', amount: 150000, note: 'Internet', account, card: null });
    assert.equal(await db.transactions.count(), 1);
  } finally { await db.delete(); }
});

test('bill push scheduling queues deterministic cancel and schedule operations', async () => {
  const bill = { id: 'bill', kind: 'bill', name: 'Internet', amount: 150000, category: 'Bills', accountId: 'maya', cardId: '', frequency: 'monthly', dayOne: 20, dayTwo: 0, weekday: null, startDate: '2026-01-01', endDate: '', nextDate: '2026-11-20', sendTime: '08:00', autoPost: false, paused: false };
  const db = accountDb(crypto.randomUUID());
  try {
    await scheduleBillPush(db, bill);
    await cancelBillPush(db, bill);
    const operations = await db.syncQueue.toArray();
    assert.deepEqual(operations.map(operation => operation.kind), ['push-schedule', 'push-cancel']);
    assert.equal(operations[0].recordId, operations[1].recordId);
    assert.equal(operations[0].record.sendAt, '2026-11-20T00:00:00.000Z');
  } finally { await db.delete(); }
});

test('forecast lists upcoming bills and salary in date order', () => {
  const bills = { ...salary, kind: 'bill', id: 'bill', name: 'Rent', amount: 200000, nextDate: '2026-11-15', dayOne: 15, dayTwo: 0, frequency: 'monthly', autoPost: false };
  const items = forecastPlans([salary, bills], '2026-11-01', 30);
  assert.deepEqual(items.slice(0, 2).map(item => [item.date, item.kind, item.name]), [['2026-11-15', 'bill', 'Rent'], ['2026-11-15', 'income', 'Salary']]);
  assert.ok(items.every(item => item.date >= '2026-11-01' && item.date <= '2026-12-01'));
});
