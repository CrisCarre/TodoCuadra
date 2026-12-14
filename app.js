'use strict';

/* =========================================================
   TodoCuadra · app.js
   Supabase + JS vanilla
   ========================================================= */

// Se quitan espacios por si se colaron al pegar las claves
const sb = supabase.createClient(
  String(window.CONFIG.SUPABASE_URL).replace(/\s/g, '').replace(/\/+$/, ''),
  String(window.CONFIG.SUPABASE_ANON_KEY).replace(/\s/g, '')
);

/* ---------- Utilidades ---------- */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const eurFmt = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
const round2 = n => Math.round(Number(n) * 100) / 100;
const money = n => eurFmt.format(round2(n));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ym = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const todayISO = () => { const d = new Date(); return `${ym(d)}-${pad(d.getDate())}`; };
const addMonths = (p, k) => { const [y, m] = p.split('-').map(Number); return ym(new Date(y, m - 1 + k, 1)); };
const safeColor = c => /^#[0-9a-f]{6}$/i.test(c || '') ? c : '#E0DCCF';
const safeIcon = i => /^[a-z0-9-]+$/.test(i || '') ? i : 'tag';
const parseAmount = v => round2(parseFloat(String(v).replace(/\s/g, '').replace(/\.(?=.*[.,])/g, '').replace(',', '.')));
const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const COLORS = ['#FF8FB1', '#7FD8FF', '#B8F28A', '#FFD23F', '#C9B6FF', '#FFB86B', '#5EE6C8', '#FF6B6B'];
const ICONS = ['shopping-cart', 'home', 'bolt', 'droplet', 'wifi', 'pizza', 'coffee', 'car', 'gas-station', 'bus',
  'confetti', 'device-gamepad-2', 'heart', 'first-aid-kit', 'paw', 'shirt', 'gift', 'plane', 'baby-carriage', 'tools', 'school', 'dots'];

const state = {
  user: null,
  me: null,
  members: [],
  household: null,
  categories: [],
  recurring: [],
  expenses: [],
  settlements: [],
  month: ym(new Date()),
  view: 'home',
  charts: {}
};

/* ---------- Pantallas, hojas y avisos ---------- */
function showScreen(name) {
  $$('.screen').forEach(s => s.classList.add('hidden'));
  $(`#screen-${name}`).classList.remove('hidden');
}

function openSheet(id) {
  $('#overlay').classList.remove('hidden');
  $(id).classList.remove('hidden');
}
function closeSheets() {
  $('#overlay').classList.add('hidden');
  $$('.sheet').forEach(s => s.classList.add('hidden'));
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2200);
}

const member = id => state.members.find(m => m.user_id === id);
const other = () => state.members.find(m => m.user_id !== state.user.id);
const category = id => state.categories.find(c => c.id === id);

