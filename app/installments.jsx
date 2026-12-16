'use client';

import { useState } from 'react';
import { money } from '@/lib/money';
import {
  installmentIsCompleted,
  installmentMonthlyAmount,
  installmentNextPeriod,
  installmentPaidCount,
  installmentRemainingPrincipal,
  manilaToday,
  validateInstallmentInput,
} from '@/lib/installments';
import { addInstallmentPlan, cancelInstallmentPlan, payInstallmentPeriod, updateInstallmentPlan } from '@/lib/sync';

function ActionsMenu({ label, children }) {
  return <details className="actions-menu" onClick={event => { if (event.target.closest('button')) event.currentTarget.open = false; }}><summary aria-label={label} title={label}>⋯</summary><div className="actions-menu-items">{children}</div></details>;
}

export default function Installments({ db, cards, accounts, entries, installments, onSignIn }) {
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [interestMode, setInterestMode] = useState('none');
  const activeCards = cards.filter(card => !card.deletedAt);
  const activeAccounts = accounts.filter(account => !account.deletedAt);
  const plans = (installments || []).filter(plan => !plan.deletedAt).sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')));

  async function add(event) {
    event.preventDefault();
    if (!db) { onSignIn(); return; }
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      const fields = validateInstallmentInput({
        name: data.get('name'),
        cardId: data.get('cardId'),
        accountId: data.get('accountId'),
        principal: data.get('principal'),
        months: data.get('months'),
        interestMode,
        monthlyRate: data.get('monthlyRate'),
        totalInterest: data.get('totalInterest'),
        firstDueDate: data.get('firstDueDate'),
        autoPost: data.get('autoPost') === 'on',
      }, { cards, accounts });
      await addInstallmentPlan(db, fields, manilaToday());
      form.reset();
      setInterestMode('none');
      setError('');
    } catch (err) { setError(err.message || 'Could not save this installment.'); }
  }

  async function pay(plan) {
    const card = cards.find(item => item.id === plan.cardId && !item.deletedAt);
    const account = accounts.find(item => item.id === plan.accountId && !item.deletedAt);
    const period = installmentNextPeriod(plan, entries);
    if (!period) return;
    if (!account) { setError('Add an active funding account to pay this installment.'); return; }
    if (!window.confirm(`Pay installment ${period.index + 1} of ${plan.months} (${money(period.total)}) from ${account.name} to ${card ? card.name : 'the card'}? Interest ${money(period.interest)} is charged on the card.`)) return;
    try { await payInstallmentPeriod(db, plan, { account, date: manilaToday() }); setError(''); }
    catch (err) { setError(err.message || 'Could not pay this installment.'); }
  }

  async function cancel(plan) {
    if (!window.confirm(`Cancel ${plan.name}? Payments already posted stay; any unpaid balance remains on the card as a normal card balance you can pay with Repay card.`)) return;
    try { await cancelInstallmentPlan(db, plan); setError(''); }
    catch (err) { setError(err.message || 'Could not cancel this installment.'); }
  }

  async function saveEdit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      await updateInstallmentPlan(db, editing.id, {
        name: data.get('name'),
        accountId: data.get('accountId'),
        autoPost: data.get('autoPost') === 'on',
      }, editing);
      setEditing(null);
      setError('');
    } catch (err) { setError(err.message || 'Could not update this installment.'); }
  }

  return <section className="installments"><h2>Installments</h2><p>Turn a card purchase into monthly payments. The purchase is recorded today as a card expense; each payment moves that month&apos;s total from the funding account to the card and restores the principal, with interest charged on the card as an &quot;Installment interest&quot; expense. Plans show paid x of N, next due date, progress bar, remaining principal and interest. Auto-post plans pay due months automatically when the app is open.</p>
    <form onSubmit={add}>
      <div className="row"><label>Name<input name="name" maxLength="80" required placeholder="e.g. Laptop" /></label><label>Card<select name="cardId" required defaultValue=""><option value="" disabled>Choose a card</option>{activeCards.map(card => <option key={card.id} value={card.id}>{card.name}</option>)}</select></label></div>
      <div className="row"><label>Purchase amount (PHP)<input name="principal" inputMode="decimal" required placeholder="0.00" /></label><label>Months<input name="months" type="number" min="1" max="120" defaultValue="6" required /></label></div>
      <div className="row"><label>Interest<select name="interestMode" value={interestMode} onChange={event => setInterestMode(event.target.value)}><option value="none">None</option><option value="monthly">Monthly add-on %</option><option value="total">Total interest (PHP)</option></select></label>{interestMode === 'monthly' ? <label>Monthly rate (%)<input name="monthlyRate" inputMode="decimal" placeholder="e.g. 1" required /></label> : interestMode === 'total' ? <label>Total interest (PHP)<input name="totalInterest" inputMode="decimal" placeholder="0.00" /></label> : <span />}</div>
      <div className="row"><label>First due date<input name="firstDueDate" type="date" defaultValue={manilaToday()} required /></label><label>Funding account<select name="accountId" required defaultValue=""><option value="" disabled>Choose an account</option>{activeAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label></div>
      <label className="history-select"><input type="checkbox" name="autoPost" /> Auto-post payment on due date</label>
      {activeCards.length === 0 || activeAccounts.length === 0 ? <p className="field-note">Add a credit card and an account first.</p> : null}
      <button type={db ? 'submit' : 'button'} onClick={db ? undefined : onSignIn}>{db ? 'Add installment' : 'Sign in to add an installment'}</button>
    </form>
    {error && <p role="alert" className="error">{error}</p>}
    {editing && <form key={editing.id} onSubmit={saveEdit}>
      <h3>Edit installment</h3>
      <div className="row"><label>Name<input name="name" maxLength="80" required defaultValue={editing.name} /></label><label>Funding account<select name="accountId" required defaultValue={activeAccounts.some(account => account.id === editing.accountId) ? editing.accountId : ''}><option value="" disabled>Choose an account</option>{activeAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label></div>
      <label className="history-select"><input type="checkbox" name="autoPost" defaultChecked={Boolean(editing.autoPost)} /> Auto-post payment on due date</label>
      <div className="auth-actions"><button type="submit">Save changes</button><button type="button" className="secondary" onClick={() => { setEditing(null); setError(''); }}>Cancel</button></div>
    </form>}
    {plans.length > 0 && <ul>{plans.map(plan => {
      const paid = installmentPaidCount(plan, entries);
      const completed = installmentIsCompleted(plan, entries);
      const next = installmentNextPeriod(plan, entries);
      const remaining = installmentRemainingPrincipal(plan, entries);
      const monthly = installmentMonthlyAmount(plan);
      const fraction = plan.months > 0 ? Math.min(100, Math.max(0, (paid / plan.months) * 100)) : 0;
      const cardName = cards.find(card => card.id === plan.cardId)?.name || 'Removed card';
      const accountName = accounts.find(account => account.id === plan.accountId)?.name || 'Removed account';
      return <li key={plan.id}><div><strong>{plan.name} <span className={`account-type ${completed ? 'archived' : 'active'}`}>{completed ? 'COMPLETED' : plan.autoPost ? 'AUTO' : 'ACTIVE'}</span></strong><small>{cardName} · {paid} of {plan.months} paid</small>{!completed && next && <small>Next {next.dueDate}</small>}<div className="account-progress" aria-hidden="true"><span style={{ width: `${fraction}%` }} /></div><small>{completed ? `All ${plan.months} payments posted · interest ${money(plan.totalInterest || 0)}` : `Remaining principal ${money(remaining)} · interest ${money(plan.totalInterest || 0)} · ${accountName}`}</small></div><div className="card-row-end"><div className="entry-end"><strong>{completed ? 'Settled' : `${money(monthly)}/mo`}</strong><small>{plan.months} months</small></div><ActionsMenu label={`Actions for ${plan.name}`}>{!completed && <button type="button" onClick={() => pay(plan)}>Pay</button>}<button type="button" onClick={() => { setEditing(plan); setError(''); }}>Edit</button>{!completed && <button type="button" onClick={() => cancel(plan)}>Cancel</button>}</ActionsMenu></div></li>;
    })}</ul>}
    {plans.length === 0 && <p className="split-muted">No installments yet.</p>}
  </section>;
}
