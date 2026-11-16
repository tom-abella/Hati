import { toCentavos } from './money.js';
import { isDate, nextOnOrAfter } from './recurrence.js';

export const PLAN_KINDS = { bill: 'Bill', income: 'Salary' };
export const PLAN_FREQUENCIES = { monthly: 'Monthly', semimonthly: 'Twice a month', weekly: 'Weekly' };
export const PLAN_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const planFields = ['kind', 'name', 'amount', 'category', 'accountId', 'cardId', 'frequency', 'dayOne', 'dayTwo', 'weekday', 'startDate', 'endDate', 'nextDate', 'sendTime', 'autoPost', 'paused', 'deletedAt'];
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

export function planPayload(record) {
  return {
    id: record.id,
    kind: record.kind,
    name: record.name,
    amount: record.amount,
    category: record.category,
    account_id: record.accountId || null,
    card_id: record.cardId || '',
    frequency: record.frequency,
    day_one: record.dayOne || 0,
    day_two: record.dayTwo || 0,
    weekday: record.weekday ?? null,
    start_date: record.startDate,
    end_date: record.endDate || null,
    next_date: record.nextDate,
    send_time: record.sendTime || '',
    auto_post: Boolean(record.autoPost),
    paused: Boolean(record.paused),
    deleted_at: record.deletedAt || null,
  };
}

export function planSnapshot(record) {
  return Object.fromEntries(planFields.map(key => [key, record[key] ?? null]));
}

export function samePlan(left, right) {
  return planFields.every(key => {
    if (key === 'autoPost' || key === 'paused') return Boolean(left?.[key]) === Boolean(right?.[key]);
    return (left?.[key] ?? null) === (right?.[key] ?? null);
  });
}

export function validatePlan(input, { accounts = [], cards = [], today, current = null }) {
  const kind = String(input?.kind || '');
  if (!PLAN_KINDS[kind]) throw new Error('Choose a bill or salary plan.');
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('Enter a plan name.');
  if (name.length > 80) throw new Error('Keep the name to 80 characters or fewer.');
  const amount = toCentavos(String(input?.amount ?? ''));
  const category = String(input?.category ?? '').trim();
  if (!category) throw new Error('Enter a category.');
  if (category.length > 80) throw new Error('Keep the category to 80 characters or fewer.');
  const frequency = String(input?.frequency || '');
  if (!PLAN_FREQUENCIES[frequency]) throw new Error('Choose how often this repeats.');
  const startDate = String(input?.startDate || today || '');
  if (!isDate(startDate)) throw new Error('Choose a start date.');
  const endDate = String(input?.endDate || '');
  if (endDate && (!isDate(endDate) || endDate < startDate)) throw new Error('Choose an end date after the start date.');
  const dayOne = frequency === 'weekly' ? 1 : Number(input?.dayOne);
  if (frequency !== 'weekly' && (!Number.isInteger(dayOne) || dayOne < 1 || dayOne > 31)) throw new Error('Choose a day between 1 and 31.');
  const dayTwo = frequency === 'semimonthly' ? Number(input?.dayTwo) : 0;
  if (frequency === 'semimonthly' && (!Number.isInteger(dayTwo) || dayTwo < 1 || dayTwo > 31)) throw new Error('Choose a second day between 1 and 31.');
  const weekday = frequency === 'weekly' ? Number(input?.weekday) : null;
  if (frequency === 'weekly' && (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)) throw new Error('Choose a weekday.');
  const sendTime = String(input?.sendTime || '');
  if (sendTime && !timePattern.test(sendTime)) throw new Error('Enter a valid notification time.');

  const accountId = String(input?.accountId || '');
  const cardId = String(input?.cardId || '');
  const account = accounts.find(item => item.id === accountId && !item.deletedAt);
  const card = cards.find(item => item.id === cardId && !item.deletedAt);
  if (kind === 'income') {
    if (cardId) throw new Error('Salary cannot be posted to a credit card.');
    if (!account) throw new Error('Choose an account for this salary.');
  } else {
    if (Boolean(accountId) === Boolean(cardId)) throw new Error('Choose either an account or a credit card.');
    if (accountId && !account) throw new Error('Select a valid account.');
    if (cardId && !card) throw new Error('Select a valid credit card.');
  }

  const schedule = { kind, frequency, dayOne, dayTwo, weekday, startDate, endDate };
  const changed = !current || current.kind !== kind || current.frequency !== frequency || current.dayOne !== dayOne || current.dayTwo !== dayTwo || current.weekday !== weekday || current.startDate !== startDate || (current.endDate || '') !== endDate;
  let nextDate = current?.nextDate;
  if (!current || changed || !nextDate) {
    const floor = today && startDate < today ? today : startDate;
    nextDate = nextOnOrAfter(schedule, floor);
    if (!nextDate) throw new Error('That schedule has no upcoming date.');
  }

  return { kind, name, amount, category, accountId: account?.id || '', cardId: card?.id || '', frequency, dayOne, dayTwo, weekday, startDate, endDate, nextDate, sendTime, autoPost: kind === 'income' ? Boolean(input?.autoPost) : false };
}
