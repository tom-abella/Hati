import { supabase } from './supabase.js';
import { planPayload, planSnapshot, samePlan } from './plans.js';

const transactionFields = ['id', 'type', 'amount', 'category', 'date', 'account', 'note', 'card_id'];
const accountFields = ['name', 'type', 'openingBalance', 'target'];
const inFlight = new Map();

export function transactionPayload(record) {
  return {
    ...Object.fromEntries(transactionFields.map(key => [key, record[key] ?? ''])),
    account_id: record.account_id || null,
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
  });
}

export async function setReminderPaid(db, id, paid, statementAllocations) {
  return updateReminder(db, id, { paid, ...(statementAllocations ? { statementAllocations } : {}) });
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
      const result = await client.from('transactions').select('id,type,amount,category,date,account,note,card_id,account_id,deleted_at').eq('user_id', userId).eq('id', op.recordId).abortSignal(signal).maybeSingle();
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
        const current = await client.from('transactions').select('id,type,amount,category,date,account,note,card_id,account_id,deleted_at').eq('user_id', userId).eq('id', op.recordId).abortSignal(signal).maybeSingle();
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
    } else if (op.kind === 'push-schedule') {
      const row = { id: op.recordId, user_id: userId, title: op.record.title, body: op.record.body, url: op.record.url || '/', send_at: op.record.sendAt };
      const { error } = await client.from('reminders').upsert(row, { onConflict: 'id' }).abortSignal(signal);
      if (error) throw error;
    } else if (op.kind === 'push-cancel') {
      const { error } = await client.from('reminders').delete().eq('user_id', userId).eq('id', op.recordId).abortSignal(signal);
      if (error) throw error;
    } else throw new Error('Unknown queued transaction operation.');
    await db.syncQueue.delete(op.seq);
  }
  if (signal.aborted) return;
  let cursor;
  do {
    let query = client.from('transactions').select('id,type,amount,category,date,account,note,card_id,account_id,deleted_at').eq('user_id', userId).order('id').limit(500);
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
  do {
    let query = client.from('payment_reminders').select('id,title,due_date,paid,card_id,amount,send_at,version,deleted_at,statement_closing_date,repeat_day,series_id').eq('user_id', userId).order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query.abortSignal(signal);
    if (error) throw error;
    await db.transaction('rw', db.reminders, db.syncQueue, async () => {
      for (const reminder of data) {
        if (await db.syncQueue.where('recordId').equals(reminder.id).count()) continue;
        await db.reminders.put({ id: reminder.id, title: reminder.title, dueDate: reminder.due_date, paid: reminder.paid, cardId: reminder.card_id, amount: Number(reminder.amount), sendAt: reminder.send_at ? new Date(reminder.send_at).toISOString() : '', syncVersion: reminder.version, repeatDay: Number(reminder.repeat_day) || 0, seriesId: reminder.series_id || '', ...(reminder.statement_closing_date ? { statementDate: reminder.statement_closing_date } : {}), ...(reminder.deleted_at ? { deleted: true } : {}) });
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
}

export function syncTransactions(db, userId, signal, client = supabase) {
  if (inFlight.has(db.name)) return inFlight.get(db.name);
  const promise = run(db, userId, signal, client).finally(() => inFlight.delete(db.name));
  inFlight.set(db.name, promise);
  return promise;
}
