import { supabase } from './supabase.js';
import { planPayload, planSnapshot, samePlan } from './plans.js';
import { addMonths, reminderSendAtForDate } from './reminders.js';
import { installmentAllocation, installmentFromRow, installmentInterestId, installmentNextPeriod, installmentPayload, installmentPaymentId, manilaToday } from './installments.js';

const transactionFields = ['id', 'type', 'amount', 'category', 'date', 'account', 'note', 'card_id', 'installment_id'];
const accountFields = ['name', 'type', 'openingBalance', 'target'];
const inFlight = new Map();

export function transactionPayload(record) {
  return {
    ...Object.fromEntries(transactionFields.map(key => [key, record[key] ?? ''])),
    account_id: record.account_id || null,
    installment_id: record.installment_id || null,
  };
}

export function documentPayload(record) {
  return { id: record.id, type: record.type, merchant: record.merchant, date: record.date, due_date: record.dueDate || record.due_date || '', amount: record.amount, currency: record.currency, name: record.name || '' };
}

export function accountPayload(record) {
  return { id: record.id, name: record.name, type: record.type, opening_balance: record.openingBalance ?? 0, target_amount: record.target ?? null, deleted_at: record.deletedAt || null };
}

export function transferPayload(record) {
  return { id: record.id, from_account_id: record.fromAccountId, to_account_id: record.toAccountId, amount: record.amount, date: record.date, note: record.note || '', deleted_at: record.deletedAt || null };
}

export function breakdownPayload(record) {
  return { id: record.id, name: record.name, currency: record.currency || 'PHP', status: record.status || 'active', created_at: record.createdAt || new Date().toISOString(), updated_at: record.updatedAt || null, deleted_at: record.deletedAt || null };
}

export function participantPayload(record) {
  return { id: record.id, breakdown_id: record.breakdownId, name: record.name, created_at: record.createdAt || new Date().toISOString(), deleted_at: record.deletedAt || null };
}

export function breakdownExpensePayload(record) {
  return { id: record.id, breakdown_id: record.breakdownId, name: record.name, amount: record.amount, payer_id: record.payerId, participant_ids: record.participantIds || [], expense_date: record.expenseDate, created_at: record.createdAt || new Date().toISOString(), updated_at: record.updatedAt || null, deleted_at: record.deletedAt || null };
}

function missingTable(error) {
  return Boolean(error) && (error.code === '42P01' || error.code === 'PGRST205' || /could not find the table|does not exist/i.test(error.message || ''));
}

function accountSnapshot(record) {
  return Object.fromEntries(accountFields.map(key => [key, record[key] ?? null]));
}

function sameAccount(left, right) {
  return accountFields.every(key => (left?.[key] ?? null) === (right?.[key] ?? null));
}

function eqOrNull(query, key, value) {
  return value == null ? query.is(key, null) : query.eq(key, value);
}

export async function addTransaction(db, record) {
  await db.transaction('rw', db.transactions, db.syncQueue, async () => {
    await db.transactions.add(record);
    await db.syncQueue.add({ recordId: record.id, kind: 'create', record: transactionPayload(record) });
  });
}

export async function addTransactions(db, records) {
  await db.transaction('rw', db.transactions, db.syncQueue, async () => {
    await db.transactions.bulkAdd(records);
    await db.syncQueue.bulkAdd(records.map(record => ({ recordId: record.id, kind: 'create', record: transactionPayload(record) })));
  });
}

export async function addSupplementaryTransaction(db, record) {
  await db.syncQueue.add({ recordId: record.id, kind: 'supplementary-create', record });
}

export async function addCard(db, record) {
  await db.transaction('rw', db.cards, db.syncQueue, async () => {
    await db.cards.add(record);
    await db.syncQueue.add({ recordId: record.id, kind: 'card-create', record });
  });
}

export async function updateCard(db, id, changes, expected) {
  await db.transaction('rw', db.cards, db.syncQueue, async () => {
    const previous = await db.cards.get(id);
    if (!previous || previous.deletedAt) throw new Error('This card is no longer available.');
    if (expected && (previous.name !== expected.name || previous.limit !== expected.limit)) throw new Error('This card changed. Reopen it and try again.');
    const record = { ...previous, ...changes };
    if (record.name === previous.name && record.limit === previous.limit && !record.deletedAt) return;
    await db.cards.put(record);
    await db.syncQueue.add({ recordId: id, kind: 'card-update', record, previous: { name: previous.name, limit: previous.limit } });
  });
}

export async function addAccount(db, record) {
  await db.transaction('rw', db.accounts, db.syncQueue, async () => {
    await db.accounts.add(record);
    await db.syncQueue.add({ recordId: record.id, kind: 'account-create', record });
  });
}

export async function updateAccount(db, id, changes, expected) {
  await db.transaction('rw', db.accounts, db.syncQueue, async () => {
    const previous = await db.accounts.get(id);
    if (!previous || previous.deletedAt) throw new Error('This account is no longer available.');
    if (expected && !sameAccount(previous, expected)) throw new Error('This account changed. Reopen it and try again.');
    const record = { ...previous, ...changes };
    await db.accounts.put(record);
    if (sameAccount(record, previous) && Boolean(record.deletedAt) === Boolean(previous.deletedAt)) return;
    await db.syncQueue.add({ recordId: id, kind: 'account-update', record, previous: accountSnapshot(previous) });
  });
}

export async function addTransfer(db, record) {
  await db.transaction('rw', db.transfers, db.syncQueue, async () => {
    await db.transfers.add(record);
    await db.syncQueue.add({ recordId: record.id, kind: 'transfer-create', record });
  });
}

export async function addPlan(db, record) {
  await db.transaction('rw', db.recurringPlans, db.syncQueue, async () => {
    await db.recurringPlans.add(record);
    await db.syncQueue.add({ recordId: record.id, kind: 'plan-create', record });
  });
}

export async function updatePlan(db, id, changes, expected) {
  await db.transaction('rw', db.recurringPlans, db.syncQueue, async () => {
    const previous = await db.recurringPlans.get(id);
    if (!previous || previous.deletedAt) throw new Error('This plan is no longer available.');
    if (expected && !samePlan(previous, expected)) throw new Error('This plan changed. Reopen it and try again.');
    const record = { ...previous, ...changes };
    await db.recurringPlans.put(record);
    if (samePlan(record, previous)) return;
    await db.syncQueue.add({ recordId: id, kind: 'plan-update', record, previous: planSnapshot(previous) });
  });
}