function avatar(m, size = '') {
  if (!m) return '';
  return `<span class="av ${size}" style="background:${safeColor(m.color)}">${esc((m.display_name || '?').charAt(0).toUpperCase())}</span>`;
}
function catIcon(c) {
  const col = c ? safeColor(c.color) : '#E0DCCF';
  const ic = c ? safeIcon(c.icon) : 'tag';
  return `<span class="cat-ico" style="background:${col}"><i class="ti ti-${ic}" aria-hidden="true"></i></span>`;
}
function fmtDate(iso) {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS_SHORT[m - 1]}`;
}

/* ---------- Arranque ---------- */
async function init() {
  if (!window.CONFIG.SUPABASE_URL || window.CONFIG.SUPABASE_URL.includes('TU-PROYECTO')) {
    $('#loading-msg').textContent = 'Falta configurar Supabase en config.js';
    return;
  }
  applyColors();
  bindUI();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') { teardownRealtime(); showAuth(); }
  });

  const { data: { session } } = await sb.auth.getSession();
  if (session) await afterLogin(session.user);
  else showAuth();
}

/* Solo se ofrece "Crear cuenta" si aún no existe ninguna (la del admin) */
async function showAuth() {
  showScreen('auth');
  const { data: open, error } = await sb.rpc('signup_open');
  if (error) console.error('signup_open:', error);
  const closed = open === false;               // si falla la consulta, se muestra igualmente
  $('#auth-toggle').classList.toggle('hidden', closed);
  if (closed) toggleAuthMode(false);
}

async function afterLogin(user) {
  state.user = user;
  const { data: me, error } = await sb.from('members').select('*').eq('user_id', user.id).maybeSingle();
  if (error) { toast('Error al cargar tu perfil'); console.error(error); }
  if (!me) { showScreen('onboard'); return; }
  showScreen('loading');
  await loadHousehold();
  await loadMoney();
  if (await runRecurring()) await loadMoney();
  showScreen('app');
  renderAll();
  setupRealtime();
}

/* ---------- Login ---------- */
let signUpMode = false;
async function onAuthSubmit(e) {
  e.preventDefault();
  const email = $('#auth-email').value.trim();
  const password = $('#auth-pass').value;
  const err = $('#auth-error');
  err.textContent = '';
  if (!email || password.length < 6) { err.textContent = 'Pon tu email y una contraseña de 6 caracteres o más.'; return; }

  const btn = $('#auth-submit');
  btn.disabled = true;
  try {
    if (signUpMode) {
      const { data, error } = await sb.auth.signUp({ email, password });
      if (error) throw error;
      if (!data.session) { err.textContent = 'Cuenta creada. Revisa tu email para confirmarla y luego entra.'; toggleAuthMode(false); return; }
      await afterLogin(data.user);
    } else {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      await afterLogin(data.user);
    }
  } catch (ex) {
    err.textContent = ex.message === 'Invalid login credentials' ? 'Email o contraseña incorrectos.' : ex.message;
  } finally {
    btn.disabled = false;
  }
}
function toggleAuthMode(force) {
  signUpMode = typeof force === 'boolean' ? force : !signUpMode;
  $('#auth-submit').textContent = signUpMode ? 'Crear cuenta' : 'Entrar';
  $('#auth-toggle').textContent = signUpMode ? '¿Ya tienes cuenta? Entrar' : '¿No tienes cuenta? Crear una';
  $('#auth-pass').autocomplete = signUpMode ? 'new-password' : 'current-password';
}

/* ---------- Onboarding (solo el primer usuario: el admin) ---------- */
async function onboard() {
  const name = $('#ob-name').value.trim();
  const err = $('#ob-error');
  err.textContent = '';
  if (!name) { err.textContent = 'Primero dinos tu nombre.'; $('#ob-name').focus(); return; }
  const res = await sb.rpc('create_household', { p_display_name: name });
  if (res.error) { err.textContent = res.error.message; return; }
  await afterLogin(state.user);
}

/* ---------- Carga de datos ---------- */
async function fetchAll(table, order) {
  const out = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    let q = sb.from(table).select('*').range(from, from + size - 1);
    if (order) q = q.order(order, { ascending: false });
    const { data, error } = await q;
    if (error) throw error;
    out.push(...data);
    if (data.length < size) break;
  }
  return out;
}

async function loadHousehold() {
  const [m, h, c, r] = await Promise.all([
    sb.from('members').select('*').order('created_at'),
    sb.from('households').select('*').single(),
    sb.from('categories').select('*').order('sort'),
    sb.from('recurring').select('*').order('day_of_month')
  ]);
  if (m.error || h.error || c.error || r.error) { toast('Error cargando la casa'); console.error(m.error || h.error || c.error || r.error); }
  state.members = (m.data || []).map(x => ({ ...x, share_pct: Number(x.share_pct) }));
  state.household = h.data;
  state.categories = c.data || [];
  state.recurring = (r.data || []).map(x => ({ ...x, amount: Number(x.amount) }));
  state.me = member(state.user.id);
}

async function loadMoney() {
  try {
    const [exp, set] = await Promise.all([fetchAll('expenses', 'spent_on'), fetchAll('settlements', 'paid_on')]);
    state.expenses = exp.map(e => ({ ...e, amount: Number(e.amount) }));
    state.settlements = set.map(s => ({ ...s, amount: Number(s.amount) }));
  } catch (ex) {
    toast('Error cargando gastos');
    console.error(ex);
  }
}

/* ---------- Gastos fijos: se generan solos ---------- */
// Mes desde el que cuenta un fijo
const recStart = r => r.start_period || ym(new Date(r.created_at));

async function runRecurring() {
  const now = new Date();
  const current = ym(now);
  const rows = [];
  const updates = [];

  for (const r of state.recurring) {
    if (!r.active || !member(r.paid_by)) continue;
    let p = r.last_period ? addMonths(r.last_period, 1) : recStart(r);
    let last = null;
    while (p <= current) {
      if (p === current && now.getDate() < r.day_of_month) break;
      if (isLocked(p)) { last = p; p = addMonths(p, 1); continue; }   // mes cerrado: no se toca
      rows.push({
        household_id: state.household.id,
        paid_by: r.paid_by,
        amount: r.amount,
        shares: currentShares(),
        category_id: r.category_id,
        description: r.description,
        spent_on: `${p}-${pad(r.day_of_month)}`,
        recurring_id: r.id,
        period: p
      });
      last = p;
      p = addMonths(p, 1);
    }
    if (last) updates.push({ id: r.id, last_period: last });
  }
  if (rows.length) {
    const { error } = await sb.from('expenses').upsert(rows, { onConflict: 'recurring_id,period', ignoreDuplicates: true });
    if (error) { console.error(error); return false; }
  }
  await Promise.all(updates.map(u => sb.from('recurring').update({ last_period: u.last_period }).eq('id', u.id)));
  updates.forEach(u => { const r = state.recurring.find(x => x.id === u.id); if (r) r.last_period = u.last_period; });
  return rows.length > 0;
}

/* ---------- Fijos y meses cerrados ---------- */
// Un gasto es fijo si lo generó un fijo (aunque el fijo ya se haya borrado, conserva el periodo)
const isFixed = e => !!(e.recurring_id || e.period);
// Un mes está cerrado 🔒 cuando se pulsó "Pagado" y quedó en paz
function isLocked(p = state.month) {
  if (!monthSettlements(p).length) return false;
  return computeTransfers(computeNets(p)).length === 0;
}
const monthName = p => MONTHS[Number(p.slice(5, 7)) - 1].toLowerCase();

/* ---------- Balance (varias personas) ---------- */
// Reparto actual {user_id: %}, se guarda en cada gasto nuevo
function currentShares() {
  const out = {};
  state.members.forEach(m => { out[m.user_id] = m.share_pct; });
  return out;
}

// Reparto de un gasto, solo con personas que siguen en la casa y reescalado a 100
function expenseShares(e) {
  let entries = Object.entries(e.shares || {}).filter(([id]) => member(id));
  if (!entries.length) entries = Object.entries(currentShares());
  const total = entries.reduce((s, [, p]) => s + Number(p), 0) || 1;
  return entries.map(([id, p]) => [id, Number(p) * 100 / total]);
}

// Saldo de cada persona: positivo = le deben, negativo = debe
// Saldo solo del mes (no se acumula de un mes a otro)
function computeNets(p = state.month) {
  const net = {};
  state.members.forEach(m => { net[m.user_id] = 0; });
  for (const e of monthExpenses(p)) {
    if (!(e.paid_by in net)) continue;
    net[e.paid_by] += e.amount;
    for (const [id, pct] of expenseShares(e)) net[id] -= e.amount * pct / 100;
  }
  for (const s of monthSettlements(p)) {
    if (s.from_user in net) net[s.from_user] += s.amount;
    if (s.to_user in net) net[s.to_user] -= s.amount;
  }
  Object.keys(net).forEach(k => { net[k] = round2(net[k]); });
  return net;
}

// Mínimo de pagos para quedar en paz: quién le paga a quién
function computeTransfers(net) {
  const debtors = Object.entries(net).filter(([, v]) => v < -0.005).map(([id, v]) => ({ id, v: -v })).sort((a, b) => b.v - a.v);
  const creditors = Object.entries(net).filter(([, v]) => v > 0.005).map(([id, v]) => ({ id, v })).sort((a, b) => b.v - a.v);
  const out = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amt = round2(Math.min(debtors[i].v, creditors[j].v));
    if (amt >= 0.01) out.push({ from: member(debtors[i].id), to: member(creditors[j].id), amount: amt });
    debtors[i].v = round2(debtors[i].v - amt);
    creditors[j].v = round2(creditors[j].v - amt);
    if (debtors[i].v < 0.01) i++;
    if (creditors[j].v < 0.01) j++;
  }
  return out;
}

const monthExpenses = (p = state.month) => state.expenses.filter(e => e.spent_on.startsWith(p));
const monthSettlements = (p = state.month) => state.settlements.filter(s => s.paid_on.startsWith(p));

/* ---------- Render ---------- */
function renderAll() {
  renderTop();
  renderView();
}

function renderTop() {
  $('#top-avatars').innerHTML = state.members.map(m => avatar(m)).join('');
  const [y, m] = state.month.split('-').map(Number);
  $('#m-label').textContent = `${MONTHS[m - 1]}${y !== new Date().getFullYear() ? ' ' + y : ''}`;
}

function renderView() {
  if (state.view === 'home') renderHome();
  if (state.view === 'total') renderTotal();
  if (state.view === 'charts') renderCharts();
  if (state.view === 'recurring') renderRecurring();
  if (state.view === 'settings') renderSettings();
}

/* Tarjeta verde: quién debe a quién en el mes (va en Total) */
function renderBalance() {
  const card = $('#balance-card');
  if (!card) return;
  card.className = 'card balance tilt-l';
  if (state.members.length < 2) {
    card.classList.add('solo');
    card.innerHTML = state.me.is_admin
      ? `<p><b>De momento estás solo en la casa.</b></p><p class="small">Crea los usuarios en Ajustes → Panel de admin.</p>`
      : `<p><b>De momento estás solo en la casa.</b></p>`;
  } else {
    const net = computeNets();
    const transfers = computeTransfers(net);
    if (!transfers.length) {
      card.classList.add('even');
      card.innerHTML = `<i class="ti ti-mood-happy" style="font-size:40px" aria-hidden="true"></i><p class="big" style="font-size:30px;margin:6px 0 0">¡Estáis en paz!</p><p class="small" style="margin:4px 0 0">en ${MONTHS[Number(state.month.slice(5)) - 1].toLowerCase()}</p>
        ${isLocked() ? `<p class="small" style="margin:8px 0 0"><i class="ti ti-lock" aria-hidden="true"></i> <b>Mes cerrado.</b> Si falta algo, apúntalo en el mes actual como ajuste.</p>` : ''}`;
    } else {
      const mine = net[state.user.id] || 0;
      const mes = MONTHS[Number(state.month.slice(5)) - 1].toLowerCase();
      const head = mine > 0.005 ? `Te deben en ${mes}` : mine < -0.005 ? `Debes en ${mes}` : `Tú estás en paz en ${mes}`;
      card.innerHTML = `
        <p class="my-net">${head}</p>
        ${Math.abs(mine) > 0.005 ? `<p class="big">${money(Math.abs(mine))}</p>` : ''}
        <p class="label" style="margin-top:4px">Para quedar en paz</p>
        <ul class="transfers">${transfers.map((t, i) => `
          <li><span class="tx">${avatar(t.from, 'sm')} ${esc(t.from.display_name)} <i class="ti ti-arrow-right" aria-hidden="true"></i> ${avatar(t.to, 'sm')} ${esc(t.to.display_name)} <b>${money(t.amount)}</b></span>
          <button class="btn small" type="button" data-tx="${i}"><i class="ti ti-checks"></i> Pagado</button></li>`).join('')}
        </ul>`;
      card.querySelectorAll('[data-tx]').forEach(b => { b.onclick = () => settle(transfers[Number(b.dataset.tx)]); });
    }
  }
}

function renderHome() {
  /* Resumen del mes (solo gastos normales), igual que el de Fijos */
  const exp = monthExpenses().filter(e => !isFixed(e));
  const total = exp.reduce((s, e) => s + e.amount, 0);
  const mes = MONTHS[Number(state.month.slice(5)) - 1].toLowerCase();
  $('#month-stats').innerHTML = `
    <div class="card c-gastos sum-card tilt-l">
      <p style="margin:0;font-weight:500">Gastos de ${mes}${isLocked() ? ' <span class="badge" style="margin-left:4px"><i class="ti ti-lock" aria-hidden="true"></i> cerrado</span>' : ''}</p>
      <p class="big" style="font-size:34px;font-weight:700;margin:2px 0 10px">${money(total)}</p>
      ${state.members.map(m => {
        const due = exp.reduce((s, e) => {
          const sh = expenseShares(e).find(([id]) => id === m.user_id);
          return s + (sh ? e.amount * sh[1] / 100 : 0);
        }, 0);
        const me = m.user_id === state.user.id;
        return `<div class="tot-row">${avatar(m, 'sm')}
          <span class="n">${esc(m.display_name)}${me ? ' (tú)' : ''}</span>
          <span style="text-align:right"><b>${money(due)}</b><br><span class="sub">${me ? 'te toca' : 'le toca'}</span></span></div>`;
      }).join('')}
    </div>`;

  /* Filtro */
  if (state.fExp && !exp.some(e => matchCat(e, state.fExp))) state.fExp = null;
  $('#exp-filter').innerHTML = filterHtml(exp, state.fExp);
  const shown = exp.filter(e => matchCat(e, state.fExp));

  /* Lista */
  const items = [
    ...shown.map(e => ({ type: 'exp', date: e.spent_on, created: e.created_at, data: e })),
    ...(state.fExp ? [] : monthSettlements().map(s => ({ type: 'set', date: s.paid_on, created: s.created_at, data: s })))
  ].sort((a, b) => (b.date + b.created).localeCompare(a.date + a.created));

  const list = $('#exp-list');
  if (!items.length) {
    list.innerHTML = `<li class="empty"><i class="ti ti-receipt-off" aria-hidden="true"></i>Aún no hay gastos este mes.<br><b>Pulsa el + para añadir uno.</b></li>`;
    return;
  }
  const fsum = state.fExp
    ? `<li class="filter-sum">${esc(category(state.fExp)?.name || 'Sin categoría')}: ${money(shown.reduce((a, e) => a + e.amount, 0))}</li>` : '';
  list.innerHTML = fsum + items.map(it => {
    if (it.type === 'set') {
      const s = it.data, f = member(s.from_user), t = member(s.to_user);
      return `<li class="exp-item settle" data-set="${s.id}">
        <span class="cat-ico" style="background:var(--blue)"><i class="ti ti-arrows-exchange" aria-hidden="true"></i></span>
        <div class="exp-main"><div class="d">${esc(f?.display_name)} pagó a ${esc(t?.display_name)}</div>
        <div class="m">${fmtDate(s.paid_on)} · liquidación</div></div>
        <div class="exp-amt">${money(s.amount)}</div></li>`;
    }
    return expItemHtml(it.data);
  }).join('');
}

function expItemHtml(e) {
  const c = category(e.category_id), p = member(e.paid_by);
  return `<li class="exp-item" data-exp="${e.id}">
    ${catIcon(c)}
    <div class="exp-main"><div class="d">${esc(e.description || c?.name || 'Gasto')}</div>
    <div class="m">${avatar(p, 'sm')} ${fmtDate(e.spent_on)}${isFixed(e) ? ' · <i class="ti ti-repeat" aria-label="fijo"></i>' : ''}</div></div>
    ${e.receipt_path ? `<button class="ticket-btn" data-ticket="${esc(e.receipt_path)}" type="button" aria-label="Ver ticket"><i class="ti ti-receipt"></i></button>` : ''}
    <div class="exp-amt">${money(e.amount)}</div></li>`;
}

/* ---------- Filtro por categorías ---------- */
const matchCat = (x, f) => !f || (x.category_id || 'none') === f;
function filterHtml(items, selected) {
  const ids = [...new Set(items.map(x => x.category_id || 'none'))];
  if (ids.length < 2 && !selected) return '';
  return `<button type="button" class="chip ${!selected ? 'on' : ''}" data-f="">Todas</button>` + ids.map(id => {
    const c = category(id), on = selected === id;
    return `<button type="button" class="chip ${on ? 'on' : ''}" data-f="${esc(id)}" style="${on ? `background:${safeColor(c?.color)}` : ''}">
      <i class="ti ti-${safeIcon(c?.icon)}" aria-hidden="true"></i>${esc(c?.name || 'Sin categoría')}</button>`;
  }).join('');
}

/* ---------- Total (gastos + fijos del mes) ---------- */
function renderTotal() {
  const sum = arr => arr.reduce((s, e) => s + e.amount, 0);
  const exp = monthExpenses();
  const fixed = exp.filter(isFixed);
  const vari = exp.filter(e => !isFixed(e));
  const tFixed = sum(fixed), tVar = sum(vari), total = tFixed + tVar;

  // Por persona: lo que le toca, lo que aportó (pagó + pasó a otros − recibió) y lo que le queda
  const sets = monthSettlements();
  const perPerson = state.members.map(m => {
    const paid = sum(exp.filter(e => e.paid_by === m.user_id))
      + sets.filter(s => s.from_user === m.user_id).reduce((a, s) => a + s.amount, 0)
      - sets.filter(s => s.to_user === m.user_id).reduce((a, s) => a + s.amount, 0);
    const due = exp.reduce((s, e) => {
      const sh = expenseShares(e).find(([id]) => id === m.user_id);
      return s + (sh ? e.amount * sh[1] / 100 : 0);
    }, 0);
    return { m, paid: round2(paid), due: round2(due), left: round2(due - paid) };
  });

  const [, mm] = state.month.split('-').map(Number);
  $('#total-box').innerHTML = `
    <div class="total-split">
      <div class="card c-gastos tilt-r">
        <div class="t"><i class="ti ti-receipt" aria-hidden="true"></i> Gastos</div>
        <div class="v">${money(tVar)}</div>
        <div class="s">${vari.length} ${vari.length === 1 ? 'gasto' : 'gastos'}</div>
      </div>
      <div class="card c-fijos tilt-l">
        <div class="t"><i class="ti ti-repeat" aria-hidden="true"></i> Fijos</div>
        <div class="v">${money(tFixed)}</div>
        <div class="s">${fixed.length} ${fixed.length === 1 ? 'fijo' : 'fijos'}</div>
      </div>
    </div>

    <div class="card total-hero tilt-l">
      <p style="margin:0;font-weight:500">Total de ${MONTHS[mm - 1].toLowerCase()}</p>
      <p class="big">${money(total)}</p>
      <p class="small" style="margin:0">gastos + fijos</p>
    </div>

    <div id="balance-card" class="card balance tilt-r"></div>


    ${state.members.length > 1 ? `
    <div class="card tilt-r">
      <h3>Cada uno este mes</h3>
      ${perPerson.map(p => {
        const me = p.m.user_id === state.user.id;
        const last = p.left > 0.005
          ? `<div class="owe"><small>${me ? 'te queda' : 'le queda'} por pagar</small><b>${money(p.left)}</b></div>`
          : p.left < -0.005
            ? `<div class="ok"><small>${me ? 'te deben' : 'le deben'}</small><b>${money(-p.left)}</b></div>`
            : `<div class="ok"><small>estado</small><b>Al día ✓</b></div>`;
        return `<div class="pp-row">
          <div class="pp-head">${avatar(p.m, 'sm')} ${esc(p.m.display_name)}${me ? ' (tú)' : ''}</div>
          <div class="pp-grid">
            <div><small>${me ? 'te toca' : 'le toca'}</small><b>${money(p.due)}</b></div>
            <div><small>aportado</small><b>${money(p.paid)}</b></div>
            ${last}
          </div></div>`;
      }).join('')}
      <p class="muted small" style="margin:8px 0 0">Aportado = lo que pagó + lo que pasó a los demás − lo que recibió.</p>
    </div>` : ''}

    <div class="card tilt-l">
      <h3>Descargar</h3>
      <label>Periodo
        <select id="exp-range">
          <option value="month">${MONTHS[mm - 1]} ${state.month.slice(0, 4)}</option>
          <option value="year">Todo ${state.month.slice(0, 4)}</option>
          <option value="all">Todo</option>
        </select>
      </label>
      <div class="row">
        <button class="btn pink" type="button" data-export="pdf" style="flex:1"><i class="ti ti-file-type-pdf"></i> PDF</button>
        <button class="btn green" type="button" data-export="xlsx" style="flex:1"><i class="ti ti-file-spreadsheet"></i> Excel</button>
      </div>
    </div>`;
  renderBalance();
}

/* ---------- Exportar PDF / Excel ---------- */
const LIBS = {
  xlsx: ['https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js'],
  pdf: ['https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js',
        'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js']
};
function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const el = document.createElement('script');
    el.src = src;
    el.onload = res;
    el.onerror = () => rej(new Error('No se pudo cargar la librería'));
    document.head.appendChild(el);
  });
}

// Datos del periodo elegido
function exportData(range) {
  const y = state.month.slice(0, 4);
  const inRange = d => range === 'all' ? true : range === 'year' ? d.startsWith(y) : d.startsWith(state.month);
  const [, mm] = state.month.split('-').map(Number);
  const label = range === 'all' ? 'Todo' : range === 'year' ? `Año ${y}` : `${MONTHS[mm - 1]} ${y}`;
  const file = range === 'all' ? 'todo' : range === 'year' ? y : state.month;

  const exps = state.expenses.filter(e => inRange(e.spent_on)).sort((a, b) => a.spent_on.localeCompare(b.spent_on));
  const sets = state.settlements.filter(s => inRange(s.paid_on)).sort((a, b) => a.paid_on.localeCompare(b.paid_on));
  const sum = arr => round2(arr.reduce((a, e) => a + e.amount, 0));

  const people = state.members.map(m => {
    const paid = sum(exps.filter(e => e.paid_by === m.user_id))
      + sum(sets.filter(s => s.from_user === m.user_id)) - sum(sets.filter(s => s.to_user === m.user_id));
    const due = exps.reduce((a, e) => {
      const sh = expenseShares(e).find(([id]) => id === m.user_id);
      return a + (sh ? e.amount * sh[1] / 100 : 0);
    }, 0);
    const left = round2(due - paid);
    return {
      name: m.display_name, due: round2(due), paid: round2(paid), left,
      state: left > 0.005 ? `Le queda por pagar ${money(left)}` : left < -0.005 ? `Le deben ${money(-left)}` : 'Al día'
    };
  });

  const rows = exps.map(e => ({
    fecha: e.spent_on.split('-').reverse().join('/'),
    concepto: e.description || category(e.category_id)?.name || 'Gasto',
    categoria: category(e.category_id)?.name || 'Sin categoría',
    tipo: isFixed(e) ? 'Fijo' : 'Gasto',
    pagado: member(e.paid_by)?.display_name || '',
    importe: e.amount,
    ticket: e.receipt_path ? 'Sí' : ''
  }));
  const pays = sets.map(s => ({
    fecha: s.paid_on.split('-').reverse().join('/'),
    de: member(s.from_user)?.display_name || '', a: member(s.to_user)?.display_name || '', importe: s.amount
  }));
  const fixed = sum(exps.filter(isFixed)), vari = sum(exps.filter(e => !isFixed(e)));
  return { label, file, rows, pays, people, total: round2(fixed + vari), fixed, vari };
}

async function exportFile(kind) {
  const range = $('#exp-range').value;
  const d = exportData(range);
  if (!d.rows.length && !d.pays.length) { toast('No hay datos en ese periodo'); return; }
  const btns = $$('[data-export]');
  btns.forEach(b => { b.disabled = true; });
  try {
    for (const src of LIBS[kind]) await loadScript(src);
    if (kind === 'xlsx') exportXlsx(d); else exportPdf(d);
  } catch (ex) {
    console.error(ex);
    toast(ex.message || 'No se pudo descargar');
  } finally {
    btns.forEach(b => { b.disabled = false; });
  }
}

function exportXlsx(d) {
  const EUR = '#,##0.00 "€"';
  const wb = XLSX.utils.book_new();
  const fmt = (ws, cols, from) => {
    const r = XLSX.utils.decode_range(ws['!ref']);
    for (let R = from; R <= r.e.r; R++) cols.forEach(C => {
      const cell = ws[XLSX.utils.encode_cell({ r: R, c: C })];
      if (cell && typeof cell.v === 'number') cell.z = EUR;
    });
  };

  const resumen = [
    ['TodoCuadra', d.label], [],
    ['Total', d.total], ['Gastos', d.vari], ['Fijos', d.fixed], [],
    ['Persona', 'Le toca', 'Aportado', 'Diferencia', 'Estado'],
    ...d.people.map(p => [p.name, p.due, p.paid, p.left, p.state])
  ];
  const ws1 = XLSX.utils.aoa_to_sheet(resumen);
  fmt(ws1, [1, 2, 3], 2);
  ws1['!cols'] = [{ wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 28 }];
  XLSX.utils.book_append_sheet(wb, ws1, 'Resumen');

  const ws2 = XLSX.utils.aoa_to_sheet([
    ['Fecha', 'Concepto', 'Categoría', 'Tipo', 'Pagado por', 'Importe', 'Ticket'],
    ...d.rows.map(r => [r.fecha, r.concepto, r.categoria, r.tipo, r.pagado, r.importe, r.ticket])
  ]);
  fmt(ws2, [5], 1);
  ws2['!cols'] = [{ wch: 11 }, { wch: 34 }, { wch: 16 }, { wch: 7 }, { wch: 14 }, { wch: 12 }, { wch: 7 }];
  XLSX.utils.book_append_sheet(wb, ws2, 'Gastos');

  if (d.pays.length) {
    const ws3 = XLSX.utils.aoa_to_sheet([['Fecha', 'De', 'A', 'Importe'], ...d.pays.map(p => [p.fecha, p.de, p.a, p.importe])]);
    fmt(ws3, [3], 1);
    ws3['!cols'] = [{ wch: 11 }, { wch: 14 }, { wch: 14 }, { wch: 12 }];
    XLSX.utils.book_append_sheet(wb, ws3, 'Pagos entre vosotros');
  }
  XLSX.writeFile(wb, `TodoCuadra_${d.file}.xlsx`);
  toast('Excel descargado');
}

function exportPdf(d) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const ink = [34, 34, 34];
  const head = { fillColor: [255, 210, 63], textColor: ink, fontStyle: 'bold', lineColor: ink, lineWidth: 0.3 };
  const body = { textColor: ink, lineColor: [200, 190, 170], lineWidth: 0.2, fontSize: 9 };
  const eur = n => money(n).replace(/[\u00a0\u202f]/g, ' ');

  doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.setTextColor(...ink);
  doc.text('TodoCuadra', 14, 18);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(12);
  doc.text(d.label, 14, 25);
  doc.setFontSize(9); doc.setTextColor(120);
  doc.text(`Generado el ${new Date().toLocaleDateString('es-ES')}`, 196, 18, { align: 'right' });

  doc.autoTable({
    startY: 31, theme: 'grid', headStyles: head, styles: body,
    head: [['Total', 'Gastos', 'Fijos']],
    body: [[eur(d.total), eur(d.vari), eur(d.fixed)]],
    bodyStyles: { fontSize: 12, fontStyle: 'bold' }
  });
  if (d.people.length > 1) {
    doc.autoTable({
      startY: doc.lastAutoTable.finalY + 6, theme: 'grid', headStyles: head, styles: body,
      head: [['Persona', 'Le toca', 'Aportado', 'Estado']],
      body: d.people.map(p => [p.name, eur(p.due), eur(p.paid), p.state.replace(/[\u00a0\u202f]/g, ' ')])
    });
  }
  doc.autoTable({
    startY: doc.lastAutoTable.finalY + 8, theme: 'striped', headStyles: head, styles: body,
    alternateRowStyles: { fillColor: [255, 246, 224] },
    head: [['Fecha', 'Concepto', 'Categoría', 'Tipo', 'Pagado por', 'Importe']],
    body: d.rows.map(r => [r.fecha, r.concepto, r.categoria, r.tipo, r.pagado, eur(r.importe)]),
    columnStyles: { 5: { halign: 'right' } }
  });
  if (d.pays.length) {
    doc.autoTable({
      startY: doc.lastAutoTable.finalY + 8, theme: 'grid', headStyles: head, styles: body,
      head: [['Fecha', 'Pago entre vosotros', '', 'Importe']],
      body: d.pays.map(p => [p.fecha, p.de, '→ ' + p.a, eur(p.importe)]),
      columnStyles: { 3: { halign: 'right' } }
    });
  }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFontSize(8); doc.setTextColor(150);
    doc.text(`${i} / ${pages}`, 196, 290, { align: 'right' });
  }
  doc.save(`TodoCuadra_${d.file}.pdf`);
  toast('PDF descargado');
}

/* ---------- Gráficas ---------- */
function renderCharts() {
  if (typeof Chart === 'undefined') return;
  Chart.defaults.font.family = "'Fredoka', sans-serif";
  Chart.defaults.font.size = 13;
  Chart.defaults.color = '#222';

  /* Donut por categoría */
  const exp = monthExpenses();
  const byCat = new Map();
  exp.forEach(e => byCat.set(e.category_id || 'none', (byCat.get(e.category_id || 'none') || 0) + e.amount));
  const rows = [...byCat.entries()].map(([id, v]) => ({ c: category(id), v })).sort((a, b) => b.v - a.v);
  const total = rows.reduce((s, r) => s + r.v, 0);

  state.charts.cat?.destroy();
  if (rows.length) {
    state.charts.cat = new Chart($('#chart-cat'), {
      type: 'doughnut',
      data: {
        labels: rows.map(r => r.c?.name || 'Sin categoría'),
        datasets: [{ data: rows.map(r => round2(r.v)), backgroundColor: rows.map(r => safeColor(r.c?.color)), borderColor: '#222', borderWidth: 3 }]
      },
      options: {
        maintainAspectRatio: false, cutout: '58%',
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => ` ${ctx.label}: ${money(ctx.parsed)}` } } }
      }
    });
    $('#cat-legend').innerHTML = rows.map(r => `<li>${catIcon(r.c)}<span class="n">${esc(r.c?.name || 'Sin categoría')}</span>
      <span class="p">${Math.round(r.v / total * 100)}%</span><b>${money(r.v)}</b></li>`).join('');
  } else {
    $('#cat-legend').innerHTML = `<li class="muted">Sin gastos este mes.</li>`;
  }

  /* Barras últimos 6 meses, apiladas por persona */
  const periods = Array.from({ length: 6 }, (_, i) => addMonths(state.month, i - 5));
  state.charts.months?.destroy();
  state.charts.months = new Chart($('#chart-months'), {
    type: 'bar',
    data: {
      labels: periods.map(p => MONTHS_SHORT[Number(p.split('-')[1]) - 1]),
      datasets: state.members.map(m => ({
        label: m.display_name,
        data: periods.map(p => round2(monthExpenses(p).filter(e => e.paid_by === m.user_id).reduce((s, e) => s + e.amount, 0))),
        backgroundColor: safeColor(m.color), borderColor: '#222', borderWidth: 2.5, borderRadius: 8, borderSkipped: false
      }))
    },
    options: {
      maintainAspectRatio: false,
      scales: {
        x: { stacked: true, grid: { display: false }, border: { color: '#222', width: 2 } },
        y: { stacked: true, grid: { color: '#eee3c8' }, border: { display: false }, ticks: { callback: v => v + ' €' } }
      },
      plugins: {
        legend: { position: 'bottom', labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 10 } },
        tooltip: { callbacks: { label: ctx => ` ${ctx.dataset.label}: ${money(ctx.parsed.y)}` } }
      }
    }
  });
}

/* ---------- Fijos ---------- */
// Importe de un fijo en un mes: el apuntado ese mes o, si aún no está, el habitual
function recInMonth(r, p = state.month) {
  const inst = state.expenses.find(e => e.recurring_id === r.id && e.spent_on.startsWith(p)) || null;
  return { inst, amount: inst ? inst.amount : r.amount };
}

function renderRecurring() {
  const p = state.month;
  const [, mm] = p.split('-').map(Number);
  const list = $('#rec-list');
  if (!state.recurring.length) {
    $('#rec-summary').innerHTML = '';
    $('#rec-filter').innerHTML = '';
    list.innerHTML = `<li class="empty"><i class="ti ti-repeat" aria-hidden="true"></i>Alquiler, luz, agua…<br><b>Apúntalos una vez y se añaden solos.</b></li>`;
    return;
  }

  // Fijos que cuentan este mes: apuntados, o activos y creados ese mes o antes
  const rows = state.recurring.map(r => ({ r, ...recInMonth(r, p) }))
    .map(x => ({ ...x, counts: !!x.inst || (x.r.active && p >= recStart(x.r)) && !isLocked(p) }));
  monthExpenses(p).filter(e => e.period && !e.recurring_id).forEach(e => rows.push({
    r: { id: null, description: e.description, category_id: e.category_id, paid_by: e.paid_by, day_of_month: Number(e.spent_on.slice(8)), active: true },
    inst: e, amount: e.amount, counts: true, orphan: true
  }));
  const counting = rows.filter(x => x.counts);
  const total = counting.reduce((s, x) => s + x.amount, 0);

  $('#rec-summary').innerHTML = counting.length ? `
    <div class="card c-fijos sum-card tilt-l">
      <p style="margin:0;font-weight:500">Fijos de ${MONTHS[mm - 1].toLowerCase()}${isLocked() ? ' <span class="badge" style="margin-left:4px"><i class="ti ti-lock" aria-hidden="true"></i> cerrado</span>' : ''}</p>
      <p class="big" style="font-size:34px;font-weight:700;margin:2px 0 10px">${money(total)}</p>
      ${state.members.map(m => {
        const due = counting.reduce((s, x) => {
          const pct = x.inst ? (expenseShares(x.inst).find(([id]) => id === m.user_id)?.[1] || 0) : m.share_pct;
          return s + x.amount * pct / 100;
        }, 0);
        const me = m.user_id === state.user.id;
        return `<div class="tot-row">${avatar(m, 'sm')}
          <span class="n">${esc(m.display_name)}${me ? ' (tú)' : ''}</span>
          <span style="text-align:right"><b>${money(due)}</b><br><span class="sub">${me ? 'te toca' : 'le toca'}</span></span></div>`;
      }).join('')}
    </div>` : '';

  /* Filtro */
  const visible = rows.filter(x => x.counts || !x.r.active);
  if (state.fRec && !visible.some(x => matchCat(x.r, state.fRec))) state.fRec = null;
  $('#rec-filter').innerHTML = filterHtml(visible.map(x => x.r), state.fRec);
  const shown = visible.filter(x => matchCat(x.r, state.fRec));

  const fsum = state.fRec
    ? `<li class="filter-sum">${esc(category(state.fRec)?.name || 'Sin categoría')}: ${money(shown.filter(x => x.counts).reduce((a, x) => a + x.amount, 0))}</li>` : '';
  list.innerHTML = fsum + (shown.length ? shown.map(({ r, inst, amount, counts, orphan }) => {
    const c = category(r.category_id), pb = member(inst?.paid_by || r.paid_by);
    const note = !counts ? ' · pausado' : inst ? '' : ' <span class="tag-prev">previsto</span>';
    return `<li class="exp-item ${counts ? '' : 'off'}" ${orphan ? `data-exp="${inst.id}"` : `data-rec="${r.id}"`}>
      ${catIcon(c)}
      <div class="exp-main"><div class="d">${esc(r.description)}</div>
      <div class="m">${avatar(pb, 'sm')} Día ${r.day_of_month}${note}</div></div>
      ${inst?.receipt_path ? `<button class="ticket-btn" data-ticket="${esc(inst.receipt_path)}" type="button" aria-label="Ver ticket"><i class="ti ti-receipt"></i></button>` : ''}
      <div class="exp-amt">${money(amount)}</div></li>`;
  }).join('') : `<li class="muted small">No hay fijos en ${MONTHS[mm - 1].toLowerCase()}.</li>`);
}

/* ---------- Colores de Gastos y Fijos (se guardan en el móvil) ---------- */
const PALETTE = ['#7FD8FF', '#FF8FB1', '#B8F28A', '#FFD23F', '#C9B6FF', '#FFB86B', '#5EE6C8', '#FF6B6B', '#E0DCCF'];
function getColors() {
  let c = {};
  try { c = JSON.parse(localStorage.getItem('tc-colors') || '{}'); } catch { /* sin almacenamiento */ }
  return { gastos: safeColor(c.gastos || '#7FD8FF'), fijos: safeColor(c.fijos || '#FF8FB1') };
}
function applyColors() {
  const c = getColors();
  document.documentElement.style.setProperty('--c-gastos', c.gastos);
  document.documentElement.style.setProperty('--c-fijos', c.fijos);
}
function setColor(kind, color) {
  const c = getColors();
  c[kind] = color;
  try { localStorage.setItem('tc-colors', JSON.stringify(c)); } catch { /* sin almacenamiento */ }
  applyColors();
  renderColorPickers();
}
function renderColorPickers() {
  const c = getColors();
  ['gastos', 'fijos'].forEach(k => {
    $(`#col-${k}`).innerHTML = PALETTE.map(col =>
      `<button type="button" class="swatch ${col === c[k] ? 'on' : ''}" data-col="${k}|${col}" style="background:${col}" aria-label="Color ${col}"></button>`).join('');
  });
}

