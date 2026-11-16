import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountDistribution, categoryTotals, monthKeys, monthLabel, monthlySeries, reportCsv, savingsRate } from '../lib/reports.js';

test('month keys span year boundaries in ascending order', () => {
  assert.deepEqual(monthKeys('2026-02', 3), ['2025-12', '2026-01', '2026-02']);
  assert.deepEqual(monthKeys('not-a-month', 3), []);
  assert.equal(monthLabel('2026-11'), 'Nov');
});

test('monthly series aggregates income, expenses and net by month', () => {
  const records = [
    { type: 'income', amount: 100000, date: '2026-09-15' },
    { type: 'expense', amount: 25000, date: '2026-09-20' },
    { type: 'expense', amount: 10000, date: '2026-11-01' },
    { type: 'expense', amount: 9999, date: '2026-08-31' },
    { type: 'income', amount: 50000, date: '2026-11-30' },
  ];
  const series = monthlySeries(records, '2026-11', 3);
  assert.deepEqual(series.map(row => [row.month, row.income, row.expenses, row.net]), [
    ['2026-09', 100000, 25000, 75000],
    ['2026-10', 0, 0, 0],
    ['2026-11', 50000, 10000, 40000],
  ]);
  assert.equal(series[2].title, 'November 2026');
});

test('category totals aggregate case-insensitively and group the remainder', () => {
  const records = [
    { type: 'expense', amount: 100, category: 'Food' },
    { type: 'expense', amount: 200, category: 'food' },
    { type: 'expense', amount: 300, category: 'Transport' },
    { type: 'expense', amount: 400, category: 'Bills' },
    { type: 'expense', amount: 500, category: 'Fun' },
    { type: 'income', amount: 99999, category: 'Salary' },
  ];
  const result = categoryTotals(records, 3);
  assert.equal(result.total, 1500);
  assert.deepEqual(result.categories.map(row => [row.name, row.amount]), [['Fun', 500], ['Bills', 400], ['Food', 300], ['Other', 300]]);
  assert.equal(Math.round(result.categories[0].percent), 33);
  assert.equal(Math.round(result.categories[2].percent), 20);
});

test('account distribution uses derived balances and excludes deleted accounts', () => {
  const accounts = [
    { id: 'maya', name: 'Maya', type: 'ewallet', openingBalance: 50000 },
    { id: 'savings', name: 'Maribank Savings', type: 'savings', openingBalance: 100000 },
    { id: 'gone', name: 'Old', type: 'cash', openingBalance: 90000, deletedAt: '2026-11-01' },
  ];
  const transactions = [{ account_id: 'maya', type: 'expense', amount: 10000 }];
  const transfers = [{ fromAccountId: 'maya', toAccountId: 'savings', amount: 5000 }];
  const result = accountDistribution(accounts, transactions, transfers);
  assert.equal(result.total, 140000);
  assert.deepEqual(result.rows.map(row => [row.name, row.balance]), [['Maribank Savings', 105000], ['Maya', 35000]]);
  assert.equal(Math.round(result.rows[0].percent), 75);
});

test('savings rate handles no income and negative results', () => {
  assert.equal(savingsRate(0, 100), 0);
  assert.equal(savingsRate(1000, 800), 20);
  assert.equal(savingsRate(1000, 1250), -25);
});

test('report CSV includes monthly and category sections', () => {
  const csv = reportCsv([{ title: 'November 2026', income: 100000, expenses: 25000, net: 75000 }], [{ name: 'Food', amount: 25000, percent: 100 }]);
  assert.match(csv, /"Month","Income \(PHP\)","Expenses \(PHP\)","Net \(PHP\)"/);
  assert.match(csv, /"November 2026","1000.00","250.00","750.00"/);
  assert.match(csv, /"Category","Amount \(PHP\)","Share \(%\)"/);
  assert.match(csv, /"Food","250.00","100.0"/);
});
