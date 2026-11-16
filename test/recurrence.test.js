import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, dueOccurrences, forecastOccurrences, nextOnOrAfter, occurrenceId, scheduleLabel } from '../lib/recurrence.js';

const monthly = { frequency: 'monthly', dayOne: 31, dayTwo: 0, weekday: null, startDate: '2026-01-01', endDate: '' };
const semimonthly = { frequency: 'semimonthly', dayOne: 15, dayTwo: 31, weekday: null, startDate: '2026-01-01', endDate: '' };
const weekly = { frequency: 'weekly', dayOne: 1, dayTwo: 0, weekday: 1, startDate: '2026-11-01', endDate: '' };

test('monthly schedules clamp to the last day of shorter months', () => {
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(nextOnOrAfter(monthly, '2026-01-01'), '2026-01-31');
  assert.equal(nextOnOrAfter(monthly, '2026-01-31'), '2026-01-31');
  assert.equal(nextOnOrAfter(monthly, '2026-02-01'), '2026-02-28');
  assert.equal(nextOnOrAfter(monthly, '2026-04-01'), '2026-04-30');
});

test('semi-monthly schedules produce both cutoffs and clamp the second', () => {
  assert.equal(nextOnOrAfter(semimonthly, '2026-01-01'), '2026-01-15');
  assert.equal(nextOnOrAfter(semimonthly, '2026-01-16'), '2026-01-31');
  assert.equal(nextOnOrAfter(semimonthly, '2026-02-16'), '2026-02-28');
  assert.deepEqual(dueOccurrences({ ...semimonthly, nextDate: '2026-01-15' }, '2026-02-28'), ['2026-01-15', '2026-01-31', '2026-02-15', '2026-02-28']);
});

test('weekly schedules select the requested weekday and stop at the end date', () => {
  assert.equal(nextOnOrAfter(weekly, '2026-11-01'), '2026-11-02');
  assert.equal(nextOnOrAfter(weekly, '2026-11-02'), '2026-11-02');
  assert.equal(nextOnOrAfter({ ...weekly, endDate: '2026-11-30' }, '2026-12-01'), null);
  assert.deepEqual(dueOccurrences({ ...weekly, nextDate: '2026-11-02' }, '2026-11-20', 2), ['2026-11-02', '2026-11-09']);
});

test('forecast occurrences start at the later of the next date and the range start', () => {
  const plan = { ...monthly, dayOne: 15, nextDate: '2026-11-15' };
  assert.deepEqual(forecastOccurrences(plan, '2026-11-01', '2026-12-31'), ['2026-11-15', '2026-12-15']);
  assert.deepEqual(forecastOccurrences(plan, '2026-11-20', '2026-12-31'), ['2026-12-15']);
});

test('schedule labels describe the cutoffs', () => {
  assert.equal(scheduleLabel(monthly), 'Every last day');
  assert.equal(scheduleLabel(semimonthly), 'Every 15 and last day');
  assert.equal(scheduleLabel(weekly), 'Every Monday');
});

test('occurrence IDs are stable UUID v5 values', async () => {
  const first = await occurrenceId('income:plan:2026-11-15');
  assert.equal(first, await occurrenceId('income:plan:2026-11-15'));
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(first, await occurrenceId('income:plan:2026-11-30'));
});