/* ---------- Ajustes ---------- */
let pickedColor = null;
let pickedIcon = ICONS[0];

function renderSettings() {
  const me = state.me;
  $('#set-name').value = me.display_name;
  pickedColor = me.color;
  renderSwatches();
  renderColorPickers();

  /* Reparto: lo ven todos, solo el admin lo cambia */
  renderSplit();

  /* Categorías */
  $('#cat-manage').innerHTML = state.categories.map(c => `
    <li>${catIcon(c)}<span class="n">${esc(c.name)}</span>
    <button type="button" data-delcat="${c.id}" aria-label="Borrar ${esc(c.name)}"><i class="ti ti-trash"></i></button></li>`).join('');
  $('#cat-icon-picker').innerHTML = ICONS.map(i =>
    `<button type="button" data-icon="${i}" class="${i === pickedIcon ? 'on' : ''}" aria-label="${i}"><i class="ti ti-${i}"></i></button>`).join('');

  /* Admin */
  $('#admin-card').classList.toggle('hidden', !state.me.is_admin);
  if (state.me.is_admin) {
    adminMax = state.household.max_members;
    renderMax();
    loadAdminUsers();
  }
}

function renderSplit() {
  const box = $('#split-box');
  const admin = state.me.is_admin;
  const bar = `<div class="split-bar">${state.members.map((m, i) =>
    `<div style="width:${m.share_pct}%;background:${safeColor(m.color)};${i ? 'border-left:3px solid #222' : ''}"></div>`).join('')}</div>`;

  if (state.members.length < 2) {
    box.innerHTML = `<p class="muted small">Cuando haya más personas en la casa podréis repartir por porcentajes.</p>`;
    return;
  }
  box.innerHTML = `${bar}
    ${state.members.map(m => `<div class="share-row">${avatar(m, 'sm')}<span class="n">${esc(m.display_name)}</span>
      ${admin ? `<input type="number" inputmode="decimal" min="0" max="100" step="0.01" value="${m.share_pct}" data-share="${m.user_id}" aria-label="Porcentaje de ${esc(m.display_name)}"> %`
              : `<span class="ro">${m.share_pct}%</span>`}</div>`).join('')}
    ${admin ? `<p class="share-sum" id="share-sum"></p>
      <div class="row"><button class="btn small" id="split-equal" type="button">A partes iguales</button>
      <button class="btn yellow small" id="split-save" type="button">Guardar reparto</button></div>` : ''}
    <p class="muted small" style="margin-top:10px">Se aplica a los gastos nuevos. Los que ya están apuntados mantienen su reparto.</p>`;

  if (!admin) return;
  const updateSum = () => {
    const sum = round2($$('[data-share]').reduce((s, i) => s + (parseFloat(i.value) || 0), 0));
    const el = $('#share-sum');
    el.textContent = `Suma: ${sum}%${sum === 100 ? '' : ' (tiene que dar 100)'}`;
    el.classList.toggle('bad', sum !== 100);
  };
  $$('[data-share]').forEach(i => { i.oninput = updateSum; });
  updateSum();
  $('#split-equal').onclick = () => {
    const n = state.members.length;
    const base = Math.floor(10000 / n) / 100;
    $$('[data-share]').forEach((i, k) => { i.value = k === 0 ? round2(100 - base * (n - 1)) : base; });
    updateSum();
  };
  $('#split-save').onclick = saveSplit;
}

