'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { liveQuery } from 'dexie';
import { accountDb } from '@/lib/db';
import { money, setMoneyHidden, toCentavos, toNonNegativeCentavos } from '@/lib/money';
import { manilaTime, nextMonthlyDate, paymentStatus, reminderSendAt } from '@/lib/reminders';
import { availableCredit } from '@/lib/cards';
import { installmentNextPeriod } from '@/lib/installments';
import { ACCOUNT_TYPES, accountBalance, savingsProgress, totalBalance, validateAccount, validateTransfer } from '@/lib/accounts';
import { accountDistribution, categoryTotals, monthlySeries, reportCsv, savingsRate } from '@/lib/reports';
import { PLAN_FREQUENCIES, PLAN_KINDS, PLAN_WEEKDAYS, validatePlan } from '@/lib/plans';
import { addDays, scheduleLabel } from '@/lib/recurrence';
import { advancePlan, cancelBillPush, forecastPlans, postDueIncome, recordBillPayment, rolloverMonthlyReminders, scheduleBillPush } from '@/lib/planning';
import { loadSupplementary, statementPurchases, supplementarySpent } from '@/lib/supplementary';
import { supabase } from '@/lib/supabase';
import ImageEntry from './image-entry';
import TransactionEdit from './transaction-edit';
import EnableNotificationsButton from './enable-notifications-button';
import Split from './split';
import Installments from './installments';
import { AccountBars, CashFlowChart, CategoryChart } from './charts';
import { addAccount, addCard, addPlan, addReminder, addSupplementaryTransaction, addTransaction, addTransfer, deleteTransaction, deleteTransfer, postDueInstallments, repayCard, syncTransactions, updateAccount, updateCard, updatePlan, updateReminder, updateTransaction } from '@/lib/sync';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function downloadCsv(filename, csv) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function planFunding(data) {
  const [type, id = ''] = String(data.get('funding') || '').split(':');
  return { accountId: type === 'account' ? id : '', cardId: type === 'card' ? id : '' };
}

function SignIn({ onBack }) {
  const [message, setMessage] = useState('');
  const [signupMessage, setSignupMessage] = useState('');
  const [verificationEmail, setVerificationEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const signupDialog = useRef(null);

  async function authenticate(event, signup = false) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const credentials = { email: String(data.get('email')).trim(), password: String(data.get('password')) };
    setBusy(true);
    setMessage('');
    setSignupMessage('');
    try {
      const result = signup
        ? await supabase.auth.signUp(credentials)
        : await supabase.auth.signInWithPassword(credentials);
      if (result.error?.code === 'email_not_confirmed' && !signup) {
        setVerificationEmail(credentials.email);
        signupDialog.current?.showModal();
      } else if (result.error) (signup ? setSignupMessage : setMessage)(result.error.message);
      else if (signup && !result.data.session) {
        setVerificationEmail(credentials.email);
      }
    } catch { (signup ? setSignupMessage : setMessage)('Could not connect. Check your connection and try again.'); }
    finally { setBusy(false); }
  }

  async function resendConfirmation() {
    setBusy(true);
    setSignupMessage('');
    try {
      const { error } = await supabase.auth.resend({ type: 'signup', email: verificationEmail });
      setSignupMessage(error ? error.message : 'If this address can be confirmed, another email has been requested. Check your inbox and spam folder.');
    } catch { setSignupMessage('Could not connect. Check your connection and try again.'); }
    finally { setBusy(false); }
  }

  if (!supabase) return <main><aside className="notice">Supabase is not configured. Add the project URL and publishable key to .env.local and restart the app.</aside><button onClick={onBack}>Back to preview</button></main>;
  return <main className="auth-screen"><section className="panel auth"><span className="eyebrow">HATI / PERSONAL BUDGET</span><h1>Welcome to Hati.</h1><p>Sign in to access your local budget. Initial sign-in requires internet.</p><form onSubmit={event => authenticate(event)}>
    <label>Email<input type="email" name="email" autoComplete="email" required /></label>
    <label>Password<input type="password" name="password" autoComplete="current-password" required /></label>
    {message && <p role="status">{message}</p>}
    <div className="auth-actions"><button disabled={busy} type="submit">Sign in</button><button disabled={busy} type="button" className="secondary" onClick={() => { setSignupMessage(''); setVerificationEmail(''); signupDialog.current.showModal(); }}>Create account</button></div>
  </form><button type="button" className="secondary browse-button" onClick={onBack}>Continue browsing</button><p className="auth-note">Existing preview entries remain on this device and are not imported automatically. Local data is not backed up or encrypted.</p></section>
    <dialog ref={signupDialog} className="signup-dialog" aria-labelledby="signup-title">
      {verificationEmail ? <><h2 id="signup-title">Check your email</h2><p>If an account can be confirmed for <strong>{verificationEmail}</strong>, follow the link in the confirmation email. Check your spam folder too, then return here to sign in.</p>
        {signupMessage && <p role="status">{signupMessage}</p>}
        <div className="auth-actions verification-actions"><button type="button" disabled={busy} onClick={resendConfirmation}>Resend confirmation</button><button type="button" autoFocus className="secondary" onClick={() => signupDialog.current.close()}>Back to sign in</button></div>
      </> : <><h2 id="signup-title">Create an account</h2><p>Use your email and a password to get started.</p>
      <form onSubmit={event => authenticate(event, true)}>
        <label>Email<input type="email" name="email" autoComplete="email" required /></label>
        <label>Password<input type="password" name="password" autoComplete="new-password" minLength="6" required /></label>
        {signupMessage && <p role="alert">{signupMessage}</p>}
        <div className="auth-actions"><button type="submit" disabled={busy}>Create account</button><button type="button" className="secondary" disabled={busy} onClick={() => signupDialog.current.close()}>Cancel</button></div>
      </form></>}
    </dialog></main>;
}

export default function Home() {
  const [session, setSession] = useState(null);
  const [showAuth, setShowAuth] = useState(false);
  useEffect(() => {
    if (!supabase) return;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (nextSession) setShowAuth(false);
    });
    return () => subscription.unsubscribe();
  }, []);
  return showAuth && !session ? <SignIn onBack={() => setShowAuth(false)} /> : <Budget key={session?.user.id || 'guest'} user={session?.user} onSignIn={() => setShowAuth(true)} />;
}

