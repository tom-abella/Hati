'use client';

import { useMemo, useState } from 'react';
import { money, toCentavos } from '@/lib/money';
import { settlements, shares, total, totals, validateBreakdownName, validateExpense, validateParticipantName } from '@/lib/split';
import { addBreakdown, addBreakdownExpense, addSplitParticipant, updateBreakdown, updateBreakdownExpense, updateSplitParticipant } from '@/lib/sync';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function balanceLabel(centavos) {
  if (centavos === 0) return 'Settled';
  return `${centavos > 0 ? '+' : '−'}${money(Math.abs(centavos))}`;
}

export default function Split({ db, user, breakdowns = [], splitParticipants = [], breakdownExpenses = [], onSignIn }) {
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [showNew, setShowNew] = useState(false);
  const [renaming, setRenaming] = useState(null);
  const [settlementView, setSettlementView] = useState(false);
  const [personForm, setPersonForm] = useState(null);
  const [expenseForm, setExpenseForm] = useState(null);

  const live = useMemo(() => breakdowns.filter(item => !item.deletedAt), [breakdowns]);
  const active = live.filter(item => item.status !== 'archived').sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const archived = live.filter(item => item.status === 'archived');
  const selected = live.find(item => item.id === selectedId) || null;

  function peopleFor(breakdownId) {
    return splitParticipants.filter(person => person.breakdownId === breakdownId && !person.deletedAt).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }
  function expensesFor(breakdownId) {
    return breakdownExpenses.filter(expense => expense.breakdownId === breakdownId && !expense.deletedAt).sort((a, b) => (a.expenseDate === b.expenseDate ? (b.createdAt || '').localeCompare(a.createdAt || '') : b.expenseDate.localeCompare(a.expenseDate)));
  }
  function personName(breakdownId, id) {
    return splitParticipants.find(person => person.id === id && person.breakdownId === breakdownId)?.name || 'Removed person';
  }

  function fail(err) { setError(err.issues?.[0]?.message || err.message || 'Could not save this change.'); setMessage(''); }
  function clearStatus() { setError(''); setMessage(''); }

  async function createBreakdown(event) {
    event.preventDefault();
    if (!db) { onSignIn(); return; }
    try {
      const name = validateBreakdownName(new FormData(event.currentTarget).get('name'));
      const id = crypto.randomUUID();
      await addBreakdown(db, { id, name, currency: 'PHP', status: 'active', createdAt: new Date().toISOString() });
      event.currentTarget.reset();
      setShowNew(false); setSelectedId(id); clearStatus();
    } catch (err) { fail(err); }
  }

  async function renameBreakdown(event) {
    event.preventDefault();
    try {
      const name = validateBreakdownName(new FormData(event.currentTarget).get('name'));
      await updateBreakdown(db, renaming.id, { name }, renaming);
      setRenaming(null); clearStatus();
    } catch (err) { fail(err); }
  }

  async function setArchived(breakdown, isArchived) {
    try {
      await updateBreakdown(db, breakdown.id, { status: isArchived ? 'archived' : 'active' }, breakdown);
      setSettlementView(false); clearStatus();
    } catch (err) { fail(err); }
  }

  async function removeBreakdown(breakdown) {
    if (!window.confirm(`Delete ${breakdown.name}? Its participants and ${expensesFor(breakdown.id).length} expense(s) will be removed.`)) return;
    try {
      await updateBreakdown(db, breakdown.id, { deletedAt: new Date().toISOString() }, breakdown);
      if (selectedId === breakdown.id) { setSelectedId(null); setSettlementView(false); }
      if (renaming?.id === breakdown.id) setRenaming(null);
      clearStatus();
    } catch (err) { fail(err); }
  }

  async function savePerson(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      if (!selected) throw new Error('This breakdown is no longer available.');
      if (selected.status === 'archived') throw new Error(`Reopen this breakdown before ${personForm.person ? 'editing' : 'adding'} people.`);
      const name = validateParticipantName(data.get('name'), peopleFor(selected.id), personForm.person?.id || null);
      if (personForm.person) await updateSplitParticipant(db, personForm.person.id, { name });
      else await addSplitParticipant(db, { id: crypto.randomUUID(), breakdownId: selected.id, name, createdAt: new Date().toISOString() });
      setPersonForm(null); clearStatus();
    } catch (err) { fail(err); }
  }

  async function removePerson(person) {
    if (!selected) return;
    const used = expensesFor(selected.id).some(expense => expense.payerId === person.id || (expense.participantIds || []).includes(person.id));
    if (used) { fail(new Error(`${person.name} is on existing expenses. Reassign or delete those first.`)); return; }
    if (!window.confirm(`Remove ${person.name} from ${selected.name}?`)) return;
    try {
      await updateSplitParticipant(db, person.id, { deletedAt: new Date().toISOString() });
      clearStatus();
    } catch (err) { fail(err); }
  }

  async function saveExpense(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      if (!selected) throw new Error('This breakdown is no longer available.');
      const people = peopleFor(selected.id);
      const expense = expenseForm.expense || null;
      const participantIds = data.getAll('participants').map(String);
      const input = validateExpense({
        name: data.get('name'),
        amount: data.get('amount'),
        payerId: data.get('payerId'),
        participantIds,
        date: data.get('date'),
      }, { breakdown: selected, participants: people, allowArchived: Boolean(expense) });
      if (expense) await updateBreakdownExpense(db, expense.id, { name: input.name, amount: input.amount, payerId: input.payerId, participantIds: input.participantIds, expenseDate: input.date });
      else await addBreakdownExpense(db, { id: crypto.randomUUID(), breakdownId: selected.id, name: input.name, amount: input.amount, payerId: input.payerId, participantIds: input.participantIds, expenseDate: input.date, createdAt: new Date().toISOString() });
      setExpenseForm(null); clearStatus();
    } catch (err) { fail(err); }
  }

  async function removeExpense(expense) {
    if (!window.confirm(`Delete ${expense.name}? The totals and settlement will update automatically.`)) return;
    try {
      await updateBreakdownExpense(db, expense.id, { deletedAt: new Date().toISOString() });
      clearStatus();
    } catch (err) { fail(err); }
  }

  async function copySummary(text) {
    try {
      if (navigator.share) await navigator.share({ title: 'Settlement', text });
      else if (navigator.clipboard) { await navigator.clipboard.writeText(text); setMessage('Settlement summary copied.'); }
      else setMessage(text);
      setError('');
    } catch (err) { if (err?.name !== 'AbortError') fail(err); }
  }

  function breakdownRow(item) {
    const people = peopleFor(item.id);
    const expenses = expensesFor(item.id);
    const isArchived = item.status === 'archived';
    return <li key={item.id}>
      <div>
        <strong>{item.name} <span className={`account-type ${isArchived ? 'archived' : 'active'}`}>{isArchived ? 'Archived' : 'Active'}</span></strong>
        <small>{people.length} {people.length === 1 ? 'person' : 'people'} · {expenses.length} {expenses.length === 1 ? 'expense' : 'expenses'}{item.createdAt ? ` · Started ${String(item.createdAt).slice(0, 10)}` : ''}</small>
      </div>
      <div className="card-row-end">
        <div className="entry-end"><strong>{money(total(expenses))}</strong><small>{item.currency || 'PHP'}</small></div>
        <ActionsMenu label={`Actions for ${item.name}`}>
          <button type="button" onClick={() => { setSelectedId(item.id); setSettlementView(false); clearStatus(); }}>Open</button>
          <button type="button" onClick={() => { setRenaming(item); clearStatus(); }}>Rename</button>
          <button type="button" onClick={() => setArchived(item, !isArchived)}>{isArchived ? 'Reopen' : 'Archive'}</button>
          <button type="button" onClick={() => removeBreakdown(item)}>Delete</button>
        </ActionsMenu>
      </div>
    </li>;
  }

  if (!user || !db) {
    return <section className="panel reminder-panel"><span className="eyebrow">SPLIT A BILL</span><h2>Shared expenses</h2>
      <p>Sign in to create breakdowns for trips, groceries or shared bills. Add the people involved, then keep logging expenses — totals, fair shares and who-owes-who update automatically and sync with the Hati iPhone app.</p>
      <button type="button" onClick={onSignIn}>Sign in to use Split</button>
    </section>;
  }

  if (selected && settlementView) {
    const people = peopleFor(selected.id);
    const expenses = expensesFor(selected.id);
    const list = totals(people, expenses);
    const transfers = settlements(list);
    const lines = [
      `${selected.name} — settlement`,
      `Total expenses: ${money(total(expenses))}`,
      '',
      ...list.map(item => `${personName(selected.id, item.participantId)}: paid ${money(item.paid)} · share ${money(item.share)} · balance ${balanceLabel(item.balance)}`),
      '',
      transfers.length ? 'Transfers:' : 'Everyone is settled.',
      ...transfers.map(item => `• ${personName(selected.id, item.fromId)} pays ${personName(selected.id, item.toId)} ${money(item.amount)}`),
    ];
    return <section className="panel reminder-panel split-panel">
      <div className="list-heading"><div><span className="eyebrow">SPLIT A BILL</span><h2>Settlement — {selected.name}</h2></div><button type="button" className="secondary" onClick={() => setSettlementView(false)}>Back to breakdown</button></div>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="split-section"><span className="eyebrow">SETTLEMENT</span><h3>Who owes whom</h3><p>Total expenses {money(total(expenses))}</p>
        {transfers.length ? <ul>{transfers.map(item => <li key={`${item.fromId}-${item.toId}-${item.amount}`}><div><strong>{personName(selected.id, item.fromId)} pays {personName(selected.id, item.toId)}</strong></div><div className="entry-end"><strong className="positive">{money(item.amount)}</strong></div></li>)}</ul> : <p className="split-muted">Everyone is settled — no transfers needed.</p>}
      </div>
      <div className="split-section"><span className="eyebrow">PER PERSON</span><h3>Paid · fair share · balance</h3>
        {list.length ? <ul>{list.map(item => <li key={item.participantId}><div><strong>{personName(selected.id, item.participantId)}</strong><small>Paid {money(item.paid)} · share {money(item.share)}</small></div><div className="entry-end"><strong className={item.balance > 0 ? 'positive' : item.balance < 0 ? 'error' : ''}>{balanceLabel(item.balance)}</strong></div></li>)}</ul> : <p className="split-muted">Add people and expenses first.</p>}
      </div>
      <button type="button" onClick={() => copySummary(lines.join('\n'))}>Share summary</button>
      {message && <p role="status">{message}</p>}
    </section>;
  }

  if (selected) {
    const people = peopleFor(selected.id);
    const expenses = expensesFor(selected.id);
    const isArchived = selected.status === 'archived';
    const list = totals(people, expenses);
    const grouped = [];
    for (const expense of expenses) {
      let group = grouped.find(item => item.date === expense.expenseDate);
      if (!group) { group = { date: expense.expenseDate, items: [] }; grouped.push(group); }
      group.items.push(expense);
    }
    return <section className="panel reminder-panel split-panel">
      <div className="list-heading"><div><span className="eyebrow">BREAKDOWN</span><h2>{selected.name}</h2></div><button type="button" className="secondary" onClick={() => { setSelectedId(null); setExpenseForm(null); setPersonForm(null); clearStatus(); }}>Close</button></div>
      {error && <p role="alert" className="error">{error}</p>}
      {message && <p role="status">{message}</p>}
      <div className="account-total"><span>Total expenses · {people.length} {people.length === 1 ? 'person' : 'people'}</span><strong>{money(total(expenses))}</strong></div>
      {isArchived && <p className="split-notice">This breakdown is archived and read-only. Reopen it to add expenses or change people.</p>}
      <div className="split-actions">
        {isArchived
          ? <button type="button" onClick={() => setArchived(selected, false)}>Reopen</button>
          : <button type="button" disabled={!people.length} onClick={() => { setExpenseForm({ expense: null }); clearStatus(); }}>Add expense</button>}
        <button type="button" className="secondary" disabled={!people.length} onClick={() => { setSettlementView(true); clearStatus(); }}>Settlement</button>
        <button type="button" className="secondary" onClick={() => { setRenaming(selected); clearStatus(); }}>Rename</button>
        {!isArchived && <button type="button" className="secondary" onClick={() => setArchived(selected, true)}>Archive</button>}
      </div>

      {renaming?.id === selected.id && <form key={renaming.id} onSubmit={renameBreakdown}><h3>Rename breakdown</h3><label>Name<input name="name" maxLength="80" required defaultValue={renaming.name} /></label><div className="auth-actions"><button type="submit">Save</button><button type="button" className="secondary" onClick={() => { setRenaming(null); clearStatus(); }}>Cancel</button></div></form>}

      <div className="split-section"><span className="eyebrow">PEOPLE</span><h3>Paid · share · balance</h3>
        {people.length === 0 ? <p className="split-muted">Add the people involved to start splitting.</p> : <ul>{people.map(person => {
          const item = list.find(entry => entry.participantId === person.id);
          return <li key={person.id}><div><strong>{person.name}</strong>{item && <small>Paid {money(item.paid)} · share {money(item.share)}</small>}</div><div className="card-row-end"><div className="entry-end">{item && <strong className={item.balance > 0 ? 'positive' : item.balance < 0 ? 'error' : ''}>{balanceLabel(item.balance)}</strong>}</div>{!isArchived && <ActionsMenu label={`Actions for ${person.name}`}><button type="button" onClick={() => { setPersonForm({ person }); clearStatus(); }}>Edit</button><button type="button" onClick={() => removePerson(person)}>Remove</button></ActionsMenu>}</div></li>;
        })}</ul>}
        {!isArchived && (personForm ? <form key={personForm.person?.id || 'new-person'} onSubmit={savePerson}><h3>{personForm.person ? 'Edit person' : 'Add person'}</h3><label>Name<input name="name" maxLength="80" required defaultValue={personForm.person?.name || ''} /></label>{error && <p role="alert" className="error">{error}</p>}<div className="auth-actions"><button type="submit">Save</button><button type="button" className="secondary" onClick={() => { setPersonForm(null); clearStatus(); }}>Cancel</button></div></form> : <button type="button" className="secondary" onClick={() => { setPersonForm({ person: null }); setExpenseForm(null); clearStatus(); }}>Add person</button>)}
      </div>

      {expenseForm && <ExpenseForm breakdown={selected} people={people} expense={expenseForm.expense} error={error} onCancel={() => { setExpenseForm(null); clearStatus(); }} onSave={saveExpense} />}

      <div className="split-section"><span className="eyebrow">EXPENSES</span><h3>{expenses.length} recorded</h3>
        {expenses.length === 0 ? <p className="split-muted">No expenses yet. Add your first expense — each new one is appended to this breakdown and every total updates.</p> : grouped.map(group => <div key={group.date} className="split-day"><span className="eyebrow">{group.date}</span><ul>{group.items.map(expense => <li key={expense.id}><div><strong>{expense.name}</strong><small>Paid by {personName(selected.id, expense.payerId)} · split {(expense.participantIds || []).length}</small></div><div className="card-row-end"><div className="entry-end"><strong>{money(expense.amount)}</strong></div><ActionsMenu label={`Actions for ${expense.name}`}><button type="button" onClick={() => { setExpenseForm({ expense }); setPersonForm(null); clearStatus(); }}>Edit</button><button type="button" onClick={() => removeExpense(expense)}>Delete</button></ActionsMenu></div></li>)}</ul></div>)}
        {!isArchived && people.length > 1 && !expenseForm && <button type="button" className="secondary" onClick={() => { setExpenseForm({ expense: null }); setPersonForm(null); clearStatus(); }}>Add expense</button>}
      </div>
    </section>;
  }

  return <section className="panel reminder-panel split-panel">
    <span className="eyebrow">SPLIT A BILL</span><h2>Shared expenses</h2>
    <p>Create a breakdown for a trip, groceries or a shared bill. Add the people involved, then keep logging expenses — totals, fair shares and who-owes-who update automatically. Works offline and syncs when you&apos;re back online.</p>
    {error && <p role="alert" className="error">{error}</p>}
    {showNew ? <form onSubmit={createBreakdown}><h3>New breakdown</h3><label>Name<input name="name" maxLength="80" required placeholder="e.g. Mindoro Trip" /></label><p className="field-note">Currency: PHP. You can add expenses any time — the breakdown stays open.</p><div className="auth-actions"><button type="submit">Create breakdown</button><button type="button" className="secondary" onClick={() => { setShowNew(false); clearStatus(); }}>Cancel</button></div></form>
      : <button type="button" onClick={() => { setShowNew(true); clearStatus(); }}>New breakdown</button>}
    {renaming && renaming.id !== selected?.id && <form key={renaming.id} onSubmit={renameBreakdown}><h3>Rename breakdown</h3><label>Name<input name="name" maxLength="80" required defaultValue={renaming.name} /></label><div className="auth-actions"><button type="submit">Save</button><button type="button" className="secondary" onClick={() => { setRenaming(null); clearStatus(); }}>Cancel</button></div></form>}
    {active.length === 0 && archived.length === 0 ? <div className="empty"><div>✳</div><strong>Nothing to split yet</strong><p>Start a breakdown above, add the people involved, then log who paid what. Each breakdown keeps its own history and settlement.</p></div> : <>
      {active.length > 0 && <div className="split-section"><span className="eyebrow">BREAKDOWNS</span><h3>Active</h3><ul>{active.map(breakdownRow)}</ul></div>}
      {archived.length > 0 && <div className="split-section"><span className="eyebrow">ARCHIVED</span><h3>Read-only history</h3><ul>{archived.map(breakdownRow)}</ul></div>}
    </>}
  </section>;
}