function renderSwatches() {
  $('#set-colors').innerHTML = COLORS.map(c =>
    `<button type="button" class="swatch ${c === pickedColor ? 'on' : ''}" data-color="${c}" style="background:${c}" aria-label="Color ${c}"></button>`).join('');
}

async function saveMe() {
  const name = $('#set-name').value.trim();
  if (!name) { toast('Pon un nombre'); return; }
  const { error } = await sb.from('members').update({ display_name: name, color: pickedColor }).eq('user_id', state.user.id);
  if (error) { toast('No se pudo guardar'); console.error(error); return; }
  state.me.display_name = name;
  state.me.color = pickedColor;
  toast('Perfil guardado');
  renderAll();
}

async function saveSplit() {
  const shares = {};
  $$('[data-share]').forEach(i => { shares[i.dataset.share] = round2(parseFloat(i.value) || 0); });
  const sum = round2(Object.values(shares).reduce((s, v) => s + v, 0));
  if (sum !== 100) { toast('Los porcentajes tienen que sumar 100'); return; }
  const { error } = await sb.rpc('set_shares', { p_shares: shares });
  if (error) { toast(error.message); console.error(error); return; }
  state.members.forEach(m => { m.share_pct = shares[m.user_id]; });
  toast('Reparto guardado');
  renderSplit();
}

