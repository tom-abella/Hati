import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  installmentAllocation,
  installmentInterestId,
  installmentIsCompleted,
  installmentMonthlyAmount,
  installmentNextPeriod,
  installmentPaidCount,
  installmentPayload,
  installmentPaymentId,
  installmentPeriods,
  installmentRemainingPrincipal,
  installmentTotalInterest,
  isInstallmentPaid,
  validateInstallmentInput,
} from '../lib/installments.js';

const PLAN = {
  id: '11111111-1111-1111-1111-111111111111',
  cardId: 'card',
  accountId: 'acct',
  name: 'Laptop',
  principal: 1200000,
  months: 6,
  totalInterest: 60000,
  firstDueDate: '2026-12-16',
  autoPost: false,
};

test('installment payment ids match the iOS deterministic UUIDs', () => {
  assert.equal(installmentPaymentId('11111111-1111-1111-1111-111111111111', 0), '035a6c07-a4a1-5a5d-8ac0-0b6bf7429e90');
  assert.equal(installmentInterestId('11111111-1111-1111-1111-111111111111', 0), '84e4d256-89b8-5d16-9cf7-69f99cf0c59c');
  assert.equal(installmentPaymentId('11111111-1111-1111-1111-111111111111', 5), 'd2e15ad4-3baa-516c-9130-efc30dc6ea7d');
  assert.equal(installmentPaymentId('b9d0d0f2-7a6f-5f0e-9a1e-6d3c0b2a4f11', 0), '077fbde6-63ce-55c9-ad6e-001c470d3014');
});

test('periods split principal and interest with early-month centavo remainders and clamped dates', () => {
  const periods = installmentPeriods({ principal: 100001, months: 3, totalInterest: 10001, firstDueDate: '2026-01-31' });
  assert.deepEqual(periods.map(period => period.principal), [33334, 33334, 33333]);
  assert.deepEqual(periods.map(period => period.interest), [3334, 3334, 3333]);
  assert.deepEqual(periods.map(period => period.total), [36668, 36668, 36666]);
  assert.deepEqual(periods.map(period => period.dueDate), ['2026-01-31', '2026-02-28', '2026-03-31']);
  assert.equal(periods.reduce((sum, period) => sum + period.total, 0), 110002);

  const plan = installmentPeriods(PLAN);
  assert.equal(plan.length, 6);
  assert.equal(plan[0].total, 210000);
  assert.equal(installmentMonthlyAmount(PLAN), 210000);
  assert.equal(plan[5].dueDate, '2027-05-16');
});

test('monthly add-on interest rounds like iOS', () => {
  assert.equal(installmentTotalInterest(1200000, 6, 1), 72000);
  assert.equal(installmentTotalInterest(1200000, 6, 0.5), 36000);
  assert.equal(installmentTotalInterest(100001, 3, 1.5), 4500);
  assert.equal(installmentTotalInterest(1200000, 6, 0), 0);
});

test('paid state comes only from deterministic transaction ids', () => {
  const transactions = [
    { id: installmentPaymentId(PLAN.id, 0), type: 'card_payment', amount: 210000 },
    { id: installmentInterestId(PLAN.id, 0), type: 'expense', amount: 10000 },
  ];
  assert.equal(isInstallmentPaid(PLAN, installmentPeriods(PLAN)[0], transactions), true);
  assert.equal(installmentPaidCount(PLAN, transactions), 1);
  assert.equal(installmentNextPeriod(PLAN, transactions).index, 1);
  assert.equal(installmentRemainingPrincipal(PLAN, transactions), 1000000);
  assert.equal(installmentIsCompleted(PLAN, transactions), false);

  const randomRepayment = [{ id: crypto.randomUUID(), type: 'card_payment', amount: 210000 }];
  assert.equal(installmentPaidCount(PLAN, randomRepayment), 0);

  const allPaid = Array.from({ length: 6 }, (_, index) => ({ id: installmentPaymentId(PLAN.id, index), type: 'card_payment' }));
  assert.equal(installmentPaidCount(PLAN, allPaid), 6);
  assert.equal(installmentNextPeriod(PLAN, allPaid), null);
  assert.equal(installmentIsCompleted(PLAN, allPaid), true);
  assert.equal(installmentRemainingPrincipal(PLAN, allPaid), 0);
});

