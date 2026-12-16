import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountDb } from '../lib/db.js';
import { addInstallmentPlan, cancelInstallmentPlan, payInstallmentPeriod, postDueInstallments, repayCard, syncTransactions, updateInstallmentPlan } from '../lib/sync.js';
import { installmentInterestId, installmentIsCompleted, installmentNextPeriod, installmentPaidCount, installmentPaymentId, validateInstallmentInput } from '../lib/installments.js';
import { availableCredit } from '../lib/cards.js';
import { accountBalance } from '../lib/accounts.js';

function makeClient(remote, userId = 'user') {
  const auth = { getSession: async () => ({ data: { session: { user: { id: userId } } } }) };
  function from(table) {
    let filters = [];
    let operation = null;
    let payload;
    let single = false;
    const rows = remote[table] || (remote[table] = []);
    const api = {
      select() { return api; },
      upsert(value) { operation = 'upsert'; payload = value; return api; },
      update(value) { operation = 'update'; payload = value; return api; },
      delete() { operation = 'delete'; return api; },
      eq(key, value) { filters.push(row => (row[key] ?? null) === value); return api; },
      is(key, value) { filters.push(row => (row[key] ?? null) === value); return api; },
      order() { return api; },
      limit() { return api; },
      gt() { return api; },
      abortSignal() { return api; },
      maybeSingle() { single = true; return api; },
      then(resolve, reject) {
        let result;
        if (operation === 'upsert') {
          if (!rows.some(row => row.id === payload.id)) rows.push({ ...payload });
          result = { data: null, error: null };
        } else {
          const matched = rows.filter(row => filters.every(filter => filter(row)));
          if (operation === 'update') {
            matched.forEach(row => Object.assign(row, payload));
            result = { data: single ? matched[0] || null : matched, error: null };
          } else if (operation === 'delete') {
            for (const row of matched) rows.splice(rows.indexOf(row), 1);
            result = { data: null, error: null };
          } else {
            result = { data: single ? matched[0] || null : matched, error: null };
          }
        }
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return api;
  }
  return { auth, from, rpc: async () => ({ data: null, error: null }) };
}

const card = { id: 'visa', name: 'Visa', limit: 5000000 };
const bank = { id: 'bank', name: 'Bank', type: 'bank', openingBalance: 5000000, target: null };
const maya = { id: 'maya', name: 'Maya', type: 'ewallet', openingBalance: 1000000, target: null };
const cards = [card];
const accounts = [bank, maya];

test('installments sync across devices with deterministic payments, allocation and auto-post', async () => {
  const remote = { cards: [], transactions: [], accounts: [], card_installments: [] };
  const signal = new AbortController().signal;
  const first = accountDb(crypto.randomUUID());
  const second = accountDb(crypto.randomUUID());
  try {
    await first.cards.put(card);
    await first.accounts.put(bank);
    await first.accounts.put(maya);

    const fields = validateInstallmentInput({ name: 'Laptop', cardId: 'visa', accountId: 'bank', principal: '12000', months: '6', interestMode: 'monthly', monthlyRate: '1', firstDueDate: '2026-12-16' }, { cards, accounts });
    assert.equal(fields.totalInterest, 72000);
    const planId = await addInstallmentPlan(first, fields, '2026-12-16');
    const plan = await first.installments.get(planId);
    assert.equal(plan.name, 'Laptop');
    assert.equal(plan.totalInterest, 72000);
    let transactions = await first.transactions.toArray();
    const purchase = transactions.find(entry => entry.category === 'Installments');
    assert.ok(purchase);
    assert.equal(purchase.type, 'expense');
    assert.equal(purchase.amount, 1200000);
    assert.equal(purchase.card_id, 'visa');
    assert.equal(purchase.installment_id, planId);
    assert.equal(purchase.date, '2026-12-16');
    assert.deepEqual((await first.syncQueue.toArray()).map(op => op.kind), ['installment-create', 'create']);
    assert.equal(availableCredit(card, transactions, []), 3800000);

    await syncTransactions(first, 'user', signal, makeClient(remote));
    assert.equal(await first.syncQueue.count(), 0);
    assert.equal(remote.card_installments.length, 1);
    assert.equal(remote.card_installments[0].name, 'Laptop');
    assert.equal(remote.card_installments[0].total_interest, 72000);
    assert.equal(remote.transactions.find(row => row.id === purchase.id).installment_id, planId);

    await syncTransactions(second, 'user', signal, makeClient(remote));
    const pulledPlan = await second.installments.get(planId);
    assert.equal(pulledPlan.cardId, 'visa');
    assert.equal(pulledPlan.accountId, 'bank');
    assert.equal((await second.transactions.get(purchase.id)).installment_id, planId);
    assert.equal(installmentNextPeriod(pulledPlan, await second.transactions.toArray()).total, 212000);

    const secondCards = [card];
    const secondAccounts = [bank, maya];
    // second needs its own accounts mirror from first's local-only setup for pay
    await second.cards.put(card);
    await second.accounts.put(bank);
    await second.accounts.put(maya);
    await payInstallmentPeriod(second, pulledPlan, { account: secondAccounts[0], date: '2026-12-16' });
    let secondTransactions = await second.transactions.toArray();
    const pay1 = secondTransactions.find(entry => entry.id === installmentPaymentId(planId, 0));
    const int1 = secondTransactions.find(entry => entry.id === installmentInterestId(planId, 0));
    assert.equal(pay1.type, 'card_payment');
    assert.equal(pay1.amount, 212000);
    assert.equal(pay1.installment_id, planId);
    assert.equal(pay1.note, 'Installment: Laptop 1/6');
    assert.equal(int1.type, 'expense');
    assert.equal(int1.category, 'Installment interest');
    assert.equal(int1.amount, 12000);
    assert.equal(installmentPaidCount(pulledPlan, secondTransactions), 1);
    assert.equal(availableCredit(secondCards[0], secondTransactions, []), 4000000);
    assert.equal(accountBalance(secondAccounts[0], secondTransactions, []), 4788000);
    await syncTransactions(second, 'user', signal, makeClient(remote));
    await syncTransactions(first, 'user', signal, makeClient(remote));

    const syncedPlan = await first.installments.get(planId);
    assert.equal(installmentPaidCount(syncedPlan, await first.transactions.toArray()), 1);
    const firstAccounts = [bank, maya];

    const result = await repayCard(first, { card, plan: syncedPlan, amount: 474000, account: bank, date: '2026-12-16', note: 'extra' });
    assert.deepEqual(result, { periodsPaid: 2, remainder: 50000 });
    assert.equal(installmentPaidCount(plan, await first.transactions.toArray()), 3);
    transactions = await first.transactions.toArray();
    const remainderRow = transactions.find(entry => entry.type === 'card_payment' && entry.amount === 50000);
    assert.ok(remainderRow);
    assert.equal(remainderRow.installment_id, null);
    assert.equal(remainderRow.note, 'extra');
    assert.equal(remainderRow.card_id, 'visa');
    assert.equal(remainderRow.account_id, 'bank');
    assert.equal(availableCredit(card, transactions, []), 4450000);
    assert.equal(accountBalance(firstAccounts[0], transactions, []), 4314000);

    const opsBefore = await first.syncQueue.count();
    await assert.rejects(repayCard(first, { card, plan: syncedPlan, amount: 100000, account: bank, date: '2026-12-16', note: 'too small' }), /installment 4 of 6/);
    assert.equal(await first.syncQueue.count(), opsBefore);
    assert.equal(accountBalance(firstAccounts[0], await first.transactions.toArray(), []), 4314000);
    assert.equal(installmentPaidCount(syncedPlan, await first.transactions.toArray()), 3);

    const finalPay = await repayCard(first, { card, plan: syncedPlan, amount: 636000, account: maya, date: '2026-12-16', note: '' });
    assert.deepEqual(finalPay, { periodsPaid: 3, remainder: 0 });
    transactions = await first.transactions.toArray();
    const completedPlan = await first.installments.get(planId);
    assert.equal(completedPlan.accountId, 'maya');
    assert.equal(installmentPaidCount(completedPlan, transactions), 6);
    assert.equal(installmentIsCompleted(completedPlan, transactions), true);
    assert.equal(availableCredit(card, transactions, []), 5050000);
    assert.equal(accountBalance(maya, transactions, []), 364000);
    assert.equal(accountBalance(bank, transactions, []), 4314000);
    const linked = transactions.filter(entry => entry.installment_id === planId);
    assert.equal(linked.filter(entry => entry.type === 'card_payment').length, 6);
    assert.equal(linked.filter(entry => entry.category === 'Installment interest').length, 6);
    await assert.rejects(repayCard(first, { card, plan: completedPlan, amount: 212000, account: bank, date: '2026-12-16', note: '' }), /already paid/);

    const plain = await repayCard(first, { card, plan: null, amount: 100000, account: bank, date: '2026-12-16', note: 'plain path' });
    assert.deepEqual(plain, { periodsPaid: 0, remainder: 0 });
    transactions = await first.transactions.toArray();
    const plainRow = transactions.find(entry => entry.type === 'card_payment' && entry.note === 'plain path');
    assert.ok(plainRow);
    assert.equal(plainRow.installment_id, null);
    assert.equal(availableCredit(card, transactions, []), 5150000);
    assert.equal(accountBalance(bank, transactions, []), 4214000);

    await syncTransactions(first, 'user', signal, makeClient(remote));
    assert.equal(await first.syncQueue.count(), 0);
    assert.equal(remote.card_installments[0].account_id, 'maya');
    assert.equal(remote.transactions.filter(row => row.installment_id === planId && row.type === 'card_payment').length, 6);
    await syncTransactions(second, 'user', signal, makeClient(remote));
    const afterSync = await second.installments.get(planId);
    assert.equal(afterSync.accountId, 'maya');
    assert.equal(installmentPaidCount(afterSync, await second.transactions.toArray()), 6);

    await updateInstallmentPlan(second, planId, { name: 'Laptop Plus', accountId: 'maya', autoPost: true }, afterSync);
    await syncTransactions(second, 'user', signal, makeClient(remote));
    await syncTransactions(first, 'user', signal, makeClient(remote));
    const renamed = await first.installments.get(planId);
    assert.equal(renamed.name, 'Laptop Plus');
    assert.equal(renamed.autoPost, true);

    await cancelInstallmentPlan(first, renamed);
    await syncTransactions(first, 'user', signal, makeClient(remote));
    await syncTransactions(second, 'user', signal, makeClient(remote));
    assert.equal(await first.installments.get(planId), undefined);
    assert.equal(await second.installments.get(planId), undefined);
    assert.ok(remote.card_installments[0].deleted_at);
  } finally {
    await first.delete();
    await second.delete();
  }
});

test('auto-post posts every due period for active plans and leaves future months unpaid', async () => {
  const db = accountDb(crypto.randomUUID());
  try {
    await db.cards.put(card);
    await db.accounts.put(bank);
    const fields = validateInstallmentInput({ name: 'Phone', cardId: 'visa', accountId: 'bank', principal: '12000', months: '6', firstDueDate: '2026-12-16', autoPost: true }, { cards, accounts });
    const planId = await addInstallmentPlan(db, fields, '2026-12-16');
    const plan = await db.installments.get(planId);
    const posted = await postDueInstallments(db, [plan], [bank], '2027-02-20');
    assert.equal(posted, 3);
    const transactions = await db.transactions.toArray();
    assert.equal(installmentPaidCount(plan, transactions), 3);
    assert.equal(installmentNextPeriod(plan, transactions).index, 3);
    assert.equal(installmentNextPeriod(plan, transactions).dueDate, '2027-03-16');
    assert.ok(transactions.some(entry => entry.id === installmentPaymentId(planId, 0) && entry.date === '2026-12-16'));
    assert.ok(transactions.some(entry => entry.id === installmentPaymentId(planId, 2) && entry.date === '2027-02-16'));
    assert.equal(transactions.some(entry => entry.id === installmentPaymentId(planId, 3)), false);
    assert.equal(await postDueInstallments(db, [plan], [bank], '2027-02-20'), 0);
  } finally {
    await db.delete();
  }
});
