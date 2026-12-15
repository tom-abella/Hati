import { addDays, dueOccurrences, forecastOccurrences, nextOnOrAfter, occurrenceId } from './recurrence.js';
import { planSnapshot } from './plans.js';
import { monthlyRollover, reminderSendAt } from './reminders.js';
import { transactionPayload, updatePlan, updateReminder } from './sync.js';

export async function rolloverMonthlyReminders(db, month) {
  const reminders = await db.reminders.toArray();
  let count = 0;
  for (const reminder of reminders) {
    const changes = monthlyRollover(reminder, month);
    if (!changes) continue;
    await updateReminder(db, reminder.id, changes);
    count += 1;
  }
  return count;
}

export async function pushReminderId(plan, date) {
  return occurrenceId(`bill-push:${plan.id}:${date}`);
}

export async function scheduleBillPush(db, plan) {
  if (plan.kind !== 'bill' || plan.paused || plan.deletedAt || !plan.sendTime || !plan.nextDate) return;
  const id = await pushReminderId(plan, plan.nextDate);
  const sendAt = reminderSendAt(plan.nextDate, plan.sendTime);
  await db.syncQueue.add({ recordId: id, kind: 'push-schedule', record: { title: plan.name, body: `${plan.name} is due.`, url: '/?section=Plan', sendAt } });
}

export async function cancelBillPush(db, plan, date = plan.nextDate) {
  if (plan.kind !== 'bill' || !date) return;
  const id = await pushReminderId(plan, date);
  await db.syncQueue.add({ recordId: id, kind: 'push-cancel' });
}

export async function advancePlan(db, plan, occurrenceDate) {
  const nextDate = nextOnOrAfter(plan, addDays(occurrenceDate, 1));
  const updated = { ...plan, nextDate: nextDate || plan.nextDate, ...(nextDate ? {} : { paused: true }) };
  await updatePlan(db, plan.id, updated, plan);
  return updated;
}

export async function postDueIncome(db, plans, accounts, throughDate, limit = 12) {
  let posted = 0;
  for (const plan of plans.filter(item => item.kind === 'income' && item.autoPost && !item.paused && !item.deletedAt)) {
    const dates = dueOccurrences(plan, throughDate, limit);
    if (!dates.length) continue;
    const account = accounts.find(item => item.id === plan.accountId && !item.deletedAt);
    if (!account) continue;
    const records = [];
    for (const date of dates) {
      const id = await occurrenceId(`income:${plan.id}:${date}`);
      if (await db.transactions.get(id)) continue;
      records.push({ id, type: 'income', amount: plan.amount, category: plan.category, date, account: account.name, account_id: account.id, note: 'Auto-posted salary', card_id: '' });
    }
    const nextDate = nextOnOrAfter(plan, addDays(dates[dates.length - 1], 1));
    await db.transaction('rw', db.transactions, db.recurringPlans, db.syncQueue, async () => {
      const previous = await db.recurringPlans.get(plan.id);
      if (!previous || previous.deletedAt) return;
      for (const record of records) {
        if (await db.transactions.get(record.id)) continue;
        await db.transactions.add(record);
        await db.syncQueue.add({ recordId: record.id, kind: 'create', record: transactionPayload(record) });
        posted++;
      }
      const updated = { ...previous, nextDate: nextDate || previous.nextDate, ...(nextDate ? {} : { paused: true }) };
      if (previous.nextDate === updated.nextDate && Boolean(previous.paused) === Boolean(updated.paused)) return;
      await db.recurringPlans.put(updated);
      await db.syncQueue.add({ recordId: updated.id, kind: 'plan-update', record: updated, previous: planSnapshot(previous) });
    });
  }
  return posted;
}

export async function recordBillPayment(db, plan, { date, occurrenceDate, amount, note, account, card }) {
  const id = await occurrenceId(`bill:${plan.id}:${occurrenceDate}`);
  const nextDate = nextOnOrAfter(plan, addDays(occurrenceDate, 1));
  await db.transaction('rw', db.transactions, db.recurringPlans, db.syncQueue, async () => {
    if (!await db.transactions.get(id)) {
      const record = { id, type: 'expense', amount, category: plan.category, date, account: account?.name || '', account_id: account?.id || '', note, card_id: card?.id || '' };
      await db.transactions.add(record);
      await db.syncQueue.add({ recordId: id, kind: 'create', record: transactionPayload(record) });
    }
    const previous = await db.recurringPlans.get(plan.id);
    if (!previous || previous.deletedAt) return;
    const updated = { ...previous, nextDate: nextDate || previous.nextDate, ...(nextDate ? {} : { paused: true }) };
    if (previous.nextDate === updated.nextDate && Boolean(previous.paused) === Boolean(updated.paused)) return;
    await db.recurringPlans.put(updated);
    await db.syncQueue.add({ recordId: updated.id, kind: 'plan-update', record: updated, previous: planSnapshot(previous) });
  });
  return { id, nextDate };
}

export function forecastPlans(plans, fromDate, days = 30) {
  const through = addDays(fromDate, days);
  return plans.filter(plan => !plan.deletedAt && !plan.paused).flatMap(plan => forecastOccurrences(plan, fromDate, through).map(date => ({ id: `${plan.id}:${date}`, planId: plan.id, date, kind: plan.kind, name: plan.name, amount: plan.amount, category: plan.category }))).sort((left, right) => left.date.localeCompare(right.date) || left.name.localeCompare(right.name));
}
