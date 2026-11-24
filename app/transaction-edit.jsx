'use client';

import { useState } from 'react';
import { toCentavos } from '@/lib/money';

export default function TransactionEdit({ entry, accounts, onSave, onCancel }) {
  const [type, setType] = useState(entry.type);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const isCard = Boolean(entry.card_id);

  async function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const category = String(data.get('category')).trim();
      if (!category) throw new Error('Enter a category.');
      const accountId = String(data.get('account_id') || '');
      const account = accounts.find(item => item.id === accountId && !item.deletedAt);
      if (!isCard && !account) throw new Error('Select an active account.');
      const changes = isCard ? { category, note: String(data.get('note')).trim() } : {
        type, amount: toCentavos(String(data.get('amount'))), category,
        date: data.get('date'), account: account.name, account_id: account.id,
        card_id: '', note: String(data.get('note')).trim(),
      };
      setSaving(true);
      await onSave(entry.id, changes);
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not save this transaction.'); }
    finally { setSaving(false); }
  }

  return <section className="panel transaction-edit" aria-labelledby="transaction-edit-title">
    <span className="eyebrow">YOUR ACTIVITY</span><h2 id="transaction-edit-title">Edit transaction</h2>
    <p>{isCard ? 'For card purchases, you can edit the category and note here. Amount, date and card are locked to protect statement payments.' : 'Update the details of this transaction.'}</p>
    <form onSubmit={submit}>
      {!isCard && <><div className="row"><label>Type<select name="type" value={type} onChange={event => setType(event.target.value)}><option value="expense">Expense</option><option value="income">Income</option></select></label><label>Amount (PHP)<input name="amount" type="text" inputMode="decimal" defaultValue={(entry.amount / 100).toFixed(2)} required /></label></div>
      <label>Date<input name="date" type="date" defaultValue={entry.date} required /></label>
      <label>Account<select name="account_id" defaultValue={entry.account_id || ''} required><option value="" disabled>Choose an account</option>{accounts.filter(account => !account.deletedAt).map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label></>}
      <label>Category<input name="category" maxLength="80" defaultValue={entry.category} required /></label>
      <label>Note <span className="optional">(optional)</span><input name="note" maxLength="250" defaultValue={entry.note || ''} /></label>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="auth-actions"><button disabled={saving} type="submit">Save changes</button><button disabled={saving} type="button" className="secondary" onClick={onCancel}>Cancel</button></div>
    </form>
  </section>;
}