export async function deleteTransfer(db, id) {
  await db.transaction('rw', db.transfers, db.syncQueue, async () => {
    await db.transfers.delete(id);
    await db.syncQueue.add({ recordId: id, kind: 'transfer-delete' });
  });
}

export async function addReminder(db, reminder) {
  const record = { ...reminder, syncVersion: crypto.randomUUID() };
  await db.transaction('rw', db.reminders, db.syncQueue, async () => {
    await db.reminders.add(record);
    await db.syncQueue.add({ recordId: record.id, kind: 'reminder-save', record, previousVersion: null });
    if (record.repeatMonthly) await db.syncQueue.add({ recordId: record.id, kind: 'reminder-repeat', monthly: true });
  });
}

export async function updateReminder(db, id, changes, expectedVersion) {
  await db.transaction('rw', db.reminders, db.syncQueue, async () => {
    const reminder = await db.reminders.get(id);
    if (!reminder || reminder.deleted) throw new Error('This reminder no longer exists.');
    if (expectedVersion && reminder.syncVersion !== expectedVersion) throw new Error('This reminder changed. Reopen it and try again.');
    if (Object.entries(changes).every(([key, value]) => reminder[key] === value)) return;
    const record = { ...reminder, ...changes, syncVersion: crypto.randomUUID() };
    await db.reminders.put(record);
    await db.syncQueue.add({ recordId: id, kind: 'reminder-save', record, previousVersion: reminder.syncVersion });
    if ('repeatMonthly' in changes && Boolean(changes.repeatMonthly) !== Boolean(reminder.repeatMonthly)) {
      await db.syncQueue.add({ recordId: id, kind: 'reminder-repeat', monthly: Boolean(changes.repeatMonthly) });
    }
  });
}

export async function setReminderPaid(db, id, paid, statementAllocations, expectedVersion) {
  await db.transaction('rw', db.reminders, db.syncQueue, async () => {
    const reminder = await db.reminders.get(id);
    if (!reminder || reminder.deleted) throw new Error('This reminder no longer exists.');
    if (expectedVersion && reminder.syncVersion !== expectedVersion) throw new Error('This reminder changed. Reopen it and try again.');
    const base = { ...reminder, ...(statementAllocations ? { statementAllocations } : {}) };
    if (paid && reminder.repeatMonthly) {
      // Mark paid, then move the due date forward one month; the reminder stays paid
      // until the new month starts, and Undo restores the previous due date.
      const previousVersion = reminder.syncVersion;
      const paidVersion = crypto.randomUUID();
      const finalVersion = crypto.randomUUID();
      const previousDue = reminder.dueDate;
      const nextDue = addMonths(previousDue, 1);
      const firstRecord = { ...base, paid: true, syncVersion: paidVersion };
      const finalRecord = { ...base, paid: true, dueDate: nextDue, previousDue, syncVersion: finalVersion };
      await db.reminders.put(finalRecord);
      await db.syncQueue.add({ recordId: id, kind: 'reminder-save', record: firstRecord, previousVersion });
      await db.syncQueue.add({ recordId: id, kind: 'reminder-save', record: finalRecord, previousVersion: paidVersion });
      return;
    }
    if (!paid && reminder.repeatMonthly && reminder.previousDue) {
      const previousDue = reminder.previousDue;
      const sendAt = reminder.sendAt ? reminderSendAtForDate(previousDue, reminder.sendAt) : reminder.sendAt;
      const changes = { paid: false, dueDate: previousDue, previousDue: null, ...(sendAt ? { sendAt } : {}) };
      const record = { ...reminder, ...changes, syncVersion: crypto.randomUUID() };
      await db.reminders.put(record);
      await db.syncQueue.add({ recordId: id, kind: 'reminder-save', record, previousVersion: reminder.syncVersion });
      return;
    }
    const changes = { paid, ...(statementAllocations ? { statementAllocations } : {}), ...(!paid && reminder.previousDue ? { previousDue: null } : {}) };
    if (Object.entries(changes).every(([key, value]) => reminder[key] === value)) return;
    const record = { ...reminder, ...changes, syncVersion: crypto.randomUUID() };
    await db.reminders.put(record);
    await db.syncQueue.add({ recordId: id, kind: 'reminder-save', record, previousVersion: reminder.syncVersion });
  });
}

export async function addBreakdown(db, record) {
  await db.transaction('rw', db.breakdowns, db.syncQueue, async () => {
    await db.breakdowns.add(record);
    await db.syncQueue.add({ recordId: record.id, kind: 'breakdown-create', record });
  });
}

export async function updateBreakdown(db, id, changes, expected) {
  await db.transaction('rw', db.breakdowns, db.syncQueue, async () => {
    const previous = await db.breakdowns.get(id);
    if (!previous || previous.deletedAt) throw new Error('This breakdown is no longer available.');
    if (expected && previous.name !== expected.name) throw new Error('This breakdown changed. Reopen it and try again.');
    const record = { ...previous, ...changes, updatedAt: new Date().toISOString() };
    await db.breakdowns.put(record);
    await db.syncQueue.add({ recordId: id, kind: 'breakdown-update', record });
  });
}

export async function addSplitParticipant(db, record) {
  await db.transaction('rw', db.splitParticipants, db.syncQueue, async () => {
    await db.splitParticipants.add(record);
    await db.syncQueue.add({ recordId: record.id, kind: 'split-participant-create', record });
  });
}

export async function updateSplitParticipant(db, id, changes) {
  await db.transaction('rw', db.splitParticipants, db.syncQueue, async () => {
    const previous = await db.splitParticipants.get(id);
    if (!previous || previous.deletedAt) throw new Error('This person is no longer in this breakdown.');
    const record = { ...previous, ...changes };
    await db.splitParticipants.put(record);
    await db.syncQueue.add({ recordId: id, kind: 'split-participant-update', record });
  });
}

export async function addBreakdownExpense(db, record) {
  await db.transaction('rw', db.breakdownExpenses, db.syncQueue, async () => {
    await db.breakdownExpenses.add(record);
    await db.syncQueue.add({ recordId: record.id, kind: 'split-expense-create', record });
  });
}

export async function updateBreakdownExpense(db, id, changes) {
  await db.transaction('rw', db.breakdownExpenses, db.syncQueue, async () => {
    const previous = await db.breakdownExpenses.get(id);
    if (!previous || previous.deletedAt) throw new Error('This expense is no longer available.');
    const record = { ...previous, ...changes, updatedAt: new Date().toISOString() };
    await db.breakdownExpenses.put(record);
    await db.syncQueue.add({ recordId: id, kind: 'split-expense-update', record });
  });
}

