import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, monthlyRollover, reminderSendAtForDate } from '../lib/reminders.js';

test('addMonths clamps the day to shorter months', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2026-01-31', 2), '2026-03-31');
  assert.equal(addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(addMonths('2028-02-29', 12), '2029-02-28');
});

test('monthly rollover resets paid reminders once their due month arrives', () => {
  const reminder = { paid: true, repeatMonthly: true, dueDate: '2026-12-15', sendAt: reminderSendAtForDate('2026-12-15', '2026-12-15T01:00:00.000Z'), statementDate: '2026-12-10' };
  assert.equal(monthlyRollover(reminder, '2026-11'), null);
  assert.deepEqual(monthlyRollover(reminder, '2026-12'), {
    paid: false,
    dueDate: '2026-12-15',
    previousDue: null,
    statementDate: '2027-01-10',
    sendAt: '2026-12-15T01:00:00.000Z',
  });
  const late = { ...reminder, dueDate: '2026-11-30', statementDate: '2026-11-10' };
  const changes = monthlyRollover(late, '2026-12');
  assert.equal(changes.paid, false);
  assert.equal(changes.dueDate, '2026-12-30');
  assert.equal(changes.statementDate, '2027-01-10');
  assert.equal(monthlyRollover({ ...reminder, repeatMonthly: false }, '2026-12'), null);
  assert.equal(monthlyRollover({ ...reminder, paid: false }, '2026-12'), null);
});
