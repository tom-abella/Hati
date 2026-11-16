const NAMESPACE = 'b9d0d0f2-7a6f-5f0e-9a1e-6d3c0b2a4f11';
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function isDate(value) {
  return datePattern.test(String(value));
}

export function addDays(value, days) {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function lastDayOfMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function monthlyDates(plan, year, month) {
  const last = lastDayOfMonth(year, month);
  const days = [Number(plan.dayOne)];
  if (plan.frequency === 'semimonthly' && Number(plan.dayTwo) > 0) days.push(Number(plan.dayTwo));
  return [...new Set(days.filter(day => day >= 1 && day <= 31).map(day => Math.min(day, last)))].sort((left, right) => left - right).map(day => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
}

function withinEnd(date, endDate) {
  return !endDate || date <= endDate;
}

export function nextOnOrAfter(plan, fromDate) {
  if (!isDate(fromDate) || !isDate(plan.startDate)) return null;
  const floor = fromDate < plan.startDate ? plan.startDate : fromDate;
  if (plan.frequency === 'weekly') {
    const weekday = Number(plan.weekday ?? 0);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return null;
    const date = new Date(`${floor}T00:00:00Z`);
    const diff = (weekday - date.getUTCDay() + 7) % 7;
    const candidate = addDays(floor, diff);
    return withinEnd(candidate, plan.endDate) ? candidate : null;
  }
  const [year, month] = floor.slice(0, 7).split('-').map(Number);
  for (let index = 0; index < 60; index++) {
    const date = new Date(Date.UTC(year, month - 1 + index, 1));
    const candidate = monthlyDates(plan, date.getUTCFullYear(), date.getUTCMonth() + 1).find(value => value >= floor && value >= plan.startDate);
    if (candidate) return withinEnd(candidate, plan.endDate) ? candidate : null;
  }
  return null;
}

export function dueOccurrences(plan, throughDate, limit = 12) {
  const dates = [];
  let cursor = plan.nextDate;
  if (!cursor || (plan.endDate && cursor > plan.endDate)) return dates;
  while (cursor && cursor <= throughDate && dates.length < limit) {
    dates.push(cursor);
    const next = nextOnOrAfter(plan, addDays(cursor, 1));
    if (!next || next <= cursor) break;
    cursor = next;
  }
  return dates;
}

export function forecastOccurrences(plan, fromDate, throughDate, limit = 60) {
  const dates = [];
  let cursor = nextOnOrAfter(plan, plan.nextDate > fromDate ? plan.nextDate : fromDate);
  while (cursor && cursor <= throughDate && dates.length < limit) {
    dates.push(cursor);
    const next = nextOnOrAfter(plan, addDays(cursor, 1));
    if (!next || next <= cursor) break;
    cursor = next;
  }
  return dates;
}

export function scheduleLabel(plan) {
  if (plan.frequency === 'weekly') return `Every ${WEEKDAYS[Number(plan.weekday)] || 'week'}`;
  const first = Number(plan.dayOne) === 31 ? 'last day' : String(plan.dayOne);
  if (plan.frequency === 'semimonthly') {
    const second = Number(plan.dayTwo) === 31 ? 'last day' : String(plan.dayTwo);
    return `Every ${first} and ${second}`;
  }
  return `Every ${first}`;
}

function uuidToBytes(uuid) {
  const hex = uuid.replaceAll('-', '');
  const bytes = new Uint8Array(16);
  for (let index = 0; index < 16; index++) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

function bytesToUuid(bytes) {
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function occurrenceId(value) {
  const bytes = new Uint8Array([...uuidToBytes(NAMESPACE), ...new TextEncoder().encode(String(value))]);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  return bytesToUuid(hash.slice(0, 16));
}