function Budget({ user, onSignIn }) {
  const db = useMemo(() => user?.id ? accountDb(user.id) : null, [user?.id]);
  const [entries, setEntries] = useState([]);
  const [cards, setCards] = useState([]);
  const [reminders, setReminders] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [plans, setPlans] = useState([]);
  const [breakdowns, setBreakdowns] = useState([]);
  const [splitParticipants, setSplitParticipants] = useState([]);
  const [breakdownExpenses, setBreakdownExpenses] = useState([]);
  const [installments, setInstallments] = useState([]);
  const [entryType, setEntryType] = useState('expense');
  const [amount, setAmount] = useState('');
  const [repayCardId, setRepayCardId] = useState('');
  const [repayPlanId, setRepayPlanId] = useState('');
  const [repayAccountId, setRepayAccountId] = useState('');
  const [hideAmounts, setHideAmounts] = useState(false);
  const [funding, setFunding] = useState('account');
  const [online, setOnline] = useState(true);
  const [error, setError] = useState('');
  const [month, setMonth] = useState('');
  const [reportRange, setReportRange] = useState(6);
  const [section, setSection] = useState('Overview');
  const [entryMode, setEntryMode] = useState('manual');
  const [editingEntry, setEditingEntry] = useState(null);
  const [dueCount, setDueCount] = useState(0);
  const [pending, setPending] = useState(0);
  const [pendingShared, setPendingShared] = useState([]);
  const [lastSync, setLastSync] = useState('');
  const [syncMessage, setSyncMessage] = useState('');
  const [shared, setShared] = useState(null);
  const syncNow = useRef(null);
  const posting = useRef(false);

  useEffect(() => {
    setMonth(today().slice(0, 7));
    const requested = new URLSearchParams(window.location.search).get('section');
    const requestedSection = ['Overview', 'Plan', 'Accounts', 'Transactions', 'Cards', 'Reminders', 'Split'].find(item => item.toLowerCase() === String(requested).toLowerCase());
    if (requestedSection) setSection(requestedSection);
    const updateOnline = () => setOnline(navigator.onLine);
    updateOnline();
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    const subscription = db && liveQuery(() => db.transactions.orderBy('date').reverse().toArray()).subscribe({ next: setEntries, error: () => setError('Could not read local storage.') });
    const cardSubscription = db && liveQuery(async () => ({ cards: await db.cards.toArray(), reminders: await db.reminders.toArray(), accounts: await db.accounts.toArray(), transfers: await db.transfers.toArray(), plans: await db.recurringPlans.toArray(), breakdowns: await db.breakdowns.toArray(), splitParticipants: await db.splitParticipants.toArray(), breakdownExpenses: await db.breakdownExpenses.toArray(), installments: await db.installments.toArray() })).subscribe({ next: data => { setCards(data.cards); setReminders(data.reminders); setAccounts(data.accounts); setTransfers(data.transfers); setPlans(data.plans); setBreakdowns(data.breakdowns); setSplitParticipants(data.splitParticipants); setBreakdownExpenses(data.breakdownExpenses); setInstallments(data.installments); }, error: () => setError('Could not read cards.') });
    const sharedSubscription = db && liveQuery(() => db.sharedCache.get('records')).subscribe({ next: value => setShared(value?.data || null), error: () => setError('Could not read shared cards.') });
    return () => { window.removeEventListener('online', updateOnline); window.removeEventListener('offline', updateOnline); subscription?.unsubscribe(); cardSubscription?.unsubscribe(); sharedSubscription?.unsubscribe(); };
  }, [db]);

  useEffect(() => {
    let stored = false;
    try { stored = window.localStorage.getItem('hati.hideAmounts') === '1'; } catch { stored = false; }
    setMoneyHidden(stored);
    setHideAmounts(stored);
    return () => setMoneyHidden(false);
  }, []);

  useEffect(() => {
    if (!db || !user) return;
    const controller = new AbortController();
    let syncing = false;
    let requested = false;
    const sync = async () => {
      if (!navigator.onLine || controller.signal.aborted) return;
      if (syncing) { requested = true; return; }
      syncing = true;
      do {
        requested = false;
        setSyncMessage('Syncing your records…');
        let failure;
        try { await syncTransactions(db, user.id, controller.signal); } catch (error) { failure = error; }
        if (!controller.signal.aborted) {
          try {
            const rolled = await rolloverMonthlyReminders(db, today().slice(0, 7));
            if (rolled && !failure) requested = true;
          } catch (error) { failure ||= error; }
          try {
            const sharedData = await loadSupplementary(supabase, controller.signal);
            if (!controller.signal.aborted) await db.sharedCache.put({ key: 'records', data: sharedData });
            if (!failure && !controller.signal.aborted) await db.syncMeta.put({ key: 'lastSync', value: new Date().toISOString() });
          } catch (error) { failure ||= error; }
        }
        if (!controller.signal.aborted) {
          setSyncMessage(failure ? `Sync failed: ${failure.message || 'try again when online.'}` : '');
          try { if (!failure && await db.syncQueue.count()) requested = true; }
          catch { setSyncMessage('Could not read sync status.'); }
        }
      } while (requested && !controller.signal.aborted && navigator.onLine);
      syncing = false;
    };
    syncNow.current = sync;
    const subscription = liveQuery(async () => ({ operations: await db.syncQueue.toArray(), last: await db.syncMeta.get('lastSync') })).subscribe({ next: ({ operations, last }) => { setPending(operations.length); setPendingShared(operations.filter(op => op.kind === 'supplementary-create').map(op => op.record)); setLastSync(last?.value || ''); if (operations.length) sync(); }, error: () => setSyncMessage('Could not read sync status.') });
    window.addEventListener('online', sync);
    window.addEventListener('focus', sync);
    sync();
    return () => { syncNow.current = null; controller.abort(); subscription.unsubscribe(); window.removeEventListener('online', sync); window.removeEventListener('focus', sync); };
  }, [db, user?.id]);

  useEffect(() => {
    if (!db || !user || posting.current) return;
    let cancelled = false;
    (async () => {
      posting.current = true;
      try {
        const count = await postDueIncome(db, plans, accounts, today());
        if (count && !cancelled) setSyncMessage(`${count} scheduled salary entr${count === 1 ? 'y was' : 'ies were'} added.`);
      } catch (err) {
        if (!cancelled) setSyncMessage(`Could not auto-post salary: ${err.message || 'try again when online.'}`);
      } finally { posting.current = false; }
    })();
    return () => { cancelled = true; };
  }, [db, user, plans, accounts]);

  useEffect(() => {
    if (!db || !user || !installments?.length) return;
    let cancelled = false;
    (async () => {
      try {
        const count = await postDueInstallments(db, installments, accounts, today());
        if (count && !cancelled) setSyncMessage(`${count} installment payment${count === 1 ? ' was' : 's were'} posted automatically.`);
      } catch (err) {
        if (!cancelled) setSyncMessage(`Could not auto-post installments: ${err.message || 'try again when online.'}`);
      }
    })();
    return () => { cancelled = true; };
  }, [db, user, installments, accounts]);

  async function addEntry(event) {
    event.preventDefault();
    if (!user) { onSignIn(); return; }
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      const centavos = toCentavos(String(data.get('amount')));
      if (data.get('type') === 'card_payment') {
        const card = cards.find(item => item.id === repayCardId && !item.deletedAt);
        if (!card) throw new Error('Choose a credit card to repay.');
        const account = accounts.find(item => item.id === repayAccountId && !item.deletedAt);
        if (!account) throw new Error('Choose an account.');
        const plan = repayPlanId ? installments.find(item => item.id === repayPlanId && !item.deletedAt && item.cardId === card.id) : null;
        if (repayPlanId && !plan) throw new Error('Choose a valid installment plan.');
        const date = String(data.get('date') || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Choose a date.');
        const note = String(data.get('note') || '').trim();
        if (note.length > 250) throw new Error('Keep the note to 250 characters or fewer.');
        await repayCard(db, { card, plan, amount: centavos, account, date, note });
        form.reset();
        setAmount('');
        setRepayCardId('');
        setRepayPlanId('');
        setRepayAccountId('');
        setEntryType('expense');
        setError('');
        return;
      }
      const category = String(data.get('category')).trim();
      if (!category) throw new Error('Enter a category.');
      const cardId = String(data.get('card_id') || '');
      const accountId = String(data.get('account_id') || '');
      const account = accounts.find(item => item.id === accountId && !item.deletedAt);
      const supplementary = shared?.cards.find(card => card.id === cardId && card.accepted_at && !card.revoked_at);
      if (accountId && !account) throw new Error('Select a valid account.');
      if (cardId && (data.get('type') !== 'expense' || (!supplementary && !cards.some(card => card.id === cardId && !card.deletedAt)))) throw new Error('Select a valid credit card for an expense.');
      if (!cardId && !account) throw new Error('Choose an account or a credit card.');
      if (cardId && accountId) throw new Error('Choose either an account or a credit card.');
      const record = { id: crypto.randomUUID(), type: data.get('type'), amount: centavos, category, date: data.get('date'), account: account?.name || '', account_id: account?.id || '', note: String(data.get('note')).trim(), card_id: cardId };
      if (supplementary) {
        await addSupplementaryTransaction(db, record);
      } else await addTransaction(db, record);
      form.reset();
      setAmount('');
      setEntryType('expense');
      setFunding('account');
      setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not save this entry on this device.'); }
  }

  async function remove(id, supplementary = false) {
    if (!window.confirm('Delete this entry?')) return;
    try {
      if (supplementary) { const { error } = await supabase.rpc('delete_supplementary_transaction', { p_id: id }); if (error) throw error; syncNow.current?.(); }
      else {
        const entry = entries.find(item => item.id === id);
        if (entry?.card_id) {
          if (!navigator.onLine || await db.syncQueue.count()) throw new Error('Connect and sync pending changes before deleting a card transaction.');
          const result = await supabase.from('transactions').update({ deleted_at: new Date().toISOString() }).eq('id', id).eq('user_id', user.id).is('deleted_at', null).select('id').maybeSingle();
          if (result.error) throw result.error;
          if (!result.data) {
            const existing = await supabase.from('transactions').select('deleted_at').eq('id', id).eq('user_id', user.id).maybeSingle();
            if (existing.error || !existing.data?.deleted_at) throw new Error('This transaction could not be verified.');
          }
        }
        await deleteTransaction(db, id);
      }
    } catch (err) { setError(err.message || 'Could not delete this entry.'); }
  }

  const remoteSharedIds = new Set((shared?.transactions || []).map(entry => entry.id));
  const unsyncedShared = pendingShared.filter(entry => !remoteSharedIds.has(entry.id));
  const pendingSharedEntries = unsyncedShared.map(entry => ({ ...entry, account: `${entry.account ? `${entry.account} · ` : ''}Supplementary card · pending sync`, supplementary: true, pendingSync: true }));
  const displayShared = shared && { ...shared, transactions: [...shared.transactions, ...unsyncedShared.map(entry => ({ ...entry, supplementary_card_id: entry.card_id, created_by: user.id, pendingSync: true }))] };
  const sharedOwnEntries = [...(shared?.transactions || []).filter(entry => !entry.deleted_at && entry.created_by === user?.id).map(entry => ({ id: entry.id, type: 'expense', amount: Number(entry.amount), category: entry.category, date: entry.date, account: `${entry.account ? `${entry.account} · ` : ''}Supplementary card`, note: entry.note, card_id: entry.supplementary_card_id, supplementary: true })), ...pendingSharedEntries];
  const current = [...entries, ...sharedOwnEntries].filter(entry => entry.date.startsWith(month)).sort((a, b) => b.date.localeCompare(a.date));
  const income = current.filter(entry => entry.type === 'income').reduce((sum, entry) => sum + entry.amount, 0);
  const expenses = current.filter(entry => entry.type === 'expense').reduce((sum, entry) => sum + entry.amount, 0);
  const accountTotal = totalBalance(accounts, entries, transfers);
  const duePlanCount = plans.filter(plan => plan.kind === 'bill' && !plan.deletedAt && !plan.paused && plan.nextDate <= today()).length;
  const reportEntries = [...entries, ...sharedOwnEntries];
  const overviewSeries = monthlySeries(reportEntries, month, reportRange);
  const overviewMonthEntries = reportEntries.filter(entry => entry.date.startsWith(month));
  const overviewCategories = categoryTotals(overviewMonthEntries, 6);
  const overviewDistribution = accountDistribution(accounts, entries, transfers);
  const overviewSavings = accounts.filter(account => !account.deletedAt && account.type === 'savings');
  const repayPlans = repayCardId ? (installments || []).filter(plan => !plan.deletedAt && plan.cardId === repayCardId && installmentNextPeriod(plan, entries) != null).sort((left, right) => String(installmentNextPeriod(left, entries)?.dueDate || '').localeCompare(String(installmentNextPeriod(right, entries)?.dueDate || ''))) : [];
  const selectedRepayPlan = repayPlans.find(plan => plan.id === repayPlanId) || null;
  const selectedRepayPeriod = selectedRepayPlan ? installmentNextPeriod(selectedRepayPlan, entries) : null;

  function exportCsv() {
    const rows = [['Date', 'Type', 'Category', 'Amount (PHP)', 'Account', 'Note'], ...current.map(e => [e.date, e.type, e.category, (e.amount / 100).toFixed(2), e.account, e.note])];
    const csv = rows.map(row => row.map(value => `"${String(value ?? '').replace(/^[\s]*[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`).join(',')).join('\r\n');
    downloadCsv(`hati-${month}.csv`, csv);
  }

  function exportReport() {
    downloadCsv(`hati-report-${month}.csv`, reportCsv(overviewSeries, overviewCategories.categories));
  }

  function toggleHideAmounts() {
    const next = !hideAmounts;
    setHideAmounts(next);
    setMoneyHidden(next);
    try { window.localStorage.setItem('hati.hideAmounts', next ? '1' : '0'); } catch {}
  }

  return <main>
    <header><div><span className="eyebrow">HATI / PERSONAL BUDGET</span><h1>A little more clarity.</h1><p>Your money, in one thoughtful place.</p></div><div className="account"><span className="status"><span className={online ? 'dot' : 'dot offline'} />{online ? 'Online' : 'Offline'}</span><button type="button" className="secondary privacy-toggle" aria-pressed={hideAmounts} aria-label={hideAmounts ? 'Show amounts' : 'Hide amounts'} title={hideAmounts ? 'Show amounts' : 'Hide amounts'} onClick={toggleHideAmounts}>{hideAmounts ? <><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a20.3 20.3 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.94 10.94 0 0 1 12 5c6.5 0 10 7 10 7a20.3 20.3 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="M2 2l20 20"/></svg><span>Show amounts</span></> : <><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><span>Hide amounts</span></>}</button>{user ? <><span>{user.email}</span><button className="secondary" onClick={async () => { const { error } = await supabase.auth.signOut({ scope: 'local' }); if (error) setError(error.message); }}>Sign out</button></> : <button className="secondary" onClick={onSignIn}>Sign in</button>}</div></header>
    <nav className="navigation" aria-label="Budget sections">{['Overview', 'Plan', 'Accounts', 'Transactions', 'Cards', 'Reminders', 'Split'].map(item => <button type="button" key={item} aria-current={section === item ? 'page' : undefined} onClick={() => setSection(item)}>{item}</button>)}</nav>
    <aside className="notice notice-with-action"><div><strong>Early preview.</strong> {user ? `Records: ${pending} pending change${pending === 1 ? '' : 's'}. Last successful sync: ${lastSync ? new Date(lastSync).toLocaleString() : 'never'}.` : 'Browse as a guest; sign in to save or view personal entries.'} {syncMessage} Scheduled notifications require setup and connectivity; offline changes take effect on the server after sync.</div>{user && <button type="button" className="secondary" disabled={!online} onClick={() => syncNow.current?.()}>Sync now</button>}</aside>
    {dueCount > 0 && section !== 'Reminders' && <aside className="notice notice-with-action" role="status"><strong>{dueCount} payment{dueCount === 1 ? '' : 's'} due or overdue.</strong><button className="secondary" onClick={() => setSection('Reminders')}>View reminders</button></aside>}
    {duePlanCount > 0 && section !== 'Plan' && <aside className="notice notice-with-action" role="status"><strong>{duePlanCount} recurring bill{duePlanCount === 1 ? '' : 's'} due or overdue.</strong><button className="secondary" onClick={() => setSection('Plan')}>View plan</button></aside>}
    <div hidden={section !== 'Overview'}>
    <section className="heading"><div><span className="eyebrow">YOUR OVERVIEW</span><h2>Monthly snapshot</h2></div><label>Month <input aria-label="Report month" type="month" value={month} onChange={e => setMonth(e.target.value)} /></label></section>
    <section className="stats"><article className="stat dark"><span>Left after expenses</span><strong>{money(income - expenses)}</strong><small>Income less spending</small></article><article className="stat"><span>Income</span><strong>{money(income)}</strong><small>This month</small></article><article className="stat"><span>Expenses</span><strong>{money(expenses)}</strong><small>This month</small></article><article className="stat"><span>Savings rate</span><strong>{savingsRate(income, expenses)}%</strong><small>Of income kept</small></article><article className="stat"><span>In accounts</span><strong>{money(accountTotal)}</strong><small>Cash, wallets and savings</small></article></section>
    <div className="report-grid"><section className="panel chart-panel"><div className="list-heading"><div><span className="eyebrow">{reportRange === 1 ? 'THIS MONTH' : `LAST ${reportRange} MONTHS`}</span><h2>Cash flow</h2></div><button type="button" className="secondary" onClick={exportReport}>Export report CSV</button></div><div className="entry-mode report-range" role="group" aria-label="Chart range">{[1, 3, 6, 12].map(value => <button type="button" className="secondary" key={value} aria-pressed={reportRange === value} onClick={() => setReportRange(value)}>{value === 1 ? 'This month' : `${value} months`}</button>)}</div><CashFlowChart data={overviewSeries} compact={reportRange <= 6} /></section><section className="panel chart-panel"><span className="eyebrow">THIS MONTH</span><h2>Where it goes</h2><CategoryChart total={overviewCategories.total} categories={overviewCategories.categories} /></section></div>
    <section className="panel account-overview"><div className="list-heading"><div><span className="eyebrow">WHERE YOUR MONEY IS</span><h2>Accounts</h2></div><button className="secondary" type="button" onClick={() => setSection('Accounts')}>Manage</button></div><AccountBars rows={overviewDistribution.rows} /><p className="chart-note">Total across accounts: {money(overviewDistribution.total)}. Balances are estimates from recorded activity.</p>{overviewSavings.length > 0 && <div className="overview-savings"><span className="eyebrow">SAVINGS GOALS</span>{overviewSavings.map(account => { const balance = accountBalance(account, entries, transfers); const progress = savingsProgress(account, balance); return <div key={account.id} className="savings-row"><div><strong>{account.name}</strong><small>{account.target ? `Target ${money(account.target)}` : 'No target set'}</small>{progress && <div className="account-progress"><span style={{ width: `${progress.percent}%` }} /></div>}</div><div className="entry-end"><strong>{money(balance)}</strong><small>{progress ? `${progress.percent}% saved` : ''}</small></div></div>; })}</div>}</section>
    <details className="panel report-details"><summary>Monthly breakdown</summary><div className="report-grid"><section><div className="list-heading"><div><span className="eyebrow">MONTH BY MONTH</span><h2>Comparison</h2></div></div>{overviewSeries.length ? <div className="table-scroll"><table className="report-table"><thead><tr><th>Month</th><th>Income</th><th>Expenses</th><th>Net</th></tr></thead><tbody>{overviewSeries.map(row => <tr key={row.month}><td>{row.title}</td><td>{money(row.income)}</td><td>{money(row.expenses)}</td><td className={row.net < 0 ? 'negative' : 'positive'}>{money(row.net)}</td></tr>)}</tbody></table></div> : <p className="chart-empty">No months to compare yet.</p>}</section><section><div className="list-heading"><div><span className="eyebrow">CATEGORY DETAIL</span><h2>Spending</h2></div></div>{overviewCategories.categories.length ? <div className="table-scroll"><table className="report-table"><thead><tr><th>Category</th><th>Amount</th><th>Share</th></tr></thead><tbody>{overviewCategories.categories.map(row => <tr key={row.name}><td>{row.name}</td><td>{money(row.amount)}</td><td>{row.percent.toFixed(1)}%</td></tr>)}</tbody></table></div> : <p className="chart-empty">No expenses this month.</p>}</section></div></details>
    </div>
    <div hidden={section !== 'Transactions'}>
    <section className="heading"><div><span className="eyebrow">YOUR ACTIVITY</span><h2>Transactions</h2></div><label>Month <input aria-label="Transaction month" type="month" value={month} onChange={e => setMonth(e.target.value)} /></label></section>
    {editingEntry && <TransactionEdit key={editingEntry.id} entry={editingEntry} accounts={accounts} onCancel={() => setEditingEntry(null)} onSave={async (id, changes) => { await updateTransaction(db, id, changes); setEditingEntry(null); }} />}
    <div className="columns"><section className="panel"><span className="eyebrow">KEEP TRACK</span><h2>Add a transaction</h2><p>Record income or an expense in Philippine pesos.</p><div className="entry-mode" role="group" aria-label="Transaction entry method"><button type="button" className="secondary" aria-pressed={entryMode === 'manual'} onClick={() => setEntryMode('manual')}>Manual entry</button><button type="button" className="secondary" aria-pressed={entryMode === 'image'} onClick={() => setEntryMode('image')}>Upload image</button></div><div hidden={entryMode !== 'manual'}><form onSubmit={addEntry}>
      <div className="row"><label>Type<select name="type" value={entryType} onChange={e => { const next = e.target.value; setEntryType(next); if (next === 'income' || next === 'card_payment') setFunding('account'); if (next !== 'card_payment') setRepayPlanId(''); setError(''); }}><option value="expense">Expense</option><option value="income">Income</option><option value="card_payment">Repay card</option></select></label><label>Amount (PHP)<input name="amount" type="text" inputMode="decimal" placeholder="0.00" required value={amount} onChange={e => setAmount(e.target.value)} /></label></div>
      {entryType === 'card_payment' ? <>
        <div className="row"><label>Card to repay<select name="repay_card_id" required value={repayCardId} onChange={e => { setRepayCardId(e.target.value); setRepayPlanId(''); setError(''); }}><option value="" disabled>Choose a credit card</option>{cards.filter(card => !card.deletedAt).map(card => <option key={card.id} value={card.id}>{card.name}</option>)}</select></label><label>From account<select name="account_id" required value={repayAccountId} onChange={e => setRepayAccountId(e.target.value)}><option value="" disabled>Choose an account</option>{accounts.filter(account => !account.deletedAt).map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label></div>
        {repayPlans.length > 0 && <><label>Apply to installment<select name="plan_id" value={repayPlanId} onChange={e => { const next = e.target.value; setRepayPlanId(next); setError(''); const plan = repayPlans.find(item => item.id === next); const period = plan ? installmentNextPeriod(plan, entries) : null; if (period) { setAmount((period.total / 100).toFixed(2)); if (!repayAccountId || !accounts.some(account => account.id === repayAccountId && !account.deletedAt)) setRepayAccountId(plan.accountId || ''); } }}><option value="">Plain repayment</option>{repayPlans.map(plan => { const period = installmentNextPeriod(plan, entries); return <option key={plan.id} value={plan.id}>Pay {plan.name} · {period.index + 1}/{plan.months} – {money(period.total)}</option>; })}</select></label>{selectedRepayPlan && selectedRepayPeriod && <p className="field-note">Next: payment {selectedRepayPeriod.index + 1} of {selectedRepayPlan.months} · {money(selectedRepayPeriod.total)} · due {selectedRepayPeriod.dueDate}{selectedRepayPlan.autoPost ? ' · auto-pays on the due date' : ''}<br />The amount first pays this month&apos;s installment and following months oldest-first; anything left over is recorded as a plain card repayment.</p>}</>}
        <label>Date<input name="date" type="date" defaultValue={today()} required /></label>
        <label>Note <span className="optional">(optional)</span><input name="note" placeholder="Add a note" maxLength="250" /></label>
        <p className="field-note">Adds the amount back to the card&apos;s available credit and deducts it from the account. Not counted as income or spending. Category: Card payment.</p>
      </> : <>
        <div className="row"><label>Category<input name="category" placeholder="e.g. Groceries" maxLength="80" required /></label><label>Date<input name="date" type="date" defaultValue={today()} required /></label></div>
        <div className="entry-mode" role="group" aria-label="Funding source"><button type="button" className="secondary" aria-pressed={funding === 'account'} onClick={() => setFunding('account')}>Account</button>{entryType === 'expense' && <button type="button" className="secondary" aria-pressed={funding === 'card'} onClick={() => setFunding('card')}>Credit card</button>}</div>
        {funding === 'account' ? <label>Account<select name="account_id" required defaultValue=""><option value="" disabled>Choose an account</option>{accounts.filter(account => !account.deletedAt).map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label> : <label>Credit card<select name="card_id" required defaultValue=""><option value="" disabled>Choose a credit card</option>{cards.filter(card => !card.deletedAt).map(card => <option key={card.id} value={card.id}>{card.name}</option>)}{shared?.cards.filter(card => card.accepted_at && !card.revoked_at).map(card => <option key={card.id} value={card.id}>{card.name} (supplementary)</option>)}</select></label>}
        {accounts.every(account => account.deletedAt) && <p className="field-note">No accounts yet. <button type="button" className="link-button" onClick={() => setSection('Accounts')}>Add one under Accounts</button> to track cash, wallets and savings.</p>}
        <label>Note <span className="optional">(optional)</span><input name="note" placeholder="Add a note" maxLength="250" /></label>
      </>}
      {error && <p role="alert" className="error">{error}</p>}<button type={user ? 'submit' : 'button'} onClick={user ? undefined : onSignIn}>{user ? (entryType === 'card_payment' ? 'Repay card' : 'Add transaction') : 'Sign in to save'} <span>→</span></button>
    </form></div><div hidden={entryMode !== 'image'}><ImageEntry db={db} cards={cards} accounts={accounts} onSignIn={onSignIn} /></div></section><section className="panel"><div className="list-heading"><div><span className="eyebrow">YOUR ACTIVITY</span><h2>Transactions</h2></div><button className="secondary" onClick={user ? exportCsv : onSignIn}>{user ? 'Export CSV' : 'Sign in'}</button></div><p>{user ? 'Showing locally available data for the selected month.' : 'Sign in to view your transactions on this device.'}</p>
    {current.length === 0 ? <div className="empty"><div>✳</div><strong>Nothing here yet</strong><p>Your transactions will show up here.</p></div> : <ul>{current.map(entry => <li key={entry.id}><div><strong>{entry.category}</strong><small>{entry.date}{entry.card_id ? ` · ${cards.find(card => card.id === entry.card_id)?.name || shared?.cards.find(card => card.id === entry.card_id)?.name || 'Credit card'}` : ''}{entry.account ? ` · ${entry.account}` : ''}{entry.note ? ` · ${entry.note}` : ''}</small></div><div className="entry-end"><strong className={entry.type === 'income' ? 'positive' : ''}>{entry.type === 'income' ? '+' : '−'}{money(entry.amount)}</strong>{!entry.supplementary && <button type="button" className="transaction-icon" aria-label={`Edit ${entry.category} transaction`} title="Edit transaction" onClick={() => setEditingEntry(entry)}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg></button>}{entry.pendingSync ? <small>Waiting to sync</small> : <button type="button" className="transaction-icon transaction-delete" aria-label={`Delete ${entry.category} transaction`} title="Delete transaction" onClick={() => remove(entry.id, entry.supplementary)}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m5 4v6m4-6v6"/></svg></button>}</div></li>)}</ul>}
    </section></div></div><div hidden={section !== 'Plan'}><Plan db={db} plans={plans} accounts={accounts} cards={cards} onSignIn={onSignIn} /></div><div hidden={section !== 'Accounts'}><Accounts db={db} accounts={accounts} transfers={transfers} entries={entries} onSignIn={onSignIn} /></div><div hidden={section !== 'Cards'}><Cards db={db} user={user} cards={cards} accounts={accounts} entries={entries} reminders={reminders} shared={displayShared} installments={installments} onRefresh={() => syncNow.current?.()} onSignIn={onSignIn} /></div><div hidden={section !== 'Reminders'}><Reminders db={db} user={user} cards={cards} onSignIn={onSignIn} onDueCount={setDueCount} /></div><div hidden={section !== 'Split'}><Split db={db} user={user} breakdowns={breakdowns} splitParticipants={splitParticipants} breakdownExpenses={breakdownExpenses} onSignIn={onSignIn} /></div><footer>Made for a little more peace of mind. <span>PHP · Asia/Manila</span></footer>
  </main>;
}

function PlanList({ items, empty, date, fundingName, onPay, onSkip, onPause, onEdit, onDelete }) {
  if (!items.length) return <div className="empty"><div>✳</div><strong>No {empty} yet</strong><p>Add one with the form above.</p></div>;
  return <ul>{items.map(plan => {
    const overdue = plan.kind === 'bill' && !plan.paused && plan.nextDate < date;
    const status = plan.paused ? 'Paused' : overdue ? 'Overdue' : plan.nextDate === date ? 'Today' : 'Upcoming';
    return <li key={plan.id}><div><strong>{plan.name} <span className={`account-type ${plan.kind}`}>{PLAN_KINDS[plan.kind]}</span></strong><small>{scheduleLabel(plan)} · Next {plan.nextDate} · {status}</small><small>{fundingName(plan)} · {plan.kind === 'income' ? (plan.autoPost ? 'Auto-post on' : 'Auto-post off') : plan.sendTime ? `Alert ${plan.sendTime}` : 'No alert'}{plan.endDate ? ` · Ends ${plan.endDate}` : ''}</small>{overdue && <small className="account-imported">This occurrence is overdue.</small>}</div><div className="card-row-end"><div className="entry-end"><strong>{money(plan.amount)}</strong><small>{plan.kind === 'income' ? 'Income' : 'Bill'}</small></div><ActionsMenu label={`Actions for ${plan.name}`}>{plan.kind === 'bill' && <button type="button" disabled={plan.paused} onClick={() => onPay(plan)}>Mark paid</button>}<button type="button" onClick={() => onSkip(plan)}>Skip</button><button type="button" onClick={() => onPause(plan)}>{plan.paused ? 'Resume' : 'Pause'}</button><button type="button" onClick={() => onEdit(plan)}>Edit</button><button type="button" onClick={() => onDelete(plan)}>Delete</button></ActionsMenu></div></li>;
  })}</ul>;
}

function Plan({ db, plans, accounts, cards, onSignIn }) {
  const [error, setError] = useState('');
  const [kind, setKind] = useState('bill');
  const [frequency, setFrequency] = useState('monthly');
  const [category, setCategory] = useState('Bill');
  const [dayOne, setDayOne] = useState('1');
  const [dayTwo, setDayTwo] = useState('31');
  const [weekday, setWeekday] = useState('1');
  const [editing, setEditing] = useState(null);
  const [editKind, setEditKind] = useState('bill');
  const [editFrequency, setEditFrequency] = useState('monthly');
  const [editDayOne, setEditDayOne] = useState('1');
  const [editDayTwo, setEditDayTwo] = useState('31');
  const [editWeekday, setEditWeekday] = useState('1');
  const [paying, setPaying] = useState(null);
  const date = today();
  const active = plans.filter(plan => !plan.deletedAt).sort((left, right) => (left.nextDate || '').localeCompare(right.nextDate || ''));
  const bills = active.filter(plan => plan.kind === 'bill');
  const incomes = active.filter(plan => plan.kind === 'income');
  const forecast = forecastPlans(active, date, 30);

  function fundingName(plan) {
    if (plan.cardId) return cards.find(card => card.id === plan.cardId)?.name || 'Removed card';
    return accounts.find(account => account.id === plan.accountId)?.name || 'Removed account';
  }

  function changeFrequency(value) {
    setFrequency(value);
    if (value === 'monthly') setDayOne('1');
    else if (value === 'semimonthly') { setDayOne('15'); setDayTwo('31'); }
  }

  function changeEditFrequency(value) {
    setEditFrequency(value);
    if (value === 'monthly') setEditDayOne('1');
    else if (value === 'semimonthly') { setEditDayOne('15'); setEditDayTwo('31'); }
  }

  function startEdit(plan) {
    setEditing(plan);
    setEditKind(plan.kind);
    setEditFrequency(plan.frequency);
    setEditDayOne(String(plan.dayOne));
    setEditDayTwo(String(plan.dayTwo || 31));
    setEditWeekday(String(plan.weekday ?? 1));
    setPaying(null);
    setError('');
  }

  async function add(event) {
    event.preventDefault();
    if (!db) { onSignIn(); return; }
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      const { accountId, cardId } = planFunding(data);
      const fields = validatePlan({ kind, name: data.get('name'), amount: data.get('amount'), category: data.get('category'), frequency, dayOne: data.get('dayOne'), dayTwo: data.get('dayTwo'), weekday: data.get('weekday'), startDate: data.get('startDate'), endDate: data.get('endDate'), sendTime: data.get('sendTime'), autoPost: data.get('autoPost') === 'on', accountId, cardId }, { accounts, cards, today: date });
      const record = { id: crypto.randomUUID(), ...fields, paused: false };
      await addPlan(db, record);
      if (record.kind === 'bill') await scheduleBillPush(db, record);
      form.reset(); setKind('bill'); setFrequency('monthly'); setCategory('Bill'); setDayOne('1'); setDayTwo('31'); setWeekday('1'); setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not save this plan.'); }
  }

  async function saveEdit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const { accountId, cardId } = planFunding(data);
      const fields = validatePlan({ kind: editKind, name: data.get('name'), amount: data.get('amount'), category: data.get('category'), frequency: editFrequency, dayOne: data.get('dayOne'), dayTwo: data.get('dayTwo'), weekday: data.get('weekday'), startDate: data.get('startDate'), endDate: data.get('endDate'), sendTime: data.get('sendTime'), autoPost: data.get('autoPost') === 'on', accountId, cardId }, { accounts, cards, today: date, current: editing });
      await updatePlan(db, editing.id, fields, editing);
      if (editing.kind === 'bill') await cancelBillPush(db, editing, editing.nextDate);
      if (fields.kind === 'bill') await scheduleBillPush(db, { ...editing, ...fields });
      setEditing(null); setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not update this plan.'); }
  }

  async function remove(plan) {
    if (!window.confirm(`Delete ${plan.name}? Existing transactions will be kept.`)) return;
    try {
      await updatePlan(db, plan.id, { deletedAt: new Date().toISOString() }, plan);
      if (plan.kind === 'bill') await cancelBillPush(db, plan, plan.nextDate);
      if (editing?.id === plan.id) setEditing(null);
      if (paying?.id === plan.id) setPaying(null);
      setError('');
    } catch (err) { setError(err.message || 'Could not delete this plan.'); }
  }

  async function togglePause(plan) {
    try {
      await updatePlan(db, plan.id, { paused: !plan.paused }, plan);
      if (plan.kind === 'bill') {
        if (plan.paused) await scheduleBillPush(db, { ...plan, paused: false });
        else await cancelBillPush(db, plan, plan.nextDate);
      }
      setError('');
    } catch (err) { setError(err.message || 'Could not update this plan.'); }
  }

  async function skip(plan) {
    try {
      if (plan.kind === 'bill') await cancelBillPush(db, plan, plan.nextDate);
      const updated = await advancePlan(db, plan, plan.nextDate);
      if (updated.kind === 'bill' && !updated.paused) await scheduleBillPush(db, updated);
      setError('');
    } catch (err) { setError(err.message || 'Could not skip this occurrence.'); }
  }

  async function payBill(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const amount = toCentavos(String(data.get('amount')));
      const paymentDate = String(data.get('date'));
      const note = String(data.get('note') || '').trim() || paying.name;
      const account = paying.accountId ? accounts.find(item => item.id === paying.accountId && !item.deletedAt) : null;
      const card = paying.cardId ? cards.find(item => item.id === paying.cardId && !item.deletedAt) : null;
      if ((paying.accountId && !account) || (paying.cardId && !card)) throw new Error('The funding account or card is no longer available.');
      await cancelBillPush(db, paying, paying.nextDate);
      const { nextDate } = await recordBillPayment(db, paying, { date: paymentDate, occurrenceDate: paying.nextDate, amount, note, account, card });
      const updated = { ...paying, nextDate: nextDate || paying.nextDate, paused: paying.paused || !nextDate };
      if (!updated.paused) await scheduleBillPush(db, updated);
      setPaying(null); setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not record this bill.'); }
  }

  return <section className="panel reminder-panel"><span className="eyebrow">PLAN AHEAD</span><h2>Recurring plans</h2><p>Bills add an expense only when you confirm them. Salary posts automatically on or after its cutoff date. Bills can also schedule a push reminder.</p>
    {error && <p role="alert" className="error">{error}</p>}
    <section className="panel"><span className="eyebrow">NEXT 30 DAYS</span><h2>Expected money flow</h2>{forecast.length ? <ul>{forecast.map(item => <li key={item.id}><div><strong>{item.name}</strong><small>{item.date} · {item.kind === 'income' ? 'Salary' : 'Bill'}</small></div><div className="entry-end"><strong className={item.kind === 'income' ? 'positive' : ''}>{item.kind === 'income' ? '+' : '−'}{money(item.amount)}</strong></div></li>)}</ul> : <div className="empty"><div>✳</div><strong>Nothing scheduled</strong><p>Add a bill or salary plan below.</p></div>}</section>
    {paying && <form key={paying.id} onSubmit={payBill}><h2>Record {paying.name}</h2><p>Due {paying.nextDate}. Change the payment date if you paid on a different day.</p><div className="row"><label>Amount (PHP)<input name="amount" inputMode="decimal" defaultValue={(paying.amount / 100).toFixed(2)} required /></label><label>Payment date<input name="date" type="date" defaultValue={date} required /></label></div><label>Note <span className="optional">(optional)</span><input name="note" maxLength="250" defaultValue={paying.name} /></label><div className="auth-actions"><button type="submit">Record payment</button><button type="button" className="secondary" onClick={() => { setPaying(null); setError(''); }}>Cancel</button></div></form>}
    <form onSubmit={add}><h2>Add a plan</h2><div className="entry-mode" role="group" aria-label="Plan type"><button type="button" className="secondary" aria-pressed={kind === 'bill'} onClick={() => { setKind('bill'); setCategory('Bill'); }}>Bill</button><button type="button" className="secondary" aria-pressed={kind === 'income'} onClick={() => { setKind('income'); setCategory('Salary'); }}>Salary</button></div><div className="row"><label>Name<input name="name" maxLength="80" required placeholder={kind === 'income' ? 'e.g. Salary' : 'e.g. Internet'} /></label><label>Amount (PHP)<input name="amount" inputMode="decimal" required placeholder="0.00" /></label></div><div className="row"><label>Category<input name="category" maxLength="80" value={category} onChange={event => setCategory(event.target.value)} required /></label><label>Start date<input name="startDate" type="date" defaultValue={date} required /></label></div><div className="row"><label>Frequency<select value={frequency} onChange={event => changeFrequency(event.target.value)}>{Object.entries(PLAN_FREQUENCIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>{frequency === 'weekly' ? <label>Weekday<select name="weekday" value={weekday} onChange={event => setWeekday(event.target.value)}>{PLAN_WEEKDAYS.map((label, index) => <option key={label} value={index}>{label}</option>)}</select></label> : <label>{frequency === 'semimonthly' ? 'First cutoff day' : 'Day of month'}<input name="dayOne" type="number" min="1" max="31" value={dayOne} onChange={event => setDayOne(event.target.value)} required /></label>}</div>{frequency === 'semimonthly' && <label>Second cutoff day <span className="optional">(31 = last day)</span><input name="dayTwo" type="number" min="1" max="31" value={dayTwo} onChange={event => setDayTwo(event.target.value)} required /></label>}<div className="row">{kind === 'income' ? <label>Account<select name="funding" required defaultValue=""><option value="" disabled>Choose an account</option>{accounts.filter(account => !account.deletedAt).map(account => <option key={account.id} value={`account:${account.id}`}>{account.name}</option>)}</select></label> : <label>Paid from<select name="funding" required defaultValue=""><option value="" disabled>Choose an account or card</option>{accounts.filter(account => !account.deletedAt).map(account => <option key={account.id} value={`account:${account.id}`}>{account.name}</option>)}{cards.filter(card => !card.deletedAt).map(card => <option key={card.id} value={`card:${card.id}`}>{card.name} (credit card)</option>)}</select></label>}{kind === 'bill' && <label>Notification time <span className="optional">(optional)</span><input name="sendTime" type="time" defaultValue="08:00" /></label>}</div>{kind === 'income' && <label className="history-select"><input type="checkbox" name="autoPost" defaultChecked /> Auto-post salary on the cutoff date</label>}<label>End date <span className="optional">(optional)</span><input name="endDate" type="date" /></label><button type={db ? 'submit' : 'button'} onClick={db ? undefined : onSignIn}>{db ? 'Add plan' : 'Sign in to add a plan'}</button></form>
    {editing && <form key={editing.id} onSubmit={saveEdit}><h2>Edit plan</h2><div className="entry-mode" role="group" aria-label="Plan type"><button type="button" className="secondary" aria-pressed={editKind === 'bill'} onClick={() => setEditKind('bill')}>Bill</button><button type="button" className="secondary" aria-pressed={editKind === 'income'} onClick={() => setEditKind('income')}>Salary</button></div><div className="row"><label>Name<input name="name" maxLength="80" required defaultValue={editing.name} /></label><label>Amount (PHP)<input name="amount" inputMode="decimal" required defaultValue={(editing.amount / 100).toFixed(2)} /></label></div><label>Category<input name="category" maxLength="80" required defaultValue={editing.category} /></label><div className="row"><label>Start date<input name="startDate" type="date" required defaultValue={editing.startDate} /></label><label>End date <span className="optional">(optional)</span><input name="endDate" type="date" defaultValue={editing.endDate || ''} /></label></div><div className="row"><label>Frequency<select value={editFrequency} onChange={event => changeEditFrequency(event.target.value)}>{Object.entries(PLAN_FREQUENCIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>{editFrequency === 'weekly' ? <label>Weekday<select name="weekday" value={editWeekday} onChange={event => setEditWeekday(event.target.value)}>{PLAN_WEEKDAYS.map((label, index) => <option key={label} value={index}>{label}</option>)}</select></label> : <label>{editFrequency === 'semimonthly' ? 'First cutoff day' : 'Day of month'}<input name="dayOne" type="number" min="1" max="31" value={editDayOne} onChange={event => setEditDayOne(event.target.value)} required /></label>}</div>{editFrequency === 'semimonthly' && <label>Second cutoff day <span className="optional">(31 = last day)</span><input name="dayTwo" type="number" min="1" max="31" value={editDayTwo} onChange={event => setEditDayTwo(event.target.value)} required /></label>}<div className="row">{editKind === 'income' ? <label>Account<select name="funding" required defaultValue={editing.accountId ? `account:${editing.accountId}` : ''}><option value="" disabled>Choose an account</option>{accounts.filter(account => !account.deletedAt).map(account => <option key={account.id} value={`account:${account.id}`}>{account.name}</option>)}</select></label> : <label>Paid from<select name="funding" required defaultValue={editing.cardId ? `card:${editing.cardId}` : editing.accountId ? `account:${editing.accountId}` : ''}><option value="" disabled>Choose an account or card</option>{accounts.filter(account => !account.deletedAt).map(account => <option key={account.id} value={`account:${account.id}`}>{account.name}</option>)}{cards.filter(card => !card.deletedAt).map(card => <option key={card.id} value={`card:${card.id}`}>{card.name} (credit card)</option>)}</select></label>}{editKind === 'bill' && <label>Notification time <span className="optional">(optional)</span><input name="sendTime" type="time" defaultValue={editing.sendTime || ''} /></label>}</div>{editKind === 'income' && <label className="history-select"><input type="checkbox" name="autoPost" defaultChecked={editing.autoPost} /> Auto-post salary on the cutoff date</label>}<div className="auth-actions"><button type="submit">Save changes</button><button type="button" className="secondary" onClick={() => { setEditing(null); setError(''); }}>Cancel</button></div></form>}
    <section className="plan-lists"><h2>Bills</h2><PlanList items={bills} empty="bills" date={date} fundingName={fundingName} onPay={plan => { setPaying(plan); setEditing(null); setError(''); }} onSkip={skip} onPause={togglePause} onEdit={startEdit} onDelete={remove} /><h2>Salary</h2><PlanList items={incomes} empty="salary plans" date={date} fundingName={fundingName} onPay={plan => { setPaying(plan); setEditing(null); setError(''); }} onSkip={skip} onPause={togglePause} onEdit={startEdit} onDelete={remove} /></section>
  </section>;
}

function Accounts({ db, accounts, transfers, entries, onSignIn }) {
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [movement, setMovement] = useState(null);
  const visible = accounts.filter(account => !account.deletedAt);
  const total = totalBalance(accounts, entries, transfers);
  const recentTransfers = [...transfers].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10);

  async function add(event) {
    event.preventDefault();
    if (!db) { onSignIn(); return; }
    const form = event.currentTarget;
    try {
      const record = validateAccount(Object.fromEntries(new FormData(form)));
      await addAccount(db, { id: crypto.randomUUID(), ...record });
      form.reset(); setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not save this account.'); }
  }

  async function saveEdit(event) {
    event.preventDefault();
    try {
      await updateAccount(db, editing.id, { ...validateAccount(Object.fromEntries(new FormData(event.currentTarget))), imported: false }, editing);
      setEditing(null); setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not update this account.'); }
  }

  async function remove(account) {
    if (!window.confirm(`Remove ${account.name}? Its transactions and transfers will be kept, but the account will no longer appear in your balances.`)) return;
    try { await updateAccount(db, account.id, { deletedAt: new Date().toISOString() }, account); if (editing?.id === account.id) setEditing(null); setError(''); }
    catch (err) { setError(err.message || 'Could not remove this account.'); }
  }

  async function saveMovement(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      if (movement.mode === 'transfer') {
        const record = validateTransfer({ fromAccountId: movement.account.id, toAccountId: data.get('to_account_id'), amount: data.get('amount'), date: data.get('date'), note: data.get('note') });
        await addTransfer(db, { id: crypto.randomUUID(), ...record });
      } else {
        const amount = toCentavos(String(data.get('amount')));
        const category = String(data.get('category')).trim();
        if (!category) throw new Error('Enter a category.');
        await addTransaction(db, { id: crypto.randomUUID(), type: movement.mode === 'add' ? 'income' : 'expense', amount, category, date: data.get('date'), account: movement.account.name, account_id: movement.account.id, note: String(data.get('note')).trim(), card_id: '' });
      }
      setMovement(null); setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not save this money movement.'); }
  }

  async function removeTransfer(transfer) {
    if (!window.confirm('Delete this transfer? Balances will be restored.')) return;
    try { await deleteTransfer(db, transfer.id); setError(''); }
    catch (err) { setError(err.message || 'Could not delete this transfer.'); }
  }

  return <section className="panel reminder-panel"><span className="eyebrow">YOUR MONEY</span><h2>Accounts</h2><p>Cash, e-wallets, banks and savings. Balances are estimated from your opening balance, transactions and transfers.</p>
    <div className="account-total"><span>Total across accounts</span><strong>{money(total)}</strong></div>
    {error && <p role="alert" className="error">{error}</p>}
    <form onSubmit={add}><h2>Add an account</h2><div className="row"><label>Account name<input name="name" maxLength="80" required placeholder="e.g. Maya" /></label><label>Type<select name="type" defaultValue="cash">{Object.entries(ACCOUNT_TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div><div className="row"><label>Opening balance (PHP)<input name="openingBalance" inputMode="decimal" placeholder="0.00" /></label><label>Savings target (PHP) <span className="optional">(savings only)</span><input name="target" inputMode="decimal" placeholder="0.00" /></label></div><button type={db ? 'submit' : 'button'} onClick={db ? undefined : onSignIn}>{db ? 'Add account' : 'Sign in to add an account'}</button></form>
    {editing && <form key={editing.id} onSubmit={saveEdit}><h2>Edit account</h2><div className="row"><label>Account name<input name="name" maxLength="80" required defaultValue={editing.name} /></label><label>Type<select name="type" defaultValue={editing.type}>{Object.entries(ACCOUNT_TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div><div className="row"><label>Opening balance (PHP)<input name="openingBalance" inputMode="decimal" defaultValue={(editing.openingBalance / 100).toFixed(2)} /></label><label>Savings target (PHP) <span className="optional">(savings only)</span><input name="target" inputMode="decimal" defaultValue={editing.target ? (editing.target / 100).toFixed(2) : ''} placeholder="0.00" /></label></div><div className="auth-actions"><button type="submit">Save changes</button><button type="button" className="secondary" onClick={() => { setEditing(null); setError(''); }}>Cancel</button></div></form>}
    {movement && <form key={`${movement.mode}-${movement.account.id}`} onSubmit={saveMovement}><h2>{movement.mode === 'add' ? `Add money to ${movement.account.name}` : movement.mode === 'withdraw' ? `Withdraw from ${movement.account.name}` : `Transfer from ${movement.account.name}`}</h2><p>{movement.mode === 'transfer' ? 'Move money between your accounts. Transfers do not count as income or spending.' : movement.mode === 'add' ? 'Money coming in from outside Hati. This counts as income.' : 'Money leaving Hati. This counts as an expense. To move money to another account, use Transfer.'}</p>{movement.mode === 'transfer' && <label>To account<select name="to_account_id" required defaultValue=""><option value="" disabled>Choose an account</option>{visible.filter(account => account.id !== movement.account.id).map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>}<div className="row"><label>Amount (PHP)<input name="amount" inputMode="decimal" required placeholder="0.00" /></label><label>Date<input name="date" type="date" defaultValue={today()} required /></label></div>{movement.mode !== 'transfer' && <label>Category<input name="category" maxLength="80" required defaultValue={movement.mode === 'add' ? 'Deposit' : 'Withdrawal'} /></label>}<label>Note <span className="optional">(optional)</span><input name="note" maxLength="250" placeholder="Add a note" /></label><div className="auth-actions"><button type="submit">{movement.mode === 'add' ? 'Add money' : movement.mode === 'withdraw' ? 'Withdraw' : 'Transfer'}</button><button type="button" className="secondary" onClick={() => { setMovement(null); setError(''); }}>Cancel</button></div></form>}
    {visible.length === 0 ? <div className="empty"><div>✳</div><strong>No accounts yet</strong><p>Add cash, Maya, Maribank or a savings account to start tracking balances.</p></div> : <ul>{visible.map(account => {
      const balance = accountBalance(account, entries, transfers);
      const progress = savingsProgress(account, balance);
      return <li key={account.id}><div><strong>{account.name} <span className={`account-type ${account.type}`}>{ACCOUNT_TYPES[account.type]}</span></strong><small>{account.target ? `Target ${money(account.target)} · ` : ''}Opening {money(account.openingBalance)}</small>{account.imported && <small className="account-imported">Imported from an earlier payment account. Review its type and opening balance.</small>}{progress && <div className="account-progress" role="progressbar" aria-valuenow={progress.percent} aria-valuemin="0" aria-valuemax="100" aria-label={`${account.name} savings progress`}><span style={{ width: `${progress.percent}%` }} /></div>}</div><div className="card-row-end"><div className="entry-end"><strong>{money(balance)}</strong><small>{progress ? `${progress.percent}% saved` : 'Balance'}</small></div><ActionsMenu label={`Actions for ${account.name}`}><button type="button" onClick={() => { setMovement({ mode: 'add', account }); setEditing(null); setError(''); }}>Add money</button><button type="button" onClick={() => { setMovement({ mode: 'withdraw', account }); setEditing(null); setError(''); }}>Withdraw</button><button type="button" disabled={visible.length < 2} onClick={() => { setMovement({ mode: 'transfer', account }); setEditing(null); setError(''); }}>Transfer</button><button type="button" onClick={() => { setEditing(account); setMovement(null); setError(''); }}>Edit</button><button type="button" onClick={() => remove(account)}>Remove</button></ActionsMenu></div></li>;
    })}</ul>}
    {recentTransfers.length > 0 && <section className="recent-transfers"><h2>Recent transfers</h2><ul>{recentTransfers.map(transfer => {
      const from = accounts.find(account => account.id === transfer.fromAccountId)?.name || 'Removed account';
      const to = accounts.find(account => account.id === transfer.toAccountId)?.name || 'Removed account';
      return <li key={transfer.id}><div><strong>{from} → {to}</strong><small>{transfer.date}{transfer.note ? ` · ${transfer.note}` : ''}</small></div><div className="entry-end"><strong>{money(transfer.amount)}</strong><button className="delete" aria-label={`Delete transfer from ${from} to ${to}`} onClick={() => removeTransfer(transfer)}>Delete</button></div></li>;
    })}</ul></section>}
  </section>;
}

function ActionsMenu({ label, children }) {
  return <details className="actions-menu" onClick={event => { if (event.target.closest('button')) event.currentTarget.open = false; }}><summary aria-label={label} title={label}>⋯</summary><div className="actions-menu-items">{children}</div></details>;
}

function Cards({ db, user, cards, accounts, entries, reminders, shared, installments, onRefresh, onSignIn }) {
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  async function add(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      const name = String(data.get('name')).trim();
      if (!name) throw new Error('Enter a card name.');
      await addCard(db, { id: crypto.randomUUID(), name, limit: toCentavos(String(data.get('limit'))) });
      form.reset(); setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not save this card.'); }
  }
  async function saveEdit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const name = String(data.get('name')).trim();
      if (!name) throw new Error('Enter a card name.');
      await updateCard(db, editing.id, { name, limit: toCentavos(String(data.get('limit'))) }, editing);
      setEditing(null); setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not update this card.'); }
  }
  async function removeCard(card) {
    if (!window.confirm(`Remove ${card.name}? Existing transactions and reminders will be kept.`)) return;
    try { await updateCard(db, card.id, { deletedAt: new Date().toISOString() }, card); setEditing(null); setError(''); }
    catch (err) { setError(err.message || 'Could not remove this card.'); }
  }
  return <section className="panel reminder-panel"><span className="eyebrow">YOUR CREDIT</span><h2>Credit cards</h2><p>Cards, recorded expenses and paid reminders sync to your account. Available credit updates after changes sync.</p>
    <form onSubmit={add}><div className="row"><label>Card name<input name="name" maxLength="80" required placeholder="e.g. Visa" /></label><label>Credit limit (PHP)<input name="limit" inputMode="decimal" required placeholder="0.00" /></label></div><button type={db ? 'submit' : 'button'} onClick={db ? undefined : onSignIn}>{db ? 'Add card' : 'Sign in to add a card'}</button></form>
    {error && <p role="alert" className="error">{error}</p>}
    {editing && <form key={editing.id} onSubmit={saveEdit}><h2>Edit card</h2><div className="row"><label>Card name<input name="name" maxLength="80" required defaultValue={editing.name} /></label><label>Credit limit (PHP)<input name="limit" inputMode="decimal" required defaultValue={(editing.limit / 100).toFixed(2)} /></label></div><div className="auth-actions"><button type="submit">Save changes</button><button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button></div></form>}
    {cards.some(card => !card.deletedAt) && <ul>{cards.filter(card => !card.deletedAt).map(card => <li key={card.id}><div><strong>{card.name}</strong><small>Credit limit {money(card.limit)}</small></div><div className="card-row-end"><div className="entry-end">{shared ? <><strong>{money(Math.max(0, Math.min(card.limit, availableCredit(card, entries, reminders, [...shared.primaryAllocations, ...shared.allocations]) - supplementarySpent(card.id, shared.cards, shared.transactions))))}</strong><small>Estimated available credit</small></> : <small>Sync to load shared credit</small>}</div><ActionsMenu label={`Actions for ${card.name}`}><button type="button" onClick={() => { setEditing(card); setError(''); }}>Edit</button><button type="button" onClick={() => removeCard(card)}>Remove</button></ActionsMenu></div></li>)}</ul>}
    <Installments db={db} cards={cards} accounts={accounts} entries={entries} installments={installments || []} onSignIn={onSignIn} />
    {user && <SupplementaryCards user={user} cards={cards} shared={shared} onRefresh={onRefresh} />}
  </section>;
}

function SupplementaryCards({ user, cards, shared, onRefresh }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef(null);
  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    return () => abort.abort();
  }, [user.id]);
  async function action(name, args) {
    if (!navigator.onLine) { setError('Connect to manage supplementary cards.'); return false; }
    const signal = controller.current.signal;
    setBusy(true); setError('');
    try { const { error } = await supabase.rpc(name, args).abortSignal(signal); if (error) throw error; if (!signal.aborted) onRefresh(); return !signal.aborted; }
    catch (err) { if (!signal.aborted) setError(err.message || 'Could not update supplementary card.'); return false; }
    finally { if (!signal.aborted) setBusy(false); }
  }
  async function invite(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      const name = String(data.get('name')).trim();
      if (!name) throw new Error('Enter a supplementary card name.');
      if (await action('invite_supplementary_card', { p_primary_card_id: data.get('primary'), p_email: String(data.get('email')).trim(), p_name: name, p_limit: toCentavos(String(data.get('limit'))) })) form.reset();
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not create invitation.'); }
  }
  return <section className="supplementary-cards"><h2>Supplementary cards</h2><p>The cardholder signs in with the invited, confirmed email and accepts here; no email is sent automatically. Supplementary purchases, including their category, account and note, are visible to both participants. Invitations require a connection. Shared credit is estimated from recorded activity and may differ from the bank.</p>
    {cards.some(card => !card.deletedAt) && <form onSubmit={invite}><div className="row"><label>Primary card<select name="primary" required defaultValue=""><option value="" disabled>Choose a card</option>{cards.filter(card => !card.deletedAt).map(card => <option key={card.id} value={card.id}>{card.name}</option>)}</select></label><label>Cardholder email<input type="email" name="email" required maxLength="254" /></label></div><div className="row"><label>Supplementary card name<input name="name" required maxLength="80" /></label><label>Supplementary limit (PHP)<input name="limit" inputMode="decimal" required /></label></div><button disabled={busy} type="submit">Invite cardholder</button></form>}
    {error && <p role="alert" className="error">{error}</p>}
    {!shared ? <p>Connect and sync to load supplementary cards.</p> : shared.cards.some(card => !card.removed_at) && <ul>{shared.cards.filter(card => !card.removed_at).map(card => {
      const balance = shared.balances[card.id];
      const pendingForPrimary = shared.transactions.filter(entry => entry.pendingSync && shared.cards.some(item => item.id === entry.supplementary_card_id && item.primary_card_id === card.primary_card_id)).reduce((sum, entry) => sum + Number(entry.amount), 0);
      const pendingForCard = shared.transactions.filter(entry => entry.pendingSync && entry.supplementary_card_id === card.id).reduce((sum, entry) => sum + Number(entry.amount), 0);
      const sharedAvailable = balance && Math.max(0, Number(balance.shared_available) - pendingForPrimary);
      const supplementaryAvailable = balance && Math.max(0, Math.min(sharedAvailable, Number(balance.supplementary_available) - pendingForCard));
      return <li key={card.id}><div><strong>{card.name}</strong><small>{card.revoked_at ? 'Access revoked' : card.accepted_at ? 'Accepted' : 'Invitation pending'} · {card.owner_id === user.id ? card.invitee_email : 'Shared with you'} · Limit {money(Number(card.credit_limit))}</small>{balance && <small>Shared available {money(sharedAvailable)} · Supplementary available {money(supplementaryAvailable)}</small>}{shared.transactions.filter(entry => entry.supplementary_card_id === card.id && !entry.deleted_at).sort((a, b) => b.date.localeCompare(a.date)).map(entry => <small key={entry.id}>{entry.date} · {entry.category}{entry.account ? ` · ${entry.account}` : ''}{entry.note ? ` · ${entry.note}` : ''} · {money(Number(entry.amount))}{entry.created_by === user.id ? ' · You' : entry.created_by === card.owner_id ? ' · Primary cardholder' : ' · Supplementary cardholder'}{entry.pendingSync ? ' · Pending sync' : ''}</small>)}</div><div className="entry-end">{!card.revoked_at && !card.accepted_at && card.owner_id !== user.id && <button type="button" className="secondary" disabled={busy} onClick={() => action('accept_supplementary_card', { p_id: card.id })}>Accept</button>}{card.owner_id === user.id && <ActionsMenu label={`Actions for ${card.name}`}>{!card.revoked_at && <button type="button" disabled={busy} onClick={() => { if (window.confirm('Revoke access to this supplementary card? Existing purchases will be kept. Unsynced purchases on the cardholder’s device cannot be uploaded after access is revoked.')) action('revoke_supplementary_card', { p_id: card.id }); }}>Revoke access</button>}<button type="button" disabled={busy} onClick={() => { if (window.confirm('Remove this supplementary card? Access will be revoked, but existing purchases will still count toward your primary card balance. Unsynced purchases on the cardholder’s device cannot be uploaded afterward.')) action('remove_supplementary_card', { p_id: card.id }); }}>Remove card</button></ActionsMenu>}</div></li>;
    })}</ul>}
    {shared && shared.cards.some(card => card.owner_id === user.id && card.removed_at && shared.transactions.some(entry => entry.supplementary_card_id === card.id && !entry.deleted_at)) && <details className="removed-card-history"><summary>Removed supplementary card history</summary><ul>{shared.cards.filter(card => card.owner_id === user.id && card.removed_at).map(card => <li key={card.id}><div><strong>{card.name}</strong>{shared.transactions.filter(entry => entry.supplementary_card_id === card.id && !entry.deleted_at).sort((a, b) => b.date.localeCompare(a.date)).map(entry => <small key={entry.id}>{entry.date} · {entry.category}{entry.account ? ` · ${entry.account}` : ''}{entry.note ? ` · ${entry.note}` : ''} · {money(Number(entry.amount))}</small>)}</div></li>)}</ul></details>}
  </section>;
}

function Reminders({ db, user, cards, onSignIn, onDueCount }) {
  const [reminders, setReminders] = useState([]);
  const [editing, setEditing] = useState(null);
  const [statementReview, setStatementReview] = useState(null);
  const [error, setError] = useState('');
  const [date, setDate] = useState('');
  const [repeat, setRepeat] = useState('');
  const [repeatDay, setRepeatDay] = useState('');
  const [editRepeat, setEditRepeat] = useState('');
  const [editRepeatDay, setEditRepeatDay] = useState('');
  const [paying, setPaying] = useState(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const sharedController = useRef(null);
  const statementHeading = useRef(null);
  const reviewId = statementReview?.reminder.id;
  useEffect(() => { if (reviewId) statementHeading.current?.focus(); }, [reviewId]);
  useEffect(() => {
    const controller = new AbortController();
    sharedController.current = controller;
    const update = () => setDate(today());
    update();
    window.addEventListener('focus', update);
    const subscription = db && liveQuery(() => db.reminders.orderBy('dueDate').toArray()).subscribe({ next: items => setReminders(items.filter(item => !item.deleted)), error: () => setError('Could not read reminders.') });
    return () => { controller.abort(); window.removeEventListener('focus', update); subscription?.unsubscribe(); };
  }, [db]);

  async function add(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const title = String(data.get('title')).trim();
    if (!title) { setError('Enter a payment name.'); return; }
    try {
      const cardId = String(data.get('cardId') || '');
      if (cardId && !cards.some(card => card.id === cardId && !card.deletedAt)) throw new Error('Select a valid credit card.');
      const amount = toNonNegativeCentavos(String(data.get('amount')));
      const id = crypto.randomUUID();
      const time = String(data.get('notifyTime') || '');
      const monthlyDay = repeat === 'monthly' ? Number(data.get('repeatDay')) : 0;
      if (repeat === 'monthly' && (!Number.isInteger(monthlyDay) || monthlyDay < 1 || monthlyDay > 31)) throw new Error('Choose a day between 1 and 31.');
      let dueDate = monthlyDay ? nextMonthlyDate(monthlyDay, today()) : String(data.get('dueDate') || '');
      if (!monthlyDay && !dueDate) throw new Error('Choose a due date.');
      let sendAt = time ? reminderSendAt(dueDate, time) : '';
      if (monthlyDay && sendAt && new Date(sendAt) <= new Date()) {
        dueDate = nextMonthlyDate(monthlyDay, addDays(dueDate, 1));
        sendAt = time ? reminderSendAt(dueDate, time) : '';
      }
      const statementDate = String(data.get('statementDate') || '');
      if (statementDate && !cardId) throw new Error('Choose a primary card for a statement closing date.');
      if (sendAt && new Date(sendAt) <= new Date()) throw new Error('Choose a future notification time.');
      await addReminder(db, { id, title, dueDate, paid: false, cardId, amount, sendAt, statementDate, repeatDay: monthlyDay, seriesId: monthlyDay ? id : '', repeatMonthly: Boolean(monthlyDay) });
      form.reset(); setRepeat(''); setRepeatDay(''); setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not save this reminder on this device.'); }
  }

  async function markPaid(reminder) {
    if (!reminder.paid && !reminder.amount) {
      setPaying(reminder); setPaymentAmount(''); setError('');
      return;
    }
    try { await payReminder(reminder, reminder.amount); }
    catch (error) { if (!sharedController.current?.signal.aborted) setError(error.message || 'Could not update this reminder.'); }
  }

  async function recordPayment(event) {
    event.preventDefault();
    try {
      const amount = toNonNegativeCentavos(paymentAmount);
      if (!amount) throw new Error('Enter an amount greater than zero.');
      const reminder = paying;
      setPaying(null);
      await payReminder(reminder, amount);
    } catch (error) { setError(error.message || 'Could not update this reminder.'); }
  }

  async function payReminder(reminder, payAmount) {
    if (!reminder.paid && reminder.cardId) {
      if (!navigator.onLine) throw new Error('Connect to review supplementary purchases before recording a card payment.');
      if (await db.syncQueue.count()) throw new Error('Sync pending changes before recording this card payment.');
      await syncTransactions(db, user.id, sharedController.current.signal);
      if (sharedController.current.signal.aborted) return;
      if (await db.syncQueue.count()) throw new Error('Sync pending changes before recording this card payment.');
      const fresh = await loadSupplementary(supabase, sharedController.current.signal);
      if (sharedController.current.signal.aborted) return;
      const hasSupplementary = fresh.cards.some(card => card.primary_card_id === reminder.cardId && card.owner_id === user.id && card.accepted_at);
      if (hasSupplementary && !reminder.statementDate) throw new Error('Edit this reminder to add the statement closing date before paying.');
      if (reminder.statementDate) {
        if (reminder.statementDate > today()) throw new Error('The statement closing date cannot be in the future.');
        const purchases = statementPurchases(reminder.cardId, reminder.statementDate, fresh.cards, fresh.transactions, fresh.allocations);
        const alreadyPaid = new Set(fresh.primaryAllocations.map(item => item.transaction_id));
        const primary = (await db.transactions.toArray()).filter(entry => entry.card_id === reminder.cardId && entry.type === 'expense' && entry.date <= reminder.statementDate && !alreadyPaid.has(entry.id));
        if (sharedController.current.signal.aborted) return;
        setStatementReview({ reminder, payAmount, items: [...primary.map(entry => ({ ...entry, card: 'primary', selected: false })), ...purchases.map(entry => ({ ...entry, card: 'supplementary', selected: false }))] });
        setError('');
        return;
      }
    }
    if (reminder.paid) {
      await setReminderPaid(db, reminder.id, false, undefined, reminder.syncVersion);
    } else {
      if (payAmount !== reminder.amount) {
        await updateReminder(db, reminder.id, { amount: payAmount }, reminder.syncVersion);
      }
      await setReminderPaid(db, reminder.id, true);
    }
    setError('');
  }

  async function confirmStatement(event) {
    event.preventDefault();
    try {
      if (await db.syncQueue.count()) throw new Error('Sync pending changes before recording this card payment.');
      const selected = statementReview.items.filter(item => item.selected);
      const total = selected.reduce((sum, item) => sum + Number(item.amount), 0);
      if (total > statementReview.payAmount) throw new Error('Selected purchases exceed the payment amount.');
      const reminder = statementReview.reminder;
      if (statementReview.payAmount !== reminder.amount) {
        await updateReminder(db, reminder.id, { amount: statementReview.payAmount }, reminder.syncVersion);
      }
      const currentReminder = await db.reminders.get(reminder.id);
      await setReminderPaid(db, currentReminder.id, true, selected.map(item => ({ transactionId: item.id, card: item.card, amount: Number(item.amount) })));
      setStatementReview(null); setError('');
    } catch (err) { setError(err.message || 'Could not record the statement payment.'); }
  }

  async function saveEdit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const title = String(data.get('title')).trim();
      if (!title) throw new Error('Enter a payment name.');
      const cardId = String(data.get('cardId') || '');
      if (cardId && cardId !== editing.cardId && !cards.some(card => card.id === cardId && !card.deletedAt)) throw new Error('Select a valid credit card.');
      const amount = toNonNegativeCentavos(String(data.get('amount')));
      const monthlyDay = editRepeat === 'monthly' ? Number(data.get('repeatDay')) : 0;
      if (editRepeat === 'monthly' && (!Number.isInteger(monthlyDay) || monthlyDay < 1 || monthlyDay > 31)) throw new Error('Choose a day between 1 and 31.');
      let dueDate = editing.dueDate;
      if (monthlyDay) {
        if (monthlyDay !== editing.repeatDay) dueDate = nextMonthlyDate(monthlyDay, today());
      } else {
        dueDate = String(data.get('dueDate') || '');
        if (!dueDate) throw new Error('Choose a due date.');
      }
      const statementDate = String(data.get('statementDate') || '');
      if (statementDate && !cardId) throw new Error('Choose a primary card for a statement closing date.');
      if (editing.paid && (statementDate !== (editing.statementDate || '') || cardId !== (editing.cardId || '') || amount !== editing.amount)) throw new Error('Undo the payment before changing its card, amount or statement date.');
      const time = String(data.get('notifyTime') || '');
      let sendAt = time ? reminderSendAt(dueDate, time) : '';
      if (monthlyDay && sendAt && new Date(sendAt) <= new Date()) {
        dueDate = nextMonthlyDate(monthlyDay, addDays(dueDate, 1));
        sendAt = time ? reminderSendAt(dueDate, time) : '';
      }
      if (sendAt && sendAt !== (editing.sendAt || '') && new Date(sendAt) <= new Date()) throw new Error('Choose a future notification time.');
      const seriesId = monthlyDay ? (editing.seriesId || editing.id) : '';
      await updateReminder(db, editing.id, { title, dueDate, cardId, amount, sendAt, statementDate, repeatDay: monthlyDay, seriesId, repeatMonthly: Boolean(monthlyDay) }, editing.syncVersion);
      setEditing(null); setError('');
    } catch (err) { setError(err.issues?.[0]?.message || err.message || 'Could not update this reminder.'); }
  }

  async function removeReminder(reminder) {
    if (!window.confirm(`Delete ${reminder.title}?${reminder.paid && reminder.cardId ? ' Its payment will no longer replenish the card balance.' : ''}`)) return;
    try {
      await updateReminder(db, reminder.id, { deleted: true }, reminder.syncVersion);
      setEditing(null); setError('');
    } catch (err) { setError(err.message || 'Could not delete this reminder.'); }
  }

  const due = reminders.filter(reminder => !reminder.paid && reminder.dueDate <= date);
  useEffect(() => { onDueCount(due.length); }, [due.length, onDueCount]);
  return <section className="panel reminder-panel"><span className="eyebrow">PAYMENT CHECKLIST</span><h2>Remind me</h2><p>Reminders sync to your account. Enable notifications and choose a time for an alert on the due date (Asia/Manila). Monthly reminders repeat on the day you pick. Offline changes take effect on the server after sync.</p><EnableNotificationsButton user={user} onSignIn={onSignIn} />
    {due.length > 0 && <aside className="notice reminder-alert" role="status"><strong>{due.length} payment{due.length === 1 ? '' : 's'} due or overdue.</strong> Review your checklist below.</aside>}
    <form onSubmit={add}><div className="row"><label>Payment name<input name="title" maxLength="80" required placeholder="e.g. Internet bill" /></label>{repeat === 'monthly' ? <label key="repeat-day">Repeat monthly on day<input name="repeatDay" type="number" min="1" max="31" value={repeatDay} onChange={event => setRepeatDay(event.target.value)} required /></label> : <label key="due-date">Due date<input name="dueDate" type="date" required /></label>}</div><div className="row"><label>Repeat<select name="repeat" value={repeat} onChange={event => setRepeat(event.target.value)}><option value="">Once</option><option value="monthly">Every month</option></select></label><label>Notification time (Asia/Manila) <span className="optional">(optional)</span><input name="notifyTime" type="time" /></label></div><div className="row"><label>Credit card <span className="optional">(optional)</span><select name="cardId"><option value="">No credit card</option>{cards.filter(card => !card.deletedAt).map(card => <option key={card.id} value={card.id}>{card.name}</option>)}</select></label><label>Card payment amount (PHP) <span className="optional">(optional)</span><input name="amount" inputMode="decimal" placeholder="0.00" /></label></div><label>Statement closing date <span className="optional">(required when paying a shared card)</span><input name="statementDate" type="date" /></label><button type={db ? 'submit' : 'button'} onClick={db ? undefined : onSignIn}>{db ? 'Add reminder' : 'Sign in to save a reminder'}</button></form>
    {paying && <form key={paying.id} onSubmit={recordPayment}><h2>Record {paying.title}</h2><p>Enter the amount for this reminder.</p><label>Amount (PHP)<input name="amount" inputMode="decimal" required autoFocus value={paymentAmount} onChange={event => setPaymentAmount(event.target.value)} placeholder="0.00" /></label><div className="auth-actions"><button type="submit">Record payment</button><button type="button" className="secondary" onClick={() => setPaying(null)}>Cancel</button></div></form>}
    {editing && <form key={editing.id} onSubmit={saveEdit}><h2>Edit reminder</h2><div className="row"><label>Payment name<input name="title" maxLength="80" required defaultValue={editing.title} /></label>{editRepeat === 'monthly' ? <label key="repeat-day">Repeat monthly on day<input name="repeatDay" type="number" min="1" max="31" value={editRepeatDay} onChange={event => setEditRepeatDay(event.target.value)} required /></label> : <label key="due-date">Due date<input name="dueDate" type="date" required defaultValue={editing.dueDate} /></label>}</div><div className="row"><label>Repeat<select name="repeat" value={editRepeat} onChange={event => setEditRepeat(event.target.value)}><option value="">Once</option><option value="monthly">Every month</option></select></label><label>Notification time (Asia/Manila) <span className="optional">(optional)</span><input name="notifyTime" type="time" defaultValue={manilaTime(editing.sendAt)} /></label></div><div className="row"><label>Credit card <span className="optional">(optional)</span><select name="cardId" defaultValue={editing.cardId || ''}><option value="">No credit card</option>{cards.filter(card => !card.deletedAt || card.id === editing.cardId).map(card => <option key={card.id} value={card.id}>{card.name}{card.deletedAt ? ' (removed)' : ''}</option>)}</select></label><label>Card payment amount (PHP) <span className="optional">(optional)</span><input name="amount" inputMode="decimal" defaultValue={editing.amount ? (editing.amount / 100).toFixed(2) : ''} placeholder="0.00" /></label></div><label>Statement closing date <span className="optional">(required when paying a shared card)</span><input name="statementDate" type="date" defaultValue={editing.statementDate || ''} /></label><div className="auth-actions"><button type="submit">Save changes</button><button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button></div></form>}
    {statementReview && <form onSubmit={confirmStatement}><h2 ref={statementHeading} tabIndex="-1">Review statement payment</h2><p>Select only purchases included in this bill. Earlier payments may not have recorded which purchases they covered. Later purchases remain outstanding.</p><p>Payment: {money(statementReview.payAmount)} · Closing date: {statementReview.reminder.statementDate}</p>{statementReview.items.length > 0 && <div className="auth-actions"><button type="button" className="secondary" onClick={() => setStatementReview(review => ({ ...review, items: review.items.map(item => ({ ...item, selected: true })) }))}>Select all listed</button><button type="button" className="secondary" onClick={() => setStatementReview(review => ({ ...review, items: review.items.map(item => ({ ...item, selected: false })) }))}>Clear selection</button></div>}{statementReview.items.map(item => <label className="history-select statement-item" key={`${item.card}-${item.id}`}><input type="checkbox" checked={item.selected} onChange={event => { const checked = event.target.checked; setStatementReview(review => ({ ...review, items: review.items.map(entry => entry.card === item.card && entry.id === item.id ? { ...entry, selected: checked } : entry) })); }} /> <span>{item.date} · {item.card === 'primary' ? 'Primary' : 'Supplementary'} · {item.category}{item.note ? ` · ${item.note}` : ''} · {money(Number(item.amount))}</span></label>)}<p>Selected: {money(statementReview.items.filter(item => item.selected).reduce((sum, item) => sum + Number(item.amount), 0))}. Only selected recorded purchases replenish estimated credit.</p><div className="auth-actions"><button type="submit">Confirm payment</button><button type="button" className="secondary" onClick={() => setStatementReview(null)}>Cancel</button></div></form>}
    {error && <p role="alert" className="error">{error}</p>}
    {db && reminders.length > 0 && <ul>{reminders.map(reminder => <li key={reminder.id}><div><strong>{reminder.title}</strong><small>{reminder.dueDate} · {paymentStatus(reminder, date)}{reminder.repeatMonthly || reminder.repeatDay ? ` · every month${reminder.repeatDay ? ` on ${reminder.repeatDay}` : ''}` : ''}{reminder.sendAt ? ` · alert ${new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' }).format(new Date(reminder.sendAt))}` : ''}{reminder.cardId ? ` · ${cards.find(card => card.id === reminder.cardId)?.name || 'Credit card'}${reminder.amount ? ` · ${money(reminder.amount)}` : ''}` : ''}</small></div><ActionsMenu label={`Actions for ${reminder.title}`}><button type="button" onClick={() => markPaid(reminder)}>{reminder.paid ? 'Undo payment' : 'Mark paid'}</button><button type="button" onClick={() => { setEditing(reminder); setEditRepeat((reminder.repeatMonthly || reminder.repeatDay) ? 'monthly' : ''); setEditRepeatDay(reminder.repeatDay || (reminder.dueDate ? String(Number(reminder.dueDate.slice(8, 10))) : '')); setError(''); }}>Edit</button><button type="button" onClick={() => removeReminder(reminder)}>Delete</button></ActionsMenu></li>)}</ul>}
  </section>;
}