test('repayment allocation covers consecutive periods oldest-first and leaves a remainder', () => {
  const exact = installmentAllocation(PLAN, [], 210000);
  assert.equal(exact.periods.length, 1);
  assert.equal(exact.remainder, 0);

  const multi = installmentAllocation(PLAN, [], 470000);
  assert.deepEqual(multi.periods.map(period => period.index), [0, 1]);
  assert.equal(multi.remainder, 50000);

  const all = installmentAllocation(PLAN, [], 1500000);
  assert.equal(all.periods.length, 6);
  assert.equal(all.remainder, 1500000 - 6 * 210000);

  assert.throws(() => installmentAllocation(PLAN, [], 209999), /Enter at least ₱2,100\.00 to pay installment 1 of 6\./);
  assert.throws(() => installmentAllocation({ ...PLAN, deletedAt: '2026-12-16T00:00:00Z' }, [], 210000), /cancelled/);
  const paidFirst = [{ id: installmentPaymentId(PLAN.id, 0), type: 'card_payment' }];
  assert.throws(() => installmentAllocation(PLAN, paidFirst, 100000), /installment 2 of 6/);
  const complete = Array.from({ length: 6 }, (_, index) => ({ id: installmentPaymentId(PLAN.id, index), type: 'card_payment' }));
  assert.throws(() => installmentAllocation(PLAN, complete, 210000), /already paid/);
});

test('installment validation covers card, account, months, interest modes and due date', () => {
  const cards = [{ id: 'card', name: 'Visa', limit: 5000000 }];
  const accounts = [{ id: 'acct', name: 'Bank' }];
  const base = { name: ' Laptop ', cardId: 'card', accountId: 'acct', principal: '12000', months: '6', firstDueDate: '2026-12-16' };
  assert.deepEqual(validateInstallmentInput(base, { cards, accounts }), {
    name: 'Laptop', cardId: 'card', accountId: 'acct', principal: 1200000, months: 6, totalInterest: 0, firstDueDate: '2026-12-16', autoPost: false,
  });
  assert.equal(validateInstallmentInput({ ...base, interestMode: 'monthly', monthlyRate: '1' }, { cards, accounts }).totalInterest, 72000);
  assert.equal(validateInstallmentInput({ ...base, interestMode: 'total', totalInterest: '600' }, { cards, accounts }).totalInterest, 60000);
  assert.equal(validateInstallmentInput({ ...base, interestMode: 'total', totalInterest: '' }, { cards, accounts }).totalInterest, 0);
  assert.equal(validateInstallmentInput({ ...base, autoPost: true }, { cards, accounts }).autoPost, true);

  assert.throws(() => validateInstallmentInput({ ...base, name: '' }, { cards, accounts }), /Enter an installment name/);
  assert.throws(() => validateInstallmentInput({ ...base, cardId: 'nope' }, { cards, accounts }), /Choose a credit card/);
  assert.throws(() => validateInstallmentInput({ ...base, accountId: 'nope' }, { cards, accounts }), /Choose a funding account/);
  assert.throws(() => validateInstallmentInput({ ...base, months: '0' }, { cards, accounts }), /1 to 120 months/);
  assert.throws(() => validateInstallmentInput({ ...base, months: '121' }, { cards, accounts }), /1 to 120 months/);
  assert.throws(() => validateInstallmentInput({ ...base, months: '1.5' }, { cards, accounts }), /1 to 120 months/);
  assert.throws(() => validateInstallmentInput({ ...base, principal: '0' }, { cards, accounts }), /greater than zero/);
  assert.throws(() => validateInstallmentInput({ ...base, interestMode: 'monthly', monthlyRate: '-1' }, { cards, accounts }), /monthly interest rate/);
  assert.throws(() => validateInstallmentInput({ ...base, firstDueDate: '16-12-2026' }, { cards, accounts }), /first due date/);
  assert.throws(() => validateInstallmentInput({ ...base, firstDueDate: '2026-02-30' }, { cards, accounts }), /first due date/);
});

test('installment payload maps local camelCase fields to Supabase columns', () => {
  const payload = installmentPayload({
    id: 'plan', cardId: 'card', accountId: 'acct', name: 'Laptop', principal: 1200000, months: 6,
    totalInterest: 60000, firstDueDate: '2026-12-16', autoPost: true, createdAt: '2026-12-16T00:00:00.000Z',
  });
  assert.deepEqual(payload, {
    id: 'plan', card_id: 'card', account_id: 'acct', name: 'Laptop', principal: 1200000, months: 6,
    total_interest: 60000, first_due_date: '2026-12-16', auto_post: true,
    created_at: '2026-12-16T00:00:00.000Z', updated_at: '2026-12-16T00:00:00.000Z', deleted_at: null,
  });
  const removed = installmentPayload({ id: 'plan', cardId: 'card', name: 'X', principal: 1, months: 1, totalInterest: 0, firstDueDate: '2026-12-16', createdAt: '2026-12-16T00:00:00.000Z', updatedAt: '2026-12-17T00:00:00.000Z', deletedAt: '2026-12-17T00:00:00.000Z' });
  assert.equal(removed.account_id, null);
  assert.equal(removed.updated_at, '2026-12-17T00:00:00.000Z');
  assert.equal(removed.deleted_at, '2026-12-17T00:00:00.000Z');
});
