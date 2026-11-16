import { accountBalance } from './accounts.js';

export function monthKeys(endMonth, count = 6) {
  if (!/^\d{4}-\d{2}$/.test(String(endMonth))) return [];
  const [year, month] = endMonth.split('-').map(Number);
  const keys = [];
  for (let index = count - 1; index >= 0; index--) {
    const date = new Date(Date.UTC(year, month - 1 - index, 1));
    keys.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

export function monthLabel(key) {
  if (!/^\d{4}-\d{2}$/.test(String(key))) return '';
  return new Intl.DateTimeFormat('en-PH', { month: 'short', timeZone: 'UTC' }).format(new Date(`${key}-01T00:00:00Z`));
}

export function monthTitle(key) {
  if (!/^\d{4}-\d{2}$/.test(String(key))) return '';
  return new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${key}-01T00:00:00Z`));
}

export function monthlySeries(transactions, endMonth, count = 6) {
  const rows = new Map(monthKeys(endMonth, count).map(key => [key, { month: key, label: monthLabel(key), title: monthTitle(key), income: 0, expenses: 0, net: 0 }]));
  for (const entry of transactions) {
    const row = rows.get(String(entry.date || '').slice(0, 7));
    if (!row) continue;
    if (entry.type === 'income') row.income += Number(entry.amount) || 0;
    else if (entry.type === 'expense') row.expenses += Number(entry.amount) || 0;
  }
  for (const row of rows.values()) row.net = row.income - row.expenses;
  return [...rows.values()];
}

export function categoryTotals(transactions, limit = 8) {
  const groups = new Map();
  for (const entry of transactions) {
    if (entry.type !== 'expense') continue;
    const name = String(entry.category || '').trim() || 'Uncategorized';
    const key = name.toLowerCase();
    const group = groups.get(key) || { name, amount: 0 };
    group.amount += Number(entry.amount) || 0;
    groups.set(key, group);
  }
  const total = [...groups.values()].reduce((sum, group) => sum + group.amount, 0);
  const sorted = [...groups.values()].sort((left, right) => right.amount - left.amount);
  const categories = sorted.slice(0, limit);
  const rest = sorted.slice(limit);
  if (rest.length) categories.push({ name: 'Other', amount: rest.reduce((sum, group) => sum + group.amount, 0) });
  return { total, categories: categories.map(group => ({ ...group, percent: total ? (group.amount / total) * 100 : 0 })) };
}

export function accountDistribution(accounts, transactions, transfers) {
  const rows = accounts.filter(account => !account.deletedAt).map(account => ({ id: account.id, name: account.name, type: account.type, balance: accountBalance(account, transactions, transfers) }));
  const total = rows.reduce((sum, row) => sum + row.balance, 0);
  const positive = rows.reduce((sum, row) => sum + Math.max(0, row.balance), 0);
  return { total, rows: rows.sort((left, right) => right.balance - left.balance).map(row => ({ ...row, percent: positive ? (Math.max(0, row.balance) / positive) * 100 : 0 })) };
}

export function savingsRate(income, expenses) {
  return income > 0 ? Math.round(((income - expenses) / income) * 100) : 0;
}

function csvValue(value) {
  return `"${String(value ?? '').replace(/^[\s]*[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`;
}

export function reportCsv(series, categories) {
  const rows = [
    ['Month', 'Income (PHP)', 'Expenses (PHP)', 'Net (PHP)'],
    ...series.map(row => [row.title, (row.income / 100).toFixed(2), (row.expenses / 100).toFixed(2), (row.net / 100).toFixed(2)]),
    [],
    ['Category', 'Amount (PHP)', 'Share (%)'],
    ...categories.map(row => [row.name, (row.amount / 100).toFixed(2), row.percent.toFixed(1)]),
  ];
  return rows.map(row => row.map(csvValue).join(',')).join('\r\n');
}