function ExpenseForm({ breakdown, people, expense, error, onCancel, onSave }) {
  const [amountText, setAmountText] = useState(expense ? (expense.amount / 100).toFixed(2) : '');
  const [splitIds, setSplitIds] = useState(() => new Set(expense ? expense.participantIds || [] : people.map(person => person.id)));
  const [payerId, setPayerId] = useState(expense?.payerId || people[0]?.id || '');
  const [name, setName] = useState(expense?.name || '');
  const [date, setDate] = useState(expense?.expenseDate || today());

  let previewAmount = 0;
  try { previewAmount = amountText.trim() ? toCentavos(amountText) : 0; } catch { previewAmount = 0; }
  const previewShares = splitIds.size > 1 ? shares(previewAmount, [...splitIds]) : {};
  const shareValues = [...new Set(Object.values(previewShares))];

  function toggle(id, checked) {
    setSplitIds(previous => {
      const next = new Set(previous);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  }

  return <form className="split-expense-form" onSubmit={onSave}>
    <h3>{expense ? 'Edit expense' : 'Add expense'}</h3>
    <div className="row"><label>What was it for?<input name="name" maxLength="80" required value={name} onChange={event => setName(event.target.value)} placeholder="e.g. Dinner" /></label><label>Amount (PHP)<input name="amount" inputMode="decimal" required value={amountText} onChange={event => setAmountText(event.target.value)} placeholder="0.00" /></label></div>
    <div className="row"><label>Date<input name="date" type="date" required value={date} onChange={event => setDate(event.target.value)} /></label><label>Paid by<select name="payerId" required value={payerId} onChange={event => setPayerId(event.target.value)}><option value="" disabled>Choose…</option>{people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label></div>
    <fieldset className="split-people"><legend>Split among</legend>
      <div className="auth-actions"><button type="button" className="secondary" onClick={() => setSplitIds(new Set(people.map(person => person.id)))}>Select all</button><button type="button" className="secondary" onClick={() => setSplitIds(new Set())}>Clear</button></div>
      {people.map(person => <label className="history-select split-person" key={person.id}><input type="checkbox" name="participants" value={person.id} checked={splitIds.has(person.id)} onChange={event => toggle(person.id, event.target.checked)} /><span>{person.name}</span>{previewShares[person.id] != null && splitIds.size > 1 && <small>{money(previewShares[person.id])}</small>}</label>)}
      {previewAmount > 0 && splitIds.size > 1 && <p className="field-note">{shareValues.length === 1 ? `Each of ${splitIds.size} pays ${money(shareValues[0])}. Centavos are distributed evenly.` : `Centavos are distributed to the first people so the shares add up to ${money(previewAmount)}.`}</p>}
    </fieldset>
    {people.length < 2 && <p className="field-note">Add at least two people in the breakdown to split an expense.</p>}
    {error && <p role="alert" className="error">{error}</p>}
    <div className="auth-actions"><button type="submit" disabled={!name.trim() || !amountText.trim()}>Save expense</button><button type="button" className="secondary" onClick={onCancel}>Cancel</button></div>
  </form>;
}

function ActionsMenu({ label, children }) {
  return <details className="actions-menu" onClick={event => { if (event.target.closest('button')) event.currentTarget.open = false; }}><summary aria-label={label} title={label}>⋯</summary><div className="actions-menu-items">{children}</div></details>;
}
