import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manilaTime, nextMonthlyDate, paymentStatus, reminderSendAt } from '../lib/reminders.js';

test('payment checklist distinguishes upcoming, due, overdue and paid', () => {
  const item = { dueDate: '2026-02-28', paid: false };
  assert.equal(paymentStatus(item, '2026-02-27'), 'Upcoming');
  assert.equal(paymentStatus(item, '2026-02-28'), 'Due today');
  assert.equal(paymentStatus(item, '2026-03-01'), 'Overdue');
  assert.equal(paymentStatus({ ...item, paid: true }, '2026-03-01'), 'Paid');
});

test('notification times are converted from Manila to UTC and invalid dates are rejected', () => {
  assert.equal(reminderSendAt('2026-11-10', '08:30'), '2026-11-10T00:30:00.000Z');
  assert.equal(reminderSendAt('2026-11-10', '00:15'), '2026-11-09T16:15:00.000Z');
  assert.throws(() => reminderSendAt('2026-02-30', '08:30'));
  assert.throws(() => reminderSendAt('2026-11-10', '24:00'));
});

test('monthly reminders find the next occurrence and clamp short months', () => {
  assert.equal(nextMonthlyDate(15, '2026-12-13'), '2026-12-15');
  assert.equal(nextMonthlyDate(15, '2026-12-15'), '2026-12-15');
  assert.equal(nextMonthlyDate(15, '2026-12-16'), '2027-01-15');
  assert.equal(nextMonthlyDate(31, '2026-02-01'), '2026-02-28');
  assert.equal(nextMonthlyDate(31, '2026-02-28'), '2026-02-28');
  assert.throws(() => nextMonthlyDate(0, '2026-12-13'));
  assert.throws(() => nextMonthlyDate(32, '2026-12-13'));
});

test('notification times are read back in Manila time', () => {
  assert.equal(manilaTime('2026-11-10T00:30:00.000Z'), '08:30');
  assert.equal(manilaTime(''), '');
});