/* ---------- Cambiar mi contraseña ---------- */
async function changeMyPassword() {
  const p1 = $('#pw-new').value, p2 = $('#pw-new2').value, err = $('#pw-error');
  err.textContent = '';
  if (p1.length < 6) { err.textContent = 'Mínimo 6 caracteres.'; return; }
  if (p1 !== p2) { err.textContent = 'No coinciden.'; return; }
  const { error } = await sb.auth.updateUser({ password: p1 });
  if (error) { err.textContent = error.message; return; }
  $('#pw-new').value = $('#pw-new2').value = '';
  toast('Contraseña cambiada');
}

/* ---------- Panel de admin ---------- */
let adminMax = 2;
let adminUsers = [];
let editingUser = null;

async function adminCall(body) {
  const { data, error } = await sb.functions.invoke('admin-users', { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); msg = j.error || msg; } catch { /* sin cuerpo */ }
    throw new Error(msg);
  }
  return data;
}

function renderMax() {
  $('#max-val').textContent = adminMax;
  const n = state.members.length;
  $('#max-info').textContent = `Ahora hay ${n} ${n === 1 ? 'persona' : 'personas'}. No puedes bajar de ${n}.`;
}

async function saveMax() {
  const { error } = await sb.from('households').update({ max_members: adminMax }).eq('id', state.household.id);
  if (error) { toast('No se pudo guardar'); console.error(error); return; }
  state.household.max_members = adminMax;
  toast(`Máximo: ${adminMax} personas`);
}

