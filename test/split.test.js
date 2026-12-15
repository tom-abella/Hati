import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settlements, shares, total, totals, validateBreakdownName, validateExpense, validateParticipantName } from '../lib/split.js';

const people = [
  { id: 'ana', name: 'Ana' },
  { id: 'ben', name: 'Ben' },
  { id: 'cara', name: 'Cara' },
];

test('shares distribute centavo remainder in sorted id order and sum to the amount', () => {
  assert.deepEqual(shares(1000, ['ben', 'ana']), { ana: 500, ben: 500 });
  assert.deepEqual(shares(1001, ['ben', 'ana']), { ana: 501, ben: 500 });
  assert.deepEqual(shares(1000, ['cara', 'ana', 'ben']), { ana: 334, ben: 333, cara: 333 });
  assert.deepEqual(shares(1000, ['ana', 'ana']), { ana: 1000 });
  assert.equal(Object.values(shares(1001, ['cara', 'ana', 'ben'])).reduce((a, b) => a + b, 0), 1001);
  assert.deepEqual(shares(0, ['ana']), {});
});

test('totals and settlements compute who owes whom', () => {
  const expenses = [
    { id: 'e1', amount: 3000, payerId: 'ana', participantIds: ['ana', 'ben', 'cara'] },
    { id: 'e2', amount: 1000, payerId: 'ben', participantIds: ['ben', 'cara'] },
    { id: 'e3', amount: 9999, payerId: 'ana', participantIds: ['ana', 'ben'], deletedAt: '2026-11-11T00:00:00.000Z' },
  ];
  assert.equal(total(expenses), 4000);
  const list = totals(people, expenses);
  assert.deepEqual(list.map(item => [item.participantId, item.paid, item.share, item.balance]), [
    ['ana', 3000, 1000, 2000],
    ['ben', 1000, 1500, -500],
    ['cara', 0, 1500, -1500],
  ]);
  assert.deepEqual(settlements(list), [
    { fromId: 'cara', toId: 'ana', amount: 1500 },
    { fromId: 'ben', toId: 'ana', amount: 500 },
  ]);
});

test('breakdown and participant validation reject empty, long and duplicate names', () => {
  assert.equal(validateBreakdownName('  Mindoro Trip '), 'Mindoro Trip');
  assert.throws(() => validateBreakdownName('   '), /name for this breakdown/);
  assert.throws(() => validateBreakdownName('x'.repeat(81)), /80 characters/);
  assert.equal(validateParticipantName(' Dina ', people), 'Dina');
  assert.equal(validateParticipantName('Ana', people, 'ana'), 'Ana');
  assert.throws(() => validateParticipantName('ben', people), /already in this breakdown/);
  assert.throws(() => validateParticipantName('', people), /Enter a name/);
});

test('expense validation checks archived state, payer, split people, amount and date', () => {
  const breakdown = { id: 'b', status: 'active' };
  const base = { name: 'Dinner', amount: '150.50', payerId: 'ana', participantIds: ['cara', 'ana', 'ana'], date: '2026-12-15' };
  const result = validateExpense(base, { breakdown, participants: people });
  assert.deepEqual(result, { name: 'Dinner', amount: 15050, payerId: 'ana', participantIds: ['ana', 'cara'], date: '2026-12-15' });
  assert.throws(() => validateExpense(base, { breakdown: { ...breakdown, status: 'archived' }, participants: people }), /Reopen this breakdown/);
  assert.equal(validateExpense(base, { breakdown: { ...breakdown, status: 'archived' }, participants: people, allowArchived: true }).amount, 15050);
  assert.throws(() => validateExpense({ ...base, payerId: 'zed' }, { breakdown, participants: people }), /Choose who paid/);
  assert.throws(() => validateExpense({ ...base, participantIds: [] }, { breakdown, participants: people }), /at least one person/);
  assert.throws(() => validateExpense({ ...base, participantIds: ['zed'] }, { breakdown, participants: people }), /no longer in this breakdown/);
  assert.throws(() => validateExpense({ ...base, amount: '0' }, { breakdown, participants: people }), /greater than zero/);
  assert.throws(() => validateExpense({ ...base, date: '15-12-2026' }, { breakdown, participants: people }), /Choose a date/);
});