export async function updateTransaction(db, id, changes) {
  await db.transaction('rw', db.transactions, db.syncQueue, async () => {
    const previous = await db.transactions.get(id);
    if (!previous) throw new Error('This transaction no longer exists.');
    const record = { ...previous, ...changes, id };
    await db.transactions.put(record);
    await db.syncQueue.add({ recordId: id, kind: 'transaction-edit', record: transactionPayload(record), previous: transactionPayload(previous) });
  });
}

export async function deleteTransaction(db, id) {
  await db.transaction('rw', db.transactions, db.syncQueue, async () => {
    await db.transactions.delete(id);
    await db.syncQueue.add({ recordId: id, kind: 'delete' });
  });
}

function installmentPeriodRecords(plan, period, account, date) {
  const label = `Installment: ${plan.name} ${period.index + 1}/${plan.months}`;
  const records = [{
    id: installmentPaymentId(plan.id, period.index),
    type: 'card_payment',
    amount: period.total,
    category: 'Card payment',
    date,
    account: account.name || '',
    account_id: account.id || '',
    note: label,
    card_id: plan.cardId,
    installment_id: plan.id,
  }];
  if (period.interest > 0) {
    records.push({
      id: installmentInterestId(plan.id, period.index),
      type: 'expense',
      amount: period.interest,
      category: 'Installment interest',
      date,
      account: '',
      account_id: '',
      note: label,
      card_id: plan.cardId,
      installment_id: plan.id,
    });
  }
  return records;
}

async function addInstallmentTransactions(db, plan, periods, account, date) {
  for (const period of periods) {
    for (const record of installmentPeriodRecords(plan, period, account, date)) {
      if (await db.transactions.get(record.id)) continue;
      await db.transactions.add(record);
      await db.syncQueue.add({ recordId: record.id, kind: 'create', record: transactionPayload(record) });
    }
  }
}

export async function addInstallmentPlan(db, fields, today = manilaToday()) {
  const createdAt = new Date().toISOString();
  const planId = crypto.randomUUID();
  const purchaseId = crypto.randomUUID();
  const plan = {
    id: planId,
    cardId: fields.cardId,
    accountId: fields.accountId,
    name: fields.name,
    principal: fields.principal,
    months: fields.months,
    totalInterest: fields.totalInterest || 0,
    firstDueDate: fields.firstDueDate,
    autoPost: Boolean(fields.autoPost),
    createdAt,
  };
  const purchase = {
    id: purchaseId,
    type: 'expense',
    amount: fields.principal,
    category: 'Installments',
    date: today,
    account: '',
    account_id: '',
    note: fields.name,
    card_id: fields.cardId,
    installment_id: planId,
  };
  await db.transaction('rw', db.installments, db.transactions, db.syncQueue, async () => {
    await db.installments.add(plan);
    await db.transactions.add(purchase);
    await db.syncQueue.add({ recordId: planId, kind: 'installment-create', record: plan });
    await db.syncQueue.add({ recordId: purchaseId, kind: 'create', record: transactionPayload(purchase) });
  });
  return planId;
}

export async function updateInstallmentPlan(db, id, changes, expected = null) {
  await db.transaction('rw', db.installments, db.syncQueue, async () => {
    const previous = await db.installments.get(id);
    if (!previous || previous.deletedAt) throw new Error('This installment is no longer available.');
    if (expected && (previous.name !== expected.name || previous.accountId !== expected.accountId || Boolean(previous.autoPost) !== Boolean(expected.autoPost))) throw new Error('This installment changed. Reopen it and try again.');
    const allowed = {};
    if ('name' in changes) {
      allowed.name = String(changes.name).trim();
      if (!allowed.name) throw new Error('Enter an installment name.');
      if (allowed.name.length > 80) throw new Error('Keep the installment name to 80 characters or fewer.');
    }
    if ('accountId' in changes) allowed.accountId = changes.accountId;
    if ('autoPost' in changes) allowed.autoPost = Boolean(changes.autoPost);
    const record = { ...previous, ...allowed, updatedAt: new Date().toISOString() };
    if (record.name === previous.name && record.accountId === previous.accountId && Boolean(record.autoPost) === Boolean(previous.autoPost)) return;
    await db.installments.put(record);
    await db.syncQueue.add({ recordId: id, kind: 'installment-update', record, expected: previous });
  });
}

export async function cancelInstallmentPlan(db, plan) {
  const id = typeof plan === 'string' ? plan : plan.id;
  await db.transaction('rw', db.installments, db.syncQueue, async () => {
    const previous = await db.installments.get(id);
    if (!previous || previous.deletedAt) return;
    const updatedAt = new Date().toISOString();
    const record = { ...previous, deletedAt: updatedAt, updatedAt };
    await db.installments.put(record);
    await db.syncQueue.add({ recordId: id, kind: 'installment-update', record, expected: previous });
  });
}

export async function payInstallmentPeriod(db, plan, { account, date = manilaToday() } = {}) {
  await db.transaction('rw', db.transactions, db.installments, db.syncQueue, async () => {
    const current = (await db.installments.get(plan.id)) || plan;
    if (current.deletedAt) throw new Error('This installment was cancelled.');
    if (!account?.id) throw new Error('Choose a funding account for this installment.');
    const transactions = await db.transactions.toArray();
    const period = installmentNextPeriod(current, transactions);
    if (!period) throw new Error('All installments on this plan are already paid.');
    if (current.accountId !== account.id) {
      const updated = { ...current, accountId: account.id, updatedAt: new Date().toISOString() };
      await db.installments.put(updated);
      await db.syncQueue.add({ recordId: current.id, kind: 'installment-update', record: updated, expected: current });
    }
    await addInstallmentTransactions(db, current, [period], account, date);
  });
}