async function loadAdminUsers() {
  const list = $('#user-list');
  try {
    adminUsers = (await adminCall({ action: 'list' })).users;
  } catch (ex) {
    list.innerHTML = `<li class="error">No se pudo cargar: ${esc(ex.message)}</li>`;
    return;
  }
  list.innerHTML = adminUsers.map(u => `
    <li class="u" data-user="${esc(u.id)}">
      ${avatar({ display_name: u.name, color: u.color })}
      <div class="info"><div class="n">${esc(u.name)} ${u.is_admin ? '<span class="badge">Admin</span>' : ''}${u.id === state.user.id ? '<span class="badge purple">Tú</span>' : ''}</div>
      <div class="e">${esc(u.email)}</div></div>
      <i class="ti ti-pencil" aria-hidden="true"></i>
    </li>`).join('');
  $('#user-add').disabled = false;
}

function openUser(u = null) {
  editingUser = u;
  const full = state.members.length >= state.household.max_members;
  $('#user-title').textContent = u ? 'Editar usuario' : 'Crear usuario';
  $('#u-name').value = u?.name || '';
  $('#u-email').value = u?.email || '';
  $('#u-pass').value = '';
  $('#u-pass').placeholder = u ? 'Dejar vacío para no cambiarla' : 'Mínimo 6 caracteres';
  $('#u-error').textContent = !u && full ? `La casa está llena (${state.members.length}/${state.household.max_members}). Sube el máximo primero.` : '';
  $('#u-hint').textContent = u
    ? 'Si pones una contraseña nueva, díselo: con la vieja ya no podrá entrar.'
    : 'Pásale el email y la contraseña. Luego podrá cambiarla desde Ajustes. El reparto se pone a partes iguales; ajústalo después si quieres.';
  $('#u-delete').classList.toggle('hidden', !u || u.id === state.user.id);
  openSheet('#sheet-user');
}

async function saveUser(e) {
  e.preventDefault();
  const err = $('#u-error');
  err.textContent = '';
  const name = $('#u-name').value.trim(), email = $('#u-email').value.trim(), password = $('#u-pass').value;
  if (!name) { err.textContent = 'Pon un nombre.'; return; }
  if (!email) { err.textContent = 'Pon un email.'; return; }
  if (!editingUser && password.length < 6) { err.textContent = 'La contraseña necesita 6 caracteres o más.'; return; }
  if (editingUser && password && password.length < 6) { err.textContent = 'La contraseña necesita 6 caracteres o más.'; return; }

  const btn = $('#u-save');
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  try {
    if (editingUser) {
      const body = { action: 'update', id: editingUser.id };
      if (name !== editingUser.name) body.name = name;
      if (email.toLowerCase() !== editingUser.email) body.email = email;
      if (password) body.password = password;
      await adminCall(body);
      toast('Usuario actualizado');
    } else {
      await adminCall({ action: 'create', name, email, password });
      toast('Usuario creado');
    }
    closeSheets();
    await loadHousehold();
    renderAll();
  } catch (ex) {
    err.textContent = ex.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar';
  }
}

async function deleteUser() {
  const u = editingUser;
  if (!u) return;
  const warn = u.moves
    ? `¿Borrar a ${u.name}? Se borrarán también sus ${u.moves} gastos y pagos, y el saldo de la casa cambiará. No se puede deshacer.`
    : `¿Borrar a ${u.name}? No se puede deshacer.`;
  if (!confirm(warn)) return;
  try {
    await adminCall({ action: 'delete', id: u.id });
    closeSheets();
    toast('Usuario borrado');
    await loadHousehold();
    await loadMoney();
    renderAll();
  } catch (ex) {
    $('#u-error').textContent = ex.message;
  }
}

async function addCategory() {
  const name = $('#cat-new-name').value.trim();
  if (!name) { toast('Ponle nombre'); return; }
  const color = COLORS[state.categories.length % COLORS.length];
  const sort = Math.max(0, ...state.categories.map(c => c.sort || 0)) + 1;
  const { data, error } = await sb.from('categories')
    .insert({ household_id: state.household.id, name, icon: pickedIcon, color, sort }).select().single();
  if (error) { toast('No se pudo añadir'); console.error(error); return; }
  state.categories.push(data);
  $('#cat-new-name').value = '';
  toast('Categoría añadida');
  renderSettings();
}

async function deleteCategory(id) {
  const c = category(id);
  if (!confirm(`¿Borrar la categoría "${c?.name}"? Sus gastos quedarán sin categoría.`)) return;
  const { error } = await sb.from('categories').delete().eq('id', id);
  if (error) { toast('No se pudo borrar'); console.error(error); return; }
  state.categories = state.categories.filter(x => x.id !== id);
  state.expenses.forEach(e => { if (e.category_id === id) e.category_id = null; });
  renderSettings();
}

/* ---------- Hoja de gasto ---------- */
let editing = null;          // gasto que se edita (o null)
let pendingPhoto = null;     // File nuevo elegido
let removePhoto = false;
let sel = { cat: null, payer: null };

function chipsHtml(selected) {
  return state.categories.map(c => `
    <button type="button" class="chip ${c.id === selected ? 'on' : ''}" data-cat="${c.id}" style="${c.id === selected ? `background:${safeColor(c.color)}` : ''}">
      <i class="ti ti-${safeIcon(c.icon)}" aria-hidden="true"></i>${esc(c.name)}</button>`).join('');
}
function payersHtml(selected) {
  return state.members.map(m => `
    <button type="button" class="payer ${m.user_id === selected ? 'on' : ''}" data-payer="${m.user_id}">${avatar(m, 'sm')} ${esc(m.display_name)}</button>`).join('');
}

