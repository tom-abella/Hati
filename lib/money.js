import { z } from 'zod';

const amountPattern = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/;
const amountMessage = 'Enter a valid amount with up to two decimal places.';

export const amountSchema = z.string().trim().regex(amountPattern, amountMessage).refine(value => Number(value) > 0, 'Amount must be greater than zero.');
export const balanceSchema = z.string().trim().regex(amountPattern, amountMessage);

function toCentavosFrom(valid) {
  const [pesos, decimals = ''] = valid.split('.');
  return Number(pesos) * 100 + Number(decimals.padEnd(2, '0'));
}

export function toCentavos(value) {
  return toCentavosFrom(amountSchema.parse(value));
}

export function toNonNegativeCentavos(value) {
  const text = String(value ?? '').trim();
  if (!text) return 0;
  return toCentavosFrom(balanceSchema.parse(text));
}

let hidden = false;

export function setMoneyHidden(value) {
  hidden = Boolean(value);
}

export function moneyHidden() {
  return hidden;
}

export function money(value) {
  if (hidden) return '₱••••';
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(value / 100);
}
