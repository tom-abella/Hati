import { toCentavos, toNonNegativeCentavos } from './money.js';

export const ACCOUNT_TYPES = { cash: 'Cash', ewallet: 'E-wallet', bank: 'Bank', savings: 'Savings' };
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

export function validateAccount(input) {
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('Enter an account name.');
  if (name.length > 80) throw new Error('Keep the account name to 80 characters or fewer.');
  const type = String(input?.type ?? '');
  if (!ACCOUNT_TYPES[type]) throw new Error('Choose an account type.');
  const openingBalance = toNonNegativeCentavos(input?.openingBalance);
  const targetText = String(input?.target ?? '').trim();
  const target = type === 'savings' && targetText ? toCentavos(targetText) : null;
  return { name, type, openingBalance, target };
}

export function validateTransfer(input) {
  const fromAccountId = String(input?.fromAccountId ?? '');
  const toAccountId = String(input?.toAccountId ?? '');
  if (!fromAccountId || !toAccountId) throw new Error('Choose both accounts.');
  if (fromAccountId === toAccountId) throw new Error('Choose two different accounts.');
  const date = String(input?.date ?? '');
  if (!datePattern.test(date)) throw new Error('Choose a transfer date.');
  const note = String(input?.note ?? '').trim();
  if (note.length > 250) throw new Error('Keep the note to 250 characters or fewer.');
  return { fromAccountId, toAccountId, amount: toCentavos(String(input?.amount ?? '')), date, note };
}

export function accountBalance(account, transactions = [], transfers = []) {
  let balance = Number(account.openingBalance || 0);
  for (const entry of transactions) {
    if (entry.account_id !== account.id) continue;
    // Card purchases don't touch accounts, but a card repayment (type 'card_payment') does.
    if (entry.card_id && entry.type !== 'card_payment') continue;
    if (entry.type === 'income') balance += Number(entry.amount);
    else if (entry.type === 'expense' || entry.type === 'card_payment') balance -= Number(entry.amount);
  }
  for (const transfer of transfers) {
    if (transfer.deletedAt) continue;
    if (transfer.fromAccountId === account.id) balance -= Number(transfer.amount);
    if (transfer.toAccountId === account.id) balance += Number(transfer.amount);
  }
  return balance;
}

export function totalBalance(accounts = [], transactions = [], transfers = []) {
  return accounts.filter(account => !account.deletedAt).reduce((sum, account) => sum + accountBalance(account, transactions, transfers), 0);
}

export function savingsProgress(account, balance) {
  if (account.type !== 'savings' || !account.target) return null;
  return { saved: balance, target: account.target, percent: Math.max(0, Math.min(100, Math.round((balance / account.target) * 100))) };
}