function openExpense(exp = null) {
  if (exp && isLocked(exp.spent_on.slice(0, 7))) {
    if (exp.receipt_path) showTicket(exp.receipt_path);
    toast(`🔒 ${MONTHS[Number(exp.spent_on.slice(5, 7)) - 1]} está cerrado`);
    return;
  }
  editing = exp;
  pendingPhoto = null;
  removePhoto = false;
  sel = { cat: exp?.category_id ?? state.categories[0]?.id ?? null, payer: exp?.paid_by ?? state.user.id };

  $('#exp-title').textContent = exp ? 'Editar gasto' : 'Nuevo gasto';
  $('#exp-amount').value = exp ? String(exp.amount).replace('.', ',') : '';
  $('#exp-desc').value = exp?.description || '';
  const defDate = state.month === ym(new Date()) || isLocked(state.month) ? todayISO() : `${state.month}-01`;
  $('#exp-date').value = exp?.spent_on || defDate;
  $('#exp-error').textContent = '';
  $('#exp-delete').classList.toggle('hidden', !exp);
  $('#exp-photo').value = '';
  $('#exp-cats').innerHTML = chipsHtml(sel.cat);
  $('#exp-payers').innerHTML = payersHtml(sel.payer);
  setPreview(null);
  if (exp?.receipt_path) signedUrl(exp.receipt_path).then(u => { if (editing === exp) setPreview(u); });

  openSheet('#sheet-expense');
  if (!exp) setTimeout(() => $('#exp-amount').focus(), 250);
}

function setPreview(url) {
  const img = $('#exp-preview');
  if (url) { img.src = url; img.classList.remove('hidden'); $('#ticket-empty').classList.add('hidden'); }
  else { img.removeAttribute('src'); img.classList.add('hidden'); $('#ticket-empty').classList.remove('hidden'); }
  $('#exp-photo-remove').classList.toggle('hidden', !url);
}

async function signedUrl(path) {
  const { data, error } = await sb.storage.from('tickets').createSignedUrl(path, 3600);
  if (error) { console.error(error); return null; }
  return data.signedUrl;
}

async function compressImage(file, max = 1600, quality = 0.8) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', quality));
    return blob || file;
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function saveExpense(e) {
  e.preventDefault();
  const err = $('#exp-error');
  err.textContent = '';
  const amount = parseAmount($('#exp-amount').value);
  if (!(amount > 0)) { err.textContent = 'Pon un importe válido.'; $('#exp-amount').focus(); return; }
  let date = $('#exp-date').value;
  if (!date) { err.textContent = 'Elige una fecha.'; return; }
  let desc = $('#exp-desc').value.trim();
  const target = date.slice(0, 7);
  if (isLocked(target)) {
    const mes = monthName(target);
    if (isLocked(ym(new Date()))) { err.textContent = `${MONTHS[Number(target.slice(5)) - 1]} está cerrado y este mes también.`; return; }
    if (!confirm(`${MONTHS[Number(target.slice(5)) - 1]} está cerrado 🔒.\n¿Lo apunto hoy como "Ajuste de ${mes}"?`)) return;
    date = todayISO();
    desc = `Ajuste de ${mes}${desc ? ': ' + desc : ''}`;
  }
  const payer = member(sel.payer);
  if (!payer) { err.textContent = 'Elige quién pagó.'; return; }

  const btn = $('#exp-save');
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  try {
    let receipt_path = editing?.receipt_path ?? null;
    const oldPath = receipt_path;

    if (pendingPhoto) {
      const blob = await compressImage(pendingPhoto);
      const ext = blob.type === 'image/jpeg' ? 'jpg' : (pendingPhoto.name.split('.').pop() || 'img').toLowerCase();
      const path = `${state.household.id}/${crypto.randomUUID()}.${ext}`;
      const up = await sb.storage.from('tickets').upload(path, blob, { contentType: blob.type || 'image/jpeg' });
      if (up.error) throw up.error;
      receipt_path = path;
    } else if (removePhoto) {
      receipt_path = null;
    }

    const row = {
      household_id: state.household.id,
      paid_by: payer.user_id,
      amount,
      category_id: sel.cat,
      description: desc,
      spent_on: date,
      receipt_path
    };
    if (!editing) row.shares = currentShares();   // al editar se mantiene el reparto original

    const res = editing
      ? await sb.from('expenses').update(row).eq('id', editing.id)
      : await sb.from('expenses').insert(row);
    if (res.error) throw res.error;

    if (oldPath && oldPath !== receipt_path) await sb.storage.from('tickets').remove([oldPath]);

    closeSheets();
    toast(editing ? 'Gasto actualizado' : '¡Gasto apuntado!');
    if (!date.startsWith(state.month)) state.month = date.slice(0, 7);
    await loadMoney();
    renderAll();
  } catch (ex) {
    console.error(ex);
    err.textContent = 'No se pudo guardar: ' + (ex.message || ex);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar';
  }
}

async function deleteExpense() {
  if (!editing || !confirm('¿Borrar este gasto?')) return;
  const { error } = await sb.from('expenses').delete().eq('id', editing.id);
  if (error) { toast('No se pudo borrar'); console.error(error); return; }
  if (editing.receipt_path) await sb.storage.from('tickets').remove([editing.receipt_path]);
  closeSheets();
  toast('Gasto borrado');
  await loadMoney();
  renderAll();
}

async function showTicket(path) {
  const url = await signedUrl(path);
  if (!url) { toast('No se pudo abrir el ticket'); return; }
  $('#ticket-img').src = url;
  openSheet('#sheet-ticket');
}

/* ---------- Liquidaciones ---------- */
// El pago cuenta en el mes que se está viendo: hoy si es el mes actual, si no el último día de ese mes
function settleDate() {
  if (state.month === ym(new Date())) return todayISO();
  const [y, m] = state.month.split('-').map(Number);
  return `${state.month}-${pad(new Date(y, m, 0).getDate())}`;
}
async function settle(t) {
  if (!confirm(`¿${t.from.display_name} le ha pagado ${money(t.amount)} a ${t.to.display_name}?`)) return;
  const { error } = await sb.from('settlements').insert({
    household_id: state.household.id, from_user: t.from.user_id, to_user: t.to.user_id, amount: t.amount, paid_on: settleDate()
  });
  if (error) { toast('No se pudo guardar'); console.error(error); return; }
  toast('¡Todo cuadra!');
  await loadMoney();
  renderAll();
}

async function deleteSettlement(id) {
  const s = state.settlements.find(x => x.id === id);
  if (s && isLocked(s.paid_on.slice(0, 7))) { toast(`🔒 ${MONTHS[Number(s.paid_on.slice(5, 7)) - 1]} está cerrado`); return; }
  if (!s || !confirm(`¿Deshacer este pago de ${money(s.amount)}?`)) return;
  const { error } = await sb.from('settlements').delete().eq('id', id);
  if (error) { toast('No se pudo borrar'); console.error(error); return; }
  await loadMoney();
  renderAll();
}

/* ---------- Hoja de gasto fijo ---------- */
let editingRec = null;
let editingInst = null;   // gasto de este mes generado por el fijo (si existe)
let selRec = { cat: null, payer: null };

function openRecurring(rec = null) {
  editingRec = rec;
  selRec = { cat: rec?.category_id ?? state.categories[0]?.id ?? null, payer: rec?.paid_by ?? state.user.id };
  $('#rec-title').textContent = rec ? 'Editar gasto fijo' : 'Nuevo gasto fijo';
  $('#rec-amount').value = rec ? String(rec.amount).replace('.', ',') : '';
  editingInst = rec ? recInMonth(rec).inst : null;
  if (editingInst && isLocked(editingInst.spent_on.slice(0, 7))) editingInst = null;
  const [, mm] = state.month.split('-').map(Number);
  $('#rec-amount-label').textContent = rec ? 'Importe habitual (cada mes)' : 'Importe';
  $('#rec-month-wrap').classList.toggle('hidden', !editingInst);
  $('#rec-month-label').textContent = `Importe de ${MONTHS[mm - 1].toLowerCase()} (solo este mes)`;
  $('#rec-month-amount').value = editingInst ? String(editingInst.amount).replace('.', ',') : '';
  $('#rec-desc').value = rec?.description || '';
  $('#rec-day').innerHTML = Array.from({ length: 28 }, (_, i) => `<option value="${i + 1}">Día ${i + 1}</option>`).join('');
  $('#rec-day').value = rec?.day_of_month || 1;
  const cur = ym(new Date());
  const start = rec ? recStart(rec) : state.month;
  const opts = [];
  for (let k = -24; k <= 6; k++) opts.push(addMonths(cur, k));
  if (!opts.includes(start)) opts.unshift(start);
  $('#rec-start').innerHTML = opts.map(p => {
    const [y, m] = p.split('-').map(Number);
    return `<option value="${p}">${MONTHS[m - 1]} ${y}</option>`;
  }).join('');
  $('#rec-start').value = start;
  $('#rec-active').checked = rec ? rec.active : true;
  $('#rec-error').textContent = '';
  $('#rec-delete').classList.toggle('hidden', !rec);
  $('#rec-cats').innerHTML = chipsHtml(selRec.cat);
  $('#rec-payers').innerHTML = payersHtml(selRec.payer);
  openSheet('#sheet-recurring');
}

