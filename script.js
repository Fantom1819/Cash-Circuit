// script.js — final corrected & validated version
// Key behaviors:
// - Interest applied automatically per customer for each full month on pending amount
// - Interest txns are type "interest" and have meta.generatedBy = "interest"
// - Charts use aggregated loan & repayment only (interest excluded)
// - Monthly & Yearly filters refresh chart + aggregated customer table
// - Risk indicator ignores interest txns and uses last repayment (or first loan if no repayments)

/* ===== constants & state ===== */
const STORAGE_KEY = "CashCircuit Finance_v4";
const MS_IN_DAY = 24 * 60 * 60 * 1000;
const MS_IN_MONTH = 30 * MS_IN_DAY;

let transactions = []; // {payee, type: 'loan'|'repayment'|'interest', amount, date:Date, meta?}
let customers = []; // {name, pending, interestAppliedTotal, lastInterestApplied (ISO), transactions: [...]}
let settings = { interestRate: 2.0, overdueThresholdDays: 90 };

let monthChart = null, yearChart = null;

/* ===== helpers ===== */
function safeGet(id){ return document.getElementById(id); }
function parseDate(d){ if(!d) return null; const dt = new Date(d); return isNaN(dt)?null:dt; }
function now(){ return new Date(); }
function fmtINR(n){ return "₹ "+Number(n||0).toFixed(2); }
function escapeHtml(s){ if(!s) return ""; return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

/* ===== persistence ===== */
function saveAll(){
  const payload = {
    settings,
    transactions: transactions.map(t => ({ ...t, date: t.date.toISOString() })),
    customers: customers.map(c => ({ ...c, lastInterestApplied: c.lastInterestApplied }))
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
}

function loadAll(){
  const raw = localStorage.getItem(STORAGE_KEY);
  if(!raw) return;
  try{
    const data = JSON.parse(raw);
    settings = Object.assign(settings, data.settings || {});
    transactions = (data.transactions || []).map(t => ({ ...t, date: parseDate(t.date) }));
    customers = (data.customers || []).map(c => ({
      name: c.name,
      pending: Number(c.pending)||0,
      interestAppliedTotal: Number(c.interestAppliedTotal)||0,
      lastInterestApplied: c.lastInterestApplied || null,
      transactions: (c.transactions || []).map(t=>({...t, date: parseDate(t.date)}))
    }));
  }catch(e){ console.error("load error", e); }
}

/* ===== rebuild/sync customers ===== */
function rebuildCustomersFromTransactions(){
  const map = new Map();
  transactions.forEach(t => {
    if(!map.has(t.payee)) map.set(t.payee, { name: t.payee, pending:0, interestAppliedTotal:0, lastInterestApplied: null, transactions: [] });
    const c = map.get(t.payee);
    c.transactions.push(t);
    if(t.type === "loan") c.pending += Number(t.amount)||0;
    if(t.type === "repayment") c.pending -= Number(t.amount)||0;
    if(t.type === "interest") c.interestAppliedTotal += Number(t.amount)||0; // interest not added to pending
  });
  customers = Array.from(map.values()).map(c => ({ ...c, pending: Math.max(0, Number(c.pending)||0) }));
}

function syncCustomers(){
  const map = new Map();
  customers.forEach(c => map.set(c.name, { ...c, pending:0, transactions: [] }));
  transactions.forEach(t => {
    if(!map.has(t.payee)) map.set(t.payee, { name: t.payee, pending:0, interestAppliedTotal:0, lastInterestApplied: null, transactions: [] });
    const c = map.get(t.payee);
    c.transactions.push(t);
    if(t.type === "loan") c.pending += Number(t.amount)||0;
    if(t.type === "repayment") c.pending -= Number(t.amount)||0;
    if(t.type === "interest") c.interestAppliedTotal += Number(t.amount)||0; // interest not added to pending
  });
  customers = Array.from(map.values()).map(c => ({ ...c, pending: Math.max(0, Number(c.pending)||0) }));
}

/* ===== interest application =====
   - For each customer:
     baseDate = lastInterestApplied || first loan date
     months = floor((now - baseDate)/MS_IN_MONTH)
     if months >= 1 and pending > 0: interest = pending * rate% * months
     create interest txn: type 'interest', meta.generatedBy='interest'
     update customer.pending and interestAppliedTotal and lastInterestApplied
*/
function applyInterestAutomatically(){
  const rate = Number(settings.interestRate) || 0;
  if(rate <= 0) return;
  const nowDt = now();
  let applied = false;

  customers.forEach(c => {
    const loanTxns = (c.transactions||[]).filter(t=>t.type==='loan').map(t=>t.date).filter(Boolean).sort((a,b)=>a-b);
    if(loanTxns.length === 0) return;
    const baseIso = c.lastInterestApplied || loanTxns[0].toISOString();
    const baseDate = parseDate(baseIso);
    if(!baseDate) return;
    const months = Math.floor((nowDt - baseDate) / MS_IN_MONTH);
    if(months <= 0) return;
    const pending = Number(c.pending) || 0;
    if(pending <= 0) {
      c.lastInterestApplied = new Date(baseDate.getTime() + months*MS_IN_MONTH).toISOString();
      return;
    }
    const interest = Number((pending * (rate/100) * months).toFixed(2));
    if(interest > 0) {
      const txn = {
        payee: c.name,
        type: "interest",
        amount: interest,
        date: nowDt,
        meta: { generatedBy: "interest", monthsApplied: months, baseDate: baseDate.toISOString() }
      };
      transactions.push(txn);
      c.transactions.push(txn);
      c.interestAppliedTotal = Number((Number(c.interestAppliedTotal||0) + interest).toFixed(2));
      c.lastInterestApplied = new Date(baseDate.getTime() + months*MS_IN_MONTH).toISOString();
      applied = true;
    } else {
      c.lastInterestApplied = new Date(baseDate.getTime() + months*MS_IN_MONTH).toISOString();
    }
  });

  if(applied) saveAll();
}

/* ===== add txn ===== */
function addTransaction(payee, type, amount, date){
  const txn = { payee, type, amount: Number(amount), date: date instanceof Date ? date : parseDate(date), meta: null };
  transactions.push(txn);
  // update / create customer
  let cust = customers.find(c=>c.name===payee);
  if(!cust){
    cust = { name: payee, pending:0, interestAppliedTotal:0, lastInterestApplied:null, transactions: [] };
    customers.push(cust);
  }
  cust.transactions.push(txn);
  if(type === 'loan') cust.pending = Number((Number(cust.pending) + Number(amount)).toFixed(2));
  if(type === 'repayment') cust.pending = Number((Number(cust.pending) - Number(amount)).toFixed(2));
  cust.pending = Math.max(0, Number(cust.pending));
  saveAll();
  // apply interest after mutation
  applyInterestAutomatically();
  renderAll();
}

/* ===== render dashboard & tables ===== */
function renderDashboard(){
  const totalLoan = transactions.filter(t=>t.type==='loan').reduce((s,t)=>s+t.amount,0);
  const totalRepay = transactions.filter(t=>t.type==='repayment').reduce((s,t)=>s+t.amount,0);
  const totalPending = customers.reduce((s,c)=>s+c.pending,0);
  const totalInterest = transactions.filter(t=>t.type==='interest').reduce((s,t)=>s+t.amount,0);

  safeGet('totalDistributed').textContent = totalLoan.toFixed(2);
  safeGet('totalReturned').textContent = totalRepay.toFixed(2);
  safeGet('totalPending').textContent = totalPending.toFixed(2);
  safeGet('totalInterest').textContent = totalInterest.toFixed(2);

  // recent txns (show all types incl interest)
  const tbody = safeGet('txTableBody');
  tbody.innerHTML = "";
  transactions.slice().reverse().slice(0,50).forEach(t=>{
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${escapeHtml(t.payee)}</td><td>${t.type}</td><td>${fmtINR(t.amount)}</td><td>${(t.date||new Date()).toLocaleString()}</td>`;
    tbody.appendChild(tr);
  });
}

function renderCustomersTable(){
  const tbody = safeGet('customersBody');
  tbody.innerHTML = "";
  customers.slice().sort((a,b)=>b.pending - a.pending).forEach(c=>{
    const last = (c.transactions||[]).slice().sort((a,b)=>b.date - a.date)[0];
    const totalLoan = (c.transactions||[]).filter(t=>t.type==='loan').reduce((s,t)=>s+t.amount,0);
    const totalRepay = (c.transactions||[]).filter(t=>t.type==='repayment').reduce((s,t)=>s+t.amount,0);
    // ✅ Always calculate interest sum directly from transactions
    const totalInterest = (c.transactions||[]).filter(t=>t.type==='interest').reduce((s,t)=>s+t.amount,0);

    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${escapeHtml(c.name)}</td>
      <td>${fmtINR(totalLoan)}</td>
      <td>${fmtINR(totalRepay)}</td>
      <td>${fmtINR(c.pending)}</td>
      <td>${fmtINR(totalInterest)}</td>
      <td>${ last ? new Date(last.date).toLocaleDateString() : "-" }</td>`;
    tbody.appendChild(tr);
  });
}


/* ===== Risk indicator (ignore interest txns) ===== */
function renderRiskIndicator(){
  const tbody = safeGet('riskTableBody');
  tbody.innerHTML = "";
  const thresholdDays = Number(settings.overdueThresholdDays) || 90;
  const nowDt = now();

  customers.forEach(c=>{
    // last repayment (exclude interest)
    const lastRepay = (c.transactions||[]).filter(t=>t.type==='repayment').sort((a,b)=>b.date - a.date)[0];
    // if no repayments, use first loan date
    const firstLoan = (c.transactions||[]).filter(t=>t.type==='loan').sort((a,b)=>a.date - b.date)[0];
    const referenceDate = lastRepay ? lastRepay.date : (firstLoan ? firstLoan.date : null);
    const daysSince = referenceDate ? Math.floor((nowDt - referenceDate)/MS_IN_DAY) : null;
    const overdue = !referenceDate ? false : (daysSince >= thresholdDays);
    // If no repayments and first loan older than threshold, mark overdue
    if(!lastRepay && firstLoan && daysSince >= thresholdDays) {
      // overdue
    }
    // show only overdue customers
    if(!referenceDate) return;
    if(daysSince >= thresholdDays){
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${escapeHtml(c.name)}</td>
        <td>${fmtINR(c.pending)}</td>
        <td>${ new Date(referenceDate).toLocaleDateString() }</td>
        <td>${daysSince}</td>`;
      tbody.appendChild(tr);
    }
  });
}

/* ===== Monthly filter & render (charts use only loan & repayment) ===== */
function populateMonthFilter(){
  const sel = safeGet('monthFilter');
  if(!sel) return;
  // derive months only from loan & repayment (exclude interest) for charts
  const months = Array.from(new Set(transactions.filter(t=>t.type!=='interest').map(t=>t.date.toLocaleString('default',{month:'short', year:'numeric'}))))
    .sort((a,b)=> new Date('1 '+a) - new Date('1 '+b));
  sel.innerHTML = "";
  months.forEach(m => { const opt = document.createElement('option'); opt.value=m; opt.textContent=m; sel.appendChild(opt); });
  if(months.length) sel.value = months[months.length-1];
  sel.onchange = renderMonthly;
}

function renderMonthly(){
  const sel = safeGet('monthFilter');
  const selected = sel && sel.value ? sel.value : null;

  // per customer aggregates for selected month (include interest column for that month)
  const loanMap = {}, repayMap = {}, interestMap = {};
  customers.forEach(c => { loanMap[c.name]=0; repayMap[c.name]=0; interestMap[c.name]=0; });

  transactions.forEach(t=>{
    const mlabel = t.date.toLocaleString('default',{month:'short', year:'numeric'});
    if(selected && mlabel !== selected) return;
    if(!loanMap[t.payee]) loanMap[t.payee]=0;
    if(!repayMap[t.payee]) repayMap[t.payee]=0;
    if(!interestMap[t.payee]) interestMap[t.payee]=0;
    if(t.type === 'loan') loanMap[t.payee] += t.amount;
    if(t.type === 'repayment') repayMap[t.payee] += t.amount;
    if(t.type === 'interest') interestMap[t.payee] += t.amount;
  });

  // widget interest total
  const totalInterest = Object.values(interestMap).reduce((s,v)=>s+v,0);
  safeGet('monthInterest').textContent = totalInterest.toFixed(2);

  // Per-customer labels for table
const customerLabels = Object.keys(loanMap);

// Chart labels for overall view
const chartLabels = ['Overall'];

// Calculate overall totals
const totalLoanOverall = Object.values(loanMap).reduce((sum, v) => sum + v, 0);
const totalRepayOverall = Object.values(repayMap).reduce((sum, v) => sum + v, 0);

// Render chart (overall only)
const ctx = safeGet('monthChart').getContext('2d');
if (monthChart) monthChart.destroy();
monthChart = new Chart(ctx, {
  type: 'bar',
  data: {
    labels: chartLabels,
    datasets: [
      { label: 'Loan', data: [totalLoanOverall], backgroundColor: '#4cafef' },
      { label: 'Repayment', data: [totalRepayOverall], backgroundColor: '#66bb6a' }
    ]
  },
  options: { responsive: true, plugins: { legend: { position: 'bottom' } } }
});

// Render table (per customer)
const tbody = safeGet('monthCustTable');
tbody.innerHTML = "";
customerLabels.forEach(name => {
  const tr = document.createElement('tr');
  tr.innerHTML = `<td>${escapeHtml(name)}</td>
    <td>${fmtINR(loanMap[name] || 0)}</td>
    <td>${fmtINR(repayMap[name] || 0)}</td>
    <td>${fmtINR(interestMap[name] || 0)}</td>`;
  tbody.appendChild(tr);
  });
}

/* ===== Year filter & render ===== */
function populateYearFilter(){
  const sel = safeGet('yearFilter'); if(!sel) return;
  const years = Array.from(new Set(transactions.filter(t=>t.type!=='interest').map(t=>t.date.getFullYear()))).sort((a,b)=>a-b);
  sel.innerHTML = "";
  years.forEach(y=>{ const opt=document.createElement('option'); opt.value=y; opt.textContent=y; sel.appendChild(opt); });
  if(years.length) sel.value = years[years.length-1];
  sel.onchange = renderYearly;
}

function renderYearly(){
  const sel = safeGet('yearFilter');
  const selected = sel && sel.value ? Number(sel.value) : null;

  const loanMap = {}, repayMap = {}, interestMap = {};
  customers.forEach(c => { loanMap[c.name]=0; repayMap[c.name]=0; interestMap[c.name]=0; });
  

  transactions.forEach(t=>{
    const y = t.date.getFullYear();
    if(selected && y !== selected) return;
    if(!loanMap[t.payee]) loanMap[t.payee]=0;
    if(!repayMap[t.payee]) repayMap[t.payee]=0;
    if(!interestMap[t.payee]) interestMap[t.payee]=0;
    if(t.type === 'loan') loanMap[t.payee] += t.amount;
    if(t.type === 'repayment') repayMap[t.payee] += t.amount;
    if(t.type === 'interest') interestMap[t.payee] += t.amount;
  });

  const totalInterest = Object.values(interestMap).reduce((s,v)=>s+v,0);
  safeGet('yearInterest').textContent = totalInterest.toFixed(2);

  // Per-customer labels for table
const customerLabels = Object.keys(loanMap);

// Chart labels for overall view
const chartLabels = ['Overall'];

// Calculate overall totals
const totalLoanOverall = Object.values(loanMap).reduce((sum, v) => sum + v, 0);
const totalRepayOverall = Object.values(repayMap).reduce((sum, v) => sum + v, 0);

// Render chart (overall only)
const ctx = safeGet('yearChart').getContext('2d');
if (monthChart) monthChart.destroy();
monthChart = new Chart(ctx, {
  type: 'bar',
  data: {
    labels: chartLabels,
    datasets: [
      { label: 'Loan', data: [totalLoanOverall], backgroundColor: '#4cafef' },
      { label: 'Repayment', data: [totalRepayOverall], backgroundColor: '#66bb6a' }
    ]
  },
  options: { responsive: true, plugins: { legend: { position: 'bottom' } } }
});

// Render table (per customer)
const tbody = safeGet('yearCustTable');
tbody.innerHTML = "";
customerLabels.forEach(name => {
  const tr = document.createElement('tr');
  tr.innerHTML = `<td>${escapeHtml(name)}</td>
    <td>${fmtINR(loanMap[name] || 0)}</td>
    <td>${fmtINR(repayMap[name] || 0)}</td>
    <td>${fmtINR(interestMap[name] || 0)}</td>`;
  tbody.appendChild(tr);
  });
}

/* ===== Export / Restore / CSV helpers ===== */
function downloadBlob(filename, content, mime){
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}

function exportJSON(){
  const payload = {
    settings,
    transactions: transactions.map(t => ({ ...t, date: t.date.toISOString() })),
    customers: customers.map(c => ({ ...c, lastInterestApplied: c.lastInterestApplied }))
  };
  downloadBlob('CashCircuit Finance_backup.json', JSON.stringify(payload, null, 2), 'application/json');
}

function exportTransactionsCSV(){
  const rows=[['Payee','Type','Amount','Date','Meta']];
  transactions.forEach(t => rows.push([t.payee,t.type,t.amount.toFixed(2),t.date.toISOString(), JSON.stringify(t.meta||{})]));
  downloadBlob('transactions.csv', rows.map(r=>r.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n'), 'text/csv');
}

function handleRestore(file){
  if(!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try{
      const data = JSON.parse(reader.result);
      settings = Object.assign(settings, data.settings || {});
      transactions = (data.transactions || []).map(t=>({...t, date: parseDate(t.date)}));
      if(data.customers) {
        customers = data.customers.map(c => ({ ...c, lastInterestApplied: c.lastInterestApplied, transactions: (c.transactions||[]).map(t=>({...t, date: parseDate(t.date)})) }));
      } else {
        rebuildCustomersFromTransactions();
      }
      saveAll();
      afterDataChange();
      alert('Data restored');
    }catch(e){ console.error(e); alert('Restore failed'); }
  };
  reader.readAsText(file);
}

/* ===== UI bindings ===== */
function bindUI(){
  document.querySelectorAll('.tab-btn').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');
      const id = btn.dataset.tab;
      document.querySelectorAll('.tab').forEach(t=>t.classList.remove('active'));
      safeGet(id).classList.add('active');
      if(id==='monthly'){ populateMonthFilter(); renderMonthly(); }
      if(id==='yearly'){ populateYearFilter(); renderYearly(); }
      if(id==='risk'){ renderRiskIndicator(); }
    });
  });

  safeGet('transactionForm').addEventListener('submit', e=>{
    e.preventDefault();
    const payee = safeGet('payeeInput').value.trim();
    const amount = Number(safeGet('amountInput').value);
    const type = safeGet('typeInput').value;
    const dateVal = safeGet('dateInput').value;
    const date = dateVal ? new Date(dateVal + 'T00:00:00') : new Date();
    if(!payee || !amount || amount <= 0){ alert('Enter valid payee & amount'); return; }
    addTransaction(payee, type, amount, date);
    safeGet('transactionForm').reset();
  });

  safeGet('btnSetToday').addEventListener('click', ()=> { safeGet('dateInput').value = new Date().toISOString().slice(0,10); });

  safeGet('btnSaveSettings').addEventListener('click', ()=>{
    const ir = Number(safeGet('interestInput').value);
    const od = Number(safeGet('overdueInput').value);
    if(!isNaN(ir) && ir >= 0) settings.interestRate = ir;
    if(!isNaN(od) && od > 0) settings.overdueThresholdDays = od;
    saveAll(); alert('Settings saved'); afterDataChange();
  });

  safeGet('btnApplyInterest').addEventListener('click', ()=>{
    if(confirm('Apply interest now? This will create interest transactions.')) { applyInterestAutomatically(); afterDataChange(); }
  });

  safeGet('btnClear').addEventListener('click', ()=>{
    if(confirm('Clear all data?')){ transactions=[]; customers=[]; saveAll(); afterDataChange(); }
  });

  safeGet('btnBackupJson').addEventListener('click', exportJSON);
  safeGet('btnBackupCsv').addEventListener('click', exportTransactionsCSV);
  safeGet('downloadTxCsv')?.addEventListener('click', exportTransactionsCSV);
  safeGet('downloadTxJson')?.addEventListener('click', exportJSON);

  safeGet('btnRestore').addEventListener('click', ()=> safeGet('restoreFile').click());
  safeGet('restoreFile').addEventListener('change', (e)=> { handleRestore(e.target.files[0]); e.target.value = ''; });
}

/* ===== after data change ===== */
function afterDataChange(){
  syncCustomers();
  applyInterestAutomatically();
  saveAll();
  renderAll();
}

/* ===== render all ===== */
function renderAll(){
  syncCustomers();
  renderDashboard();
  renderCustomersTable();
  renderRiskIndicator();
  populateMonthFilter(); renderMonthly();
  populateYearFilter(); renderYearly();
}

/* ===== demo seed if empty ===== */
function seedDemo(){
  if(transactions.length) return;
  const nowDt = new Date();
  const demo = [
    { payee:'Asha', type:'loan', amount:5000, date: new Date(nowDt.getTime() - MS_IN_MONTH*6) },
    { payee:'Asha', type:'repayment', amount:1500, date: new Date(nowDt.getTime() - MS_IN_MONTH*2) },
    { payee:'Ravi', type:'loan', amount:8000, date: new Date(nowDt.getTime() - MS_IN_MONTH*4) },
    { payee:'Ravi', type:'repayment', amount:2000, date: new Date(nowDt.getTime() - MS_IN_MONTH*1.5) },
    { payee:'Leela', type:'loan', amount:3000, date: new Date(nowDt.getTime() - MS_IN_MONTH*8) }
  ];
  demo.forEach(d => transactions.push(d));
  rebuildCustomersFromTransactions();
  saveAll();
}

/* ===== init ===== */
function init(){
  loadAll();
  if(!transactions.length) seedDemo();
  syncCustomers();
  applyInterestAutomatically();
  bindUI();
  if(safeGet('interestInput')) safeGet('interestInput').value = settings.interestRate;
  if(safeGet('overdueInput')) safeGet('overdueInput').value = settings.overdueThresholdDays;
  renderAll();
}

document.addEventListener('DOMContentLoaded', init);
