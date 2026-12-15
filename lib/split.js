import { toCentavos } from './money.js';

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

export function shares(amount, participantIds = []) {
  const ids = [...new Set(participantIds)].sort();
  if (!(amount > 0) || !ids.length) return {};
  const base = Math.floor(amount / ids.length);
  const remainder = amount % ids.length;
  const result = {};
  ids.forEach((id, index) => { result[id] = base + (index < remainder ? 1 : 0); });
  return result;
}

export function total(expenses = []) {
  return expenses.filter(expense => !expense.deletedAt).reduce((sum, expense) => sum + Number(expense.amount), 0);
}

export function totals(participants = [], expenses = []) {
  const live = expenses.filter(expense => !expense.deletedAt);
  return participants.filter(participant => !participant.deletedAt).map(participant => {
    const paid = live.filter(expense => expense.payerId === participant.id).reduce((sum, expense) => sum + Number(expense.amount), 0);
    let share = 0;
    for (const expense of live) share += shares(Number(expense.amount), expense.participantIds || [])[participant.id] || 0;
    return { participantId: participant.id, paid, share, balance: paid - share };
  });
}

function sortedDescending(items) {
  return items.sort((left, right) => {
    if (left.amount === right.amount) return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    return right.amount - left.amount;
  });
}

export function settlements(list = []) {
  const debtors = sortedDescending(list.filter(item => item.balance < 0).map(item => ({ id: item.participantId, amount: -item.balance })));
  const creditors = sortedDescending(list.filter(item => item.balance > 0).map(item => ({ id: item.participantId, amount: item.balance })));
  const transfers = [];
  let debtorIndex = 0;
  let creditorIndex = 0;
  while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
    const pay = Math.min(debtors[debtorIndex].amount, creditors[creditorIndex].amount);
    if (pay > 0) transfers.push({ fromId: debtors[debtorIndex].id, toId: creditors[creditorIndex].id, amount: pay });
    debtors[debtorIndex].amount -= pay;
    creditors[creditorIndex].amount -= pay;
    if (debtors[debtorIndex].amount === 0) debtorIndex += 1;
    if (creditors[creditorIndex].amount === 0) creditorIndex += 1;
  }
  return transfers;
}

export function validateBreakdownName(name) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('Enter a name for this breakdown.');
  if (clean.length > 80) throw new Error('Keep the name to 80 characters or fewer.');
  return clean;
}

export function validateParticipantName(name, participants = [], excludeId = null) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('Enter a name.');
  if (clean.length > 80) throw new Error('Keep the name to 80 characters or fewer.');
  if (participants.some(participant => !participant.deletedAt && participant.id !== excludeId && participant.name.toLowerCase() === clean.toLowerCase())) {
    throw new Error(`${clean} is already in this breakdown.`);
  }
  return clean;
}

export function validateExpense(input, { breakdown, participants = [], allowArchived = false }) {
  if (!breakdown || breakdown.deletedAt) throw new Error('This breakdown is no longer available.');
  if (!allowArchived && breakdown.status === 'archived') throw new Error('Reopen this breakdown before adding expenses.');
  const clean = String(input?.name ?? '').trim();
  if (!clean) throw new Error('Enter an expense name.');
  if (clean.length > 80) throw new Error('Keep the name to 80 characters or fewer.');
  const amount = toCentavos(String(input?.amount ?? ''));
  const live = participants.filter(participant => !participant.deletedAt);
  const payerId = String(input?.payerId ?? '');
  if (!live.some(person => person.id === payerId)) throw new Error('Choose who paid.');
  const ids = [...new Set(input?.participantIds || [])].sort();
  if (!ids.length) throw new Error('Choose at least one person to split with.');
  if (!ids.every(id => live.some(person => person.id === id))) throw new Error('One of the selected people is no longer in this breakdown.');
  const date = String(input?.date ?? '');
  if (!datePattern.test(date)) throw new Error('Choose a date.');
  return { name: clean, amount, payerId, participantIds: ids, date };
}
