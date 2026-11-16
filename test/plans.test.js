import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePlan } from '../lib/plans.js';

const accounts = [{ id: 'maya', name: 'Maya' }];
const cards = [{ id: 'visa', name: 'Visa' }];
const base = { name: 'Rent', amount: '1500.50', category: 'Bills', frequency: 'monthly', dayOne: '20', dayTwo: '', weekday: '', startDate: '2026-11-01', endDate: '', sendTime: '08:00', autoPost: false, accountId: 'maya', cardId: '' };

test('plan validation computes the first occurrence without backfilling past dates', () => {
  const result = validatePlan({ ...base, kind: 'bill' }, { accounts, cards, today: '2026-11-01' });
  assert.equal(result.kind, 'bill');
  assert.equal(result.amount, 150050);
  assert.equal(result.nextDate, '2026-11-20');
  assert.equal(result.autoPost, false);
  assert.equal(validatePlan({ ...base, kind: 'bill', startDate: '2026-09-01' }, { accounts, cards, today: '2026-11-25' }).nextDate, '2026-12-20');
  assert.equal(validatePlan({ ...base, kind: 'bill', dayOne: '31' }, { accounts, cards, today: '2026-11-01' }).nextDate, '2026-11-30');
});

test('salary plans use account funding and keep auto-post', () => {
  const result = validatePlan({ ...base, kind: 'income', name: 'Salary', category: 'Salary', frequency: 'semimonthly', dayOne: '15', dayTwo: '31', autoPost: true, sendTime: '' }, { accounts, cards, today: '2026-11-01' });
  assert.equal(result.nextDate, '2026-11-15');
  assert.equal(result.autoPost, true);
  assert.equal(result.cardId, '');
  assert.throws(() => validatePlan({ ...base, kind: 'income', accountId: '', cardId: 'visa', autoPost: true }, { accounts, cards, today: '2026-11-01' }), /Salary cannot be posted/);
});

test('bills require exactly one funding source', () => {
  assert.throws(() => validatePlan({ ...base, kind: 'bill', accountId: '' }, { accounts, cards, today: '2026-11-01' }), /either an account or a credit card/);
  assert.throws(() => validatePlan({ ...base, kind: 'bill', cardId: 'visa' }, { accounts, cards, today: '2026-11-01' }), /either an account or a credit card/);
  assert.equal(validatePlan({ ...base, kind: 'bill', accountId: '', cardId: 'visa' }, { accounts, cards, today: '2026-11-01' }).cardId, 'visa');
});

test('editing keeps an overdue next date unless the schedule changes', () => {
  const current = { ...validatePlan({ ...base, kind: 'bill' }, { accounts, cards, today: '2026-11-01' }), paused: false };
  const kept = validatePlan({ ...base, kind: 'bill', amount: '1600' }, { accounts, cards, today: '2026-12-01', current });
  assert.equal(kept.nextDate, '2026-11-20');
  const moved = validatePlan({ ...base, kind: 'bill', dayOne: '25' }, { accounts, cards, today: '2026-12-01', current });
  assert.equal(moved.nextDate, '2026-12-25');
});

test('weekly and semimonthly plans reject impossible values', () => {
  assert.throws(() => validatePlan({ ...base, kind: 'bill', frequency: 'monthly', dayOne: '32' }, { accounts, cards, today: '2026-11-01' }), /between 1 and 31/);
  assert.throws(() => validatePlan({ ...base, kind: 'bill', frequency: 'semimonthly', dayTwo: '' }, { accounts, cards, today: '2026-11-01' }), /second day/);
  assert.equal(validatePlan({ ...base, kind: 'bill', frequency: 'weekly', weekday: '1' }, { accounts, cards, today: '2026-11-01' }).nextDate, '2026-11-02');
});
