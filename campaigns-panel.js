// Campaigns: the UA's working screen. Numbers for the selected period from Adjust (Meta spend aligned), joined
// with every live Meta campaign of every ad account the team token reaches, so status, budget and duplicate are
// one click away without choosing an ad account. Other networks are listed read-only.
// Confirmation / result dialog for actions that change live campaigns. Resolves true only on the confirm button;
// Esc, Cancel and a click outside all mean no. Focus starts on Cancel so Enter never confirms by accident.
function confirmDialog({ title, intro = '', rows = [], list = null, warn = '', confirmText = 'Confirm', tone = 'primary', alertOnly = false }) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'vx-dialog';
    d.innerHTML = `<form method="dialog"><h3>${esc(title)}</h3>${intro ? `<p class="vx-intro">${intro}</p>` : ''}`
      + (rows.length ? `<dl>${rows.filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>` : '')
      + (list?.items?.length ? `<ul class="vx-list">${list.items.map(item => `<li>${item}</li>`).join('')}${list.more ? `<li class="vx-more">and ${list.more} more</li>` : ''}</ul>` : '')
      + (warn ? `<p class="vx-warn">${warn}</p>` : '')
      + `<footer>${alertOnly ? '' : '<button class="btn" value="cancel">Cancel</button>'}<button class="btn vx-tone-${tone}" value="ok">${esc(confirmText)}</button></footer></form>`;
    document.body.append(d);
    d.addEventListener('close', () => { resolve(d.returnValue === 'ok'); d.remove(); });
    d.addEventListener('click', event => { if (event.target === d) d.close('cancel'); });
    d.showModal();
    d.querySelector(alertOnly ? 'button[value=ok]' : 'button[value=cancel]').focus();
  });
}
const notifyError = (title, error) => confirmDialog({ title, intro: esc(error?.message || String(error)), confirmText: 'OK', tone: 'primary', alertOnly: true });

// Adds a search box to a long <select> (apps, UAs, Pages, creatives). The select stays the source of truth: picking
// an item sets its value and fires 'change', so existing handlers keep working. The button follows the select when
// code sets its value, rewrites its options, disables it or resets its form.
// One stroke icon set for every small button, so icons match in weight and size across the panels.
function vxIcon(name, cls = '') {
  const paths = {"chevron": "<path d=\"m9 6 6 6-6 6\"/>", "check": "<path d=\"M20 6 9 17l-5-5\"/>", "x": "<path d=\"M18 6 6 18M6 6l12 12\"/>", "plus": "<path d=\"M12 5v14M5 12h14\"/>", "copy": "<rect x=\"9\" y=\"9\" width=\"12\" height=\"12\" rx=\"2\"/><path d=\"M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1\"/>", "alert": "<path d=\"M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z\"/><path d=\"M12 9v4M12 17h.01\"/>", "flag": "<path d=\"M5 21V4M5 4h11l-2 4.5L16 13H5\"/>", "layers": "<path d=\"m12 3 9 4.5-9 4.5-9-4.5z\"/><path d=\"m3 12 9 4.5 9-4.5M3 16.5 12 21l9-4.5\"/>", "play": "<path d=\"M8 5.5v13l10.5-6.5z\" fill=\"currentColor\"/>", "image": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"2\"/><circle cx=\"9\" cy=\"10\" r=\"1.8\"/><path d=\"m21 16-5-5-9 9\"/>", "refresh": "<path d=\"M20 11a8 8 0 1 0-2.3 5.7\"/><path d=\"M20 4v7h-7\"/>"};
  return `<svg class="ico${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || ''}</svg>`;
}
function searchSelect(select, { full = false } = {}) {
  const box = document.createElement('div'), trigger = document.createElement('button'), menu = document.createElement('div');
  box.className = 'ss-box' + (full ? ' ss-full' : ''); trigger.type = 'button'; trigger.className = 'select ss-trigger'; menu.className = 'ss-menu'; menu.hidden = true;
  trigger.setAttribute('aria-haspopup', 'listbox'); trigger.setAttribute('aria-expanded', 'false');
  if (select.getAttribute('aria-describedby')) trigger.setAttribute('aria-describedby', select.getAttribute('aria-describedby'));
  if (select.getAttribute('aria-label')) trigger.setAttribute('aria-label', select.getAttribute('aria-label'));
  menu.innerHTML = '<input type="search" placeholder="Search…" aria-label="Search"><div class="ss-list" role="listbox"></div>';
  select.hidden = true; select.after(box); box.append(trigger, menu, select);
  const input = menu.querySelector('input'), list = menu.querySelector('.ss-list');
  let active = 0;
  const label = () => { trigger.textContent = select.selectedOptions[0]?.text || select.options[0]?.text || ''; trigger.title = trigger.textContent; trigger.dataset.active = String(Boolean(select.value)); trigger.disabled = select.disabled; };
  const shown = () => { const q = input.value.trim().toLowerCase(); return [...select.options].filter(o => !q || o.text.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)); };
  const draw = () => {
    const items = shown();
    active = Math.min(active, Math.max(0, items.length - 1));
    list.innerHTML = items.length ? items.map((o, i) => `<button type="button" role="option" data-v="${esc(o.value)}" title="${esc(o.text)}" aria-selected="${o.value === select.value}" class="${i === active ? 'ss-active' : ''}"${o.disabled ? ' disabled' : ''}>${esc(o.text)}</button>`).join('') : '<div class="ss-empty">Nothing found</div>';
  };
  const close = () => { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); };
  const pick = value => { if ([...select.options].find(o => o.value === value)?.disabled) return; close(); if (select.value !== value) { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); } label(); trigger.focus(); };
  trigger.onclick = () => { if (!menu.hidden) return close(); menu.hidden = false; trigger.setAttribute('aria-expanded', 'true'); input.value = ''; active = Math.max(0, [...select.options].findIndex(o => o.value === select.value)); draw(); input.focus(); list.querySelector('.ss-active')?.scrollIntoView({ block: 'nearest' }); };
  input.oninput = () => { active = 0; draw(); };
  input.onkeydown = event => {
    const items = shown();
    if (event.key === 'Escape') { event.preventDefault(); close(); trigger.focus(); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (items.length) { active = (active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; draw(); list.querySelector('.ss-active')?.scrollIntoView({ block: 'nearest' }); } }
    else if (event.key === 'Enter') { event.preventDefault(); if (items[active]) pick(items[active].value); }
  };
  list.onclick = event => { event.preventDefault(); const b = event.target.closest('[data-v]'); if (b) pick(b.dataset.v); };
  menu.addEventListener('click', event => event.preventDefault());
  document.addEventListener('click', event => { if (!menu.hidden && !box.contains(event.target)) close(); });
  new MutationObserver(label).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  for (const prop of ['value', 'selectedIndex']) {
    const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
    Object.defineProperty(select, prop, { configurable: true, get() { return native.get.call(this); }, set(v) { native.set.call(this, v); label(); } });
  }
  select.form?.addEventListener('reset', () => setTimeout(label));
  select.addEventListener('change', label);
  label();
  return { refresh: label };
}