export async function repayCard(db, { card, plan = null, amount, account, date = manilaToday(), note = '' }) {
  if (!card?.id || !account?.id) throw new Error('Choose a card and a funding account.');
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter an amount greater than zero.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('Choose a date.');
  const cleanNote = String(note || '').trim();
  if (cleanNote.length > 250) throw new Error('Keep the note to 250 characters or fewer.');
  if (!plan) {
    const id = crypto.randomUUID();
    const record = { id, type: 'card_payment', amount, category: 'Card payment', date, account: account.name || '', account_id: account.id, note: cleanNote, card_id: card.id, installment_id: null };
    await db.transaction('rw', db.transactions, db.syncQueue, async () => {
      await db.transactions.add(record);
      await db.syncQueue.add({ recordId: id, kind: 'create', record: transactionPayload(record) });
    });
    return { periodsPaid: 0, remainder: 0 };
  }
  let result = { periodsPaid: 0, remainder: 0 };
  await db.transaction('rw', db.transactions, db.installments, db.syncQueue, async () => {
    const current = (await db.installments.get(plan.id)) || plan;
    if (current.deletedAt) throw new Error('This installment was cancelled.');
    if (current.cardId !== card.id) throw new Error('That installment belongs to a different card.');
    const transactions = await db.transactions.toArray();
    const { periods, remainder } = installmentAllocation(current, transactions, amount);
    if (current.accountId !== account.id) {
      const updated = { ...current, accountId: account.id, updatedAt: new Date().toISOString() };
      await db.installments.put(updated);
      await db.syncQueue.add({ recordId: current.id, kind: 'installment-update', record: updated, expected: current });
    }
    await addInstallmentTransactions(db, current, periods, account, date);
    if (remainder > 0) {
      const id = crypto.randomUUID();
      const remainderNote = cleanNote || 'Remainder of installment payment';
      const row = { id, type: 'card_payment', amount: remainder, category: 'Card payment', date, account: account.name || '', account_id: account.id, note: remainderNote, card_id: card.id, installment_id: null };
      await db.transactions.add(row);
      await db.syncQueue.add({ recordId: id, kind: 'create', record: transactionPayload(row) });
    }
    result = { periodsPaid: periods.length, remainder };
  });
  return result;
}

export async function postDueInstallments(db, installments, accounts, throughDate = manilaToday(), limit = 120) {
  let posted = 0;
  for (const plan of installments.filter(item => !item.deletedAt && item.autoPost)) {
    const account = accounts.find(item => item.id === plan.accountId && !item.deletedAt);
    if (!account) continue;
    for (let step = 0; step < limit; step++) {
      const transactions = await db.transactions.toArray();
      const period = installmentNextPeriod(plan, transactions);
      if (!period || period.dueDate > throughDate) break;
      let added = false;
      await db.transaction('rw', db.transactions, db.syncQueue, async () => {
        for (const record of installmentPeriodRecords(plan, period, account, period.dueDate)) {
          if (await db.transactions.get(record.id)) continue;
          await db.transactions.add(record);
          await db.syncQueue.add({ recordId: record.id, kind: 'create', record: transactionPayload(record) });
          added = true;
        }
      });
      if (!added) break;
      posted += 1;
    }
  }
  return posted;
}

