import Dexie from 'dexie';
import { transactionPayload } from './sync.js';

function guessAccountType(name) {
  const text = name.toLowerCase();
  if (text.includes('saving')) return 'savings';
  if (/maya|gcash|grab ?pay|shopee ?pay|wallet|paymaya/.test(text)) return 'ewallet';
  if (/bank|bpi|bdo|metrobank|unionbank|maribank|landbank|security bank|rcbc|chinabank/.test(text)) return 'bank';
  return 'cash';
}

export function accountDb(userId) {
  const db = new Dexie(`hati-account-${userId}`);
  db.version(1).stores({ transactions: 'id,date,type,category' });
  db.version(2).stores({ reminders: 'id,dueDate,paid' });
  db.version(3).stores({ imageDrafts: 'id,createdAt', documents: 'id,type,date,dueDate' });
  db.version(4).stores({ syncQueue: '++seq,recordId', syncMeta: 'key' }).upgrade(async tx => {
    const entries = await tx.table('transactions').toArray();
    await tx.table('syncQueue').bulkAdd(entries.map(record => ({ recordId: record.id, kind: 'create', record })));
  });
  db.version(5).stores({ cards: 'id' });
  db.version(6).stores({}).upgrade(async tx => {
    const cards = await tx.table('cards').toArray();
    await tx.table('syncQueue').bulkAdd(cards.map(record => ({ recordId: record.id, kind: 'card-create', record })));
  });
  db.version(7).stores({}).upgrade(async tx => {
    const documents = await tx.table('documents').toArray();
    await tx.table('syncQueue').bulkAdd(documents.map(({ image, ...record }) => ({ recordId: record.id, kind: 'document-create', record })));
  });
  db.version(8).stores({}).upgrade(async tx => {
    const reminders = await tx.table('reminders').toArray();
    for (const reminder of reminders) {
      const record = { ...reminder, syncVersion: crypto.randomUUID() };
      await tx.table('reminders').put(record);
      await tx.table('syncQueue').add({ recordId: record.id, kind: 'reminder-save', record, previousVersion: null });
    }
  });
  db.version(9).stores({ sharedCache: 'key' });
  db.version(10).stores({ transactions: 'id,date,type,category,account_id', accounts: 'id', transfers: 'id,date' }).upgrade(async tx => {
    const transactions = await tx.table('transactions').toArray();
    const existing = new Map((await tx.table('accounts').toArray()).map(account => [account.name.toLowerCase(), account]));
    const groups = new Map();
    for (const entry of transactions) {
      const name = String(entry.account || '').trim().slice(0, 80);
      if (!name) continue;
      const key = name.toLowerCase();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ entry, name });
    }
    const operations = [];
    for (const [key, items] of groups) {
      let account = existing.get(key);
      if (!account) {
        const name = items.find(item => /^[A-Z]/.test(item.name))?.name || items[0].name;
        account = { id: crypto.randomUUID(), name, type: guessAccountType(name), openingBalance: 0, target: null, imported: true };
        await tx.table('accounts').add(account);
        existing.set(key, account);
        operations.push({ recordId: account.id, kind: 'account-create', record: account });
      }
      for (const { entry } of items) {
        if (entry.account_id === account.id) continue;
        const record = { ...entry, account_id: account.id };
        await tx.table('transactions').put(record);
        operations.push({ recordId: record.id, kind: 'transaction-update', record: transactionPayload(record) });
      }
    }
    if (operations.length) await tx.table('syncQueue').bulkAdd(operations);
  });
  db.version(11).stores({ recurringPlans: 'id,kind,nextDate' });
  db.version(12).stores({ breakdowns: 'id,status,createdAt', splitParticipants: 'id,breakdownId', breakdownExpenses: 'id,breakdownId,expenseDate' });
  db.version(13).stores({ installments: 'id,cardId,accountId' });
  return db;
}

export const previewDb = new Dexie('hati-local-preview');
previewDb.version(1).stores({ transactions: 'id,date,type,category' });
