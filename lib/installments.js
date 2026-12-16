import { addMonths } from './reminders.js';
import { money, toCentavos, toNonNegativeCentavos } from './money.js';

const NAMESPACE = 'b9d0d0f2-7a6f-5f0e-9a1e-6d3c0b2a4f11';
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function hexBytes(uuid) {
  const hex = uuid.replaceAll('-', '');
  const bytes = new Uint8Array(16);
  for (let index = 0; index < 16; index++) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

function rotl(value, bits) {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

// Synchronous SHA-1 so deterministic UUIDs can be used during React render.
function sha1(input) {
  const paddedLength = (((input.length + 8) >> 6) + 1) << 6;
  const padded = new Uint8Array(paddedLength);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = input.length * 8;
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const words = new Uint32Array(80);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index++) words[index] = view.getUint32(offset + index * 4, false);
    for (let index = 16; index < 80; index++) words[index] = rotl(words[index - 3] ^ words[index - 8] ^ words[index - 14] ^ words[index - 16], 1);
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let index = 0; index < 80; index++) {
      let f;
      let k;
      if (index < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (index < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (index < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const temp = (rotl(a, 5) + f + e + k + words[index]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  [h0, h1, h2, h3, h4].forEach((hash, index) => {
    out[index * 4] = (hash >>> 24) & 0xff;
    out[index * 4 + 1] = (hash >>> 16) & 0xff;
    out[index * 4 + 2] = (hash >>> 8) & 0xff;
    out[index * 4 + 3] = hash & 0xff;
  });
  return out;
}

function uuidV5(name) {
  const namespace = hexBytes(NAMESPACE);
  const text = new TextEncoder().encode(String(name));
  const input = new Uint8Array(namespace.length + text.length);
  input.set(namespace);
  input.set(text, namespace.length);
  const digest = sha1(input).slice(0, 16);
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function installmentPaymentId(planId, period) {
  return uuidV5(`installment:${planId}:${period}:pay`);
}

export function installmentInterestId(planId, period) {
  return uuidV5(`installment:${planId}:${period}:int`);
}

export function installmentPeriods(plan) {
  const months = Math.max(1, Number(plan.months) || 1);
  const principal = Number(plan.principal) || 0;
  const interest = Number(plan.totalInterest ?? plan.total_interest) || 0;
  const firstDueDate = plan.firstDueDate ?? plan.first_due_date;
  const principalBase = Math.floor(principal / months);
  const principalRemainder = principal % months;
  const interestBase = Math.floor(interest / months);
  const interestRemainder = interest % months;
  return Array.from({ length: months }, (_, index) => {
    const principalShare = principalBase + (index < principalRemainder ? 1 : 0);
    const interestShare = interestBase + (index < interestRemainder ? 1 : 0);
    return {
      index,
      dueDate: addMonths(firstDueDate, index),
      principal: principalShare,
      interest: interestShare,
      total: principalShare + interestShare,
    };
  });
}

export function isInstallmentPaid(plan, period, transactions = []) {
  const id = installmentPaymentId(plan.id, period.index);
  return transactions.some(entry => entry.id === id && !entry.deleted_at);
}

export function installmentPaidCount(plan, transactions = []) {
  return installmentPeriods(plan).filter(period => isInstallmentPaid(plan, period, transactions)).length;
}

export function installmentNextPeriod(plan, transactions = []) {
  return installmentPeriods(plan).find(period => !isInstallmentPaid(plan, period, transactions)) || null;
}

export function installmentRemainingPrincipal(plan, transactions = []) {
  return installmentPeriods(plan)
    .filter(period => !isInstallmentPaid(plan, period, transactions))
    .reduce((sum, period) => sum + period.principal, 0);
}

export function installmentIsCompleted(plan, transactions = []) {
  return installmentNextPeriod(plan, transactions) === null;
}

export function installmentMonthlyAmount(plan) {
  return installmentPeriods(plan)[0]?.total || 0;
}

export function installmentTotalInterest(principal, months, monthlyRatePercent) {
  if (principal <= 0 || months <= 0 || monthlyRatePercent <= 0) return 0;
  return Math.round((principal * monthlyRatePercent) / 100 * months);
}

/// Allocates an entered amount across a plan's next unpaid periods (oldest first).
/// Returns the periods covered and any leftover centavos to record as a plain repayment.
export function installmentAllocation(plan, transactions, amountCentavos) {
  const amount = Number(amountCentavos);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter an amount greater than zero.');
  if (plan.deletedAt) throw new Error('This installment was cancelled.');
  const unpaid = installmentPeriods(plan).filter(period => !isInstallmentPaid(plan, period, transactions));
  if (!unpaid.length) throw new Error('All installments on this plan are already paid.');
  const first = unpaid[0];
  if (amount < first.total) throw new Error(`Enter at least ${money(first.total)} to pay installment ${first.index + 1} of ${plan.months}.`);
  const periods = [];
  let remainder = amount;
  for (const period of unpaid) {
    if (remainder < period.total) break;
    periods.push(period);
    remainder -= period.total;
  }
  return { periods, remainder };
}

export function validateInstallmentInput(input, { cards = [], accounts = [] } = {}) {
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('Enter an installment name.');
  if (name.length > 80) throw new Error('Keep the installment name to 80 characters or fewer.');
  const card = cards.find(card => card.id === input?.cardId && !card.deletedAt);
  if (!card) throw new Error('Choose a credit card.');
  const account = accounts.find(account => account.id === input?.accountId && !account.deletedAt);
  if (!account) throw new Error('Choose a funding account.');
  const principal = toCentavos(String(input?.principal ?? '').trim());
  const months = Number(input?.months);
  if (!Number.isInteger(months) || months < 1 || months > 120) throw new Error('Choose 1 to 120 months.');
  const interestMode = String(input?.interestMode || 'none');
  let totalInterest = 0;
  if (interestMode === 'monthly') {
    const rate = Number(input?.monthlyRate ?? '');
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('Enter a monthly interest rate between 0 and 100.');
    totalInterest = installmentTotalInterest(principal, months, rate);
  } else if (interestMode === 'total') {
    const text = String(input?.totalInterest ?? '').trim();
    totalInterest = text ? toNonNegativeCentavos(text) : 0;
  } else if (interestMode !== 'none') {
    throw new Error('Choose an interest option.');
  }
  const firstDueDate = String(input?.firstDueDate ?? '');
  const dueDate = new Date(`${firstDueDate}T00:00:00Z`);
  if (!datePattern.test(firstDueDate) || Number.isNaN(dueDate.getTime()) || dueDate.toISOString().slice(0, 10) !== firstDueDate) throw new Error('Choose a first due date.');
  return {
    name,
    cardId: card.id,
    accountId: account.id,
    principal,
    months,
    totalInterest,
    firstDueDate,
    autoPost: Boolean(input?.autoPost),
  };
}

export function installmentPayload(record) {
  return {
    id: record.id,
    card_id: record.cardId,
    account_id: record.accountId || null,
    name: record.name,
    principal: Number(record.principal),
    months: Number(record.months),
    total_interest: Number(record.totalInterest || 0),
    first_due_date: record.firstDueDate,
    auto_post: Boolean(record.autoPost),
    created_at: record.createdAt || new Date().toISOString(),
    updated_at: record.updatedAt || record.createdAt || new Date().toISOString(),
    deleted_at: record.deletedAt || null,
  };
}

export function installmentFromRow(row) {
  return {
    id: row.id,
    cardId: row.card_id,
    accountId: row.account_id || '',
    name: row.name,
    principal: Number(row.principal),
    months: Number(row.months),
    totalInterest: Number(row.total_interest || 0),
    firstDueDate: row.first_due_date,
    autoPost: Boolean(row.auto_post),
    createdAt: row.created_at || '',
    updatedAt: row.updated_at || '',
    ...(row.deleted_at ? { deletedAt: row.deleted_at } : {}),
  };
}