async function run(db, userId, signal, client) {
  if (!client) throw new Error('Supabase is not configured.');
  const { data: { session } } = await client.auth.getSession();
  if (!session || session.user.id !== userId) throw new Error('Sign in again to sync.');
  while (!signal.aborted) {
    const op = await db.syncQueue.orderBy('seq').first();
    if (!op) break;
    if (op.kind === 'create') {
      const row = { ...transactionPayload(op.record), user_id: userId };
      const { error } = await client.from('transactions').upsert(row, { onConflict: 'id', ignoreDuplicates: true }).abortSignal(signal);
      if (error) throw error;
      const result = await client.from('transactions').select('id,type,amount,category,date,account,note,card_id,account_id,installment_id,deleted_at').eq('user_id', userId).eq('id', op.recordId).abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data || [...transactionFields, 'account_id'].some(key => String(result.data[key] ?? '') !== String(row[key] ?? ''))) throw new Error('A transaction conflicts with a server record. Your local change was kept.');
      if (result.data.deleted_at) throw new Error('This transaction was deleted on another device. Your local change was kept.');
    } else if (op.kind === 'transaction-update') {
      const row = transactionPayload(op.record);
      const { error } = await client.from('transactions').update({ account: row.account, account_id: row.account_id }).eq('user_id', userId).eq('id', op.recordId).is('deleted_at', null).abortSignal(signal);
      if (error) throw error;
    } else if (op.kind === 'transaction-edit') {
      const row = transactionPayload(op.record);
      const previous = transactionPayload(op.previous);
      const changes = { ...row };
      delete changes.id;
      let query = client.from('transactions').update(changes).eq('user_id', userId).eq('id', op.recordId).is('deleted_at', null);
      for (const key of [...transactionFields.filter(key => key !== 'id'), 'account_id']) query = eqOrNull(query, key, previous[key]);
      const result = await query.select('id').abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) {
        const current = await client.from('transactions').select('id,type,amount,category,date,account,note,card_id,account_id,installment_id,deleted_at').eq('user_id', userId).eq('id', op.recordId).abortSignal(signal).maybeSingle();
        if (current.error) throw current.error;
        if (!current.data || current.data.deleted_at || [...transactionFields, 'account_id'].some(key => String(current.data[key] ?? '') !== String(row[key] ?? ''))) throw new Error('A transaction changed on another device. Your local edit was kept.');
      }
    } else if (op.kind === 'supplementary-create') {
      const record = op.record;
      const { error } = await client.rpc('record_supplementary_transaction', { p_id: record.id, p_card_id: record.card_id, p_amount: record.amount, p_category: record.category, p_date: record.date, p_note: record.note, p_account: record.account || '' }).abortSignal(signal);
      if (error) throw error;
    } else if (op.kind === 'card-create') {
      const row = { id: op.record.id, name: op.record.name, credit_limit: op.record.limit, user_id: userId };
      const { error } = await client.from('cards').upsert(row, { onConflict: 'id', ignoreDuplicates: true }).abortSignal(signal);
      if (error) throw error;
      const result = await client.from('cards').select('id,name,credit_limit,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data || result.data.deleted_at || result.data.name !== row.name || Number(result.data.credit_limit) !== row.credit_limit) throw new Error('A card conflicts with a server record. Your local card was kept.');
    } else if (op.kind === 'card-update') {
      const record = op.record;
      const changes = { name: record.name, credit_limit: record.limit, deleted_at: record.deletedAt || null };
      const result = await client.from('cards').update(changes).eq('user_id', userId).eq('id', record.id).eq('name', op.previous.name).eq('credit_limit', op.previous.limit).is('deleted_at', null).select('id').abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) {
        const current = await client.from('cards').select('name,credit_limit,deleted_at').eq('user_id', userId).eq('id', record.id).abortSignal(signal).maybeSingle();
        if (current.error) throw current.error;
        if (!current.data || current.data.name !== record.name || Number(current.data.credit_limit) !== record.limit || Boolean(current.data.deleted_at) !== Boolean(record.deletedAt)) throw new Error('A card changed on another device. Your local change was kept.');
      }
    } else if (op.kind === 'account-create') {
      const row = { ...accountPayload(op.record), user_id: userId };
      const { error } = await client.from('accounts').upsert(row, { onConflict: 'id', ignoreDuplicates: true }).abortSignal(signal);
      if (error) throw error;
      const result = await client.from('accounts').select('id,name,type,opening_balance,target_amount,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      const target = result.data?.target_amount == null ? null : Number(result.data.target_amount);
      if (!result.data || result.data.deleted_at || result.data.name !== row.name || result.data.type !== row.type || Number(result.data.opening_balance) !== row.opening_balance || target !== row.target_amount) throw new Error('An account conflicts with a server record. Your local account was kept.');
    } else if (op.kind === 'account-update') {
      const record = op.record;
      const changes = accountPayload(record);
      const previous = op.previous || {};
      let query = client.from('accounts').update({ name: changes.name, type: changes.type, opening_balance: changes.opening_balance, target_amount: changes.target_amount, deleted_at: changes.deleted_at })
        .eq('user_id', userId).eq('id', record.id).eq('name', previous.name).eq('type', previous.type).eq('opening_balance', previous.openingBalance).is('deleted_at', null);
      query = previous.target == null ? query.is('target_amount', null) : query.eq('target_amount', previous.target);
      const result = await query.select('id').abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) {
        const current = await client.from('accounts').select('name,type,opening_balance,target_amount,deleted_at').eq('user_id', userId).eq('id', record.id).abortSignal(signal).maybeSingle();
        if (current.error) throw current.error;
        const target = current.data?.target_amount == null ? null : Number(current.data.target_amount);
        if (!current.data || current.data.name !== changes.name || current.data.type !== changes.type || Number(current.data.opening_balance) !== changes.opening_balance || target !== changes.target_amount || Boolean(current.data.deleted_at) !== Boolean(changes.deleted_at)) throw new Error('An account changed on another device. Your local change was kept.');
      }
    } else if (op.kind === 'transfer-create') {
      const row = { ...transferPayload(op.record), user_id: userId };
      const { error } = await client.from('transfers').upsert(row, { onConflict: 'id', ignoreDuplicates: true }).abortSignal(signal);
      if (error) throw error;
      const result = await client.from('transfers').select('id,from_account_id,to_account_id,amount,date,note,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data || result.data.deleted_at || result.data.from_account_id !== row.from_account_id || result.data.to_account_id !== row.to_account_id || Number(result.data.amount) !== row.amount || result.data.date !== row.date || (result.data.note || '') !== row.note) throw new Error('A transfer conflicts with a server record. Your local transfer was kept.');
    } else if (op.kind === 'reminder-save') {
      const record = op.record;
      const { error } = await client.rpc('save_payment_reminder_v4', { p_id: record.id, p_title: record.title, p_due_date: record.dueDate, p_paid: record.paid, p_card_id: record.cardId || '', p_amount: record.amount || 0, p_send_at: record.sendAt || null, p_version: record.syncVersion, p_previous_version: op.previousVersion || null, p_deleted: Boolean(record.deleted), p_statement_closing_date: record.statementDate || null, p_supplementary_ids: (record.statementAllocations || []).filter(item => item.card === 'supplementary').map(item => item.transactionId), p_primary_ids: (record.statementAllocations || []).filter(item => item.card === 'primary').map(item => item.transactionId), p_repeat_day: Number(record.repeatDay) || 0, p_series_id: record.seriesId || null }).abortSignal(signal);
      if (error) throw error;
    } else if (op.kind === 'document-create') {
      const row = { ...documentPayload(op.record), user_id: userId };
      const { error } = await client.from('documents').upsert(row, { onConflict: 'id', ignoreDuplicates: true }).abortSignal(signal);
      if (error) throw error;
      const result = await client.from('documents').select('id,type,merchant,date,due_date,amount,currency,name').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data || Object.keys(documentPayload(op.record)).some(key => String(result.data[key]) !== String(row[key]))) throw new Error('A document conflicts with a server record. Your local document was kept.');
    } else if (op.kind === 'delete') {
      const { error } = await client.from('transactions').update({ deleted_at: new Date().toISOString() }).eq('user_id', userId).eq('id', op.recordId).is('deleted_at', null).abortSignal(signal);
      if (error) throw error;
    } else if (op.kind === 'transfer-delete') {
      const { error } = await client.from('transfers').update({ deleted_at: new Date().toISOString() }).eq('user_id', userId).eq('id', op.recordId).is('deleted_at', null).abortSignal(signal);
      if (error) throw error;
    } else if (op.kind === 'plan-create') {
      const expected = planPayload(op.record);
      const row = { ...expected, user_id: userId };
      const { error } = await client.from('recurring_plans').upsert(row, { onConflict: 'id', ignoreDuplicates: true }).abortSignal(signal);
      if (error) throw error;
      const result = await client.from('recurring_plans').select('id,kind,name,amount,category,account_id,card_id,frequency,day_one,day_two,weekday,start_date,end_date,next_date,send_time,auto_post,paused,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      const keys = Object.keys(expected).filter(key => key !== 'id' && key !== 'deleted_at');
      if (!result.data || result.data.deleted_at || keys.some(key => String(result.data[key] ?? '') !== String(expected[key] ?? ''))) throw new Error('A recurring plan conflicts with a server record. Your local plan was kept.');
    } else if (op.kind === 'plan-update') {
      const record = op.record;
      const expected = planPayload(record);
      const previous = op.previous || {};
      const changes = { ...expected };
      delete changes.id;
      let query = client.from('recurring_plans').update(changes).eq('user_id', userId).eq('id', record.id)
        .eq('kind', previous.kind).eq('name', previous.name).eq('amount', previous.amount).eq('category', previous.category)
        .eq('frequency', previous.frequency).eq('day_one', previous.dayOne || 0).eq('day_two', previous.dayTwo || 0)
        .eq('start_date', previous.startDate).eq('next_date', previous.nextDate).eq('send_time', previous.sendTime || '')
        .eq('auto_post', Boolean(previous.autoPost)).eq('paused', Boolean(previous.paused)).eq('card_id', previous.cardId || '');
      query = eqOrNull(query, 'account_id', previous.accountId || null);
      query = eqOrNull(query, 'weekday', previous.weekday ?? null);
      query = eqOrNull(query, 'end_date', previous.endDate || null);
      query = eqOrNull(query, 'deleted_at', previous.deletedAt || null);
      const result = await query.select('id').abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) {
        const current = await client.from('recurring_plans').select('id,kind,name,amount,category,account_id,card_id,frequency,day_one,day_two,weekday,start_date,end_date,next_date,send_time,auto_post,paused,deleted_at').eq('user_id', userId).eq('id', record.id).abortSignal(signal).maybeSingle();
        if (current.error) throw current.error;
        const keys = Object.keys(expected).filter(key => key !== 'id' && key !== 'deleted_at');
        if (!current.data || Boolean(current.data.deleted_at) !== Boolean(expected.deleted_at) || keys.some(key => String(current.data[key] ?? '') !== String(expected[key] ?? ''))) throw new Error('A recurring plan changed on another device. Your local plan was kept.');
      }
    } else if (op.kind === 'installment-create') {
      const row = { ...installmentPayload(op.record), user_id: userId };
      const { error } = await client.from('card_installments').upsert(row, { onConflict: 'id', ignoreDuplicates: true }).abortSignal(signal);
      if (error) throw error;
      const result = await client.from('card_installments').select('id,card_id,account_id,name,principal,months,total_interest,first_due_date,auto_post,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data || result.data.deleted_at || result.data.card_id !== row.card_id || String(result.data.account_id || '') !== String(row.account_id || '') || result.data.name !== row.name || Number(result.data.principal) !== row.principal || Number(result.data.months) !== row.months || Number(result.data.total_interest) !== row.total_interest || result.data.first_due_date !== row.first_due_date || Boolean(result.data.auto_post) !== row.auto_post) throw new Error('An installment conflicts with a server record. Your local plan was kept.');
    } else if (op.kind === 'installment-update') {
      const row = installmentPayload(op.record);
      const expected = op.expected ? installmentPayload(op.expected) : null;
      const changes = { name: row.name, account_id: row.account_id, auto_post: row.auto_post, deleted_at: row.deleted_at, updated_at: row.updated_at };
      let query = client.from('card_installments').update(changes).eq('user_id', userId).eq('id', row.id);
      if (expected) {
        query = query.eq('name', expected.name).eq('auto_post', Boolean(expected.auto_post));
        query = expected.account_id == null ? query.is('account_id', null) : query.eq('account_id', expected.account_id);
        query = expected.deleted_at == null ? query.is('deleted_at', null) : query.eq('deleted_at', expected.deleted_at);
      }
      const result = await query.select('id').abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) {
        const current = await client.from('card_installments').select('id,name,account_id,auto_post,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
        if (current.error) throw current.error;
        const same = current.data && current.data.name === row.name && String(current.data.account_id || '') === String(row.account_id || '') && Boolean(current.data.auto_post) === Boolean(row.auto_post) && Boolean(current.data.deleted_at) === Boolean(row.deleted_at);
        if (!same) throw new Error('An installment changed on another device. Your local plan was kept.');
      }
    } else if (op.kind === 'push-schedule') {
      const row = { id: op.recordId, user_id: userId, title: op.record.title, body: op.record.body, url: op.record.url || '/', send_at: op.record.sendAt };
      const { error } = await client.from('reminders').upsert(row, { onConflict: 'id' }).abortSignal(signal);
      if (error) throw error;
    } else if (op.kind === 'push-cancel') {
      const { error } = await client.from('reminders').delete().eq('user_id', userId).eq('id', op.recordId).abortSignal(signal);
      if (error) throw error;
    } else if (op.kind === 'reminder-repeat') {
      const { error } = await client.from('payment_reminders').update({ repeat_monthly: Boolean(op.monthly) }).eq('user_id', userId).eq('id', op.recordId).abortSignal(signal);
      if (error && error.code !== '42703' && !/repeat_monthly/.test(error.message || '')) throw error;
    } else if (op.kind === 'breakdown-create') {
      const row = { ...breakdownPayload(op.record), user_id: userId };
      const { error } = await client.from('expense_breakdowns').upsert(row, { onConflict: 'id', ignoreDuplicates: true }).abortSignal(signal);
      if (error) throw error;
      const result = await client.from('expense_breakdowns').select('id,name,currency,status,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data || result.data.deleted_at || result.data.name !== row.name || result.data.currency !== row.currency || result.data.status !== row.status) throw new Error('A breakdown conflicts with a server record. Your local breakdown was kept.');
    } else if (op.kind === 'breakdown-update') {
      const row = breakdownPayload(op.record);
      const changes = { name: row.name, currency: row.currency, status: row.status, updated_at: row.updated_at, deleted_at: row.deleted_at };
      const result = await client.from('expense_breakdowns').update(changes).eq('user_id', userId).eq('id', row.id).select('id').abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) {
        const current = await client.from('expense_breakdowns').select('id,name,currency,status,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
        if (current.error) throw current.error;
        if (!current.data || current.data.name !== row.name || current.data.currency !== row.currency || current.data.status !== row.status || Boolean(current.data.deleted_at) !== Boolean(row.deleted_at)) throw new Error('A breakdown changed on another device. Your local change was kept.');
      }
    } else if (op.kind === 'split-participant-create') {
      const row = { ...participantPayload(op.record), user_id: userId };
      const { error } = await client.from('breakdown_participants').upsert(row, { onConflict: 'id', ignoreDuplicates: true }).abortSignal(signal);
      if (error) throw error;
      const result = await client.from('breakdown_participants').select('id,breakdown_id,name,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data || result.data.deleted_at || result.data.breakdown_id !== row.breakdown_id || result.data.name !== row.name) throw new Error('A person conflicts with a server record. Your local change was kept.');
    } else if (op.kind === 'split-participant-update') {
      const row = participantPayload(op.record);
      const result = await client.from('breakdown_participants').update({ name: row.name, deleted_at: row.deleted_at }).eq('user_id', userId).eq('id', row.id).select('id').abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) {
        const current = await client.from('breakdown_participants').select('id,name,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
        if (current.error) throw current.error;
        if (!current.data || current.data.name !== row.name || Boolean(current.data.deleted_at) !== Boolean(row.deleted_at)) throw new Error('A person changed on another device. Your local change was kept.');
      }
    } else if (op.kind === 'split-expense-create') {
      const row = { ...breakdownExpensePayload(op.record), user_id: userId };
      const { error } = await client.from('breakdown_expenses').upsert(row, { onConflict: 'id', ignoreDuplicates: true }).abortSignal(signal);
      if (error) throw error;
      const result = await client.from('breakdown_expenses').select('id,breakdown_id,name,amount,payer_id,participant_ids,expense_date,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data || result.data.deleted_at || result.data.breakdown_id !== row.breakdown_id || result.data.name !== row.name || Number(result.data.amount) !== Number(row.amount) || result.data.payer_id !== row.payer_id || JSON.stringify(result.data.participant_ids || []) !== JSON.stringify(row.participant_ids) || result.data.expense_date !== row.expense_date) throw new Error('An expense conflicts with a server record. Your local expense was kept.');
    } else if (op.kind === 'split-expense-update') {
      const row = breakdownExpensePayload(op.record);
      const changes = { name: row.name, amount: row.amount, payer_id: row.payer_id, participant_ids: row.participant_ids, expense_date: row.expense_date, updated_at: row.updated_at, deleted_at: row.deleted_at };
      const result = await client.from('breakdown_expenses').update(changes).eq('user_id', userId).eq('id', row.id).select('id').abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) {
        const current = await client.from('breakdown_expenses').select('id,name,amount,payer_id,participant_ids,expense_date,deleted_at').eq('user_id', userId).eq('id', row.id).abortSignal(signal).maybeSingle();
        if (current.error) throw current.error;
        if (!current.data || current.data.name !== row.name || Number(current.data.amount) !== Number(row.amount) || current.data.payer_id !== row.payer_id || JSON.stringify(current.data.participant_ids || []) !== JSON.stringify(row.participant_ids) || current.data.expense_date !== row.expense_date || Boolean(current.data.deleted_at) !== Boolean(row.deleted_at)) throw new Error('An expense changed on another device. Your local change was kept.');
      }
    } else throw new Error('Unknown queued transaction operation.');
    await db.syncQueue.delete(op.seq);
  }
  if (signal.aborted) return;
  let cursor;
  do {
    let query = client.from('transactions').select('id,type,amount,category,date,account,note,card_id,account_id,installment_id,deleted_at').eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error) throw error;
    await db.transaction('rw', db.transactions, db.syncQueue, async () => {
      for (const record of data) {
        if (await db.syncQueue.where('recordId').equals(record.id).count()) continue;
        if (record.deleted_at) await db.transactions.delete(record.id);
        else await db.transactions.put(transactionPayload(record));
      }
    });
    cursor = data.length === 500 ? data[data.length - 1].id : null;
  } while (cursor && !signal.aborted);
  cursor = null;
  do {
    let query = client.from('cards').select('id,name,credit_limit,deleted_at').eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error) throw error;
    await db.transaction('rw', db.cards, db.syncQueue, async () => {
      for (const card of data) {
        if (await db.syncQueue.where('recordId').equals(card.id).count()) continue;
        await db.cards.put({ id: card.id, name: card.name, limit: Number(card.credit_limit), ...(card.deleted_at ? { deletedAt: card.deleted_at } : {}) });
      }
    });
    cursor = data.length === 500 ? data[data.length - 1].id : null;
  } while (cursor && !signal.aborted);
  cursor = null;
  do {
    let query = client.from('documents').select('id,type,merchant,date,due_date,amount,currency,name').eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error) throw error;
    await db.transaction('rw', db.documents, db.syncQueue, async () => {
      for (const document of data) {
        if (await db.syncQueue.where('recordId').equals(document.id).count()) continue;
        const existing = await db.documents.get(document.id);
        await db.documents.put({ ...existing, id: document.id, type: document.type, merchant: document.merchant, date: document.date, dueDate: document.due_date, amount: Number(document.amount), currency: document.currency, name: document.name });
      }
    });
    cursor = data.length === 500 ? data[data.length - 1].id : null;
  } while (cursor && !signal.aborted);
  cursor = null;
  let hasRepeatColumn = true;
  do {
    let query = client.from('payment_reminders').select(`id,title,due_date,paid,card_id,amount,send_at,version,deleted_at,statement_closing_date,repeat_day,series_id${hasRepeatColumn ? ',repeat_monthly' : ''}`).eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error && hasRepeatColumn) { hasRepeatColumn = false; continue; }
    if (error) throw error;
    await db.transaction('rw', db.reminders, db.syncQueue, async () => {
      for (const reminder of data) {
        if (await db.syncQueue.where('recordId').equals(reminder.id).count()) continue;
        const existing = await db.reminders.get(reminder.id);
        await db.reminders.put({ ...existing, id: reminder.id, title: reminder.title, dueDate: reminder.due_date, paid: reminder.paid, cardId: reminder.card_id, amount: Number(reminder.amount), sendAt: reminder.send_at ? new Date(reminder.send_at).toISOString() : '', syncVersion: reminder.version, repeatDay: Number(reminder.repeat_day) || 0, seriesId: reminder.series_id || '', repeatMonthly: hasRepeatColumn ? Boolean(reminder.repeat_monthly) : Boolean(existing?.repeatMonthly), previousDue: reminder.paid ? existing?.previousDue ?? null : null, ...(reminder.statement_closing_date ? { statementDate: reminder.statement_closing_date } : {}), ...(reminder.deleted_at ? { deleted: true } : {}) });
      }
    });
    cursor = data.length === 500 ? data[data.length - 1].id : null;
  } while (cursor && !signal.aborted);
  cursor = null;
  do {
    let query = client.from('accounts').select('id,name,type,opening_balance,target_amount,deleted_at').eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error) throw error;
    await db.transaction('rw', db.accounts, db.syncQueue, async () => {
      for (const account of data) {
        if (await db.syncQueue.where('recordId').equals(account.id).count()) continue;
        const existing = await db.accounts.get(account.id);
        await db.accounts.put({ ...existing, id: account.id, name: account.name, type: account.type, openingBalance: Number(account.opening_balance), target: account.target_amount == null ? null : Number(account.target_amount), ...(account.deleted_at ? { deletedAt: account.deleted_at } : {}) });
      }
    });
    cursor = data.length === 500 ? data[data.length - 1].id : null;
  } while (cursor && !signal.aborted);
  cursor = null;
  do {
    let query = client.from('transfers').select('id,from_account_id,to_account_id,amount,date,note,deleted_at').eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error) throw error;
    await db.transaction('rw', db.transfers, db.syncQueue, async () => {
      for (const transfer of data) {
        if (await db.syncQueue.where('recordId').equals(transfer.id).count()) continue;
        if (transfer.deleted_at) await db.transfers.delete(transfer.id);
        else await db.transfers.put({ id: transfer.id, fromAccountId: transfer.from_account_id, toAccountId: transfer.to_account_id, amount: Number(transfer.amount), date: transfer.date, note: transfer.note || '' });
      }
    });
    cursor = data.length === 500 ? data[data.length - 1].id : null;
  } while (cursor && !signal.aborted);
  cursor = null;
  do {
    let query = client.from('recurring_plans').select('id,kind,name,amount,category,account_id,card_id,frequency,day_one,day_two,weekday,start_date,end_date,next_date,send_time,auto_post,paused,deleted_at').eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error) throw error;
    await db.transaction('rw', db.recurringPlans, db.syncQueue, async () => {
      for (const plan of data) {
        if (await db.syncQueue.where('recordId').equals(plan.id).count()) continue;
        const existing = await db.recurringPlans.get(plan.id);
        await db.recurringPlans.put({ ...existing, id: plan.id, kind: plan.kind, name: plan.name, amount: Number(plan.amount), category: plan.category, accountId: plan.account_id || '', cardId: plan.card_id || '', frequency: plan.frequency, dayOne: Number(plan.day_one), dayTwo: Number(plan.day_two), weekday: plan.weekday == null ? null : Number(plan.weekday), startDate: plan.start_date, endDate: plan.end_date || '', nextDate: plan.next_date, sendTime: plan.send_time || '', autoPost: Boolean(plan.auto_post), paused: Boolean(plan.paused), ...(plan.deleted_at ? { deletedAt: plan.deleted_at } : {}) });
      }
    });
    cursor = data.length === 500 ? data[data.length - 1].id : null;
  } while (cursor && !signal.aborted);
  cursor = null;
  try {
    do {
      let query = client.from('card_installments').select('id,card_id,account_id,name,principal,months,total_interest,first_due_date,auto_post,created_at,updated_at,deleted_at').eq('user_id', userId).order('id').limit(500);
      if (cursor) query = query.gt('id', cursor);
      const { data, error } = await query.abortSignal(signal);
      if (error) { if (missingTable(error)) break; throw error; }
      await db.transaction('rw', db.installments, db.syncQueue, async () => {
        for (const row of data) {
          if (await db.syncQueue.where('recordId').equals(row.id).count()) continue;
          if (row.deleted_at) await db.installments.delete(row.id);
          else await db.installments.put(installmentFromRow(row));
        }
      });
      cursor = data.length === 500 ? data[data.length - 1].id : null;
    } while (cursor && !signal.aborted);
  } catch (error) {
    // Legacy test doubles and projects without the installment migration return no table.
    if (!missingTable(error) && !(error instanceof TypeError)) throw error;
  }
  try {
  cursor = null;
  do {
    let query = client.from('expense_breakdowns').select('id,name,currency,status,created_at,updated_at,deleted_at').eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error) { if (missingTable(error)) break; throw error; }
    await db.transaction('rw', db.breakdowns, db.syncQueue, async () => {
      for (const row of data) {
        if (await db.syncQueue.where('recordId').equals(row.id).count()) continue;
        if (row.deleted_at) await db.breakdowns.delete(row.id);
        else await db.breakdowns.put({ id: row.id, name: row.name, currency: row.currency || 'PHP', status: row.status || 'active', createdAt: row.created_at || '', updatedAt: row.updated_at || '', ...(row.deleted_at ? { deletedAt: row.deleted_at } : {}) });
      }
    });
    cursor = data.length === 500 ? data[data.length - 1].id : null;
  } while (cursor && !signal.aborted);
  cursor = null;
  do {
    let query = client.from('breakdown_participants').select('id,breakdown_id,name,created_at,deleted_at').eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error) { if (missingTable(error)) break; throw error; }
    await db.transaction('rw', db.splitParticipants, db.syncQueue, async () => {
      for (const row of data) {
        if (await db.syncQueue.where('recordId').equals(row.id).count()) continue;
        if (row.deleted_at) await db.splitParticipants.delete(row.id);
        else await db.splitParticipants.put({ id: row.id, breakdownId: row.breakdown_id, name: row.name, createdAt: row.created_at || '' });
      }
    });
    cursor = data.length === 500 ? data[data.length - 1].id : null;
  } while (cursor && !signal.aborted);
  cursor = null;
  do {
    let query = client.from('breakdown_expenses').select('id,breakdown_id,name,amount,payer_id,participant_ids,expense_date,created_at,updated_at,deleted_at').eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error) { if (missingTable(error)) break; throw error; }
    await db.transaction('rw', db.breakdownExpenses, db.syncQueue, async () => {
      for (const row of data) {
        if (await db.syncQueue.where('recordId').equals(row.id).count()) continue;
        if (row.deleted_at) await db.breakdownExpenses.delete(row.id);
        else await db.breakdownExpenses.put({ id: row.id, breakdownId: row.breakdown_id, name: row.name, amount: Number(row.amount), payerId: row.payer_id, participantIds: row.participant_ids || [], expenseDate: row.expense_date, createdAt: row.created_at || '', updatedAt: row.updated_at || '' });
      }
    });
    cursor = data.length === 500 ? data[data.length - 1].id : null;
  } while (cursor && !signal.aborted);
  const liveBreakdowns = new Set((await db.breakdowns.toArray()).filter(item => !item.deletedAt).map(item => item.id));
  await db.transaction('rw', db.splitParticipants, db.breakdownExpenses, db.syncQueue, async () => {
    for (const person of await db.splitParticipants.toArray()) {
      if (liveBreakdowns.has(person.breakdownId)) continue;
      if (await db.syncQueue.where('recordId').equals(person.id).count()) continue;
      await db.splitParticipants.delete(person.id);
    }
    for (const expense of await db.breakdownExpenses.toArray()) {
      if (liveBreakdowns.has(expense.breakdownId)) continue;
      if (await db.syncQueue.where('recordId').equals(expense.id).count()) continue;
      await db.breakdownExpenses.delete(expense.id);
    }
  });
  } catch {
    // Split tables may not be migrated yet or the request failed; local split changes stay queued.
  }
}

export function syncTransactions(db, userId, signal, client = supabase) {
  if (inFlight.has(db.name)) return inFlight.get(db.name);
  const promise = run(db, userId, signal, client).finally(() => inFlight.delete(db.name));
  inFlight.set(db.name, promise);
  return promise;
}