let savingRec = false;
async function saveRecurring(e) {
  e.preventDefault();
  if (savingRec) return;                      // evita guardarlo dos veces
  const err = $('#rec-error');
  err.textContent = '';
  const amount = parseAmount($('#rec-amount').value);
  const description = $('#rec-desc').value.trim();
  if (!(amount > 0)) { err.textContent = 'Pon un importe válido.'; return; }
  if (!description) { err.textContent = 'Ponle un nombre.'; return; }
  const monthAmount = editingInst ? parseAmount($('#rec-month-amount').value) : null;
  if (editingInst && !(monthAmount > 0)) { err.textContent = 'Pon un importe válido para este mes.'; return; }

  const day = Number($('#rec-day').value);
  const row = {
    household_id: state.household.id,
    paid_by: selRec.payer,
    amount,
    category_id: selRec.cat,
    description,
    day_of_month: day,
    active: $('#rec-active').checked,
    start_period: $('#rec-start').value
  };
  // Si al editar se adelanta el inicio, se rellenan los meses que falten
  if (editingRec && row.start_period < recStart(editingRec)) row.last_period = addMonths(row.start_period, -1);
  savingRec = true;
  const btn = $('#rec-save');
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  const res = editingRec
    ? await sb.from('recurring').update(row).eq('id', editingRec.id)
    : await sb.from('recurring').insert(row);
  savingRec = false;
  btn.disabled = false;
  btn.textContent = 'Guardar';
  if (res.error) { err.textContent = 'No se pudo guardar: ' + res.error.message; return; }

  // Cambiar también el gasto ya apuntado este mes
  if (editingInst) {
    const r2 = await sb.from('expenses').update({
      amount: monthAmount, description, category_id: selRec.cat, paid_by: selRec.payer
    }).eq('id', editingInst.id);
    if (r2.error) { err.textContent = 'No se pudo guardar el importe del mes: ' + r2.error.message; return; }
  }

  closeSheets();
  toast('Gasto fijo guardado');
  await loadHousehold();
  await loadMoney();
  if (await runRecurring()) await loadMoney();
  renderAll();
}

async function deleteRecurring() {
  if (!editingRec || !confirm('¿Borrar este gasto fijo? Dejará de apuntarse a partir de ahora. Los meses anteriores no cambian.')) return;
  const { error } = await sb.from('recurring').delete().eq('id', editingRec.id);
  if (error) { toast('No se pudo borrar'); console.error(error); return; }
  closeSheets();
  await loadHousehold();
  renderAll();
}

/* ---------- Tiempo real ---------- */
let channel = null;
let rtTimer = null;
function setupRealtime() {
  teardownRealtime();
  const filter = `household_id=eq.${state.household.id}`;
  const reload = full => {
    clearTimeout(rtTimer);
    rtTimer = setTimeout(async () => {
      if (full) await loadHousehold();
      await loadMoney();
      if (!$('#screen-app').classList.contains('hidden')) renderAll();
    }, 400);
  };
  channel = sb.channel('hh-' + state.household.id)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'expenses', filter }, () => reload(false))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'settlements', filter }, () => reload(false))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'members', filter }, () => reload(true))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'categories', filter }, () => reload(true))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'recurring', filter }, () => reload(true))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'households', filter: `id=eq.${state.household.id}` }, () => reload(true))
    .subscribe();
}
function teardownRealtime() {
  if (channel) { sb.removeChannel(channel); channel = null; }
}

/* ---------- Eventos ---------- */
function bindUI() {
  $('#auth-form').addEventListener('submit', onAuthSubmit);
  $('#auth-toggle').onclick = () => toggleAuthMode();
  $('#ob-create').onclick = onboard;
  $('#ob-logout').onclick = () => sb.auth.signOut();
  $('#logout').onclick = () => { if (confirm('¿Cerrar sesión?')) sb.auth.signOut(); };

  /* Navegación */
  $$('.tabbar [data-view]').forEach(b => b.onclick = () => {
    state.view = b.dataset.view;
    $$('.tabbar [data-view]').forEach(x => x.classList.toggle('active', x === b));
    $$('.view').forEach(v => v.classList.add('hidden'));
    $(`#view-${state.view}`).classList.remove('hidden');
    window.scrollTo(0, 0);
    renderView();
  });
  $('#fab').onclick = () => openExpense();
  $('#m-prev').onclick = () => { state.month = addMonths(state.month, -1); renderAll(); };
  $('#m-next').onclick = () => { state.month = addMonths(state.month, 1); renderAll(); };

  /* Hojas */
  $('#overlay').onclick = closeSheets;
  $$('[data-close]').forEach(b => b.onclick = closeSheets);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheets(); });

  /* Lista de gastos */
  $('#exp-list').addEventListener('click', e => {
    const t = e.target.closest('[data-ticket]');
    if (t) { e.stopPropagation(); showTicket(t.dataset.ticket); return; }
    const li = e.target.closest('[data-exp]');
    if (li) { openExpense(state.expenses.find(x => x.id === li.dataset.exp)); return; }
    const s = e.target.closest('[data-set]');
    if (s) deleteSettlement(s.dataset.set);
  });
  $('#exp-filter').addEventListener('click', e => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    state.fExp = b.dataset.f || null; renderHome();
  });
  $('#rec-filter').addEventListener('click', e => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    state.fRec = b.dataset.f || null; renderRecurring();
  });
  $('#rec-list').addEventListener('click', e => {
    const t = e.target.closest('[data-ticket]');
    if (t) { e.stopPropagation(); showTicket(t.dataset.ticket); return; }
    const ex = e.target.closest('[data-exp]');
    if (ex) { openExpense(state.expenses.find(x => x.id === ex.dataset.exp)); return; }
    const li = e.target.closest('[data-rec]');
    if (li) openRecurring(state.recurring.find(x => x.id === li.dataset.rec));
  });
  $('#rec-add').onclick = () => openRecurring();
  $('#total-box').addEventListener('click', e => {
    const x = e.target.closest('[data-export]');
    if (x) { exportFile(x.dataset.export); return; }
    const li = e.target.closest('[data-exp]');
    if (li) openExpense(state.expenses.find(x => x.id === li.dataset.exp));
  });

  /* Formulario de gasto */
  $('#exp-form').addEventListener('submit', saveExpense);
  $('#exp-delete').onclick = deleteExpense;
  $('#exp-cats').addEventListener('click', e => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    sel.cat = b.dataset.cat; $('#exp-cats').innerHTML = chipsHtml(sel.cat);
  });
  $('#exp-payers').addEventListener('click', e => {
    const b = e.target.closest('[data-payer]'); if (!b) return;
    sel.payer = b.dataset.payer; $('#exp-payers').innerHTML = payersHtml(sel.payer);
  });
  $('#exp-photo').addEventListener('change', e => {
    const f = e.target.files[0]; if (!f) return;
    pendingPhoto = f; removePhoto = false;
    setPreview(URL.createObjectURL(f));
  });
  $('#exp-photo-remove').onclick = () => {
    pendingPhoto = null; removePhoto = true; $('#exp-photo').value = ''; setPreview(null);
  };

  /* Formulario de fijo */
  $('#rec-form').addEventListener('submit', saveRecurring);
  $('#rec-delete').onclick = deleteRecurring;
  $('#rec-cats').addEventListener('click', e => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    selRec.cat = b.dataset.cat; $('#rec-cats').innerHTML = chipsHtml(selRec.cat);
  });
  $('#rec-payers').addEventListener('click', e => {
    const b = e.target.closest('[data-payer]'); if (!b) return;
    selRec.payer = b.dataset.payer; $('#rec-payers').innerHTML = payersHtml(selRec.payer);
  });

  /* Ajustes */
  $('#set-colors').addEventListener('click', e => {
    const b = e.target.closest('[data-color]'); if (!b) return;
    pickedColor = b.dataset.color; renderSwatches();
  });
  $('#set-save-me').onclick = saveMe;
  ['#col-gastos', '#col-fijos'].forEach(id => $(id).addEventListener('click', e => {
    const b = e.target.closest('[data-col]'); if (!b) return;
    const [k, col] = b.dataset.col.split('|');
    setColor(k, col);
  }));
  $('#cat-icon-picker').addEventListener('click', e => {
    const b = e.target.closest('[data-icon]'); if (!b) return;
    pickedIcon = b.dataset.icon;
    $$('#cat-icon-picker button').forEach(x => x.classList.toggle('on', x === b));
  });
  $('#cat-new-btn').onclick = addCategory;
  $('#cat-manage').addEventListener('click', e => {
    const b = e.target.closest('[data-delcat]'); if (b) deleteCategory(b.dataset.delcat);
  });
  $('#pw-save').onclick = changeMyPassword;

  /* Admin */
  $('#max-minus').onclick = () => { adminMax = Math.max(state.members.length, 1, adminMax - 1); renderMax(); };
  $('#max-plus').onclick = () => { adminMax = Math.min(50, adminMax + 1); renderMax(); };
  $('#max-save').onclick = saveMax;
  $('#user-add').onclick = () => openUser();
  $('#user-list').addEventListener('click', e => {
    const li = e.target.closest('[data-user]');
    if (li) openUser(adminUsers.find(u => u.id === li.dataset.user));
  });
  $('#user-form').addEventListener('submit', saveUser);
  $('#u-delete').onclick = deleteUser;
}

init();
