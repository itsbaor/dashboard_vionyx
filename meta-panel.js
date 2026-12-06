const metaPanel = (() => {
  const get = id => document.getElementById('meta-' + id);
  const form = get('create');
  const edit = get('editor');
  const dialog = get('editor-dialog');
  const field = name => form.elements.namedItem(name);
  const editField = name => edit.elements.namedItem(name);
  let accounts = [], rows = [], trail = [], cursors = [''], next = '', editing = null;
  let readGeneration = 0, assetGeneration = 0, busy = false;
  let loadedAccount = '';
  let apps = [];
  const mediaInfo = new Map();
  let uploading = 0, pollTimer = 0;
  const libPicked = new Set(), libState = new Map();
  let library = { video: [], image: [] }, libraryError = '', libraryAccount = '';
  // The campaign builder's tree (see "campaign builder" below) and the node the form is editing.
  let build = { campaigns: [] }, sel = null;
  // Library tabs: "library" is the team's shared files, "mine" the files this user uploaded (private ones included).
  let mediaSource = ['account', 'mine'].includes(localStorage.getItem('vionyx_media_source')) ? localStorage.getItem('vionyx_media_source') : 'library';
  const MEDIA_LIMIT = 50;
  const current = () => accounts.find(row => row.id === get('account').value);
  const rootScope = () => trail.at(-1);
  const rowType = () => !rootScope() ? 'campaign' : rootScope().type === 'campaign' ? 'adset' : 'ad';
  const currency = () => current()?.currency || 'USD';
  const decimals = () => new Intl.NumberFormat('en', { style: 'currency', currency: currency() }).resolvedOptions().maximumFractionDigits;
  const major = value => Number(value) / 10 ** decimals();
  function minor(value) {
    const entered = value.trim().replace(',', '.');
    const parts = /^(\d+)(?:\.(\d+))?$/.exec(entered);
    if (!parts || (parts[2]?.length || 0) > decimals()) throw new Error('Enter a valid amount in ' + currency() + '.');
    const amount = Number(parts[1] + (parts[2] || '').padEnd(decimals(), '0'));
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 999999999999) throw new Error('Enter a positive amount in ' + currency() + '.');
    return String(amount);
  }
  function message(value, error = false, id = 'feedback') {
    get(id).textContent = value;
    get(id).dataset.error = String(error);
  }
  async function api(path, params = {}, body) {
    const query = new URLSearchParams(params);
    const res = await fetch('/api/meta/' + path + (query.size ? '?' + query : ''), {
      cache: 'no-store', ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const parts = Object.entries(data.created || {}).map(([name, id]) => name + ' ' + id).join(', ');
      const error = new Error((data.error || 'Meta request failed.') + (parts ? ' Created before the error: ' + parts + '. Check Ads Manager before retrying.' : ''));
      error.status = res.status;
      throw error;
    }
    return data;
  }
  async function collect(path, params = {}) {
    const all = [];
    let after = '';
    for (let page = 0; page < 5; page++) {
      const batch = await api(path, { ...params, after });
      all.push(...batch.rows);
      if (!batch.next || batch.next === after) break;
      after = batch.next;
    }
    return all;
  }
  function optionList(select, items, idKey, nameKey, placeholder) {
    const previous = select.multiple ? [...select.selectedOptions].map(option => option.value) : [select.value];
    select.replaceChildren(new Option(placeholder, ''));
    for (const item of items) {
      if (!item[idKey]) continue;
      const option = new Option(item[nameKey] || item[idKey], item[idKey]);
      if (select === get('account') && Number(item.account_status) !== 1) {
        option.disabled = true;
        option.textContent += ' (unavailable)';
      }
      select.add(option);
    }
    for (const option of select.options) if (previous.includes(option.value)) option.selected = true;
    if (select !== get('account') && !select.multiple && previous[0] && select.value !== previous[0]) select.add(new Option(previous[0] + ' (not listed)', previous[0], true, true));
  }
  function button(label, handler) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'btn';
    item.textContent = label;
    item.addEventListener('click', handler);
    return item;
  }
  let accountActive = 0;
  const accountLabel = item => (item.name || item.id) + ' · ' + item.id.slice(4);
  const accountOff = item => Number(item.account_status) !== 1;
  function accountMatches() {
    const query = get('account-search').value.trim().toLowerCase();
    return accounts
      .filter(item => !query || `${item.name || ''} ${item.id}`.toLowerCase().includes(query))
      .sort((a, b) => accountOff(a) - accountOff(b));
  }
  function renderAccounts() {
    const placeholder = `Select an ad account (${accounts.length})`;
    optionList(get('account'), accounts.map(item => ({ ...item, label: accountLabel(item) })), 'id', 'label', placeholder);
    const chosen = current();
    get('account-label').textContent = chosen ? accountLabel(chosen) : placeholder;
    if (get('account-menu').hidden) return;
    const shown = accountMatches().slice(0, 300);
    accountActive = Math.min(accountActive, Math.max(shown.length - 1, 0));
    const list = get('account-list');
    list.replaceChildren(...shown.map((item, index) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'app-picker-option' + (index === accountActive ? ' active' : '');
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(item.id === get('account').value));
      option.disabled = accountOff(item);
      const name = document.createElement('span');
      name.textContent = item.name || item.id;
      const detail = document.createElement('small');
      detail.textContent = [item.id.slice(4), item.currency, accountOff(item) ? 'unavailable' : ''].filter(Boolean).join(' · ');
      option.append(name, detail);
      option.onclick = () => chooseAccount(item.id);
      return option;
    }));
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'app-picker-empty';
      empty.textContent = 'No ad account matches.';
      list.append(empty);
    }
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }
  function toggleAccounts(open) {
    get('account-menu').hidden = !open;
    get('account-btn').setAttribute('aria-expanded', String(open));
    if (!open) return;
    get('account-search').value = '';
    accountActive = Math.max(0, accountMatches().findIndex(item => item.id === get('account').value));
    renderAccounts();
    get('account-search').focus();
  }
  function chooseAccount(id) {
    toggleAccounts(false);
    get('account-btn').focus();
    if (get('account').value === id) return;
    if (!get('builder-card').hidden && selC()) return moveCampaign(selC(), id);
    get('account').value = id;
    renderAccounts();
    setupAccount();
  }
  function connection(session) {
    const team = Boolean(session.connected && session.shared);
    get('connection-card').hidden = team;
    get('team').hidden = !team;
    get('team').textContent = team ? 'Team Meta · ' + session.name : '';
    // How full the app's hourly Meta limit is (Pages, video reads…); campaign calls use each ad account's own limit.
    const usage = session.app_usage || {};
    get('team').dataset.limit = usage.blocked_until ? 'blocked' : usage.pct >= 70 ? 'high' : '';
    get('team').title = '';
    if (team && usage.blocked_until) {
      get('team').textContent += ` · Meta app limit reached, back ~${new Date(usage.blocked_until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      get('team').title = 'Meta paused calls that count against the app’s hourly limit. Creating campaigns uses each ad account’s own limit and keeps working; Page lists come from the ad account.';
    } else if (team && usage.pct != null) {
      get('team').textContent += ` · Meta app limit ${Math.round(usage.pct)}%`;
      get('team').title = 'Share of the Meta app’s hourly call limit used in the last hour. Above 70% the dashboard skips optional calls.';
    }
    get('entry').hidden = session.connected;
    get('disconnect').hidden = !session.connected || Boolean(session.shared);
    get('workspace').hidden = !session.connected;
    if (!session.connected) {
      ++readGeneration;
      ++assetGeneration;
      accounts = []; rows = []; trail = []; cursors = ['']; next = ''; loadedAccount = '';
      get('account-search').value = '';
      get('account').replaceChildren();
      toggleAccounts(false);
      renderAccounts();
      get('rows').replaceChildren();
      for (const key of ['pageId', 'imageHash', 'thumbnailHash', 'videoId', 'creativeId']) field(key).replaceChildren();
      mediaInfo.clear();
      libPicked.clear();
      libState.clear();
      library = { video: [], image: [] };
      libraryAccount = '';
      apps = [];
      get('app-pick').replaceChildren(new Option('Select an ad account first', ''));
      closeEditor();
      showStudio(false);
      message('');
      if (session.team_error) {
        message(session.team_error === 'expired'
          ? "The team's shared Meta token has expired or been revoked. Ask an admin to update it; meanwhile you can use a personal token below."
          : "The team's shared Meta token lacks the ads_management permission. Ask an admin to re-grant it; meanwhile you can use a personal token below.", true);
      }
    } else message(session.shared ? '' : 'Connected as ' + session.name + '.');
  }
  const connectionTabs = [get('connect-tab'), get('guide-tab')];
  function selectConnectionTab(selected, focus = false) {
    for (const tab of connectionTabs) {
      const active = tab === selected;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
    if (focus) selected.focus();
  }
  connectionTabs.forEach(tab => {
    tab.onclick = () => selectConnectionTab(tab);
    tab.onkeydown = event => {
      const other = connectionTabs.find(item => item !== tab);
      const next = { ArrowLeft: other, ArrowRight: other, Home: connectionTabs[0], End: connectionTabs[1] }[event.key];
      if (!next) return;
      event.preventDefault();
      selectConnectionTab(next, true);
    };
  });
  let opening = null;
  function open() {
    return opening ||= openNow().finally(() => { opening = null; });
  }
  async function openNow() {
    loadLocales();
    try {
      const session = await api('session');
      connection(session);
      if (!session.connected) return;
      accounts = await collect('accounts');
      renderAccounts();
      builderReady();
      if (!current() && accounts.filter(item => Number(item.account_status) === 1).length === 1) {
        get('account').value = accounts.find(item => Number(item.account_status) === 1).id;
        renderAccounts();
      }
      if (current()) await setupAccount();
      else { render(); syncStudioButtons(); }
    } catch (error) { message(error.message, true); }
  }
  function setBusy(state) {
    busy = state;
    for (const control of document.querySelectorAll('#meta-campaigns button, #meta-campaigns select, #meta-campaigns input, #meta-campaigns textarea')) {
      control.disabled = state;
    }
    syncStudioButtons();
  }
  async function write(action, resultId = 'feedback') {
    if (busy) return;
    setBusy(true);
    message('Working…', false, resultId);
    try {
      await action();
    } catch (error) {
      if (error.status === 401) connection({ connected: false });
      message(error.message || 'Unable to complete the action.', true, resultId === 'feedback' || error.status === 401 ? 'feedback' : resultId);
    } finally {
      setBusy(false);
      for (const option of get('account').options) {
        const account = accounts.find(row => row.id === option.value);
        option.disabled = Boolean(account && Number(account.account_status) !== 1);
      }
    }
  }
  async function setupAccount() {
    ++readGeneration;
    trail = []; cursors = ['']; next = ''; rows = [];
    closeEditor();
    const account = current();
    const changed = (account?.id || '') !== loadedAccount;
    if (changed) {
      for (const key of ['pageId', 'imageHash', 'thumbnailHash', 'videoId', 'creativeId']) field(key).replaceChildren();
      mediaInfo.clear();
      libPicked.clear();
      libState.clear();
      library = { video: [], image: [] };
      libraryAccount = '';
      get('upload-queue').replaceChildren();
      loadedAccount = account?.id || '';
    }
    for (const label of form.querySelectorAll('.meta-currency')) label.textContent = account ? '(' + account.currency + ')' : '';
    const link = get('assets-link');
    link.href = 'https://www.facebook.com/adsmanager/manage/campaigns' + (account ? '?act=' + account.id.slice(4) : '');
    render();
    syncStudioButtons();
    if (account) await Promise.all([loadRows(), loadAssets(), ...(changed ? [loadApps()] : [])]);
  }
  async function loadApps() {
    const account = current()?.id;
    const pick = get('app-pick');
    apps = [];
    if (!account) return pick.replaceChildren(new Option('Select an ad account first', ''));
    pick.replaceChildren(new Option('Loading apps…', ''));
    try {
      const found = await collect('apps', { account });
      if (current()?.id !== account) return;
      apps = found;
      pick.replaceChildren(
        new Option(found.length ? 'Choose an app (' + found.length + ')' : 'No Android apps found for this ad account', ''),
        ...found.map(app => new Option(app.name + ' · ' + app.package + ' · ' + app.id, app.id))
      );
      if (apps.some(app => app.id === field('appId').value)) pick.value = field('appId').value;
    } catch (error) {
      if (current()?.id === account) pick.replaceChildren(new Option('Could not load apps: ' + error.message, ''));
    }
  }
  function pickApp() {
    const app = apps.find(item => item.id === get('app-pick').value);
    if (!app) return;
    field('appId').value = app.id;
    field('storeUrl').value = app.storeUrl;
  }
  // Pages an admin assigned to someone else are shown but can't be picked (admins may pick any Page).
  const pageOwners = new Map();
  function markPageOwners(items) {
    const user = typeof sessionUser !== 'undefined' ? sessionUser : null;
    for (const item of items) if (item.owner) pageOwners.set(String(item.id), item);
    for (const option of field('pageId').options) {
      const owner = pageOwners.get(option.value);
      if (!owner) continue;
      const others = owner.owner !== user?.email;
      option.textContent = `${owner.name || option.value} · ${others ? 'of ' + owner.owner_name : 'yours'}`;
      if (others && user?.role !== 'admin') {
        option.disabled = true;
        if (option.selected) field('pageId').value = '';
      }
    }
  }
  const pageBlocked = id => {
    const owner = pageOwners.get(String(id || '')), user = typeof sessionUser !== 'undefined' ? sessionUser : null;
    return owner && user?.role !== 'admin' && owner.owner !== user?.email ? owner : null;
  };
  async function loadAssets(refresh = false) {
    const generation = ++assetGeneration;
    const account = current()?.id;
    if (!account) return;
    const mode = field('media').value;
    const tasks = mode === 'existing'
      ? [['creativeId', 'assets', 'existing', 'id', 'name', 'Select a creative']]
      : [['pageId', 'pages', '', 'id', 'name', 'Select a Page'], [mode === 'video' ? 'thumbnailHash' : 'imageHash', 'assets', 'image', 'hash', 'name', mode === 'video' ? 'Auto · each video uses its own Meta thumbnail' : 'Images']];
    if (mode === 'video') tasks.push(['videoId', 'assets', 'video', 'id', 'title', 'Videos']);
    const results = await Promise.allSettled(tasks.map(task => collect(task[1], { account, type: task[2], ...(refresh && task[1] === 'pages' && { refresh: 1 }) })));
    if (generation !== assetGeneration || current()?.id !== account) return;
    results.forEach((result, index) => {
      const [key, , kind, id, name, placeholder] = tasks[index];
      const items = result.status === 'fulfilled' ? result.value : [];
      if (key === 'imageHash' || key === 'videoId') {
        for (const item of items) mediaInfo.set(kind + ':' + item[id], { ...mediaInfo.get(kind + ':' + item[id]), ...item });
      }
      optionList(field(key), items, id, name,
        result.status === 'fulfilled' && !items.length && key !== 'thumbnailHash' ? 'No assets returned' : placeholder);
      if (key === 'pageId') markPageOwners(items);
    });
    renderMedia();
    pollVideos(true);
    loadLibrary();
    const failure = results.find(item => item.status === 'rejected');
    if (failure) message('Could not load all Meta assets. ' + failure.reason.message, true, 'create-result');
  }
  async function loadRows() {
    const account = current()?.id;
    // The campaign list only shows in the manager view; the builder (opened from Campaigns) never reads it.
    if (!account || get('manager').hidden) return;
    const generation = ++readGeneration;
    const parent = rootScope();
    next = ''; rows = []; render('Loading campaigns…');
    try {
      const data = await api(parent ? 'children' : 'campaigns', {
        account, after: cursors.at(-1), ...(parent && { type: parent.type, id: parent.id })
      });
      if (generation !== readGeneration || account !== current()?.id) return;
      rows = data.rows; next = data.next;
      render();
    } catch (error) {
      if (generation !== readGeneration) return;
      render(error.message);
      if (error.status === 401) {
        connection({ connected: false });
        message('Meta access expired. Connect again.', true);
      }
    }
  }
  function navigation() {
    closeEditor();
    get('search').value = '';
    get('status-filter').value = '';
    cursors = [''];
    return loadRows();
  }
  function render(emptyText) {
    const type = rowType();
    const search = get('search').value.trim().toLowerCase();
    const status = get('status-filter').value;
    const content = get('rows');
    content.replaceChildren();
    const scope = get('scope');
    scope.replaceChildren(button('Campaigns', () => { trail = []; navigation(); }));
    trail.forEach((item, index) => scope.append(button(item.name || item.id, () => {
      trail = trail.slice(0, index + 1);
      navigation();
    })));
    get('prev').hidden = cursors.length < 2;
    get('next').hidden = !next;
    // A campaign created from this dashboard can be changed only by its creator or an admin (checked on the server too).
    const user = typeof sessionUser !== 'undefined' ? sessionUser : null;
    const lockOf = meta => meta?.created_by_user && user && user.role !== 'admin' && meta.created_by_user !== user.email ? (meta.created_by || meta.created_by_user) : '';
    for (const item of rows) {
      if (search && !`${item.name} ${item.id}`.toLowerCase().includes(search)) continue;
      const lock = type === 'campaign' ? lockOf(item) : trail[0]?.lock || '';
      if (status && (status === 'OTHER' ? ['PAUSED', 'ACTIVE'].includes(item.status) : item.status !== status)) continue;
      const row = content.insertRow();
      row.setAttribute('role', 'row');
      const name = row.insertCell();
      name.setAttribute('role', 'cell');
      name.textContent = item.name || item.id;
      const id = document.createElement('small'); id.textContent = item.id + (item.created_by ? ' · created by ' + item.created_by : ''); id.style.display = 'block'; name.append(id);
      const delivery = row.insertCell();
      delivery.setAttribute('role', 'cell');
      delivery.dataset.label = 'Delivery';
      const badge = document.createElement('span');
      const state = item.effective_status || item.status || '';
      badge.className = 'meta-delivery';
      badge.dataset.state = state === 'ACTIVE' ? 'active' : /REJECT|ERROR|ISSUES|BILLING/.test(state) ? 'attention' : 'neutral';
      badge.textContent = state ? state.toLowerCase().replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase()) : '—';
      delivery.append(badge);
      const amount = Number(item.daily_budget) || Number(item.lifetime_budget);
      const budget = row.insertCell();
      budget.setAttribute('role', 'cell');
      budget.dataset.label = 'Budget';
      budget.textContent = amount
        ? new Intl.NumberFormat('en', { style: 'currency', currency: currency() }).format(major(amount)) + (Number(item.daily_budget) ? ' / day' : ' lifetime')
        : '—';
      const actions = row.insertCell();
      actions.setAttribute('role', 'cell');
      const buttons = document.createElement('div'); buttons.className = 'meta-buttons'; actions.append(buttons);
      if (type !== 'ad') buttons.append(button(type === 'campaign' ? 'Ad sets' : 'Ads', () => {
        trail.push({ id: item.id, name: item.name, type, lock });
        navigation();
      }));
      const changes = [button('Edit', () => beginEdit(type, item))];
      if (['ACTIVE', 'PAUSED'].includes(item.status)) {
        const active = item.status === 'ACTIVE';
        changes.push(button(active ? 'Off' : 'On', () => toggle(type, item, active)));
      }
      for (const control of changes) {
        if (lock) { control.disabled = true; control.title = `Created by ${lock}: only they or an admin can change it`; }
        buttons.append(control);
      }
    }
    if (!content.rows.length) {
      const row = content.insertRow();
      row.setAttribute('role', 'row');
      const cell = row.insertCell();
      cell.setAttribute('role', 'cell');
      cell.colSpan = 4;
      cell.textContent = emptyText || (current() ? 'No items match this view.' : 'Select a Meta ad account.');
    }
    if (busy) for (const control of scope.querySelectorAll('button')) control.disabled = true;
    if (busy) for (const control of content.querySelectorAll('button')) control.disabled = true;
  }
  function closeEditor() {
    if (dialog.open) dialog.close();
    editing = null;
  }
  const itemNames = { campaign: 'Campaign', adset: 'Ad set', ad: 'Ad' };
  const editDate = value => {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return '';
    const offset = new Date(timestamp).getTimezoneOffset();
    return new Date(timestamp - offset * 60000).toISOString().slice(0, 16);
  };
  function adsManagerLink(type, item, account) {
    const paths = { campaign: ['campaigns', 'selected_campaign_ids'], adset: ['adsets', 'selected_adset_ids'], ad: ['ads', 'selected_ad_ids'] };
    const [path, search] = paths[type];
    return 'https://www.facebook.com/adsmanager/manage/' + path + '?' + new URLSearchParams({ act: account.slice(4), [search]: item.id });
  }
  function beginEdit(type, item) {
    const account = current().id;
    const model = { type, item, account, initial: {} };
    editing = model;
    edit.reset();
    message('', false, 'edit-result');
    get('editor-title').textContent = 'Edit ' + itemNames[type].toLowerCase();
    get('editor-details').textContent = [item.name, item.status, item.id].filter(Boolean).join(' · ');
    get('editor-link').href = adsManagerLink(type, item, account);
    editField('name').value = item.name || '';
    const amount = Number(item.daily_budget) || Number(item.lifetime_budget);
    get('edit-budget-label').hidden = !amount;
    get('edit-budget-name').textContent = `${Number(item.daily_budget) ? 'Daily budget' : 'Lifetime budget'} (${currency()})`;
    editField('budget').value = amount ? major(amount) : '';
    const hasBid = type === 'adset' && Number(item.bid_amount) > 0 && ['LOWEST_COST_WITH_BID_CAP', 'COST_CAP'].includes(item.bid_strategy);
    get('edit-bid-label').hidden = !hasBid;
    editField('bid').value = hasBid ? major(item.bid_amount) : '';
    for (const key of ['countries', 'age-min', 'age-max', 'gender']) get('edit-' + key + '-label').hidden = type !== 'adset' || !item.targeting;
    editField('countries').value = (item.targeting?.geo_locations?.countries || []).join(', ');
    editField('ageMin').value = item.targeting?.age_min ?? 18;
    editField('ageMax').value = item.targeting?.age_max ?? 65;
    const genders = item.targeting?.genders || [];
    editField('gender').value = genders.length === 1 ? String(genders[0]) : '';
    get('edit-start-label').hidden = type !== 'adset' || !item.start_time || Date.parse(item.start_time) <= Date.now();
    editField('start').value = editDate(item.start_time);
    get('edit-end-label').hidden = type !== 'adset';
    editField('end').value = editDate(item.end_time);
    get('edit-creative-label').hidden = type !== 'ad';
    optionList(editField('creativeId'), [], 'id', 'name', type === 'ad' ? 'Loading creatives…' : 'Keep current creative');
    model.initial = Object.fromEntries(new FormData(edit));
    dialog.showModal();
    if (type === 'ad') collect('assets', { account, type: 'existing' }).then(items => {
      if (editing === model) optionList(editField('creativeId'), items, 'id', 'name', 'Keep current creative');
    }).catch(error => {
      if (editing === model) message(error.message, true, 'edit-result');
    });
  }
  function countries(value) { return value.trim().toUpperCase().split(/[\s,;]+/).filter(Boolean); }
  function iso(value) { return value ? new Date(value).toISOString() : ''; }
  function toggle(type, item, active) {
    const status = active ? 'PAUSED' : 'ACTIVE';
    const what = type === 'adset' ? 'ad set' : type;
    confirmDialog({ title: `${active ? 'Turn off' : 'Turn on'} this ${what}?`, rows: [[what, `<b>${esc(item.name)}</b>`], ['Ad account', esc(current()?.name || '')]],
      warn: active ? '' : 'Eligible ads may begin spending right away.', confirmText: `${active ? 'Turn off' : 'Turn on'} ${what}`, tone: active ? 'danger' : 'warn' }).then(ok => {
      if (!ok) return;
      write(async () => {
        const result = await api('update', {}, { account: current().id, type, id: item.id, action: 'status', status, confirm: true, requestId: crypto.randomUUID() });
        message(result.updated ? `${item.name}: ${result.updated.status} (${result.updated.effective_status || 'delivery pending'})` : 'Meta accepted the update. Delivery status is still being verified.');
        await loadRows();
      });
    });
  }
  function conditionalFields() {
    const isValueGoal = field('goal').value === 'VALUE';
    get('event-field').hidden = !['OFFSITE_CONVERSIONS', 'VALUE'].includes(field('goal').value);
    field('event').required = !get('event-field').hidden;
    const strategy = field('bidStrategy');
    const strategies = Object.fromEntries([...strategy.options].map(option => [option.value, option]));
    const campaignBudget = field('budgetLevel').value === 'campaign';
    strategies.LOWEST_COST_WITH_BID_CAP.disabled = campaignBudget || isValueGoal;
    strategies.LOWEST_COST_WITH_MIN_ROAS.disabled = campaignBudget || !isValueGoal;
    strategies.LOWEST_COST_WITHOUT_CAP.textContent = isValueGoal ? 'Highest value' : 'Highest volume';
    if (strategy.selectedOptions[0]?.disabled) strategy.value = 'LOWEST_COST_WITHOUT_CAP';
    field('budgetLevel').options[1].disabled = strategy.value !== 'LOWEST_COST_WITHOUT_CAP';
    const minRoas = strategy.value === 'LOWEST_COST_WITH_MIN_ROAS';
    get('bid-field').hidden = strategy.value !== 'LOWEST_COST_WITH_BID_CAP';
    field('bid').required = !get('bid-field').hidden;
    get('roas-field').hidden = !minRoas;
    get('roas-note').hidden = isValueGoal;
    field('targetRoas').required = minRoas;
    field('end').required = field('budgetType').value === 'lifetime_budget';
    get('placement-field').hidden = field('placementMode').value !== 'manual';
    const mode = field('media').value;
    for (const key of ['page', 'ig', 'media', 'headline', 'description', 'copy']) get(key + '-field').hidden = mode === 'existing';
    get('existing-field').hidden = mode !== 'existing';
    get('thumbnail-field').hidden = mode !== 'video';
    for (const key of ['pageId', 'message']) field(key).required = mode !== 'existing';
    field('creativeId').required = mode === 'existing';
    for (const key of ['imageHash', 'videoId', 'thumbnailHash']) field(key).required = false;
    placeBudget();
    renderMedia();
  }
  function syncStudioButtons() {
    const drafts = build.campaigns.length;
    get('new').disabled = busy || (!current() && !drafts);
    get('new').textContent = drafts ? `Campaign builder (${drafts})` : 'New campaign';
    get('refresh').disabled = busy || !current();
  }
  function showStudio(builder, focus = false) {
    get('builder-card').hidden = !builder;
    get('manager').hidden = builder;
    get('manager-return').hidden = !builder;
    get('refresh').hidden = builder;
    get('new').hidden = builder;
    get('search').hidden = builder;
    get('status-filter').hidden = builder;
    get('studio-heading').textContent = builder ? 'Campaign builder' : 'Campaign manager';
    get('studio-description').textContent = builder
      ? 'Build several campaigns in one tree, edit them together, then create them all. The server does the work: you can close this tab.'
      : 'Find and manage campaigns, ad sets and ads in the selected account.';
    if (focus) get('studio-heading').focus();
    syncStudioButtons();
    if (!builder && !rows.length) loadRows();
  }
  get('connect').onsubmit = event => {
    event.preventDefault();
    const token = get('token').value.trim();
    get('token').value = '';
    write(async () => { await api('connect', {}, { token }); await open(); });
  };
  get('disconnect').onclick = () => write(async () => {
    await api('disconnect', {}, {});
    connection({ connected: false });
  });
  get('account').onchange = setupAccount;
  get('account-btn').onclick = () => toggleAccounts(get('account-menu').hidden);
  get('account-search').oninput = () => { accountActive = 0; renderAccounts(); };
  get('account-search').onkeydown = event => {
    const shown = accountMatches().slice(0, 300);
    if (event.key === 'Escape') { event.preventDefault(); toggleAccounts(false); get('account-btn').focus(); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!shown.length) return;
      accountActive = (accountActive + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      renderAccounts();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const item = shown[accountActive];
      if (item && !accountOff(item)) chooseAccount(item.id);
    }
  };
  document.addEventListener('click', event => {
    if (!get('account-menu').hidden && !get('account-picker').contains(event.target)) toggleAccounts(false);
  });
  get('app-pick').onchange = pickApp;
  // Long lists (apps, Pages, images, creatives, templates) get a search box.
  searchSelect(get('app-pick'), { full: true });
  for (const key of ['pageId', 'thumbnailHash', 'creativeId']) searchSelect(field(key), { full: true });
  searchSelect(editField('creativeId'), { full: true });
  searchSelect(get('template-pick'));
  get('search').oninput = () => render();
  get('status-filter').onchange = () => render();
  get('refresh').onclick = () => loadRows();
  get('new').onclick = () => create();
  get('manager-return').onclick = () => goTo('campaigns');
  get('locale-search').oninput = () => {
    const query = get('locale-search').value.trim().toLowerCase();
    for (const label of get('locale-list').querySelectorAll('label')) label.hidden = Boolean(query) && !label.textContent.toLowerCase().includes(query);
  };
  get('locale-list').onchange = () => { get('locale-summary').textContent = localeSummary(); };
  get('locale-clear').onclick = () => {
    for (const box of get('locale-list').querySelectorAll('input')) box.checked = false;
    get('locale-summary').textContent = localeSummary();
  };
  get('load-assets').onclick = () => loadAssets(true);
  const mediaKind = () => field('media').value === 'video' ? 'video' : 'image';
  const mediaSelect = () => field(mediaKind() === 'video' ? 'videoId' : 'imageHash');
  const mediaChosen = () => [...mediaSelect().selectedOptions].filter(option => option.value);
  const clock = seconds => seconds ? Math.floor(seconds / 60) + ':' + String(Math.round(seconds % 60)).padStart(2, '0') : '';
  const megabytes = bytes => bytes >= 1073741824 ? (bytes / 1073741824).toFixed(2) + ' GB' : Math.max(0.1, bytes / 1048576).toFixed(1) + ' MB';
  const libRows = () => library[mediaKind()] || [];
  const myEmail = () => (typeof sessionUser !== 'undefined' && sessionUser?.email) || '';
  const tabRows = () => libRows().filter(row => mediaSource === 'mine' ? row.uploaded_by === myEmail() : !row.private);
  const libKey = id => mediaKind() + ':' + id;
  // Library files are picked as they are: the server copies them into the ad account when it creates the campaign.
  const libCount = () => [...libPicked].filter(key => key.startsWith(mediaKind() + ':')).length;
  const chosenTotal = () => mediaChosen().length + libCount();
  function mediaCount() {
    const kind = mediaKind(), chosen = mediaChosen(), total = chosenTotal();
    const waiting = kind === 'video' ? chosen.filter(option => !mediaInfo.get('video:' + option.value)?.ready).length : 0;
    get('media-count').textContent = `${total} selected · ${total} ad${total === 1 ? '' : 's'}` + (waiting ? ` · ${waiting} processing on Meta` : '') + (total > MEDIA_LIMIT ? ` · max ${MEDIA_LIMIT}` : '');
    get('media-count').dataset.error = String(total > MEDIA_LIMIT);
  }
  function tileShell(name, pressed, thumbUrl, kind) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'meta-media-item';
    tile.title = name;
    tile.setAttribute('aria-pressed', String(pressed));
    const thumb = document.createElement('span');
    thumb.className = 'meta-media-thumb';
    if (thumbUrl) {
      const image = document.createElement('img');
      image.loading = 'lazy'; image.alt = ''; image.src = thumbUrl;
      image.onerror = () => { image.remove(); thumb.insertAdjacentHTML('afterbegin', vxIcon(kind === 'video' ? 'play' : 'image')); };
      thumb.append(image);
    } else thumb.innerHTML = vxIcon(kind === 'video' ? 'play' : 'image');
    const label = document.createElement('span');
    label.className = 'meta-media-name';
    label.textContent = name;
    tile.append(thumb, label);
    return { tile, thumb, label };
  }
  function badge(thumb, state, text) {
    const item = document.createElement('span');
    item.className = 'meta-media-badge';
    item.dataset.state = state;
    item.textContent = text;
    thumb.append(item);
  }
  function videoBadge(thumb, info, fallback) {
    if (info) badge(thumb, info.ready ? 'ready' : info.state === 'error' ? 'error' : 'processing', info.ready ? (clock(info.length) || 'Ready') : info.state === 'error' ? 'Meta failed' : info.state === 'unreadable' ? 'Checking…' : 'Processing…');
    if (info?.state === 'error') thumb.title = 'Meta could not process this video. Upload the file again or pick another video.';
    else badge(thumb, 'ready', fallback);
  }
  function accountTile(option, kind) {
    const info = mediaInfo.get(kind + ':' + option.value) || {};
    const { tile, thumb } = tileShell(option.text, option.selected, info.thumb, kind);
    if (kind === 'video') videoBadge(thumb, info, 'Ready');
    tile.onclick = () => {
      if (!option.selected && chosenTotal() >= MEDIA_LIMIT) return message(`Select up to ${MEDIA_LIMIT} per ad set.`, true, 'create-result');
      option.selected = !option.selected;
      tile.setAttribute('aria-pressed', String(option.selected));
      mediaCount();
      commitSoon();
    };
    return tile;
  }
  function libraryTile(row, kind) {
    const key = libKey(row.id), state = libState.get(row.id) || {};
    const { tile, thumb, label } = tileShell(row.name, libPicked.has(key), row.thumb, kind);
    if (state.error) { badge(thumb, 'error', 'Copy failed'); tile.title = 'Copy failed: ' + state.error + '\nPick it again to retry.'; }
    else if (state.pushing) { badge(thumb, 'processing', state.waiting ? 'Retry in ' + state.waiting + 's' : 'Copying ' + Math.round((state.progress || 0) * 100) + '%'); if (state.reason) tile.title = state.reason; }
    else if (kind === 'video' && row.meta_id) videoBadge(thumb, mediaInfo.get('video:' + row.meta_id), clock(row.duration) || 'Ready');
    else if (kind === 'video') badge(thumb, 'ready', clock(row.duration) || 'Video');
    const detail = document.createElement('small');
    detail.className = 'meta-media-detail';
    detail.textContent = megabytes(row.size) + (row.meta_id ? ' · on this account' : '');
    label.after(detail);
    const remove = document.createElement('span');
    remove.className = 'meta-media-remove';
    remove.setAttribute('role', 'button');
    remove.setAttribute('aria-label', 'Delete ' + row.name + ' from the library');
    remove.title = 'Delete from the team library';
    remove.innerHTML = vxIcon('x');
    remove.setAttribute('aria-label', 'Delete from the team library');
    remove.onclick = event => { event.stopPropagation(); deleteLibrary(row); };
    tile.append(remove);
    tile.onclick = () => toggleLibrary(row);
    return tile;
  }
  function renderMedia() {
    const kind = mediaKind(), query = get('media-search').value.trim().toLowerCase();
    const fromLibrary = mediaSource !== 'account', mine = mediaSource === 'mine';
    for (const button of get('media-source').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.source === mediaSource));
    get('media-title').textContent = kind === 'video' ? 'Videos' : 'Images';
    get('media-upload').accept = kind === 'video' ? 'video/mp4,video/quicktime' : 'image/jpeg,image/png';
    get('drop-text').textContent = kind === 'video'
      ? `Drop videos here or click to upload to ${mine ? 'Mine (only you and admins see them)' : 'the team library'} · MP4 or MOV up to 4 GB · stays in the library even if an ad account is banned`
      : `Drop images here or click to upload to ${mine ? 'Mine (only you and admins see them)' : 'the team library'} · JPG or PNG up to 30 MB · stays in the library even if an ad account is banned`;
    const matches = (text, id) => !query || text.toLowerCase().includes(query) || String(id).includes(query);
    const grid = get('media-grid');
    let total, shown;
    if (fromLibrary) {
      total = tabRows().length;
      shown = tabRows().filter(row => matches(row.name, row.id)).slice(0, 400).map(row => libraryTile(row, kind));
    } else {
      const options = [...mediaSelect().options].filter(option => option.value);
      total = options.length;
      shown = options.filter(option => matches(option.text, option.value)).slice(0, 400).map(option => accountTile(option, kind));
    }
    grid.replaceChildren(...shown);
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'meta-media-empty';
      empty.textContent = !current() ? 'Select an ad account first.'
        : libraryError && fromLibrary ? libraryError
        : total ? 'Nothing matches this search in ' + (mine ? 'your files.' : fromLibrary ? 'the team library.' : 'this ad account.')
        : mine ? `You have no ${kind === 'video' ? 'videos' : 'images'} in Mine yet. Upload some above.`
        : fromLibrary ? `The team library has no ${kind === 'video' ? 'videos' : 'images'} yet. Upload some above.`
        : `No ${kind === 'video' ? 'videos' : 'images'} in this ad account yet.`;
      grid.append(empty);
      // The search may match files in the other tab: say how many and offer to switch, so a fresh upload
      // never looks lost while "This ad account" is open (and the other way round).
      const elsewhere = !current() || !query ? 0 : fromLibrary
        ? [...mediaSelect().options].filter(option => option.value && matches(option.text, option.value)).length
        : tabRows().filter(row => matches(row.name, row.id)).length;
      if (elsewhere) {
        const jump = document.createElement('button');
        jump.type = 'button';
        jump.className = 'btn meta-media-jump';
        jump.textContent = `Show ${elsewhere} in ${fromLibrary ? 'this ad account' : 'the team library'}`;
        jump.onclick = () => { mediaSource = fromLibrary ? 'account' : 'library'; localStorage.setItem('vionyx_media_source', mediaSource); renderMedia(); };
        empty.append(document.createElement('br'), jump);
      }
    }
    mediaCount();
  }
  async function loadLibrary() {
    const account = current()?.id;
    if (!account) return;
    libraryError = '';
    try {
      const [videos, images] = await Promise.all(['video', 'image'].map(kind => fetch('/api/media/list?kind=' + kind + '&account=' + encodeURIComponent(account), { cache: 'no-store' })
        .then(async response => { const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || 'Could not load the team library.'); return data.rows; })));
      if (current()?.id !== account) return;
      const keep = rows => rows.map(row => ({ ...row, meta_id: row.meta_id || [...library.video, ...library.image].find(item => item.id === row.id)?.meta_id || '' }));
      library = { video: keep(videos), image: keep(images) };
      libraryAccount = account;
    } catch (error) {
      libraryError = error.message;
    }
    renderMedia();
  }
  function selectMeta(kind, metaId, name, thumb = '') {
    const select = field(kind === 'video' ? 'videoId' : 'imageHash');
    let option = [...select.options].find(item => item.value === metaId);
    if (!option) { option = new Option(name, metaId); select.add(option, 1); }
    if (thumb && !mediaInfo.get(kind + ':' + metaId)?.thumb) mediaInfo.set(kind + ':' + metaId, { ...mediaInfo.get(kind + ':' + metaId), thumb });
    option.selected = true;
    if (kind === 'video' && !mediaInfo.get('video:' + metaId)?.ready) mediaInfo.set('video:' + metaId, { ...mediaInfo.get('video:' + metaId), state: 'processing', ready: false });
  }
  function toggleLibrary(row) {
    const key = libKey(row.id);
    if (libPicked.has(key)) libPicked.delete(key);
    else {
      if (chosenTotal() >= MEDIA_LIMIT) return message(`Select up to ${MEDIA_LIMIT} per ad set.`, true, 'create-result');
      libPicked.add(key);
    }
    renderMedia();
    commitSoon();
  }
  async function deleteLibrary(row) {
    if (!await confirmDialog({ title: 'Delete from the team library?', rows: [['File', `<b>${esc(row.name)}</b>`]], intro: 'Ads already created from it keep running; it just can no longer be copied to new ad accounts.', confirmText: 'Delete', tone: 'danger' })) return;
    try {
      const response = await fetch('/api/media/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: row.id }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not delete this file.');
      for (const kind of ['video', 'image']) library[kind] = library[kind].filter(item => item.id !== row.id);
      libPicked.delete(libKey(row.id));
      renderMedia();
    } catch (error) {
      message(error.message, true, 'create-result');
    }
  }
  function queueRow(file) {
    const row = document.createElement('div');
    row.className = 'meta-upload-row';
    const name = document.createElement('span'); name.textContent = file.name + ' · ' + megabytes(file.size);
    const bar = document.createElement('progress'); bar.max = 100; bar.value = 0;
    const state = document.createElement('small'); state.textContent = 'Waiting…';
    row.append(name, bar, state);
    get('upload-queue').append(row);
    return { row, bar, state };
  }
  // Upload itself lives in VionyxLibrary (media-panel.js), shared with the Media library page.
  function uploadLibrary(file, row) {
    return VionyxLibrary.upload(file, {
      hidden: mediaSource === 'mine',
      progress: (sent, size, left) => {
        row.bar.value = Math.floor(sent * 100 / size);
        row.state.textContent = `${megabytes(sent)} of ${megabytes(size)}` + (left ? ` · ${clock(left)} left` : '');
      },
      state: (step, part) => { row.state.textContent = VionyxLibrary.stateText(step, part); }
    });
  }
  async function uploadMedia(files) {
    if (!current() || !files.length) return;
    const kind = mediaKind();
    const types = kind === 'video' ? ['video/mp4', 'video/quicktime'] : ['image/jpeg', 'image/png'];
    const max = kind === 'video' ? 4 * 1073741824 : 30 * 1048576;
    if (mediaSource === 'account') mediaSource = 'library';
    localStorage.setItem('vionyx_media_source', mediaSource);
    renderMedia();
    const jobs = files.map(file => ({ file, row: queueRow(file) }));
    uploading += jobs.length;
    const work = async ({ file, row }) => {
      try {
        if (!types.includes(file.type)) throw new Error(kind === 'video' ? 'Use an MP4 or MOV video.' : 'Use a JPG or PNG image.');
        if (file.size > max) throw new Error(kind === 'video' ? 'Videos can be up to 4 GB.' : 'Images can be up to 30 MB.');
        row.state.textContent = 'Preparing…';
        const item = await uploadLibrary(file, row);
        row.bar.value = 100;
        row.state.textContent = item.private ? 'In Mine' : 'In the team library';
        library[kind] = [item, ...library[kind].filter(entry => entry.id !== item.id)];
        if (mediaKind() === kind && chosenTotal() < MEDIA_LIMIT) toggleLibrary(item);
        else renderMedia();
      } catch (error) {
        row.state.textContent = error.message;
        row.state.dataset.error = 'true';
      } finally {
        uploading--;
        mediaCount();
      }
    };
    const pending = [...jobs];
    await Promise.all(Array.from({ length: Math.min(VionyxLibrary.FILE_LANES, pending.length) }, async () => { while (pending.length) await work(pending.shift()); }));
  }
  let pollDelay = 10000;
  async function pollVideos(soon = false) {
    clearTimeout(pollTimer);
    const account = current()?.id;
    // Only the videos picked for this ad set are watched: each poll costs Meta calls.
    const waiting = () => [...field('videoId').selectedOptions].map(option => option.value)
      .filter(id => id && mediaInfo.has('video:' + id) && !mediaInfo.get('video:' + id).ready && mediaInfo.get('video:' + id).state !== 'error');
    if (!account || !waiting().length) return;
    if (soon) { pollTimer = setTimeout(() => pollVideos(), 4000); return; }
    try {
      const data = await api('video-status', { account, ids: waiting().slice(0, 50).join(',') });
      if (current()?.id !== account) return;
      for (const video of data.rows) {
        const key = 'video:' + video.id, known = mediaInfo.get(key) || {};
        mediaInfo.set(key, { ...known, ready: video.ready, state: video.state, length: video.length || known.length, thumb: video.thumb || known.thumb });
      }
      pollDelay = 20000;
      if (mediaKind() === 'video') renderMedia();
    } catch (error) {
      // Meta rate limit: back off instead of hammering the ad account.
      pollDelay = Math.min(120000, error.status === 429 ? Math.max(60000, pollDelay * 2) : pollDelay * 2);
    }
    if (waiting().length) pollTimer = setTimeout(() => pollVideos(), pollDelay);
  }
  get('media-search').oninput = renderMedia;
  get('media-manage').onclick = () => document.querySelector('.nav button[data-view="media-library"]').click();
  get('media-source').onclick = event => {
    const source = event.target.closest('button')?.dataset.source;
    if (!source) return;
    mediaSource = source;
    localStorage.setItem('vionyx_media_source', source);
    renderMedia();
  };
  get('media-all').onclick = () => {
    const query = get('media-search').value.trim().toLowerCase();
    const matches = (text, id) => !query || text.toLowerCase().includes(query) || String(id).includes(query);
    if (mediaSource !== 'account') {
      for (const row of tabRows()) {
        if (chosenTotal() >= MEDIA_LIMIT) break;
        if (!libPicked.has(libKey(row.id)) && matches(row.name, row.id)) toggleLibrary(row);
      }
    } else {
      for (const option of mediaSelect().options) {
        if (chosenTotal() >= MEDIA_LIMIT) break;
        if (option.value && !option.selected && matches(option.text, option.value)) option.selected = true;
      }
    }
    renderMedia();
    commitSoon();
  };
  get('media-none').onclick = () => {
    for (const option of mediaSelect().options) option.selected = false;
    for (const key of [...libPicked]) if (key.startsWith(mediaKind() + ':')) libPicked.delete(key);
    renderMedia();
    commitSoon();
  };
  get('media-upload').onchange = event => { const files = [...event.target.files]; event.target.value = ''; uploadMedia(files); };
  const drop = get('drop');
  drop.ondragover = event => { event.preventDefault(); drop.classList.add('dragging'); };
  drop.ondragleave = () => drop.classList.remove('dragging');
  drop.ondrop = event => { event.preventDefault(); drop.classList.remove('dragging'); uploadMedia([...event.dataTransfer.files]); };
  async function uploadAssets(kind, files, statusId = kind + '-upload-list') {
    const list = get(statusId);
    list.textContent = 'Uploading ' + files.length + ' file(s) to Meta…';
    list.dataset.error = 'false';
    const select = field('thumbnailHash');
    try {
      const uploaded = [];
      for (const file of files) {
        if (file.size > 50 * 1024 * 1024) throw new Error(file.name + ' is over the 50 MB per-file limit.');
        const payload = new FormData();
        payload.append('account', current().id);
        payload.append('file', file, file.name);
        const response = await fetch('/api/meta/upload', { method: 'POST', body: payload, cache: 'no-store' });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'Meta upload failed.');
        uploaded.push({ value: kind === 'image' ? result.hash : result.id, label: file.name });
      }
      for (const asset of uploaded) select.add(new Option(asset.label + ' · uploaded', asset.value, true, true));
      list.textContent = 'Uploaded ' + uploaded.length + ' file(s).';
    } catch (error) {
      list.textContent = error.message;
      list.dataset.error = 'true';
    }
  }
  get('thumbnail-upload').onchange = event => { if (event.target.files.length) uploadAssets('image', [...event.target.files], 'thumbnail-upload-list'); event.target.value = ''; };
  get('next').onclick = () => { if (next) { cursors.push(next); loadRows(); } };
  get('prev').onclick = () => { if (cursors.length > 1) { cursors.pop(); loadRows(); } };
  get('cancel').onclick = closeEditor;
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { editing = null; });
  form.onchange = event => {
    if (event.target.name === 'goal' && event.target.value === 'VALUE' && field('budgetLevel').value === 'adset') {
      field('bidStrategy').value = 'LOWEST_COST_WITH_MIN_ROAS';
    }
    conditionalFields();
    if (event.target.name === 'media') { libPicked.clear(); loadAssets(); }
    commitSoon();
  };
  form.addEventListener('input', () => commitSoon());
  form.addEventListener('submit', event => event.preventDefault());
  // --- campaign builder: a tree of campaigns → ad sets → ads -------------------------------------------------
  // The form edits one node of the tree at a time. A campaign owns its name, app, budget level and type (and
  // the budget under CBO); an ad set owns delivery, audience, creative and its media files (and the budget
  // under ABO). Each media file is one ad. The tree is kept in this browser until it is submitted; then the
  // server copies the media, waits for Meta and creates every campaign (see the jobs table).
  const PATTERN_KEY = 'vionyx_name_patterns';
  const CAMPAIGN_KEYS = ['name', 'appId', 'storeUrl', 'budgetLevel', 'budgetType', 'categories'];
  const BUDGET_KEYS = ['budget', 'bidStrategy', 'bid', 'targetRoas'];
  const ADSET_KEYS = ['adsetName', 'goal', 'event', 'start', 'end', 'clickWindow', 'viewWindow', 'beneficiary', 'payer', 'countries', 'excludedCountries', 'ageMin', 'ageMax', 'gender', 'locales', 'advantageAudience', 'placementMode', 'placements', 'media', 'pageId', 'instagramId', 'thumbnailHash', 'creativeId', 'headline', 'description', 'message', 'adName'];
  const keysFor = (lvl, budgetLevel) => lvl === 'campaign' ? [...CAMPAIGN_KEYS, ...(budgetLevel === 'campaign' ? BUDGET_KEYS : [])] : [...ADSET_KEYS, ...(budgetLevel === 'campaign' ? [] : BUDGET_KEYS)];
  const pick = (state, keys) => Object.fromEntries(keys.filter(key => key in state).map(key => [key, state[key]]));
  const clone = value => JSON.parse(JSON.stringify(value));
  const uid = () => crypto.randomUUID();
  const sleep = seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000));
  const ACTIVE_JOB = ['queued', 'waiting', 'running'];
  let patterns = { campaign: '{app}_{geo}_{goal}_{date}', adset: '{geo}_{age}_{gender}' };
  try { patterns = { ...patterns, ...JSON.parse(localStorage.getItem(PATTERN_KEY) || '{}') }; } catch {}
  let buildFor = null, multi = [], anchor = null, issues = {}, checked = new Set();
  let loadingNode = false, defaults = null, localesReady = false, commitTimer = 0;
  const buildKey = () => 'vionyx_builder_v2:' + ((typeof sessionUser !== 'undefined' && sessionUser?.email) || '');
  function saveBuild() {
    try { localStorage.setItem(buildKey(), JSON.stringify({ campaigns: build.campaigns, sel })); }
    catch { message('This browser could not save the builder (storage is full).', true, 'create-result'); }
  }
  const findC = id => build.campaigns.find(c => c.id === id);
  const findS = (c, id) => c?.adsets.find(s => s.id === id);
  const selC = () => sel && findC(sel.c);
  const selS = () => sel?.s ? findS(selC(), sel.s) : null;
  const level = () => !selC() ? '' : sel.a != null ? 'ad' : sel.s ? 'adset' : 'campaign';
  const accountName = id => accounts.find(item => item.id === id)?.name || id;
  function formState() {
    const state = {};
    for (const element of form.elements) {
      if (!element.name || ['videoId', 'imageHash'].includes(element.name) || ['file', 'submit', 'button'].includes(element.type)) continue;
      if (element.type === 'checkbox' || element.type === 'radio') { state[element.name] ||= []; if (element.checked) state[element.name].push(element.value); }
      else if (element.multiple) state[element.name] = [...element.selectedOptions].map(option => option.value);
      else state[element.name] = element.value;
    }
    return state;
  }
  function restoreForm(state) {
    for (const element of form.elements) {
      if (!element.name || !(element.name in state) || ['videoId', 'imageHash'].includes(element.name) || element.type === 'file') continue;
      const value = state[element.name];
      if (element.type === 'checkbox' || element.type === 'radio') element.checked = [].concat(value || []).includes(element.value);
      else if (element.multiple) for (const option of element.options) option.selected = [].concat(value || []).includes(option.value);
      else {
        if (element.tagName === 'SELECT' && value && ![...element.options].some(option => option.value === value)) element.add(new Option(value, value));
        element.value = value ?? '';
      }
    }
  }
  function blankCampaign(account = current()) {
    return {
      id: uid(), account: account?.id || '', accountName: account?.name || '', currency: account?.currency || 'USD', auto: true, appName: '',
      data: pick(defaults, [...CAMPAIGN_KEYS, ...BUDGET_KEYS]),
      adsets: [{ id: uid(), auto: true, data: pick(defaults, [...ADSET_KEYS, ...BUDGET_KEYS]), media: [] }]
    };
  }
  // Ad set and campaign merged into one form state; the budget comes from whichever level owns it.
  function merged(c, s) {
    const cbo = c.data.budgetLevel === 'campaign';
    return { ...defaults, ...pick(s?.data || {}, ADSET_KEYS), ...pick(c.data, CAMPAIGN_KEYS), ...pick(cbo ? c.data : s?.data || {}, BUDGET_KEYS) };
  }
  // --- names --------------------------------------------------------------------------------------------------
  const GOAL_TAG = { APP_INSTALLS: 'INSTALL', OFFSITE_CONVERSIONS: 'EVENT', VALUE: 'ROAS', LINK_CLICKS: 'CLICK' };
  const tag = value => String(value || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  function appTag(c) {
    let name = c.appName || apps.find(app => app.id === c.data.appId)?.name || '';
    if (!name) try { name = new URL(c.data.storeUrl).searchParams.get('id')?.split('.').pop() || ''; } catch {}
    return tag(name) || 'APP';
  }
  const geoTag = data => countries(String(data.countries || '')).join('-') || 'WW';
  const fill = (pattern, values) => pattern.replace(/\{(\w+)\}/g, (all, key) => key in values ? values[key] : all).replace(/_{2,}/g, '_').replace(/^_|_$/g, '').slice(0, 180);
  const campaignName = c => fill(patterns.campaign, { app: appTag(c), geo: geoTag(c.adsets[0]?.data || {}), goal: GOAL_TAG[c.adsets[0]?.data.goal] || '', account: tag(c.accountName), date: new Date().toLocaleDateString('en-CA').replaceAll('-', ''), n: build.campaigns.indexOf(c) + 1 });
  const adsetName = (c, s) => fill(patterns.adset, { geo: geoTag(s.data), age: `${s.data.ageMin || 18}-${s.data.ageMax || 65}`, gender: s.data.gender === '1' ? 'M' : s.data.gender === '2' ? 'F' : 'ALL', goal: GOAL_TAG[s.data.goal] || '', n: c.adsets.indexOf(s) + 1 });
  function rename(c) {
    for (const s of c.adsets) if (s.auto) s.data.adsetName = adsetName(c, s);
    if (c.auto) uniqueNames();
  }
  // Auto names stay unique in the builder, in tree order: the first keeps the name, later ones get _2, _3…
  function uniqueNames() {
    const taken = new Set(build.campaigns.filter(c => !c.auto).map(c => c.data.name));
    for (const c of build.campaigns) {
      if (!c.auto) continue;
      const base = campaignName(c);
      let name = base, k = 2;
      while (taken.has(name)) name = `${base}_${k++}`;
      taken.add(name);
      c.data.name = name;
    }
  }
  // --- the selected node <-> the form ---------------------------------------------------------------------------
  const libReady = () => libraryAccount === current()?.id;
  function currentMedia(previous = []) {
    if (field('media').value === 'existing') return [];
    const kind = mediaKind(), account = current()?.id || '', out = [];
    const old = new Map(previous.map(item => [item.lib || item.metaId, item]));
    for (const row of libRows()) if (libPicked.has(libKey(row.id))) out.push({ ...old.get(row.id), lib: row.id, metaId: '', account: '', name: row.name, thumb: row.thumb || '' });
    // A library pick whose list is not loaded yet, or a Meta file the account list did not return, is kept.
    for (const item of previous) {
      if (item.lib && !libReady() && libPicked.has(kind + ':' + item.lib)) out.push(item);
      if (!item.lib && !mediaSelect().querySelector(`option[value="${CSS.escape(item.metaId)}"]`)) out.push(item);
    }
    for (const option of mediaChosen()) out.push({ ...old.get(option.value), lib: '', metaId: option.value, account, name: option.text.replace(/ \(not listed\)$/, '').trim(), thumb: mediaInfo.get(kind + ':' + option.value)?.thumb || old.get(option.value)?.thumb || '' });
    const order = new Map(previous.map((item, index) => [item.lib || item.metaId, index]));
    const seen = new Set();
    return out.filter(item => !seen.has(item.lib || item.metaId) && seen.add(item.lib || item.metaId))
      .sort((a, b) => (order.get(a.lib || a.metaId) ?? 1e9) - (order.get(b.lib || b.metaId) ?? 1e9));
  }
  function applyMedia(s) {
    libPicked.clear();
    for (const option of [...field('videoId').options, ...field('imageHash').options]) option.selected = false;
    const kind = mediaKind();
    for (const item of s?.media || []) {
      if (item.lib) libPicked.add(kind + ':' + item.lib);
      else if (item.account === current()?.id) selectMeta(kind, item.metaId, item.name, item.thumb);
    }
    if (s?.media.length && s.media.every(item => !item.lib)) mediaSource = 'account';
    else if (s?.media.some(item => item.lib)) {
      const privateLib = s.media.some(item => item.lib && libRows().find(row => row.id === item.lib)?.private);
      mediaSource = privateLib || mediaSource === 'mine' ? 'mine' : 'library';
    }
    renderMedia();
    if (kind === 'video') pollVideos(true);
  }
  function commit() {
    clearTimeout(commitTimer);
    if (loadingNode || get('builder-card').hidden) return;
    const c = selC(), lvl = level();
    if (!c || !['campaign', 'adset'].includes(lvl)) return;
    const state = formState();
    if (!localesReady) delete state.locales;
    if (lvl === 'campaign') {
      const before = c.data.budgetLevel;
      Object.assign(c.data, pick(state, keysFor('campaign', state.budgetLevel)));
      c.appName = apps.find(app => app.id === c.data.appId)?.name || (c.data.appId === c.appId ? c.appName : '');
      c.appId = c.data.appId;
      // Switching ABO <-> CBO hands the amount to the level that now owns it.
      if (before !== state.budgetLevel) {
        if (state.budgetLevel === 'adset') { for (const s of c.adsets) if (!s.data.budget) Object.assign(s.data, pick(c.data, BUDGET_KEYS)); }
        else if (!c.data.budget) Object.assign(c.data, pick(c.adsets[0]?.data || {}, BUDGET_KEYS));
      }
    } else {
      const s = selS();
      if (!s) return;
      Object.assign(s.data, pick(state, keysFor('adset', c.data.budgetLevel)));
      s.media = currentMedia(s.media);
    }
    rename(c);
    delete issues[c.id];
    checked.delete(c.id);
    saveBuild();
  }
  // Typing updates the tree a moment later; auto names follow the fields they are built from.
  function commitSoon() {
    if (loadingNode) return;
    clearTimeout(commitTimer);
    commitTimer = setTimeout(() => {
      commit();
      const c = selC();
      if (c && level() === 'campaign' && c.auto && document.activeElement !== field('name')) field('name').value = c.data.name;
      if (c && level() === 'adset' && selS()?.auto && document.activeElement !== field('adsetName')) field('adsetName').value = selS().data.adsetName;
      renderTree();
      renderIssues();
    }, 250);
  }
  async function loadNode() {
    const c = selC();
    renderTree();
    if (!c) return showLevel('');
    loadingNode = true;
    try {
      if (c.account && get('account').value !== c.account && accounts.some(item => item.id === c.account)) {
        get('account').value = c.account;
        renderAccounts();
        await setupAccount();
      }
      if (selC() !== c) return;
      const s = selS() || c.adsets[0];
      form.reset();
      restoreForm(merged(c, s));
      if (localesReady) setLocales(s?.data.locales);
      get('app-pick').value = apps.some(app => app.id === c.data.appId) ? c.data.appId : '';
      get('auto-name').checked = Boolean(c.auto);
      get('auto-adset').checked = Boolean(s?.auto);
      get('name-pattern').value = patterns.campaign;
      get('adset-pattern').value = patterns.adset;
      conditionalFields();
      get('locale-summary').textContent = localeSummary();
      applyMedia(s);
      if (field('media').value !== 'existing') loadAssets();
    } finally {
      loadingNode = false;
    }
    showLevel(level());
  }
  function placeBudget() {
    const cbo = field('budgetLevel').value === 'campaign';
    form.querySelector(`.mb-budget-home[data-home="${cbo ? 'campaign' : 'adset'}"]`).append(get('budget-block'));
    get('budget-tag').textContent = cbo ? '· campaign budget (CBO)' : '· this ad set (ABO)';
  }
  function showLevel(lvl) {
    const bulk = multi.length > 1;
    const c = selC(), s = selS();
    get('bulk').hidden = !bulk;
    get('ad-panel').hidden = bulk || lvl !== 'ad';
    form.hidden = bulk || !['campaign', 'adset'].includes(lvl);
    for (const set of form.querySelectorAll('fieldset[data-level]')) set.hidden = set.dataset.level !== lvl;
    get('node-add-adset').hidden = !c;
    get('pattern-row').hidden = !get('auto-name').checked;
    get('adset-pattern-row').hidden = !get('auto-adset').checked;
    field('name').readOnly = Boolean(c?.auto);
    field('adsetName').readOnly = Boolean(s?.auto);
    const tabs = get('level-tabs').querySelectorAll('button');
    for (const tab of tabs) {
      tab.disabled = !c;
      tab.setAttribute('aria-selected', String(!bulk && (tab.dataset.go === lvl || (tab.dataset.go === 'creative' && lvl === 'ad'))));
    }
    const crumbs = get('editing');
    if (bulk) crumbs.innerHTML = `Editing <b>${multi.length}</b> ${multi[0][0] === 'c' ? 'campaigns' : multi[0][0] === 's' ? 'ad sets' : 'ads'} together`;
    else if (!c) crumbs.innerHTML = build.campaigns.length ? 'Select a campaign, ad set or ad in the tree.' : 'Add a campaign to start.';
    else {
      const parts = [`<span title="${esc(c.account)}">${esc(c.accountName || accountName(c.account))}</span>`, `<b>${esc(c.data.name || 'Untitled campaign')}</b>`];
      if (s) parts.push(`<b>${esc(s.data.adsetName || 'Ad set ' + (c.adsets.indexOf(s) + 1))}</b>`);
      if (lvl === 'ad') parts.push(`<b>${esc(adLabel(s, sel.a))}</b>`);
      crumbs.innerHTML = `<small>Editing ${lvl === 'ad' ? 'ad' : lvl === 'adset' ? 'ad set' : 'campaign'}</small> · ` + parts.join(' › ');
    }
    if (bulk) setupBulk();
    if (lvl === 'ad' && !bulk) showAd();
    renderIssues();
  }
  function renderIssues() {
    const list = get('issues'), c = selC(), found = c ? issues[c.id] || [] : [];
    list.hidden = !found.length || multi.length > 1;
    list.innerHTML = found.map(item => `<li>${esc(item)}</li>`).join('');
  }
  function selectKey(key, focusLevel = '') {
    commit();
    const parsed = parseKey(key);
    if (!findC(parsed.c)) return;
    const sameCampaign = sel?.c === parsed.c;
    const sameAdset = sameCampaign && (sel?.s || null) === (parsed.s || null);
    sel = parsed;
    multi = [];
    anchor = key;
    saveBuild();
    // Moving between an ad set and its ads does not reload the form.
    if (sameAdset && (level() === 'ad' || (parsed.a == null && parsed.s))) { renderTree(); showLevel(level()); }
    else loadNode().then(() => scrollToLevel(focusLevel));
    if (sameAdset) scrollToLevel(focusLevel);
  }
  function scrollToLevel(where) {
    if (!where) return;
    const target = where === 'creative' ? form.querySelector('fieldset[data-part="creative"]') : get('builder-card');
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  const parseKey = key => { const [type, c, s, a] = key.split(':'); return { c, s: type === 'c' ? null : s, a: type === 'a' ? Number(a) : null }; };
  const keyOf = (c, s, a) => s == null ? 'c:' + c : a == null ? `s:${c}:${s}` : `a:${c}:${s}:${a}`;
  const selKey = () => sel ? keyOf(sel.c, sel.s, sel.a) : '';
  const adLabel = (s, index) => { const item = s?.media[index]; return item ? item.adName || s.data.adName || item.name || 'Ad ' + (index + 1) : 'Existing creative'; };
  // --- tree ---------------------------------------------------------------------------------------------------
  function visibleKeys() {
    const keys = [];
    for (const c of build.campaigns) {
      keys.push(keyOf(c.id));
      if (c.folded) continue;
      for (const s of c.adsets) {
        keys.push(keyOf(c.id, s.id));
        s.media.forEach((_, index) => keys.push(keyOf(c.id, s.id, index)));
      }
    }
    return keys;
  }
  function renderTree() {
    const tree = get('tree'), count = build.campaigns.length;
    const adsets = build.campaigns.reduce((sum, c) => sum + c.adsets.length, 0);
    const ads = build.campaigns.reduce((sum, c) => sum + c.adsets.reduce((n, s) => n + (s.data.media === 'existing' ? 1 : s.media.length), 0), 0);
    get('build-count').textContent = count ? `Building ${count} campaign${count === 1 ? '' : 's'} · ${adsets} ad set${adsets === 1 ? '' : 's'} · ${ads} ad${ads === 1 ? '' : 's'}` : 'No campaigns yet';
    get('build-submit').textContent = count ? `Create ${count} campaign${count === 1 ? '' : 's'}` : 'Create campaigns';
    for (const id of ['build-submit', 'build-check', 'template-save', 'copy-accounts', 'clear-tree']) get(id).disabled = busy || submitting || !count;
    syncStudioButtons();
    if (!count) { tree.innerHTML = '<div class="mb-empty">No campaigns yet. Add one with the Campaign button, or use Duplicate on the Campaigns screen.</div>'; return; }
    const current = selKey(), picked = new Set(multi);
    const node = (key, cls, inner, acts, extra = '') => `<div class="mb-node ${cls}${picked.has(key) ? ' mb-multi' : ''}" role="treeitem" data-key="${key}" aria-selected="${key === current && !multi.length}" ${extra}>${inner}<span class="mb-acts">${acts}</span></div>`;
    const btn = (act, label, title) => `<button type="button" data-act="${act}" title="${title}" aria-label="${title}">${label}</button>`;
    tree.innerHTML = build.campaigns.map(c => {
      const mark = issues[c.id]?.length ? `<span class="mb-warn" title="${esc(issues[c.id].join('\n'))}">${vxIcon('alert')}</span>` : checked.has(c.id) ? `<span class="mb-ok" title="Checked with Meta">${vxIcon('check')}</span>` : '';
      let html = node(keyOf(c.id), 'mb-c',
        `<button type="button" class="mb-toggle" data-act="fold" aria-label="${c.folded ? 'Expand' : 'Collapse'}">${vxIcon('chevron', 'chev')}</button><span class="mb-ico">${vxIcon('flag')}</span><span class="mb-label" title="${esc(c.data.name)}">${esc(c.data.name || 'Untitled campaign')}</span>${mark}<small>${esc(c.accountName || c.account)}</small>`,
        btn('add', vxIcon('plus'), 'Add an ad set') + btn('dup', vxIcon('copy'), 'Duplicate campaign') + btn('del', vxIcon('x'), 'Remove campaign'), `aria-expanded="${!c.folded}"`);
      if (c.folded) return html;
      for (const s of c.adsets) {
        const n = s.data.media === 'existing' ? 1 : s.media.length;
        html += node(keyOf(c.id, s.id), 'mb-s', `<span class="mb-ico">${vxIcon('layers')}</span><span class="mb-label" title="${esc(s.data.adsetName)}">${esc(s.data.adsetName || c.data.name || 'Ad set')}</span><small>${esc(geoTag(s.data))} · ${n} ad${n === 1 ? '' : 's'}</small>`,
          btn('dup', vxIcon('copy'), 'Duplicate ad set with its media') + btn('del', vxIcon('x'), 'Remove ad set'));
        s.media.forEach((item, index) => {
          html += node(keyOf(c.id, s.id, index), 'mb-a', `<span class="mb-thumb" style="${item.thumb ? `background-image:url('${esc(item.thumb)}')` : ''}"></span><span class="mb-label" title="${esc(item.name)}">${esc(adLabel(s, index))}</span>${item.lib ? '' : '<small title="Already in this ad account">acc</small>'}`,
            btn('del', vxIcon('x'), 'Remove this ad'));
        });
      }
      return html;
    }).join('');
  }
  get('tree').addEventListener('click', event => {
    const nodeEl = event.target.closest('.mb-node');
    if (!nodeEl || busy || submitting) return;
    const key = nodeEl.dataset.key, act = event.target.closest('[data-act]')?.dataset.act;
    if (act) return treeAction(act, key);
    if (event.ctrlKey || event.metaKey) return toggleMulti(key);
    if (event.shiftKey && anchor) return rangeMulti(key);
    selectKey(key);
  });
  const sameType = (a, b) => a && b && a[0] === b[0];
  function toggleMulti(key) {
    commit();
    if (!multi.length && sel && sameType(selKey(), key)) multi = [selKey()];
    if (multi.length && !sameType(multi[0], key)) multi = [];
    multi = multi.includes(key) ? multi.filter(item => item !== key) : [...multi, key];
    anchor = key;
    afterMulti();
  }
  function rangeMulti(key) {
    commit();
    if (!sameType(anchor, key)) return selectKey(key);
    const keys = visibleKeys().filter(item => sameType(item, key));
    const [from, to] = [keys.indexOf(anchor), keys.indexOf(key)].sort((a, b) => a - b);
    if (from < 0) return selectKey(key);
    multi = keys.slice(from, to + 1);
    afterMulti();
  }
  function afterMulti() {
    if (multi.length === 1) { const only = multi[0]; multi = []; return selectKey(only); }
    renderTree();
    showLevel(level());
  }
  async function treeAction(act, key) {
    commit();
    const { c: cid, s: sid, a } = parseKey(key);
    const c = findC(cid), s = findS(c, sid);
    if (!c) return;
    if (act === 'fold') { c.folded = !c.folded; saveBuild(); return renderTree(); }
    if (key.startsWith('c:')) {
      if (act === 'add') {
        const last = c.adsets.at(-1);
        const set = { id: uid(), auto: last?.auto ?? true, data: clone(last?.data || pick(defaults, [...ADSET_KEYS, ...BUDGET_KEYS])), media: [] };
        c.adsets.push(set);
        rename(c);
        saveBuild();
        return selectKey(keyOf(c.id, set.id));
      }
      if (act === 'dup') {
        const copy = { ...clone(c), id: uid(), folded: false };
        copy.adsets = copy.adsets.map(set => ({ ...set, id: uid() }));
        if (!copy.auto) copy.data.name = c.data.name + ' copy';
        build.campaigns.splice(build.campaigns.indexOf(c) + 1, 0, copy);
        rename(copy);
        saveBuild();
        return selectKey(keyOf(copy.id));
      }
      if (act === 'del') {
        if (!await confirmDialog({ title: 'Remove this campaign from the builder?', rows: [['Campaign', `<b>${esc(c.data.name || 'Untitled')}</b>`], ['Ad sets', c.adsets.length]], intro: 'Nothing on Meta changes. Only the draft is removed.', confirmText: 'Remove', tone: 'danger' })) return;
        return removeCampaigns([c]);
      }
    }
    if (key.startsWith('s:') && s) {
      if (act === 'dup') {
        const copy = { ...clone(s), id: uid() };
        c.adsets.splice(c.adsets.indexOf(s) + 1, 0, copy);
        rename(c);
        saveBuild();
        return selectKey(keyOf(c.id, copy.id));
      }
      if (act === 'del') return removeAdsets([[c, s]]);
    }
    if (key.startsWith('a:') && s && act === 'del') return removeAds([[c, s, a]]);
  }
  function removeCampaigns(list) {
    build.campaigns = build.campaigns.filter(c => !list.includes(c));
    for (const c of list) { delete issues[c.id]; checked.delete(c.id); }
    multi = [];
    sel = build.campaigns.length ? { c: build.campaigns[0].id, s: null, a: null } : null;
    saveBuild();
    loadNode();
  }
  function removeAdsets(pairs) {
    const blocked = pairs.filter(([c]) => c.adsets.filter(s => !pairs.some(([, other]) => other === s)).length < 1);
    if (blocked.length) return say('A campaign needs at least one ad set. Remove the campaign instead.');
    for (const [c, s] of pairs) { c.adsets = c.adsets.filter(item => item !== s); rename(c); }
    multi = [];
    const c = pairs[0][0];
    sel = { c: c.id, s: c.adsets[0].id, a: null };
    saveBuild();
    loadNode();
  }
  function removeAds(list) {
    // Highest index first, so the other indexes stay valid.
    for (const [c, s, index] of list.sort((x, y) => y[2] - x[2])) { s.media.splice(index, 1); rename(c); }
    const [c, s] = list[0];
    multi = [];
    sel = { c: c.id, s: s.id, a: null };
    saveBuild();
    loadNode();
  }
  // Moves a campaign to another ad account: files only in the old account are dropped (library files follow),
  // and account-bound choices (thumbnail image, reused creative) are cleared.
  function retarget(c, account) {
    let dropped = 0;
    c.account = account.id;
    c.accountName = account.name || account.id;
    c.currency = account.currency || c.currency;
    for (const s of c.adsets) {
      const keep = s.media.filter(item => item.lib || item.account === account.id);
      dropped += s.media.length - keep.length;
      s.media = keep;
      s.data.thumbnailHash = '';
      if (s.data.media === 'existing') s.data.creativeId = '';
    }
    rename(c);
    return dropped;
  }
  function moveCampaign(c, id) {
    commit();
    const account = accounts.find(item => item.id === id);
    if (!account) return;
    const before = c.currency, dropped = retarget(c, account);
    delete issues[c.id];
    checked.delete(c.id);
    saveBuild();
    loadNode();
    say(`Moved “${c.data.name}” to ${account.name || id}.` + (dropped ? ` ${dropped} file${dropped === 1 ? '' : 's'} only in the old account ${dropped === 1 ? 'was' : 'were'} removed.` : '') + (before !== c.currency ? ` Budget is now in ${c.currency}: check it.` : ''));
  }
  function addCampaign() {
    commit();
    const c = blankCampaign();
    build.campaigns.push(c);
    rename(c);
    sel = { c: c.id, s: null, a: null };
    multi = [];
    saveBuild();
    loadNode().then(() => field('appId').value ? field('name').focus() : get('app-pick').focus());
  }
  get('add-campaign').onclick = () => { if (!current()) return message('Select a Meta ad account first.', true, 'create-result'); addCampaign(); };
  get('node-add-adset').onclick = () => selC() && treeAction('add', keyOf(selC().id));
  get('node-dup').onclick = () => sel && treeAction('dup', level() === 'campaign' ? keyOf(sel.c) : keyOf(sel.c, sel.s));
  get('node-delete').onclick = () => sel && treeAction('del', level() === 'campaign' ? keyOf(sel.c) : keyOf(sel.c, sel.s));
  get('level-tabs').onclick = event => {
    const go = event.target.closest('button')?.dataset.go, c = selC();
    if (!go || !c) return;
    const s = selS() || c.adsets[0];
    selectKey(go === 'campaign' ? keyOf(c.id) : keyOf(c.id, s.id), go);
  };
  get('clear-tree').onclick = async () => {
    if (!await confirmDialog({ title: 'Clear the builder?', intro: `Removes all ${build.campaigns.length} draft campaign(s) from this browser. Nothing on Meta changes.`, confirmText: 'Clear all', tone: 'danger' })) return;
    removeCampaigns([...build.campaigns]);
  };
  // --- auto names ---------------------------------------------------------------------------------------------
  get('auto-name').onchange = () => {
    const c = selC();
    if (!c) return;
    commit();
    c.auto = get('auto-name').checked;
    rename(c);
    field('name').value = c.data.name;
    saveBuild(); renderTree(); showLevel(level());
  };
  get('auto-adset').onchange = () => {
    const c = selC(), s = selS();
    if (!s) return;
    commit();
    s.auto = get('auto-adset').checked;
    rename(c);
    field('adsetName').value = s.data.adsetName;
    saveBuild(); renderTree(); showLevel(level());
  };
  for (const [id, kind, input] of [['name-pattern', 'campaign', 'name'], ['adset-pattern', 'adset', 'adsetName']]) {
    get(id).onchange = () => {
      patterns[kind] = get(id).value.trim() || (kind === 'campaign' ? '{app}_{geo}_{goal}_{date}' : '{geo}_{age}_{gender}');
      localStorage.setItem(PATTERN_KEY, JSON.stringify(patterns));
      commit();
      for (const c of build.campaigns) rename(c);
      const c = selC();
      if (c) field(input).value = kind === 'campaign' ? c.data.name : selS()?.data.adsetName || '';
      saveBuild(); renderTree();
    };
  }
  // --- one ad ---------------------------------------------------------------------------------------------------
  function showAd() {
    const s = selS(), item = s?.media[sel.a];
    if (!item) return;
    get('ad-thumb').style.backgroundImage = item.thumb ? `url('${item.thumb.replace(/'/g, '%27')}')` : '';
    get('ad-thumb').innerHTML = item.thumb ? '' : vxIcon(s.data.media === 'image' ? 'image' : 'play');
    get('ad-file').textContent = item.name || 'Media file';
    get('ad-source').textContent = item.lib ? 'Team library · copied into the ad account when the campaign is created' : 'Already in this ad account · ' + item.metaId;
    get('ad-name').value = item.adName || '';
    get('ad-name').placeholder = s.data.adName ? `Blank = ${s.data.adName}` : `Blank = ${item.name}`;
  }
  get('ad-name').oninput = () => {
    const s = selS(), item = s?.media[sel?.a];
    if (!item) return;
    item.adName = get('ad-name').value.trim();
    saveBuild();
    renderTree();
  };
  get('ad-remove').onclick = () => { const c = selC(), s = selS(); if (s && sel.a != null) removeAds([[c, s, sel.a]]); };
  get('ad-adset').onclick = () => { const c = selC(); if (c && sel.s) selectKey(keyOf(c.id, sel.s)); };
  // --- several at once ----------------------------------------------------------------------------------------
  function bulkTargets() {
    const type = multi[0]?.[0];
    const parsed = multi.map(parseKey);
    if (type === 'c') { const list = parsed.map(item => findC(item.c)).filter(Boolean); return { type, campaigns: list, adsets: list.flatMap(c => c.adsets.map(s => [c, s])) }; }
    if (type === 's') return { type, campaigns: [], adsets: parsed.map(item => { const c = findC(item.c); return [c, findS(c, item.s)]; }).filter(([c, s]) => c && s) };
    return { type, campaigns: [], adsets: [], ads: parsed.map(item => { const c = findC(item.c), s = findS(c, item.s); return [c, s, item.a]; }).filter(([, s, a]) => s?.media[a]) };
  }
  function setupBulk() {
    const { type, campaigns, adsets } = bulkTargets();
    get('bulk-title').textContent = `Edit ${multi.length} ${type === 'c' ? 'campaigns' : type === 's' ? 'ad sets' : 'ads'} together`;
    const onlyAds = type === 'a';
    for (const input of get('bulk').querySelectorAll('.meta-grid label')) input.hidden = onlyAds;
    get('bulk-apply').hidden = onlyAds;
    get('bulk-dup').hidden = onlyAds;
    get('bulk-note').textContent = onlyAds ? 'Selected ads can be removed together.' : `Fill only what should change; empty fields keep each item's own value. Applies to ${adsets.length} ad set${adsets.length === 1 ? '' : 's'}${type === 'c' ? ` in ${campaigns.length} campaigns` : ''}.`;
    const cbo = campaigns.filter(c => c.data.budgetLevel === 'campaign').length, abo = adsets.filter(([c]) => c.data.budgetLevel !== 'campaign').length;
    get('bulk-budget-note').textContent = [cbo && `${cbo} campaign budget${cbo === 1 ? '' : 's'}`, abo && `${abo} ad set budget${abo === 1 ? '' : 's'}`].filter(Boolean).join(' + ');
    for (const input of get('bulk').querySelectorAll('input')) input.value = '';
    get('bulk-gender').value = 'keep';
  }
  get('bulk-apply').onclick = () => {
    const { campaigns, adsets } = bulkTargets();
    const value = id => get(id).value.trim();
    try {
      const budget = value('bulk-budget'), list = value('bulk-countries'), excluded = value('bulk-excluded');
      if (budget && !/^\d+(?:[.,]\d+)?$/.test(budget)) throw new Error('Enter the budget as a number, e.g. 20.');
      for (const codes of [list, excluded]) if (codes && countries(codes).some(code => !/^[A-Z]{2}$/.test(code))) throw new Error('Use two-letter country codes such as VN, US, or GB.');
      const min = value('bulk-agemin'), max = value('bulk-agemax');
      for (const age of [min, max]) if (age && !(Number(age) >= 18 && Number(age) <= 65)) throw new Error('Ages go from 18 to 65.');
      const touched = new Set([...campaigns, ...adsets.map(([c]) => c)]);
      for (const c of campaigns) {
        if (budget && c.data.budgetLevel === 'campaign') c.data.budget = budget.replace(',', '.');
        if (value('bulk-suffix') && !c.auto) c.data.name += value('bulk-suffix');
      }
      for (const [c, s] of adsets) {
        if (budget && c.data.budgetLevel !== 'campaign') s.data.budget = budget.replace(',', '.');
        if (list) s.data.countries = countries(list).join(', ');
        if (excluded) s.data.excludedCountries = countries(excluded).join(', ');
        if (min) s.data.ageMin = min;
        if (max) s.data.ageMax = max;
        if (get('bulk-gender').value !== 'keep') s.data.gender = get('bulk-gender').value;
        if (value('bulk-start')) s.data.start = value('bulk-start');
        if (value('bulk-message')) s.data.message = value('bulk-message');
        if (value('bulk-suffix') && !campaigns.length && !s.auto) s.data.adsetName = (s.data.adsetName || c.data.name) + value('bulk-suffix');
      }
      for (const c of touched) { rename(c); delete issues[c.id]; checked.delete(c.id); }
      saveBuild();
      renderTree();
      setupBulk();
      say(`Updated ${adsets.length} ad set${adsets.length === 1 ? '' : 's'}${campaigns.length ? ` in ${campaigns.length} campaigns` : ''}.`);
    } catch (error) { say(error.message); }
  };
  get('bulk-dup').onclick = () => {
    const { type, campaigns, adsets } = bulkTargets();
    if (type === 'c') for (const c of [...campaigns].reverse()) {
      const copy = { ...clone(c), id: uid() };
      copy.adsets = copy.adsets.map(set => ({ ...set, id: uid() }));
      if (!copy.auto) copy.data.name += ' copy';
      build.campaigns.splice(build.campaigns.indexOf(c) + 1, 0, copy);
      rename(copy);
    }
    if (type === 's') for (const [c, s] of [...adsets].reverse()) { c.adsets.splice(c.adsets.indexOf(s) + 1, 0, { ...clone(s), id: uid() }); rename(c); }
    multi = [];
    saveBuild();
    renderTree();
    showLevel(level());
    say(`Duplicated ${type === 'c' ? campaigns.length + ' campaigns' : adsets.length + ' ad sets'}.`);
  };
  get('bulk-delete').onclick = async () => {
    const { type, campaigns, adsets, ads } = bulkTargets();
    const what = type === 'c' ? `${campaigns.length} campaigns` : type === 's' ? `${adsets.length} ad sets` : `${ads.length} ads`;
    if (!await confirmDialog({ title: `Remove ${what} from the builder?`, intro: 'Nothing on Meta changes. Only the drafts are removed.', confirmText: 'Remove', tone: 'danger' })) return;
    if (type === 'c') removeCampaigns(campaigns);
    else if (type === 's') removeAdsets(adsets);
    else removeAds(ads);
  };
  get('bulk-cancel').onclick = () => { multi = []; renderTree(); loadNode(); };
  // --- copy into other ad accounts --------------------------------------------------------------------------------
  function askDialog({ title, intro = '', body = '', confirmText = 'OK', read }) {
    return new Promise(resolve => {
      const d = document.createElement('dialog');
      d.className = 'vx-dialog';
      d.innerHTML = `<form method="dialog"><h3>${esc(title)}</h3>${intro ? `<p class="vx-intro">${intro}</p>` : ''}${body}<footer><button class="btn" type="button" data-cancel>Cancel</button><button class="btn vx-tone-primary" value="ok">${esc(confirmText)}</button></footer></form>`;
      document.body.append(d);
      let value = null;
      d.querySelector('[data-cancel]').onclick = () => d.close('cancel');
      d.querySelector('button[value=ok]').addEventListener('click', () => { value = read(d); });
      d.addEventListener('close', () => { resolve(d.returnValue === 'ok' ? value : null); d.remove(); });
      d.addEventListener('click', event => { if (event.target === d) d.close('cancel'); });
      d.showModal();
      d.querySelector('input')?.focus();
    });
  }
  get('copy-accounts').onclick = async () => {
    commit();
    const sources = multi[0]?.[0] === 'c' ? bulkTargets().campaigns : selC() ? [selC()] : [];
    if (!sources.length) return say('Select a campaign first.');
    const own = new Set(sources.map(c => c.account));
    const options = accounts.filter(item => !accountOff(item) && !(sources.length === 1 && own.has(item.id)));
    const body = `<label class="mb-dialog-input">Find<input type="search" data-find placeholder="Account name or ID"></label><div class="mb-accounts">${options.map(item => `<label><input type="checkbox" value="${esc(item.id)}"> ${esc(item.name || item.id)}<small>${esc(item.id.slice(4))} · ${esc(item.currency || '')}</small></label>`).join('')}</div>`;
    const pending = askDialog({ title: `Copy ${sources.length === 1 ? '“' + sources[0].data.name + '”' : sources.length + ' campaigns'} to other ad accounts`, intro: 'One copy per account, with the same settings and library media. Each copy is checked with Meta right after: app, Page and account status.', body, confirmText: 'Copy',
      read: d => [...d.querySelectorAll('.mb-accounts input:checked')].map(box => box.value) });
    const d = document.querySelector('dialog.vx-dialog:last-of-type');
    d.querySelector('[data-find]').oninput = event => { const q = event.target.value.trim().toLowerCase(); for (const label of d.querySelectorAll('.mb-accounts label')) label.hidden = Boolean(q) && !label.textContent.toLowerCase().includes(q); };
    const chosen = await pending;
    if (!chosen?.length) return;
    const made = [];
    let dropped = 0;
    for (const c of sources) for (const id of chosen) {
      if (id === c.account) continue;
      const copy = { ...clone(c), id: uid(), folded: true };
      copy.adsets = copy.adsets.map(set => ({ ...set, id: uid() }));
      dropped += retarget(copy, accounts.find(item => item.id === id));
      build.campaigns.splice(build.campaigns.indexOf(c) + 1 + made.filter(item => item.source === c).length, 0, copy);
      made.push(Object.assign(copy, { source: c }));
    }
    for (const copy of made) delete copy.source;
    saveBuild();
    renderTree();
    say(`Made ${made.length} cop${made.length === 1 ? 'y' : 'ies'}.` + (dropped ? ` ${dropped} file${dropped === 1 ? '' : 's'} only in the source account could not follow.` : '') + ' Checking them with Meta…');
    checkCampaigns(made);
  };
  // --- check and submit -----------------------------------------------------------------------------------------
  function amountFor(value, currency) {
    const places = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
    const parts = /^(\d+)(?:[.,](\d+))?$/.exec(String(value || '').trim());
    if (!parts || (parts[2]?.length || 0) > places) throw new Error('Enter a valid budget in ' + currency + '.');
    const amount = Number(parts[1] + (parts[2] || '').padEnd(places, '0'));
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Enter a positive budget in ' + currency + '.');
    return String(amount);
  }
  function toInput(m, currency) {
    const input = { ...m };
    input.budget = amountFor(m.budget, currency);
    if (m.bidStrategy === 'LOWEST_COST_WITH_BID_CAP') input.bid = amountFor(m.bid, currency); else delete input.bid;
    if (m.bidStrategy === 'LOWEST_COST_WITH_MIN_ROAS') {
      input.targetRoas = Number(m.targetRoas);
      if (!(input.targetRoas >= 0.1 && input.targetRoas <= 100)) throw new Error('Enter a minimum ROAS between 0.1x and 100x.');
    } else delete input.targetRoas;
    input.countries = countries(String(m.countries || ''));
    input.excludedCountries = countries(String(m.excludedCountries || ''));
    if ([...input.countries, ...input.excludedCountries].some(code => !/^[A-Z]{2}$/.test(code))) throw new Error('Use two-letter country codes such as VN, US, or GB.');
    input.placements = m.placementMode === 'manual' ? [].concat(m.placements || []) : [];
    if (m.placementMode === 'manual' && !input.placements.length) throw new Error('Select at least one manual placement.');
    input.categories = [].concat(m.categories || []);
    input.locales = [].concat(m.locales || []).map(Number);
    input.advantageAudience = m.advantageAudience === 'yes';
    input.ageMin = Number(m.ageMin);
    input.ageMax = Number(m.ageMax);
    if (!(input.ageMin >= 18 && input.ageMax <= 65 && input.ageMin <= input.ageMax)) throw new Error('Choose an age range between 18 and 65.');
    input.start = iso(m.start);
    input.end = iso(m.end);
    if (m.budgetType === 'lifetime_budget' && !input.end) throw new Error('Lifetime budget needs an end time.');
    if (input.end && Date.parse(input.end) <= Math.max(Date.now(), Date.parse(input.start) || 0)) throw new Error('End time must be in the future and after the start.');
    delete input.placementMode;
    return input;
  }
  function localIssues(c) {
    const out = [];
    if (!c.account) out.push('Choose an ad account.');
    if (!String(c.data.name || '').trim()) out.push('The campaign has no name.');
    if (!/^\d{5,32}$/.test(String(c.data.appId || ''))) out.push('Choose the app (Meta App ID).');
    try { const url = new URL(c.data.storeUrl); if (url.origin !== 'https://play.google.com' || !url.searchParams.get('id')) throw new Error(); } catch { out.push('Enter the Google Play link of the app.'); }
    c.adsets.forEach((s, index) => {
      const m = merged(c, s), label = c.adsets.length > 1 ? `Ad set ${index + 1}: ` : '';
      try { toInput(m, c.currency); } catch (error) { out.push(label + error.message); }
      if (m.media === 'existing') { if (!m.creativeId) out.push(label + 'Choose the creative to reuse.'); return; }
      if (!s.media.length) out.push(label + `Choose at least one ${m.media === 'image' ? 'image' : 'video'}.`);
      if (s.media.length > MEDIA_LIMIT) out.push(label + `Up to ${MEDIA_LIMIT} files per ad set.`);
      if (!m.pageId) out.push(label + 'Choose a Facebook Page.');
      else if (pageBlocked(m.pageId)) out.push(label + `Page ${pageBlocked(m.pageId).name || m.pageId} is assigned to ${pageBlocked(m.pageId).owner_name}. Pick another Page.`);
      if (!String(m.message || '').trim()) out.push(label + 'Write the primary text.');
    });
    return out;
  }
  const payload = c => ({
    key: c.id, account: c.account, draft: { ...c, folded: false },
    adsets: c.adsets.map(s => ({ input: toInput(merged(c, s), c.currency), media: s.data.media === 'existing' ? [] : s.media.map(({ lib, metaId, account, name, adName }) => ({ lib, metaId, account, name, adName: adName || '' })) }))
  });
  let submitting = false;
  function setSubmitting(state, label = '') {
    submitting = state;
    renderTree();
    if (state && label) get('build-submit').textContent = label;
  }
  async function sendJobs(list, dryRun) {
    const response = await fetch('/api/meta-jobs/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dryRun, campaigns: list.map(payload) }) });
    const data = await response.json().catch(() => ({}));
    if (data.results) for (const result of data.results) {
      if (result.ok) { delete issues[result.key]; if (dryRun) checked.add(result.key); }
      else { issues[result.key] = result.issues; checked.delete(result.key); }
    }
    if (!response.ok && !data.results) throw new Error(data.error || 'The server did not accept these campaigns.');
    return { ok: response.ok && data.ok !== false, data };
  }
  function markLocal(list) {
    let bad = 0;
    for (const c of list) {
      const found = localIssues(c);
      if (found.length) { issues[c.id] = found; checked.delete(c.id); bad++; } else delete issues[c.id];
    }
    return bad;
  }
  async function checkCampaigns(list) {
    if (!list.length || submitting) return;
    commit();
    const bad = markLocal(list);
    const ready = list.filter(c => !issues[c.id]);
    setSubmitting(true, 'Checking…');
    message(`Checking ${list.length} campaign${list.length === 1 ? '' : 's'} with Meta…`, false, 'create-result');
    try {
      const sent = ready.length ? await sendJobs(ready, true) : null;
      const failed = list.filter(c => issues[c.id]).length;
      const busy = (sent?.data.results || []).filter(result => result.busy?.length).length;
      if (!failed && busy) return message(`Meta is rate-limiting ${busy === 1 ? 'the ad account' : busy + ' ad accounts'} right now, so part of the check was skipped. You can still create: the server waits for Meta and creates the campaign${busy === 1 ? '' : 's'} as soon as the limit lifts.`, false, 'create-result');
      message(failed ? `${failed} of ${list.length} campaign${list.length === 1 ? '' : 's'} need${failed === 1 ? 's' : ''} a fix (marked ⚠ in the tree). Click one to see why.` : `All ${list.length} campaign${list.length === 1 ? '' : 's'} passed the check: ad account active, app and Page usable on Meta, settings valid. Nothing was created; Meta checks each item again (validate_only) right before creating it.`, Boolean(failed), 'create-result');
    } catch (error) { message(error.message, true, 'create-result'); }
    finally { setSubmitting(false); showLevel(level()); }
    return bad;
  }
  get('build-check').onclick = () => checkCampaigns(build.campaigns);
  get('build-submit').onclick = async () => {
    commit();
    const list = [...build.campaigns];
    if (!list.length || submitting) return;
    if (markLocal(list)) {
      renderTree(); showLevel(level());
      return message(`${list.filter(c => issues[c.id]).length} campaign(s) need a fix first (marked ⚠). Click one to see why.`, true, 'create-result');
    }
    const adsets = list.reduce((sum, c) => sum + c.adsets.length, 0);
    const ads = list.reduce((sum, c) => sum + c.adsets.reduce((n, s) => n + (s.data.media === 'existing' ? 1 : s.media.length), 0), 0);
    const accountsUsed = [...new Set(list.map(c => c.accountName || c.account))];
    const ok = await confirmDialog({
      title: `Create ${list.length} campaign${list.length === 1 ? '' : 's'}?`,
      rows: [['Campaigns', String(list.length)], ['Ad sets', String(adsets)], ['Ads', String(ads)], ['Ad accounts', esc(accountsUsed.slice(0, 4).join(', ') + (accountsUsed.length > 4 ? ` +${accountsUsed.length - 4}` : ''))]],
      list: { items: list.slice(0, 10).map(c => `<b>${esc(c.data.name)}</b><span>${esc(c.accountName || c.account)} · ${c.adsets.length} ad set${c.adsets.length === 1 ? '' : 's'}</span>`), more: Math.max(0, list.length - 10) },
      intro: 'The server checks each one with Meta, copies the media, waits until Meta has processed the videos, then creates the campaign <b>paused</b>. You can close this tab.',
      confirmText: `Create ${list.length}`, tone: 'primary'
    });
    if (!ok) return;
    setSubmitting(true, 'Sending…');
    try {
      const { ok: accepted, data } = await sendJobs(list, false);
      if (!accepted) {
        const failed = (data.results || []).filter(item => !item.ok).length;
        throw new Error(`${failed} campaign(s) did not pass Meta's checks (marked ⚠). Nothing was created: fix them and create again.`);
      }
      const sent = new Set(data.jobs.map(job => job.key));
      build.campaigns = build.campaigns.filter(c => !sent.has(c.id));
      for (const id of sent) checked.delete(id);
      sel = build.campaigns.length ? { c: build.campaigns[0].id, s: null, a: null } : null;
      multi = [];
      saveBuild();
      say(`${sent.size} campaign${sent.size === 1 ? '' : 's'} sent to the server.`);
      message(`Sent ${sent.size} campaign${sent.size === 1 ? '' : 's'}. Follow them below; each one is created paused as soon as its media is ready.`, false, 'create-result');
      await loadJobs();
      get('jobs-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) { message(error.message, true, 'create-result'); }
    finally { setSubmitting(false); loadNode(); }
  };
  // --- templates ------------------------------------------------------------------------------------------------
  let templates = [];
  async function loadTemplates() {
    try {
      const response = await fetch('/api/meta-jobs/templates', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      templates = data.rows;
    } catch { templates = []; }
    const pickEl = get('template-pick');
    pickEl.innerHTML = `<option value="">${templates.length ? `Templates (${templates.length})…` : 'No templates yet'}</option>`
      + (templates.length ? `<optgroup label="Add a campaign from">${templates.map(item => `<option value="use:${esc(item.id)}">${esc(item.name)}${item.shared ? ' · shared' : ''}${item.mine ? '' : ' · ' + esc(item.owner)}</option>`).join('')}</optgroup>` : '')
      + (templates.some(item => item.mine) ? `<optgroup label="Delete">${templates.filter(item => item.mine).map(item => `<option value="del:${esc(item.id)}">Delete “${esc(item.name)}”</option>`).join('')}</optgroup>` : '');
  }
  get('template-pick').onchange = async () => {
    const [action, id] = get('template-pick').value.split(':');
    get('template-pick').value = '';
    const item = templates.find(entry => entry.id === id);
    if (!item?.data) return;
    if (action === 'del') {
      if (!await confirmDialog({ title: 'Delete this template?', rows: [['Template', `<b>${esc(item.name)}</b>`]], confirmText: 'Delete', tone: 'danger' })) return;
      const response = await fetch('/api/meta-jobs/templates/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
      if (!response.ok) say((await response.json().catch(() => ({}))).error || 'Could not delete the template.');
      return loadTemplates();
    }
    if (!current()) return message('Select a Meta ad account first.', true, 'create-result');
    commit();
    const c = blankCampaign();
    Object.assign(c.data, item.data.campaign || {});
    c.auto = item.data.auto ?? c.auto;
    c.appName = item.data.appName || '';
    c.adsets = (item.data.adsets?.length ? item.data.adsets : [{}]).map(set => ({ id: uid(), auto: set.auto ?? true, data: { ...pick(defaults, [...ADSET_KEYS, ...BUDGET_KEYS]), ...(set.data || {}), thumbnailHash: '', creativeId: '' }, media: [] }));
    build.campaigns.push(c);
    rename(c);
    sel = { c: c.id, s: c.adsets[0].id, a: null };
    multi = [];
    saveBuild();
    await loadNode();
    message(`Added a campaign from template “${item.name}”. Pick the media for each ad set.`, false, 'create-result');
  };
  get('template-save').onclick = async () => {
    commit();
    const c = selC();
    if (!c) return say('Select a campaign first.');
    const body = `<label class="mb-dialog-input">Template name<input data-name maxlength="120" value="${esc(c.data.name)}"></label><label class="mb-dialog-check"><input type="checkbox" data-shared> Share with the whole team</label>`;
    const answer = await askDialog({ title: 'Save as template', intro: `Saves the campaign and its ${c.adsets.length} ad set${c.adsets.length === 1 ? '' : 's'}: settings, audience, text and Page. Media are not saved. A template with the same name is replaced.`, body, confirmText: 'Save template',
      read: d => ({ name: d.querySelector('[data-name]').value.trim(), shared: d.querySelector('[data-shared]').checked }) });
    if (!answer?.name) return;
    const data = { campaign: c.data, auto: c.auto, appName: c.appName, adsets: c.adsets.map(s => ({ auto: s.auto, data: s.data })) };
    const response = await fetch('/api/meta-jobs/templates/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...answer, data }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) return say(result.error || 'Could not save the template.');
    say(result.replaced ? `Template “${answer.name}” updated.` : `Template “${answer.name}” saved.`);
    loadTemplates();
  };
  // --- jobs: what the server is creating --------------------------------------------------------------------------
  let jobs = [], jobsTimer = 0, ticking = false, jobScope = 'mine';
  const openLogs = new Set();
  const JOB_STATE = { queued: 'In line', waiting: 'Waiting', running: 'Working', done: 'Created', failed: 'Failed', canceled: 'Canceled' };
  const when = at => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  async function loadJobs() {
    clearTimeout(jobsTimer);
    if (typeof sessionUser !== 'undefined' && !sessionUser) return;
    try {
      const response = await fetch('/api/meta-jobs/list?scope=' + jobScope, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load the jobs.');
      jobs = data.rows;
      get('jobs-scope').hidden = !data.admin;
      renderJobs();
      if (data.active) { tickLoop(); jobsTimer = setTimeout(loadJobs, 4000); }
    } catch (error) {
      get('jobs-note').textContent = error.message;
      jobsTimer = setTimeout(loadJobs, 20000);
    }
  }
  // While jobs are open this tab moves them along too; the one-minute server tick works when no tab is open.
  async function tickLoop() {
    if (ticking) return;
    ticking = true;
    try {
      for (let round = 0; round < 400 && jobs.some(job => ACTIVE_JOB.includes(job.state)); round++) {
        await fetch('/api/jobs/tick', { method: 'POST' }).catch(() => {});
        await sleep(3);
      }
    } finally { ticking = false; }
  }
  function renderJobs() {
    get('jobs-card').hidden = !jobs.length;
    get('jobs-count').textContent = jobs.length;
    get('jobs-body').innerHTML = jobs.map(job => {
      const ads = job.adsets.reduce((sum, set) => sum + set.ads, 0);
      const link = job.campaign && !job.deleted ? 'https://www.facebook.com/adsmanager/manage/campaigns?' + new URLSearchParams({ act: job.account.slice(4), selected_campaign_ids: job.campaign }) : '';
      const actions = [
        `<button type="button" data-ja="log" aria-expanded="${openLogs.has(job.id)}">Log</button>`,
        ['failed', 'canceled'].includes(job.state) ? '<button type="button" data-ja="retry" title="Continue from the step that stopped">Retry</button>' : '',
        ['queued', 'waiting'].includes(job.state) ? '<button type="button" data-ja="cancel">Cancel</button>' : '',
        link ? `<a class="btn" href="${esc(link)}" target="_blank" rel="noopener noreferrer" title="Open in Ads Manager">↗</a>` : '',
        '<button type="button" data-ja="copy" title="Put an editable copy in the builder">Edit a copy</button>',
        job.campaign && !job.deleted && !ACTIVE_JOB.includes(job.state) ? '<button type="button" data-ja="delete-campaign" class="mj-danger" title="Delete this campaign on Meta">Delete on Meta</button>' : '',
        ACTIVE_JOB.includes(job.state) ? '' : `<button type="button" data-ja="remove" title="Remove from this list" aria-label="Remove from this list">${vxIcon('x')}</button>`
      ].join('');
      return `<tr data-job="${esc(job.id)}"><td class="mj-name">${esc(job.name)}<small>${job.campaign ? 'Campaign ' + esc(job.campaign) : ''}${jobScope === 'all' ? ' · ' + esc(job.created_by) : ''}</small></td>`
        + `<td>${esc(job.account_name || job.account)}<span class="mj-sub">${esc(job.account)}</span></td>`
        + `<td>${ads}<span class="mj-sub">${job.adsets.length} ad set${job.adsets.length === 1 ? '' : 's'}${job.media ? ` · media ${job.media.done}/${job.media.total}` : ''}</span></td>`
        + `<td><span class="mq-state" data-s="${esc(job.state)}">${JOB_STATE[job.state] || esc(job.state)}</span><span class="mq-note">${esc(job.note)}</span></td>`
        + `<td>${when(job.created_at)}</td><td><div class="mq-actions">${actions}</div></td></tr>`
        + (openLogs.has(job.id) ? `<tr class="mj-log" data-log="${esc(job.id)}"><td colspan="6"><ol><li>Loading…</li></ol></td></tr>` : '');
    }).join('');
    for (const id of openLogs) fillLog(id);
  }
  async function fillLog(id) {
    try {
      const response = await fetch('/api/meta-jobs/item?id=' + encodeURIComponent(id), { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      const row = get('jobs-body').querySelector(`tr[data-log="${CSS.escape(id)}"] ol`);
      if (row) row.innerHTML = data.job.log.length ? data.job.log.map(entry => `<li data-ok="${entry.ok}"><time>${new Date(entry.at).toLocaleTimeString()}</time>${esc(entry.message)}</li>`).join('') : '<li>Waiting for the server to start.</li>';
      return data.job;
    } catch (error) { say(error.message || 'Could not load the log.'); }
  }
  get('jobs-body').addEventListener('click', async event => {
    const button = event.target.closest('[data-ja]'), id = button?.closest('tr')?.dataset.job;
    if (!id) return;
    const action = button.dataset.ja, job = jobs.find(item => item.id === id);
    if (action === 'log') { if (openLogs.has(id)) openLogs.delete(id); else openLogs.add(id); return renderJobs(); }
    if (action === 'copy') {
      const response = await fetch('/api/meta-jobs/item?id=' + encodeURIComponent(id), { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      const draft = data.job?.spec?.draft;
      if (!draft) return say(data.error || 'This job has no editable copy.');
      commit();
      const c = { ...clone(draft), id: uid(), folded: false };
      c.adsets = c.adsets.map(set => ({ ...set, id: uid() }));
      if (!c.auto) c.data.name = c.data.name + ' copy';
      build.campaigns.push(c);
      rename(c);
      sel = { c: c.id, s: null, a: null };
      multi = [];
      saveBuild();
      showStudio(true);
      await loadNode();
      get('builder-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return say(`Copied “${job?.name || draft.data.name}” into the builder.`);
    }
    if (action === 'delete-campaign') {
      if (!await confirmDialog({ title: 'Delete this campaign on Meta?', rows: [['Campaign', `<b>${esc(job?.name || '')}</b>`], ['Campaign ID', esc(job?.campaign || '')], ['Ad account', esc(job?.account_name || job?.account || '')]], warn: 'Its ad sets and ads are deleted with it. This cannot be undone.', confirmText: 'Delete on Meta', tone: 'danger' })) return;
      const response = await fetch('/api/meta-jobs/delete-campaign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, campaign: job?.campaign }) });
      const data = await response.json().catch(() => ({}));
      say(response.ok ? `Deleted “${job?.name}” on Meta.` : data.error || 'Could not delete the campaign.');
      if (response.ok && typeof campaignsPanel !== 'undefined') campaignsPanel.stale?.();
      return loadJobs();
    }
    if (action === 'cancel' && !await confirmDialog({ title: 'Cancel this job?', rows: [['Campaign', `<b>${esc(job?.name || '')}</b>`]], intro: 'Nothing more is created for it. What Meta already has stays (check Ads Manager).', confirmText: 'Cancel job', tone: 'danger' })) return;
    const response = await fetch('/api/meta-jobs/' + action, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) say(data.error || 'Could not update the job.');
    if (action === 'remove') openLogs.delete(id);
    loadJobs();
  });
  get('jobs-refresh').onclick = () => loadJobs();
  get('jobs-scope').onchange = () => { jobScope = get('jobs-scope').value; loadJobs(); };
  // The first open after sign-in: this user's drafts, older queue drafts moved into the tree, jobs and templates.
  function builderReady() {
    if (buildFor !== buildKey()) {
      buildFor = buildKey();
      build = { campaigns: [] };
      sel = null;
      try {
        const saved = JSON.parse(localStorage.getItem(buildKey()) || 'null');
        if (Array.isArray(saved?.campaigns)) { build.campaigns = saved.campaigns; sel = saved.sel && findC(saved.sel.c) ? saved.sel : null; }
      } catch {}
      try {
        const old = JSON.parse(localStorage.getItem('vionyx_campaign_queue_v1') || '[]').filter(d => ['draft', 'error'].includes(d.status) && d.form && d.input);
        for (const d of old) {
          const places = new Intl.NumberFormat('en', { style: 'currency', currency: d.currency || 'USD' }).resolvedOptions().maximumFractionDigits;
          const state = { ...defaults, ...d.form, name: d.input.name, countries: (d.input.countries || []).join(', '), budget: String(Number(d.input.budget) / 10 ** places) };
          build.campaigns.push({ id: uid(), account: d.account, accountName: d.accountName, currency: d.currency, auto: false, appName: '',
            data: pick(state, [...CAMPAIGN_KEYS, ...BUDGET_KEYS]),
            adsets: [{ id: uid(), auto: false, data: pick(state, [...ADSET_KEYS, ...BUDGET_KEYS]), media: (d.media || []).map(item => ({ lib: item.lib || '', metaId: item.lib ? '' : item.metaId, account: item.account || d.account, name: item.name })) }] });
        }
        localStorage.removeItem('vionyx_campaign_queue_v1');
        if (old.length) saveBuild();
      } catch {}
      for (const c of build.campaigns) rename(c);
    }
    renderTree();
    loadJobs();
    loadTemplates();
    if (!get('builder-card').hidden) loadNode();
  }
  edit.onsubmit = event => {
    event.preventDefault();
    if (busy || !editing || current()?.id !== editing.account) return;
    const { type, item, account, initial } = editing;
    const value = Object.fromEntries(new FormData(edit));
    const input = { account, type, id: item.id, action: 'edit', requestId: crypto.randomUUID() };
    if (value.name.trim() !== item.name) input.name = value.name;
    try {
      if (!get('edit-budget-label').hidden && value.budget !== initial.budget) {
        const budget = minor(value.budget);
        if (Number(budget) !== (Number(item.daily_budget) || Number(item.lifetime_budget))) input.budget = budget;
      }
      if (type === 'adset') {
        if (!get('edit-countries-label').hidden && value.countries !== initial.countries) input.countries = countries(value.countries);
        if (!get('edit-age-min-label').hidden && (value.ageMin !== initial.ageMin || value.ageMax !== initial.ageMax)) {
          input.ageMin = Number(value.ageMin); input.ageMax = Number(value.ageMax);
          if (input.ageMin < 18 || input.ageMax > 65 || input.ageMin > input.ageMax) throw new Error('Choose a valid age range.');
        }
        if (!get('edit-gender-label').hidden && value.gender !== initial.gender) input.gender = value.gender;
        if (!get('edit-bid-label').hidden && value.bid !== initial.bid) input.bid = minor(value.bid);
        if (!get('edit-start-label').hidden && value.start && value.start !== initial.start) input.start = iso(value.start);
        if (value.end && value.end !== initial.end) input.end = iso(value.end);
      }
      if (type === 'ad' && value.creativeId.trim()) input.creativeId = value.creativeId.trim();
    } catch (error) { return message(error.message, true, 'edit-result'); }
    if (Object.keys(input).length === 5) return message('No fields changed.', false, 'edit-result');
    const changed = Object.keys(input).filter(key => !['account', 'type', 'id', 'action', 'requestId'].includes(key));
    confirmDialog({ title: 'Save changes on Meta?', rows: [[type === 'adset' ? 'Ad set' : type, `<b>${esc(item.name)}</b>`], ['Changes', esc(changed.join(', '))]],
      warn: input.budget && Math.abs(Number(input.budget) - (Number(item.daily_budget) || Number(item.lifetime_budget))) / (Number(item.daily_budget) || Number(item.lifetime_budget) || 1) >= 0.5 ? 'Budget changes by 50% or more. Meta may go back into the learning phase.' : '',
      confirmText: 'Save on Meta', tone: 'primary' }).then(ok => { if (ok) write(async () => {
      const result = await api('update', {}, input);
      message(result.updated ? 'Updated ' + result.updated.name + '.' : 'Meta accepted the change. Refresh to verify the current fields.');
      closeEditor();
      await loadRows();
    }, 'edit-result'); });
  };
  // --- languages (Meta ad locales), listed once per page load ---
  let localesLoaded = false;
  async function loadLocales() {
    if (localesLoaded) return;
    localesLoaded = true;
    try {
      const { rows: list } = await api('locales');
      const common = /^(English|Spanish|Portuguese|French|German|Italian|Arabic|Indonesian|Thai|Vietnamese|Japanese|Korean|Chinese|Hindi|Turkish|Russian|Malay|Filipino|Tagalog)\b/;
      const ordered = [...list.filter(item => /\(All\)/.test(item.name)), ...list.filter(item => !/\(All\)/.test(item.name) && common.test(item.name)), ...list.filter(item => !/\(All\)/.test(item.name) && !common.test(item.name))];
      get('locale-list').replaceChildren(...ordered.map(item => {
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox'; box.name = 'locales'; box.value = String(item.key);
        label.append(box, document.createTextNode(item.name));
        return label;
      }));
      localesReady = true;
      const s = selS() || selC()?.adsets[0];
      if (s && !loadingNode) setLocales(s.data.locales);
    } catch (error) {
      localesLoaded = false;
      get('locale-list').replaceChildren(Object.assign(document.createElement('span'), { className: 'meta-note', textContent: 'Could not load languages: ' + error.message }));
    }
    get('locale-summary').textContent = localeSummary();
  }
  function localeSummary() {
    const names = [...get('locale-list').querySelectorAll('input:checked')].map(box => box.parentElement.textContent);
    return names.length ? names.join(', ') : 'All languages';
  }
  function setLocales(keys) {
    const wanted = new Set((keys || []).map(String));
    for (const box of get('locale-list').querySelectorAll('input')) box.checked = wanted.has(box.value);
    get('locale-summary').textContent = localeSummary();
  }
  function goTo(view) {
    document.querySelector(`.nav button[data-view="${view}"]`)?.click();
  }
  // Opens the builder with a new campaign in the selected ad account (from the Campaigns screen).
  async function create() {
    goTo('meta-campaigns');
    await open();
    showStudio(true, true);
    if (build.campaigns.length) {
      if (!selC()) sel = { c: build.campaigns.at(-1).id, s: null, a: null };
      return loadNode();
    }
    if (!current()) return message('Select a Meta ad account first.', true, 'create-result');
    addCampaign();
  }
  // Copies an existing campaign into the create form: same account, app, goal, budget, audience, languages,
  // page, copy and media (ads keep the source ad names). The UA edits what differs, then creates.
  async function duplicate(account, id) {
    goTo('meta-campaigns');
    await open();
    if (!accounts.some(item => item.id === account)) return message('The Meta token in use cannot reach ad account ' + account + '.', true);
    showStudio(true, true);
    message('Copying the campaign…', false, 'create-result');
    let source;
    try { source = await api('source', { account, id }); } catch (error) { return message(error.message, true, 'create-result'); }
    commit();
    const target = accounts.find(item => item.id === account);
    const c = blankCampaign(target);
    build.campaigns.push(c);
    sel = { c: c.id, s: c.adsets[0].id, a: null };
    multi = [];
    await loadNode();
    loadingNode = true;
    const { campaign, adset } = source;
    const set = adset || {};
    const targeting = set.targeting || {};
    const promoted = set.promoted_object || {};
    const videos = source.ads.filter(ad => ad.video_id), images = source.ads.filter(ad => !ad.video_id && ad.image_hash);
    form.reset();
    libPicked.clear();
    field('media').value = videos.length ? 'video' : images.length ? 'image' : source.ads[0]?.creative ? 'existing' : 'image';
    conditionalFields();
    if (get('account').value !== account) {
      get('account').value = account;
      renderAccounts();
      await setupAccount();
    } else await loadAssets();
    const put = (name, value) => { if (value !== undefined && value !== null && value !== '') field(name).value = String(value); };
    const hasOption = (name, value) => [...field(name).options].some(option => option.value === String(value));
    put('name', campaign.name);
    put('appId', promoted.application_id);
    put('storeUrl', String(promoted.object_store_url || '').replace(/^http:\/\//, 'https://'));
    if (apps.some(app => app.id === String(promoted.application_id))) get('app-pick').value = String(promoted.application_id);
    if (hasOption('goal', set.optimization_goal)) put('goal', set.optimization_goal);
    if (promoted.custom_event_type && hasOption('event', promoted.custom_event_type)) put('event', promoted.custom_event_type);
    const owner = Number(campaign.daily_budget) || Number(campaign.lifetime_budget) ? campaign : set;
    put('budgetLevel', owner === campaign ? 'campaign' : 'adset');
    put('budgetType', Number(owner.lifetime_budget) && !Number(owner.daily_budget) ? 'lifetime_budget' : 'daily_budget');
    const amount = Number(owner.daily_budget) || Number(owner.lifetime_budget);
    if (amount) put('budget', major(amount));
    const strategy = campaign.bid_strategy || set.bid_strategy;
    if (hasOption('bidStrategy', strategy)) put('bidStrategy', strategy);
    if (Number(set.bid_amount)) put('bid', major(set.bid_amount));
    if (set.bid_constraints?.roas_average_floor) put('targetRoas', set.bid_constraints.roas_average_floor / 10000);
    field('countries').value = (targeting.geo_locations?.countries || []).join(', ');
    field('excludedCountries').value = (targeting.excluded_geo_locations?.countries || []).join(', ');
    put('ageMin', targeting.age_min);
    put('ageMax', targeting.age_max);
    field('gender').value = targeting.genders?.length === 1 ? String(targeting.genders[0]) : '';
    field('advantageAudience').value = targeting.targeting_automation?.advantage_audience === 1 ? 'yes' : 'no';
    const platforms = (targeting.publisher_platforms || []).filter(item => hasOption('placements', item));
    field('placementMode').value = platforms.length ? 'manual' : 'auto';
    for (const option of field('placements').options) option.selected = platforms.includes(option.value);
    setLocales(targeting.locales);
    for (const spec of set.attribution_spec || []) {
      if (spec.event_type === 'CLICK_THROUGH' && hasOption('clickWindow', spec.window_days)) put('clickWindow', spec.window_days);
      if (spec.event_type === 'VIEW_THROUGH' && hasOption('viewWindow', spec.window_days)) put('viewWindow', spec.window_days);
    }
    for (const option of field('categories').options) option.selected = (campaign.special_ad_categories || []).includes(option.value);
    const first = source.ads.find(ad => ad.page_id) || source.ads[0] || {};
    if (first.page_id) {
      if (!hasOption('pageId', first.page_id)) field('pageId').add(new Option('Page ' + first.page_id, first.page_id));
      put('pageId', first.page_id);
    }
    put('instagramId', first.instagram_id);
    put('headline', first.headline);
    put('message', first.message);
    put('description', first.description);
    const kind = field('media').value;
    let skipped = 0;
    if (kind === 'existing') {
      if (!hasOption('creativeId', first.creative)) field('creativeId').add(new Option(first.name || first.creative, first.creative));
      put('creativeId', first.creative);
    } else {
      for (const option of mediaSelect().options) option.selected = false;
      const list = (kind === 'video' ? videos : images).slice(0, MEDIA_LIMIT);
      skipped = (kind === 'video' ? videos : images).length - list.length + (kind === 'video' ? images.length : 0);
      for (const ad of list) {
        const value = kind === 'video' ? ad.video_id : ad.image_hash;
        // The option text becomes the new ad's name, so the copy keeps the source ad names.
        let option = [...mediaSelect().options].find(item => item.value === value);
        if (!option) { option = new Option(ad.name, value); mediaSelect().add(option); }
        option.text = ad.name || option.text;
        option.selected = true;
        if (kind === 'video') mediaInfo.set('video:' + value, { ...mediaInfo.get('video:' + value), ...(ad.thumb && { thumb: ad.thumb }), ready: true });
      }
      // Shown for this copy only: the tab the user picks by hand stays the default for later visits.
      mediaSource = 'account';
    }
    conditionalFields();
    loadingNode = false;
    const state = formState();
    Object.assign(c.data, pick(state, [...CAMPAIGN_KEYS, ...BUDGET_KEYS]));
    Object.assign(c.adsets[0].data, pick(state, [...ADSET_KEYS, ...BUDGET_KEYS]));
    c.appName = apps.find(app => app.id === c.data.appId)?.name || '';
    c.adsets[0].media = currentMedia([]);
    saveBuild();
    renderTree();
    showLevel(level());
    message(`Copied “${campaign.name}”. Change the name, countries or media, then create.${skipped ? ` ${skipped} ad${skipped === 1 ? ' was' : 's were'} not copied (only one media type, up to ${MEDIA_LIMIT}).` : ''}${!adset ? ' The source has no ad set: check the audience.' : ''}`, false, 'create-result');
  }
  conditionalFields();
  defaults = formState();
  return { open, create, duplicate, clear: () => { form.reset(); build = { campaigns: [] }; buildFor = null; sel = null; multi = []; clearTimeout(jobsTimer); jobs = []; get('connect').reset(); selectConnectionTab(connectionTabs[0]); conditionalFields(); connection({ connected: false }); } };
})();