const campaignsPanel = (() => {
  const el = id => document.getElementById(id);
  const body = el('cmpBody');
  let numbers = null, numbersKey = '', numbersSeq = 0;
  let metaState = 'idle', metaError = '', metaFailed = [], metaSeq = 0;
  const metaInfo = new Map(), asked = new Set(), noAccess = new Set(), blocked = new Map(), tries = new Map(), expanded = new Set(), picked = new Set(), busyIds = new Set();
  let lookupFresh = false;
  let rows = [], shown = [], sort = { key: 'spend', dir: -1 }, editing = '', editOwner = '', bulkRunning = false;

  const idOf = label => (String(label || '').match(/\((\d{6,})\)\s*$/) || [])[1] || '';
  const nameOf = label => String(label || '').replace(/\s*\(\d{6,}\)\s*$/, '') || 'Unassigned';
  const appCode = name => { const m = String(name || '').match(/(?:^|[^a-z0-9])v\s?0*(\d{1,3})(?![0-9])/i); return m && Number(m[1]) > 0 ? 'V' + m[1].padStart(3, '0') : ''; };
  const ownerOf = app => uaRoster.find(r => r.code === app)?.owner || '';
  const appName = app => uaRoster.find(r => r.code === app)?.name || '';
  const decimals = currency => new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  const major = (value, currency) => Number(value) / 10 ** decimals(currency);
  const nativeBudget = (value, currency) => new Intl.NumberFormat('en', { style: 'currency', currency, maximumFractionDigits: decimals(currency) }).format(major(value, currency));
  const budgetText = (value, currency) => { const shown = curFromAccount(major(value, currency), currency); return shown == null || String(currency).toUpperCase() === CUR.code ? nativeBudget(value, currency) : CUR.fmt.format(shown); };
  const toMinor = (text, currency) => {
    const parts = /^(\d+)(?:[.,](\d+))?$/.exec(String(text).trim());
    const places = decimals(currency);
    if (!parts || (parts[2]?.length || 0) > places) throw new Error('Enter a valid amount in ' + currency + '.');
    const amount = Number(parts[1] + (parts[2] || '').padEnd(places, '0'));
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Enter a positive amount.');
    return amount;
  };

  // What the dialogs show about a campaign: where it is and what it did in the selected period.
  const periodName = () => $('#periodLabel').textContent || 'selected period';
  const accountText = row => esc(row.meta?.account_name || '') + (row.meta?.account ? ` <small>${esc(row.meta.account)}</small>` : '');
  const roasText = row => row.spend ? `<b class="${row.revenue >= row.spend ? 'cmp-pos' : 'cmp-neg'}">${(row.revenue / row.spend * 100).toFixed(1)}%</b>` : '—';
  const statsText = row => row.spend || row.installs || row.revenue ? `${money(row.spend)} spend · ${compact(row.installs)} installs · ${money(row.revenue)} revenue · ROAS ${roasText(row)}` : 'No spend or installs';
  const budgetOf = item => Number(item.daily_budget) || Number(item.lifetime_budget);
  const budgetLabel = (item, currency) => budgetOf(item) ? budgetText(budgetOf(item), currency) + (Number(item.daily_budget) ? ' / day' : ' lifetime') : 'Set on ad sets';
  const pctBadge = pct => `<span class="vx-badge ${Math.abs(pct) >= 50 ? 'vx-badge-red' : ''}">${pct > 0 ? '+' : ''}${pct.toFixed(Math.abs(pct) < 10 ? 1 : 0)}%</span>`;
  const sumByCurrency = list => { const sums = new Map(); for (const [amount, currency] of list) sums.set(currency, (sums.get(currency) || 0) + amount); return [...sums].map(([currency, amount]) => budgetText(amount, currency)).join(' + ') || '—'; };
  const BIG_CHANGE = 'A change of 50% or more can send Meta back into the learning phase, and delivery may swing for a day or two.';

  async function metaApi(path, params = {}, data) {
    const query = new URLSearchParams(params);
    const response = await fetch('/api/meta/' + path + (query.size ? '?' + query : ''), {
      cache: 'no-store', ...(data && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(result.error || 'Meta request failed.'), { status: response.status });
    return result;
  }

  // --- data -------------------------------------------------------------------------------------------------
  async function loadNumbers(force) {
    const query = rangeQuery();
    if (!force && numbersKey === query && numbers) return;
    if (!force && typeof uaData !== 'undefined' && uaData && !uaData.__light && uaDataKey === query) { numbers = uaData; numbersKey = query; return; }
    const seq = ++numbersSeq;
    if (numbersKey !== query) { numbers = null; render(); }
    const response = await fetch((force ? '/api/ua?' + query + '&fresh=1' : freshParam('/api/ua?' + query)), { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load campaign numbers.');
    if (seq !== numbersSeq) return;
    numbers = data.adjust; numbersKey = query;
  }
  async function loadMeta(force) {
    const seq = ++metaSeq;
    // Refresh asks Meta again about campaigns marked No access (access may have just been granted).
    if (force) { noAccess.clear(); blocked.clear(); asked.clear(); tries.clear(); lookupFresh = true; }
    metaState = 'loading'; metaError = '';
    render();
    try {
      const data = await metaApi('overview', force ? { fresh: '1' } : {});
      if (seq !== metaSeq) return;
      for (const row of data.rows) metaInfo.set(row.id, { ...row, live: true });
      metaFailed = data.failed || [];
      metaState = 'ready';
    } catch (error) {
      if (seq !== metaSeq) return;
      metaState = 'error';
      metaError = error.status === 401 ? 'Meta is not connected: numbers are shown, but on/off, budget and duplicate need the team Meta token.' : error.message + ' Press Refresh to try again.';
    }
    render();
  }
  // Campaigns with numbers but outside the live list (paused): their status and budget are fetched on demand.
  let lookupTimer = 0;
  function lookupMissing() {
    clearTimeout(lookupTimer);
    lookupTimer = setTimeout(async () => {
      if (metaState !== 'ready') return;
      const ids = shown.filter(row => row.network === 'Meta' && row.id && !metaInfo.has(row.id) && !asked.has(row.id)).slice(0, 300).map(row => row.id);
      if (!ids.length) return;
      ids.forEach(id => asked.add(id));
      try {
        const data = await metaApi('overview', { ids: ids.join(','), ...(lookupFresh ? { fresh: '1' } : {}) });
        lookupFresh = false;
        for (const row of data.rows) metaInfo.set(row.id, row);
        for (const id of data.missing || []) noAccess.add(id);
        for (const item of data.blocked || []) blocked.set(item.id, item);
        // IDs the server had no room for this time are asked again (at most three times).
        for (const id of ids) if (!noAccess.has(id) && !blocked.has(id) && !metaInfo.has(id) && (tries.set(id, (tries.get(id) || 0) + 1).get(id) < 3)) asked.delete(id);
        render();
      } catch {}
    }, 150);
  }

  function build() {
    const merged = new Map();
    for (const c of numbers?.campaigns || []) {
      const network = netGroup(c.network);
      if (network === 'Organic') continue;
      const id = idOf(c.campaign);
      const key = id ? network + ':' + id : network + ':' + c.app + ':' + c.campaign;
      const row = merged.get(key) || { key, id, name: nameOf(c.campaign), app: c.app || '', network, spend: 0, installs: 0, revenue: 0 };
      row.spend += Number(c.spend) || 0;
      row.installs += Number(c.installs) || 0;
      row.revenue += Number(c.ad_revenue) || 0;
      merged.set(key, row);
    }
    for (const info of metaInfo.values()) {
      if (!info.live || merged.has('Meta:' + info.id)) continue;
      merged.set('Meta:' + info.id, { key: 'Meta:' + info.id, id: info.id, name: info.name, app: appCode(info.name), network: 'Meta', spend: 0, installs: 0, revenue: 0 });
    }
    rows = [...merged.values()].map(row => {
      const meta = row.network === 'Meta' && row.id ? metaInfo.get(row.id) || null : null;
      const app = row.app && row.app !== 'Unknown' ? row.app : appCode(meta?.name || row.name);
      return { ...row, app, owner: ownerOf(app), meta, name: meta?.name || row.name, profit: row.revenue - row.spend, cpi: row.installs ? row.spend / row.installs : 0, rpi: row.installs ? row.revenue / row.installs : 0, roas: row.spend ? row.revenue / row.spend : 0 };
    });
  }

  // --- filters --------------------------------------------------------------------------------------------
  function fillSelect(select, values, label) {
    const keep = select.value;
    select.innerHTML = `<option value="">${label}</option>` + values.map(([value, text]) => `<option value="${esc(value)}">${esc(text)}</option>`).join('');
    if (values.some(([value]) => value === keep)) select.value = keep;
  }
  const searchers = [searchSelect(el('cmpApp')), searchSelect(el('cmpOwner'))];
  function filters() {
    const apps = [...new Set(rows.map(row => row.app).filter(Boolean))].sort();
    fillSelect(el('cmpApp'), apps.map(app => [app, app + (appName(app) ? ' · ' + appName(app) : '')]), 'All apps');
    // A UA's list holds only their own campaigns, so only the owners in it are offered.
    const ua = typeof sessionUser !== 'undefined' && sessionUser?.role === 'ua';
    const owners = [...new Set([...(ua ? [] : uaRoster.map(r => r.owner)), ...rows.map(row => row.owner)].filter(Boolean))].sort((a, b) => a.localeCompare(b));
    fillSelect(el('cmpOwner'), owners.map(owner => [owner, owner]), 'All UAs');
    const nets = [...new Set(rows.map(row => row.network))].sort((a, b) => (b === 'Meta') - (a === 'Meta') || a.localeCompare(b));
    fillSelect(el('cmpNet'), nets.map(net => [net, net]), 'All networks');
  }
  const isOn = row => row.meta?.status === 'ACTIVE';
  function filtered() {
    const q = el('cmpSearch').value.trim().toLowerCase(), app = el('cmpApp').value, owner = el('cmpOwner').value, net = el('cmpNet').value, status = el('cmpStatus').value;
    return rows.filter(row => (!app || row.app === app) && (!owner || row.owner === owner) && (!net || row.network === net)
      && (!status || (status === 'on' ? isOn(row) : row.meta && !isOn(row)))
      && (!q || `${row.name} ${row.id} ${row.meta?.account_name || ''} ${row.meta?.account || ''} ${row.app}`.toLowerCase().includes(q)))
      .sort((a, b) => sort.dir * ((a[sort.key] || 0) - (b[sort.key] || 0)) || b.spend - a.spend || isOn(b) - isOn(a) || a.name.localeCompare(b.name));
  }

  // --- render ---------------------------------------------------------------------------------------------
  // A campaign created from this dashboard can be changed only by its creator or an admin (the server checks it
  // too). Returns the creator's name when the signed-in user may only look.
  function lockedBy(meta) {
    const user = typeof sessionUser !== 'undefined' ? sessionUser : null;
    if (!meta?.created_by_user || !user || user.role === 'admin' || meta.created_by_user === user.email) return '';
    return meta.created_by || meta.created_by_user;
  }
  const lockTitle = who => `Created by ${who}: only they or an admin can change it`;
  function budgetCell(owner, item, type, currency, lock = '') {
    const amount = Number(item.daily_budget) || Number(item.lifetime_budget);
    if (!amount) return '';
    if (lock) return `<span class="cmp-muted" title="${esc(lockTitle(lock))}">${esc(budgetText(amount, currency))}${Number(item.daily_budget) ? '' : ' total'}</span>`;
    const key = type + ':' + item.id;
    if (editing === key) return `<span class="cmp-budget-edit" data-key="${esc(key)}"><input value="${esc(major(amount, currency))}" aria-label="New budget in ${esc(currency)}" data-budget-input><small class="cmp-cur">${esc(currency)}</small><button type="button" data-budget-save title="Save" aria-label="Save">${vxIcon('check')}</button><button type="button" data-budget-cancel title="Cancel" aria-label="Cancel">${vxIcon('x')}</button></span>`;
    return `<button type="button" class="cmp-budget" data-budget="${esc(key)}" data-owner="${esc(owner)}" title="Edit ${Number(item.daily_budget) ? 'daily' : 'lifetime'} budget${String(currency).toUpperCase() === CUR.code ? '' : ' · ' + esc(nativeBudget(amount, currency)) + ' in the ad account'}">${esc(budgetText(amount, currency))}${Number(item.daily_budget) ? '' : ' total'}</button>`;
  }
  function campaignBudget(row) {
    const meta = row.meta;
    if (!meta) return `<span class="cmp-muted">${row.network === 'Meta' ? '' : 'View only'}</span>`;
    if (Number(meta.daily_budget) || Number(meta.lifetime_budget)) return budgetCell(row.key, meta, 'campaign', meta.currency, lockedBy(meta));
    const sets = meta.adsets.filter(set => Number(set.daily_budget) || Number(set.lifetime_budget));
    const live = sets.filter(set => set.status === 'ACTIVE');
    if (sets.length === 1) return budgetCell(row.key, sets[0], 'adset', meta.currency, lockedBy(meta));
    if (!sets.length) return '<span class="cmp-muted">—</span>';
    const total = (live.length ? live : sets).reduce((sum, set) => sum + (Number(set.daily_budget) || 0), 0);
    return `<span class="cmp-muted" title="Ad set budgets (ABO): open the row to edit each one">${total ? esc(budgetText(total, meta.currency)) + ' · ' : ''}${sets.length} ad sets</span>`;
  }
  function switchHtml(type, item, owner, lock = '') {
    if (!['ACTIVE', 'PAUSED'].includes(item.status)) return `<span class="cmp-state">${esc(String(item.effective_status || item.status || '').toLowerCase().replaceAll('_', ' '))}</span>`;
    const on = item.status === 'ACTIVE', key = type + ':' + item.id;
    const delivery = item.effective_status && !['ACTIVE', 'PAUSED'].includes(item.effective_status) ? `<span class="cmp-state">${esc(item.effective_status.toLowerCase().replaceAll('_', ' '))}</span>` : '';
    return `<button type="button" class="cmp-switch" role="switch" aria-checked="${on}" aria-label="${on ? 'Turn off' : 'Turn on'} ${esc(item.name)}" data-toggle="${esc(key)}" data-owner="${esc(owner)}"${busyIds.has(key) || lock ? ' disabled' : ''}${lock ? ` title="${esc(lockTitle(lock))}"` : ''}></button>${delivery}`;
  }
  function adsManager(row) {
    return 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?' + new URLSearchParams({ act: row.meta.account.slice(4), selected_campaign_ids: row.id });
  }
  // Meta account_status: 2 disabled, 3 unsettled (unpaid), 7 risk review, 8 pending settlement, 9 grace period, 100/101 closing/closed.
  const ACCOUNT_STATES = { 2: ['Account disabled', 'Meta disabled this ad account; its campaigns cannot run.'], 3: ['Account unpaid', 'The ad account has an unpaid balance. Pay it in Ads Manager (Billing) to run again.'], 7: ['Under review', 'Meta is reviewing this ad account.'], 8: ['Account unpaid', 'The ad account is waiting for a payment to settle.'], 9: ['Grace period', 'The ad account is in a payment grace period.'], 100: ['Account closing', 'This ad account is being closed.'], 101: ['Account closed', 'This ad account is closed.'] };
  function blockedHtml(item) {
    const [label, why] = ACCOUNT_STATES[item.account_status] || ['Account inactive', 'This ad account is not active on Meta.'];
    return `<span class="cmp-muted cmp-blocked" title="${esc(item.account_name + ': ' + why)}">${label}</span>`;
  }
  // Per-install amounts are often a fraction of a cent: show two significant digits instead of $0.00.
  const perInstall = value => { const shown = Number(value || 0) * CUR.rate; return shown && Math.abs(shown) < 0.1 ? new Intl.NumberFormat('en-US', { style: 'currency', currency: CUR.code, currencyDisplay: 'narrowSymbol', maximumSignificantDigits: 2 }).format(shown) : money(value); };
  function rowHtml(row) {
    const meta = row.meta, lock = lockedBy(meta), canAct = Boolean(meta), canPick = canAct && !lock;
    const hasSets = meta && meta.adsets.length > 0;
    // Two short lines under the name: app and UA, then ad account and campaign ID.
    const sub = [row.app && row.app + (appName(row.app) ? ' · ' + appName(row.app) : ''), row.owner, lock && 'Locked · ' + lock].filter(Boolean).join(' · ');
    const where = [meta ? meta.account_name : '', row.id].filter(Boolean).join(' · ');
    const profitClass = row.profit > 0 ? 'cmp-pos' : row.profit < 0 ? 'cmp-neg' : '';
    let html = `<tr class="cmp-row" data-path="${esc(row.key)}" data-key="${esc(row.key)}">
<td class="cmp-check">${canPick ? `<input type="checkbox" data-pick="${esc(row.key)}"${picked.has(row.key) ? ' checked' : ''} aria-label="Select ${esc(row.name)}">` : ''}</td>
<td class="cmp-name"><div class="cmp-name-line">${hasSets ? `<button type="button" class="cmp-expand" data-expand="${esc(row.key)}" aria-expanded="${expanded.has(row.key)}" title="Ad sets" aria-label="Ad sets">${vxIcon('chevron', 'chev')}</button>` : ''}<span class="cmp-name-text">${esc(row.name)}</span>${row.network !== 'Meta' ? `<span class="cmp-net">${esc(row.network)}</span>` : ''}</div>${sub ? `<span class="cmp-meta" title="${esc(sub)}">${esc(sub)}</span>` : ''}${where ? `<span class="cmp-meta cmp-where" title="${esc(where)}">${esc(where)}</span>` : ''}</td>
<td>${meta ? switchHtml('campaign', meta, row.key, lock) : blocked.has(row.id) ? blockedHtml(blocked.get(row.id)) : `<span class="cmp-muted"${noAccess.has(row.id) ? ' title="The team Meta token cannot reach this ad account. Share it with the system user in Business Manager."' : ''}>${row.network === 'Meta' ? (metaState === 'loading' ? 'Loading…' : noAccess.has(row.id) ? 'No access' : metaError ? '—' : 'Not found') : 'View only'}</span>`}</td>
<td class="right">${campaignBudget(row)}</td>
<td class="right">${money(row.spend)}</td><td class="right cmp-roas ${row.spend ? (row.roas >= 1 ? 'cmp-pos' : 'cmp-neg') : ''}">${row.spend ? (row.roas * 100).toFixed(1) + '%' : '—'}</td><td class="right ${profitClass}">${money(row.profit)}</td><td class="right">${row.installs ? perInstall(row.cpi) : '—'}</td>
<td class="right">${row.installs ? perInstall(row.rpi) : '—'}</td><td class="right">${money(row.revenue)}</td><td class="right">${compact(row.installs)}</td>
<td><div class="cmp-row-actions">${canAct ? `<button type="button" class="btn" data-dup="${esc(row.key)}" title="Copy this campaign into the create form">Duplicate</button><a class="btn" href="${esc(adsManager(row))}" target="_blank" rel="noopener noreferrer" title="Open in Ads Manager">↗</a>` : ''}</div></td></tr>`;
    if (hasSets && expanded.has(row.key)) {
      for (const set of meta.adsets) {
        html += `<tr class="cmp-child"><td></td><td class="cmp-name"><span class="cmp-name-text">${esc(set.name)}</span><span class="cmp-meta">Ad set · ${esc(set.id)}</span></td>
<td>${switchHtml('adset', set, row.key, lock)}</td><td class="right">${budgetCell(row.key, set, 'adset', meta.currency, lock) || '<span class="cmp-muted">CBO</span>'}</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`;
      }
    }
    return html;
  }
  function summary(list) {
    const spend = list.reduce((sum, row) => sum + row.spend, 0), revenue = list.reduce((sum, row) => sum + row.revenue, 0);
    const on = list.filter(isOn).length;
    const metaText = metaState === 'loading' ? ' · loading Meta status…' : metaState === 'ready' ? ` · ${on} on` : '';
    el('cmpSub').innerHTML = numbers
      ? `<b>${compact(list.length)}</b> campaigns${metaText} · Spend <b>${money(spend)}</b> · Ad revenue <b>${money(revenue)}</b> · Profit <b class="${revenue - spend >= 0 ? 'cmp-pos' : 'cmp-neg'}">${money(revenue - spend)}</b> · ROAS <b>${spend ? (revenue / spend * 100).toFixed(1) + '%' : '—'}</b>`
      : 'Loading numbers for the selected period…';
  }
  // Paging happens here, so a render builds only the rows on screen (not the whole list).
  const PAGER_SIZES = [5, 10, 30, 50, 100], pagerKey = 'vionyx_rows:cmpBody';
  let page = 0, pageSize = Number(localStorage.getItem(pagerKey)) || 10, pageSig = '', frame = 0;
  const pager = document.createElement('div');
  pager.className = 'table-pager';
  pager.hidden = true;
  body.closest('.tablewrap').after(pager);
  pager.addEventListener('change', event => { pageSize = Number(event.target.value) || 10; localStorage.setItem(pagerKey, String(pageSize)); page = 0; renderNow(); });
  pager.addEventListener('click', event => {
    const step = Number(event.target.closest('[data-step]')?.dataset.step);
    if (!step) return;
    page += step;
    renderNow();
    body.closest('.tablewrap').scrollIntoView({ block: 'nearest' });
  });
  function drawPager() {
    const total = shown.length, pages = Math.max(1, Math.ceil(total / pageSize));
    pager.hidden = !numbers || total <= PAGER_SIZES[0];
    if (pager.hidden) return;
    const from = page * pageSize + 1, to = Math.min(total, (page + 1) * pageSize), n = value => value.toLocaleString('en-US');
    pager.innerHTML = `<label>Rows <select aria-label="Rows per page">${PAGER_SIZES.map(size => `<option value="${size}"${size === pageSize ? ' selected' : ''}>${size}</option>`).join('')}</select></label><span>${n(from)}–${n(to)} of ${n(total)}</span><button type="button" class="btn" data-step="-1"${page ? '' : ' disabled'}>← Previous</button><span>Page ${page + 1} of ${pages}</span><button type="button" class="btn" data-step="1"${page < pages - 1 ? '' : ' disabled'}>Next →</button>`;
  }
  // Several updates in one moment (Meta batches, lookups, clicks) draw once.
  function render() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; renderNow(); });
  }
  function renderNow() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!el('campaigns').classList.contains('active')) return;
    build();
    filters();
    shown = filtered();
    summary(shown);
    const note = [metaError, metaFailed.length ? `Meta did not answer for ${metaFailed.length} ad account${metaFailed.length === 1 ? '' : 's'} (${metaFailed.slice(0, 3).map(item => item.name || item.account).join(', ')}${metaFailed.length > 3 ? '…' : ''}).` : ''].filter(Boolean).join(' ');
    el('cmpNote').hidden = !note;
    el('cmpNote').textContent = note;
    for (const th of el('cmpHead').querySelectorAll('th[data-sort]')) {
      if (th.dataset.sort === sort.key) th.setAttribute('aria-sort', sort.dir < 0 ? 'descending' : 'ascending'); else th.removeAttribute('aria-sort');
    }
    for (const key of [...picked]) if (!shown.some(row => row.key === key && row.meta)) picked.delete(key);
    // Another filter, search or sort goes back to page 1; new numbers or a toggle keep the page.
    const sig = shown.map(row => row.key).join(',');
    if (sig !== pageSig) { pageSig = sig; page = 0; }
    page = Math.max(0, Math.min(page, Math.ceil(shown.length / pageSize) - 1));
    body.innerHTML = !numbers ? '<tr><td colspan="12" class="no-data"><span class="spin">↻</span> Loading campaigns for the selected period…</td></tr>'
      : shown.length ? shown.slice(page * pageSize, (page + 1) * pageSize).map(rowHtml).join('') : '<tr><td colspan="12" class="no-data">No campaigns match the selected filters.</td></tr>';
    drawPager();
    const pickable = shown.filter(row => row.meta);
    el('cmpAll').checked = pickable.length > 0 && pickable.every(row => picked.has(row.key));
    bulkBar();
    body.querySelector('[data-budget-input]')?.focus();
    lookupMissing();
  }
  function bulkBar() {
    el('cmpBulk').hidden = !picked.size && !bulkRunning;
    el('cmpBulkCount').textContent = picked.size + ' selected';
    for (const button of el('cmpBulk').querySelectorAll('button')) button.disabled = bulkRunning;
  }

  // --- actions ----------------------------------------------------------------------------------------------
  const rowByKey = key => rows.find(row => row.key === key);
  function target(key, owner) {
    const [type, id] = key.split(':');
    const row = rowByKey(owner);
    if (!row?.meta) return null;
    const item = type === 'campaign' ? row.meta : row.meta.adsets.find(set => set.id === id);
    return item && { type, id, item, row, account: row.meta.account, currency: row.meta.currency };
  }
  async function update(t, change) {
    const result = await metaApi('update', {}, { account: t.account, type: t.type, id: t.id, requestId: crypto.randomUUID(), ...change });
    const updated = result.updated;
    if (change.action === 'status') {
      t.item.status = updated?.status || change.status;
      t.item.effective_status = updated?.effective_status || change.status;
    } else if (change.budget) {
      const field = Number(t.item.daily_budget) ? 'daily_budget' : 'lifetime_budget';
      t.item[field] = String(updated?.[field] || change.budget);
    }
  }
  async function toggle(key, owner) {
    const t = target(key, owner);
    if (!t || busyIds.has(key)) return;
    const on = t.item.status === 'ACTIVE', what = t.type === 'adset' ? 'ad set' : 'campaign';
    const ok = await confirmDialog({
      title: `${on ? 'Turn off' : 'Turn on'} this ${what}?`,
      rows: [[what === 'ad set' ? 'Ad set' : 'Campaign', `<b>${esc(t.item.name)}</b>`], t.type === 'adset' && ['Campaign', esc(t.row.name)], ['Ad account', accountText(t.row)],
        ['App · UA', esc([t.row.app, t.row.owner].filter(Boolean).join(' · ') || '—')], ['Budget', esc(budgetLabel(t.item, t.currency))], [`Campaign · ${periodName()}`, statsText(t.row)]],
      warn: on ? '' : 'Delivery starts right away and it can spend up to its budget today.',
      confirmText: on ? `Turn off ${what}` : `Turn on ${what}`, tone: on ? 'danger' : 'warn'
    });
    if (!ok) return;
    busyIds.add(key); render();
    try {
      await update(t, { action: 'status', status: on ? 'PAUSED' : 'ACTIVE', confirm: true });
      say(`${t.item.name}: ${on ? 'off' : 'on'}`);
    } catch (error) { notifyError(`Could not turn ${on ? 'off' : 'on'} “${t.item.name}”`, error); }
    busyIds.delete(key); render();
  }
  async function saveBudget(key, owner, value) {
    const t = target(key, owner);
    if (!t) return;
    const old = Number(t.item.daily_budget) || Number(t.item.lifetime_budget);
    let amount;
    try { amount = toMinor(value, t.currency); } catch (error) { return say(error.message); }
    if (amount === old) { editing = ''; return render(); }
    // Typed in place and saved with Enter: no confirmation step (the toast says what changed).
    editing = ''; busyIds.add(key); render();
    try {
      await update(t, { action: 'edit', budget: String(amount) });
      say(`${t.item.name}: budget ${budgetText(amount, t.currency)}`);
    } catch (error) { notifyError(`Could not change the budget of “${t.item.name}”`, error); }
    busyIds.delete(key); render();
  }
  async function bulk(kind) {
    if (kind === 'clear') { picked.clear(); return render(); }
    const list = [...picked].map(rowByKey).filter(row => row?.meta);
    if (!list.length) return;
    let jobs = [];
    if (kind === 'on' || kind === 'off') {
      jobs = list.filter(row => ['ACTIVE', 'PAUSED'].includes(row.meta.status) && (row.meta.status === 'ACTIVE') === (kind === 'off'))
        .map(row => ({ t: target('campaign:' + row.id, row.key), change: { action: 'status', status: kind === 'on' ? 'ACTIVE' : 'PAUSED', confirm: true } }));
      if (!jobs.length) return say(`Nothing to turn ${kind}.`);
      const skipped = list.length - jobs.length, rowsOf = jobs.map(job => job.t.row);
      const ok = await confirmDialog({
        title: `Turn ${kind} ${jobs.length} campaign${jobs.length === 1 ? '' : 's'}?`,
        list: { items: rowsOf.slice(0, 10).map(row => `<b>${esc(row.name)}</b><span>${esc(row.meta.account_name || row.meta.account)} · ${money(row.spend)} spend · ${esc(budgetLabel(row.meta, row.meta.currency))}</span>`), more: Math.max(0, rowsOf.length - 10) },
        rows: [[`Spend · ${periodName()}`, `<b>${money(rowsOf.reduce((sum, row) => sum + row.spend, 0))}</b>`],
          ['Campaign budgets', esc(sumByCurrency(rowsOf.filter(row => budgetOf(row.meta)).map(row => [budgetOf(row.meta), row.meta.currency])))],
          skipped > 0 && ['Skipped', `${skipped} already ${kind} or not editable`]],
        warn: kind === 'on' ? 'Delivery starts right away and each one can spend up to its budget today.' : '',
        confirmText: `Turn ${kind} ${jobs.length}`, tone: kind === 'on' ? 'warn' : 'danger'
      });
      if (!ok) return;
    } else {
      const pct = Number(el('cmpBulkPct').value);
      if (!Number.isFinite(pct) || !pct || pct <= -100 || pct > 500) return say('Enter a budget change in percent, for example 20 or -30.');
      for (const row of list) {
        const meta = row.meta;
        const items = Number(meta.daily_budget) || Number(meta.lifetime_budget) ? [['campaign', meta]] : meta.adsets.filter(set => (Number(set.daily_budget) || Number(set.lifetime_budget)) && set.status === 'ACTIVE').map(set => ['adset', set]);
        for (const [type, item] of items) {
          const old = Number(item.daily_budget) || Number(item.lifetime_budget);
          const amount = Math.max(1, Math.round(old * (1 + pct / 100)));
          jobs.push({ t: target(type + ':' + item.id, row.key), change: { action: 'edit', budget: String(amount) }, old, amount });
        }
      }
      if (!jobs.length) return say('No budgets to change.');
      const ok = await confirmDialog({
        title: `Change ${jobs.length} budget${jobs.length === 1 ? '' : 's'} by ${pct > 0 ? '+' : ''}${pct}%?`,
        list: { items: jobs.slice(0, 10).map(job => `<b>${esc(job.t.item.name)}</b><span>${job.t.type === 'adset' ? 'ad set · ' : ''}${esc(budgetText(job.old, job.t.currency))} → <b>${esc(budgetText(job.amount, job.t.currency))}</b></span>`), more: Math.max(0, jobs.length - 10) },
        rows: [['Total budget', `${esc(sumByCurrency(jobs.map(job => [job.old, job.t.currency])))} → <b>${esc(sumByCurrency(jobs.map(job => [job.amount, job.t.currency])))}</b> ${pctBadge(pct)}`],
          ['Campaigns', String(list.length)]],
        warn: Math.abs(pct) >= 50 ? BIG_CHANGE : '', confirmText: `Change ${jobs.length} budget${jobs.length === 1 ? '' : 's'}`, tone: Math.abs(pct) >= 50 ? 'danger' : 'primary'
      });
      if (!ok) return;
    }
    bulkRunning = true;
    let done = 0;
    const failed = [];
    const state = () => { el('cmpBulkState').textContent = `${done}/${jobs.length} done${failed.length ? ' · ' + failed.length + ' failed' : ''}`; };
    bulkBar(); state();
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        try { await update(job.t, job.change); } catch (error) { failed.push({ name: job.t.item.name, error: error.message }); }
        done++; state();
      }
    }));
    bulkRunning = false;
    if (!failed.length) picked.clear();
    render();
    el('cmpBulkState').textContent = failed.length ? `${jobs.length - failed.length}/${jobs.length} done · ${failed.length} failed` : `Done: ${jobs.length} change${jobs.length === 1 ? '' : 's'}.`;
    el('cmpBulk').hidden = false;
    if (failed.length) confirmDialog({ title: `${failed.length} of ${jobs.length} failed`, intro: `${jobs.length - failed.length} change${jobs.length - failed.length === 1 ? '' : 's'} went through. These did not (they stay selected, so you can try again):`,
      list: { items: failed.slice(0, 15).map(item => `<b>${esc(item.name)}</b><span class="vx-err">${esc(item.error)}</span>`), more: Math.max(0, failed.length - 15) }, confirmText: 'OK', alertOnly: true });
    else say(`Done: ${jobs.length} change${jobs.length === 1 ? '' : 's'}`);
  }

  body.addEventListener('click', event => {
    const t = event.target;
    const expand = t.closest('[data-expand]');
    if (expand) { const key = expand.dataset.expand; expanded.has(key) ? expanded.delete(key) : expanded.add(key); return render(); }
    const toggleButton = t.closest('[data-toggle]');
    if (toggleButton) return toggle(toggleButton.dataset.toggle, toggleButton.dataset.owner);
    const budget = t.closest('[data-budget]');
    if (budget) { editing = budget.dataset.budget; editOwner = budget.dataset.owner; return render(); }
    if (t.closest('[data-budget-cancel]')) { editing = ''; return render(); }
    if (t.closest('[data-budget-save]')) return saveBudget(editing, editOwner, body.querySelector('[data-budget-input]').value);
    const dup = t.closest('[data-dup]');
    if (dup) { const row = rowByKey(dup.dataset.dup); if (row?.meta) metaPanel.duplicate(row.meta.account, row.id); }
  });
  body.addEventListener('keydown', event => {
    if (!event.target.matches('[data-budget-input]')) return;
    if (event.key === 'Enter') { event.preventDefault(); saveBudget(editing, editOwner, event.target.value); }
    if (event.key === 'Escape') { editing = ''; render(); }
  });
  body.addEventListener('change', event => {
    const box = event.target.closest('[data-pick]');
    if (!box) return;
    box.checked ? picked.add(box.dataset.pick) : picked.delete(box.dataset.pick);
    el('cmpAll').checked = shown.filter(row => row.meta).every(row => picked.has(row.key));
    bulkBar();
  });
  el('cmpAll').onchange = event => {
    for (const row of shown) if (row.meta && !lockedBy(row.meta)) event.target.checked ? picked.add(row.key) : picked.delete(row.key);
    render();
  };
  el('cmpBulk').addEventListener('click', event => { const b = event.target.closest('[data-bulk]'); if (b && !bulkRunning) bulk(b.dataset.bulk); });
  el('cmpHead').addEventListener('click', event => {
    const th = event.target.closest('th[data-sort]');
    if (!th) return;
    sort = sort.key === th.dataset.sort ? { key: sort.key, dir: -sort.dir } : { key: th.dataset.sort, dir: th.dataset.sort === 'cpi' ? 1 : -1 };
    render();
  });
  for (const id of ['cmpApp', 'cmpOwner', 'cmpNet', 'cmpStatus']) el(id).onchange = render;
  el('cmpSearch').oninput = render;
  el('cmpNew').onclick = () => metaPanel.create();

  let metaLoadedAt = 0;
  async function open(force = false) {
    if (!sessionUser) return;
    render();
    const meta = force || metaState === 'error' || Date.now() - metaLoadedAt > 180000 ? (metaLoadedAt = Date.now(), loadMeta(force)) : null;
    try { await loadNumbers(force); } catch (error) { say(error.message); }
    render();
    await meta;
  }
  return {
    open,
    // After a campaign is created or changed elsewhere, refetch the live list on the next open.
    stale: () => { metaLoadedAt = 0; },
    clear: () => { numbers = null; numbersKey = ''; metaInfo.clear(); asked.clear(); noAccess.clear(); blocked.clear(); picked.clear(); expanded.clear(); metaState = 'idle'; metaLoadedAt = 0; }
  };
})();
