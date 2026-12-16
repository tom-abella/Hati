import { test } from 'node:test';
import assert from 'node:assert/strict';
import { money, moneyHidden, setMoneyHidden } from '../lib/money.js';

test('in-app eye toggle masks all money formatting until shown again', () => {
  try {
    setMoneyHidden(false);
    assert.equal(money(123456), '₱1,234.56');
    assert.equal(moneyHidden(), false);
    setMoneyHidden(true);
    assert.equal(moneyHidden(), true);
    assert.equal(money(123456), '₱••••');
    assert.equal(money(0), '₱••••');
    setMoneyHidden(false);
    assert.equal(money(123456), '₱1,234.56');
  } finally {
    setMoneyHidden(false);
  }
});
