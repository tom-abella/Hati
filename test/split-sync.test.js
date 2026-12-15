import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountDb } from '../lib/db.js';
import { addBreakdown, addBreakdownExpense, addReminder, addSplitParticipant, setReminderPaid, syncTransactions, updateBreakdown, updateBreakdownExpense, updateSplitParticipant } from '../lib/sync.js';
import { rolloverMonthlyReminders } from '../lib/planning.js';
import { reminderSendAt } from '../lib/reminders.js';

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
          if (operation === 'update') { matched.forEach(row => Object.assign(row, payload)); result = { data: single ? matched[0] || null : matched, error: null }; }
          else if (operation === 'delete') { for (const row of matched) rows.splice(rows.indexOf(row), 1); result = { data: null, error: null }; }
          else result = { data: single ? matched[0] || null : matched, error: null };
        }
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return api;
  }
  return {
    auth,
    from,
    rpc(name, params) {
      if (name.startsWith('save_payment_reminder')) {
        const current = remote.payment_reminders.find(row => row.id === params.p_id);
        const conflict = current && current.version !== params.p_version && current.version !== params.p_previous_version;
        if (!conflict && (!current || current.version !== params.p_version)) {
          const next = { id: params.p_id, user_id: userId, title: params.p_title, due_date: params.p_due_date, paid: params.p_paid, card_id: params.p_card_id, amount: params.p_amount, send_at: params.p_send_at, version: params.p_version, deleted_at: params.p_deleted ? '2026-12-15T00:00:00Z' : null, statement_closing_date: params.p_statement_closing_date, repeat_monthly: current?.repeat_monthly ?? false };
          if (current) Object.assign(current, next); else remote.payment_reminders.push(next);
        }
        return { abortSignal: async () => ({ error: conflict ? new Error('Reminder conflict') : null }) };
      }
      return { abortSignal: async () => ({ data: null, error: null }) };
    },
  };
}

test('split breakdowns, people and expenses sync between devices and keep soft deletes', async () => {
  const remote = { expense_breakdowns: [], breakdown_participants: [], breakdown_expenses: [] };
  const signal = new AbortController().signal;
  const first = accountDb(crypto.randomUUID());
  const second = accountDb(crypto.randomUUID());
  try {
    await addBreakdown(first, { id: 'b1', name: 'Mindoro Trip', currency: 'PHP', status: 'active', createdAt: '2026-12-15T00:00:00.000Z' });
    await addSplitParticipant(first, { id: 'p1', breakdownId: 'b1', name: 'Ana', createdAt: '2026-12-15T00:01:00.000Z' });
    await addSplitParticipant(first, { id: 'p2', breakdownId: 'b1', name: 'Ben', createdAt: '2026-12-15T00:02:00.000Z' });
    await addBreakdownExpense(first, { id: 'e1', breakdownId: 'b1', name: 'Dinner', amount: 15000, payerId: 'p1', participantIds: ['p1', 'p2'], expenseDate: '2026-12-15', createdAt: '2026-12-15T00:03:00.000Z' });
    await syncTransactions(first, 'user', signal, makeClient(remote));
    assert.equal(await first.syncQueue.count(), 0);
    await syncTransactions(second, 'user', signal, makeClient(remote));
    assert.equal((await second.breakdowns.get('b1')).name, 'Mindoro Trip');
    assert.equal((await second.splitParticipants.get('p2')).name, 'Ben');
    assert.deepEqual((await second.breakdownExpenses.get('e1')).participantIds, ['p1', 'p2']);

    await updateBreakdown(second, 'b1', { status: 'archived' }, { name: 'Mindoro Trip' });
    await updateSplitParticipant(second, 'p2', { name: 'Benjamin' });
    await updateBreakdownExpense(second, 'e1', { amount: 16000 });
    await syncTransactions(second, 'user', signal, makeClient(remote));
    await syncTransactions(first, 'user', signal, makeClient(remote));
    assert.equal((await first.breakdowns.get('b1')).status, 'archived');
    assert.equal((await first.splitParticipants.get('p2')).name, 'Benjamin');
    assert.equal((await first.breakdownExpenses.get('e1')).amount, 16000);

    await updateBreakdownExpense(first, 'e1', { deletedAt: '2026-12-15T01:00:00.000Z' });
    await updateBreakdown(first, 'b1', { deletedAt: '2026-12-15T02:00:00.000Z' });
    await syncTransactions(first, 'user', signal, makeClient(remote));
    await syncTransactions(second, 'user', signal, makeClient(remote));
    assert.equal(await second.breakdowns.get('b1'), undefined);
    assert.equal(await second.breakdownExpenses.get('e1'), undefined);
    assert.equal(await second.splitParticipants.count(), 0);
  } finally { await first.delete(); await second.delete(); }
});

test('monthly reminders mark paid into next month, roll over, undo and keep the repeat flag synced', async () => {
  const remote = { payment_reminders: [], expense_breakdowns: [], breakdown_participants: [], breakdown_expenses: [] };
  const signal = new AbortController().signal;
  const db = accountDb(crypto.randomUUID());
  try {
    const sendAt = reminderSendAt('2026-11-15', '08:00');
    await addReminder(db, { id: 'r1', title: 'Internet', dueDate: '2026-11-15', paid: false, cardId: '', amount: 0, sendAt, statementDate: '', repeatMonthly: true });
    let ops = await db.syncQueue.toArray();
    assert.deepEqual(ops.map(op => op.kind), ['reminder-save', 'reminder-repeat']);
    await syncTransactions(db, 'user', signal, makeClient(remote));
    assert.equal(remote.payment_reminders[0].repeat_monthly, true);

    await setReminderPaid(db, 'r1', true);
    let reminder = await db.reminders.get('r1');
    assert.equal(reminder.paid, true);
    assert.equal(reminder.dueDate, '2026-12-15');
    assert.equal(reminder.previousDue, '2026-11-15');
    ops = await db.syncQueue.toArray();
    assert.equal(ops.length, 2);
    assert.equal(ops[0].record.dueDate, '2026-11-15');
    assert.equal(ops[1].record.dueDate, '2026-12-15');
    assert.equal(ops[1].previousVersion, ops[0].record.syncVersion);
    await syncTransactions(db, 'user', signal, makeClient(remote));
    assert.equal(remote.payment_reminders[0].paid, true);
    assert.equal(remote.payment_reminders[0].due_date, '2026-12-15');
    assert.equal(remote.payment_reminders[0].repeat_monthly, true);

    await setReminderPaid(db, 'r1', false);
    reminder = await db.reminders.get('r1');
    assert.equal(reminder.paid, false);
    assert.equal(reminder.dueDate, '2026-11-15');
    assert.equal(reminder.previousDue, null);
    await syncTransactions(db, 'user', signal, makeClient(remote));
    assert.equal(remote.payment_reminders[0].due_date, '2026-11-15');

    await setReminderPaid(db, 'r1', true);
    await syncTransactions(db, 'user', signal, makeClient(remote));
    const rolled = await rolloverMonthlyReminders(db, '2026-12');
    assert.equal(rolled, 1);
    reminder = await db.reminders.get('r1');
    assert.equal(reminder.paid, false);
    assert.equal(reminder.dueDate, '2026-12-15');
    assert.equal(reminder.sendAt, reminderSendAt('2026-12-15', '08:00'));
    await syncTransactions(db, 'user', signal, makeClient(remote));
    assert.equal(remote.payment_reminders[0].paid, false);
  } finally { await db.delete(); }
});
