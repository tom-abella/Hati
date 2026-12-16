import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountBalance, savingsProgress, totalBalance, validateAccount, validateTransfer } from '../lib/accounts.js';

const maya = { id: 'maya', name: 'Maya', type: 'ewallet', openingBalance: 50000 };
const savings = { id: 'savings', name: 'Maribank Savings', type: 'savings', openingBalance: 100000, target: 500000 };

test('account balances include opening balance, income, expenses and transfers', () => {
  const transactions = [
    { account_id: 'maya', type: 'expense', amount: 15000 },
    { account_id: 'maya', type: 'income', amount: 5000 },
    { account_id: 'other', type: 'expense', amount: 99999 },
  ];
  const transfers = [
    { fromAccountId: 'maya', toAccountId: 'savings', amount: 10000 },
    { fromAccountId: 'savings', toAccountId: 'maya', amount: 2500 },
    { fromAccountId: 'maya', toAccountId: 'savings', amount: 1000, deletedAt: '2026-11-12T00:00:00.000Z' },
  ];
  assert.equal(accountBalance(maya, transactions, transfers), 50000 - 15000 + 5000 - 10000 + 2500);
  assert.equal(accountBalance(savings, transactions, transfers), 100000 + 10000 - 2500);
  assert.equal(totalBalance([maya, savings, { ...maya, id: 'gone', deletedAt: '2026-11-12T00:00:00.000Z' }], transactions, transfers), 140000);
});

test('credit card purchases do not reduce an account balance', () => {
  const transactions = [{ account_id: 'maya', type: 'expense', amount: 25000, card_id: 'visa' }];
  assert.equal(accountBalance(maya, transactions, []), 50000);
});

test('savings progress is capped and only applies to savings accounts', () => {
  assert.deepEqual(savingsProgress(savings, 250000), { saved: 250000, target: 500000, percent: 50 });
  assert.equal(savingsProgress(savings, 900000).percent, 100);
  assert.equal(savingsProgress(maya, 250000), null);
  assert.equal(savingsProgress({ ...savings, target: null }, 250000), null);
});

test('account validation allows zero opening balances and savings targets', () => {
  assert.deepEqual(validateAccount({ name: ' Maya ', type: 'ewallet', openingBalance: '', target: '' }), { name: 'Maya', type: 'ewallet', openingBalance: 0, target: null });
  assert.deepEqual(validateAccount({ name: 'Savings', type: 'savings', openingBalance: '100.50', target: '5000' }), { name: 'Savings', type: 'savings', openingBalance: 10050, target: 500000 });
  assert.equal(validateAccount({ name: 'Bank', type: 'bank', openingBalance: '10', target: '500' }).target, null);
  assert.throws(() => validateAccount({ name: '', type: 'cash' }), /account name/);
  assert.throws(() => validateAccount({ name: 'Cash', type: 'unknown' }), /account type/);
  assert.throws(() => validateAccount({ name: 'Cash', type: 'cash', openingBalance: '-1' }), /amount/);
});

test('transfer validation requires two different accounts and a positive amount', () => {
  const valid = validateTransfer({ fromAccountId: 'maya', toAccountId: 'savings', amount: '25.50', date: '2026-11-12', note: ' Move to savings ' });
  assert.deepEqual(valid, { fromAccountId: 'maya', toAccountId: 'savings', amount: 2550, date: '2026-11-12', note: 'Move to savings' });
  assert.throws(() => validateTransfer({ fromAccountId: 'maya', toAccountId: 'maya', amount: '1', date: '2026-11-12' }), /different/);
  assert.throws(() => validateTransfer({ fromAccountId: 'maya', toAccountId: 'savings', amount: '0', date: '2026-11-12' }), /greater than zero/);
  assert.throws(() => validateTransfer({ fromAccountId: 'maya', toAccountId: 'savings', amount: '1', date: '' }), /transfer date/);
});

test('account balance deducts card repayments from the funding account', () => {
  const card = { id: 'visa', name: 'Visa', limit: 100000 };
  const transactions = [
    { account_id: 'maya', card_id: 'visa', type: 'expense', amount: 50000 },
    { account_id: 'maya', card_id: 'visa', type: 'card_payment', amount: 30000 },
    { account_id: 'maya', card_id: '', type: 'expense', amount: 2000 },
  ];
  assert.equal(accountBalance(maya, transactions, []), 18000);
});
