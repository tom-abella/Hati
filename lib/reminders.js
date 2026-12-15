export function paymentStatus(reminder, today) {
  if (reminder.paid) return 'Paid';
  if (reminder.dueDate < today) return 'Overdue';
  if (reminder.dueDate === today) return 'Due today';
  return 'Upcoming';
}

export function reminderSendAt(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Enter a valid date and notification time.');
  const value = new Date(`${date}T${time}:00+08:00`);
  if (Number.isNaN(value.getTime()) || new Date(value.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 16) !== `${date}T${time}`) throw new Error('Enter a valid date and notification time.');
  return value.toISOString();
}

const pad = value => String(value).padStart(2, '0');

export function nextMonthlyDate(day, fromDate) {
  const repeatDay = Number(day);
  if (!Number.isInteger(repeatDay) || repeatDay < 1 || repeatDay > 31) throw new Error('Choose a day between 1 and 31.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fromDate))) throw new Error('Enter a valid reminder date.');
  const [year, month] = fromDate.split('-').map(Number);
  for (let index = 0; index < 24; index++) {
    const cursor = new Date(Date.UTC(year, month - 1 + index, 1));
    const cursorYear = cursor.getUTCFullYear();
    const cursorMonth = cursor.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(cursorYear, cursorMonth, 0)).getUTCDate();
    const candidate = `${cursorYear}-${pad(cursorMonth)}-${pad(Math.min(repeatDay, lastDay))}`;
    if (candidate >= fromDate) return candidate;
  }
  return null;
}

export function manilaTime(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value));
}

export function addMonths(value, months) {
  const parts = String(value || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return value;
  const [year, month, day] = parts;
  const shifted = new Date(Date.UTC(year, month - 1 + months, 1));
  const targetYear = shifted.getUTCFullYear();
  const targetMonth = shifted.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  return `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

export function reminderSendAtForDate(date, existingSendAt) {
  if (!existingSendAt) return existingSendAt;
  return reminderSendAt(date, manilaTime(existingSendAt));
}

function monthsBetween(fromMonth, toMonth) {
  const [fromYear, from] = String(fromMonth).split('-').map(Number);
  const [toYear, to] = String(toMonth).split('-').map(Number);
  return (toYear - fromYear) * 12 + (to - from);
}

// Mirrors the iOS rolloverMonthlyReminders behavior: a paid monthly reminder resets
// to unpaid once its due month arrives (or has passed), moving due/send/statement dates.
export function monthlyRollover(reminder, month) {
  if (!reminder || reminder.deleted || !reminder.paid || !reminder.repeatMonthly) return null;
  const dueMonth = String(reminder.dueDate || '').slice(0, 7);
  if (!dueMonth || dueMonth > month) return null;
  const monthsAdvanced = Math.max(0, monthsBetween(dueMonth, month));
  const dueDate = monthsAdvanced > 0 ? addMonths(reminder.dueDate, monthsAdvanced) : reminder.dueDate;
  const changes = { paid: false, dueDate, previousDue: null };
  if (reminder.statementDate) changes.statementDate = addMonths(reminder.statementDate, monthsAdvanced + 1);
  if (reminder.sendAt) changes.sendAt = reminderSendAtForDate(dueDate, reminder.sendAt);
  return changes;
}
