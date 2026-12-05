const metaPanel = (() => {
  const get = id => document.getElementById('meta-' + id);
  const form = get('create');
  const edit = get('editor');
  const dialog = get('editor-dialog');
  const stages = [...form.querySelectorAll('[data-stage]')];
  const stepButtons = [...get('steps').querySelectorAll('button')];
  const field = name => form.elements.namedItem(name);
  const editField = name => edit.elements.namedItem(name);
  let accounts = [], rows = [], trail = [], cursors = [''], next = '', editing = null;
  let readGeneration = 0, assetGeneration = 0, busy = false;
  let stage = 0, reached = 0;
  let loadedAccount = '';
  let apps = [];
  const mediaInfo = new Map();
  let uploading = 0, pushing = 0, pollTimer = 0;
  const libPicked = new Set(), libState = new Map();
  let library = { video: [], image: [] }, libraryError = '';
  let mediaSource = localStorage.getItem('vionyx_media_source') === 'account' ? 'account' : 'library';
  const MEDIA_LIMIT = 20;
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
    get('account').value = id;
    renderAccounts();
    setupAccount();
  }
  function connection(session) {
    const team = Boolean(session.connected && session.shared);
    get('connection-card').hidden = team;
    get('team').hidden = !team;
    get('team').textContent = team ? 'Team Meta · ' + session.name : '';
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
      apps = [];
      get('app-pick').replaceChildren(new Option('Select an ad account first', ''));
      closeEditor();
      showStudio(false);
      message('');
      if (session.team_error) {
        message(session.team_error === 'expired'
          ? 'Token Meta chung của team đã hết hạn hoặc bị thu hồi. Báo admin cập nhật token team; trong lúc chờ có thể dùng token cá nhân bên dưới.'
          : 'Token Meta chung của team thiếu quyền ads_management. Báo admin cấp lại token team; trong lúc chờ có thể dùng token cá nhân bên dưới.', true);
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
      renderQueue();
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
      get('upload-queue').replaceChildren();
      loadedAccount = account?.id || '';
    }
    for (const label of form.querySelectorAll('.meta-currency')) label.textContent = account ? '(' + account.currency + ')' : '';
    const link = get('assets-link');
    link.href = 'https://www.facebook.com/adsmanager/manage/campaigns' + (account ? '?act=' + account.id.slice(4) : '');
    render();
    syncStudioButtons();
    if (!get('builder-card').hidden && stage === 4) renderReview();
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
  async function loadAssets() {
    const generation = ++assetGeneration;
    const account = current()?.id;
    if (!account) return;
    const mode = field('media').value;
    const tasks = mode === 'existing'
      ? [['creativeId', 'assets', 'existing', 'id', 'name', 'Select a creative']]
      : [['pageId', 'pages', '', 'id', 'name', 'Select a Page'], [mode === 'video' ? 'thumbnailHash' : 'imageHash', 'assets', 'image', 'hash', 'name', mode === 'video' ? 'Auto · each video uses its own Meta thumbnail' : 'Images']];
    if (mode === 'video') tasks.push(['videoId', 'assets', 'video', 'id', 'title', 'Videos']);
    const results = await Promise.allSettled(tasks.map(task => collect(task[1], { account, type: task[2] })));
    if (generation !== assetGeneration || current()?.id !== account) return;
    results.forEach((result, index) => {
      const [key, , kind, id, name, placeholder] = tasks[index];
      const items = result.status === 'fulfilled' ? result.value : [];
      if (key === 'imageHash' || key === 'videoId') {
        for (const item of items) mediaInfo.set(kind + ':' + item[id], { ...mediaInfo.get(kind + ':' + item[id]), ...item });
      }
      optionList(field(key), items, id, name,
        result.status === 'fulfilled' && !items.length && key !== 'thumbnailHash' ? 'No assets returned' : placeholder);
    });
    renderMedia();
    pollVideos(true);
    loadLibrary();
    const failure = results.find(item => item.status === 'rejected');
    if (failure) message('Could not load all Meta assets. ' + failure.reason.message, true, 'create-result');
  }
  async function loadRows() {
    const account = current()?.id;
    if (!account) return;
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
    for (const item of rows) {
      if (search && !`${item.name} ${item.id}`.toLowerCase().includes(search)) continue;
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
        trail.push({ id: item.id, name: item.name, type });
        navigation();
      }));
      buttons.append(button('Edit', () => beginEdit(type, item)));
      if (['ACTIVE', 'PAUSED'].includes(item.status)) {
        const active = item.status === 'ACTIVE';
        buttons.append(button(active ? 'Off' : 'On', () => toggle(type, item, active)));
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
    renderMedia();
  }
  function syncStudioButtons() {
    get('new').disabled = busy || !current();
    get('refresh').disabled = busy || !current();
    for (const item of stepButtons) item.disabled = busy || Number(item.dataset.step) > reached;
    get('stage-next').disabled = busy || !current();
    get('stage-submit').disabled = busy || !current();
  }
  function showStudio(builder, focus = false) {
    get('builder-card').hidden = !builder;
    get('manager').hidden = builder;
    get('manager-return').hidden = !builder;
    get('refresh').hidden = builder;
    get('new').hidden = builder;
    get('search').hidden = builder;
    get('status-filter').hidden = builder;
    get('studio-heading').textContent = builder ? 'Create app campaign' : 'Campaign manager';
    get('studio-description').textContent = builder
      ? 'Set up Android App Promotion in the selected ad account.'
      : 'Find and manage campaigns, ad sets and ads in the selected account.';
    if (builder) showStage(stage, false);
    if (focus) get('studio-heading').focus();
    syncStudioButtons();
  }
  function renderReview() {
    const review = get('review');
    const selected = key => field(key).selectedOptions[0]?.textContent.trim() || '—';
    const label = new Intl.NumberFormat('en', { style: 'currency', currency: currency() });
    let budget = '—';
    try { budget = label.format(major(minor(field('budget').value))); } catch {}
    const names = [
      ['Ad account', current()?.name],
      ['Campaign', field('name').value],
      ['Meta App ID', field('appId').value],
      ['Performance goal', selected('goal') + (['OFFSITE_CONVERSIONS', 'VALUE'].includes(field('goal').value) ? ' · ' + selected('event') : '') + (field('bidStrategy').value === 'LOWEST_COST_WITH_MIN_ROAS' ? ' · minimum ' + field('targetRoas').value + 'x ROAS' : '')],
      ['Budget', budget + ' · ' + selected('budgetLevel') + ' · ' + selected('budgetType')],
      ['Bid strategy', selected('bidStrategy')],
      ['Schedule', [field('start').value || 'Starts when eligible', field('end').value].filter(Boolean).join(' → ').replaceAll('T', ' ')],
      ['Countries', (countries(field('countries').value).length ? countries(field('countries').value).join(', ') : 'Worldwide') + ' · exclude ' + (countries(field('excludedCountries').value).join(', ') || 'none')],
      ['Audience', `${field('ageMin').value}–${field('ageMax').value} · ${selected('gender')} · ${selected('advantageAudience')}`],
      ['Languages', localeSummary()],
      ['Placements', field('placementMode').value === 'auto' ? 'Automatic' : [...field('placements').selectedOptions].map(option => option.textContent).join(', ')],
      ['Creatives / ads', field('media').value === 'existing' ? '1 existing creative' : (field('media').value === 'video' ? field('videoId').selectedOptions.length : field('imageHash').selectedOptions.length) + ' selected asset(s) → matching ads'],
      ['Initial status', 'Paused']
    ];
    review.replaceChildren(...names.map(([name, value]) => {
      const group = document.createElement('div');
      const term = document.createElement('dt'), detail = document.createElement('dd');
      term.textContent = name; detail.textContent = value || '—'; group.append(term, detail);
      return group;
    }));
  }
  function showStage(index, focus = true) {
    stage = index;
    stages.forEach((section, i) => { section.hidden = i !== stage; });
    stepButtons.forEach((button, i) => {
      if (i === stage) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      button.dataset.complete = String(i < reached);
    });
    get('stage-back').hidden = stage === 0;
    get('stage-next').hidden = stage === stages.length - 1;
    get('stage-submit').hidden = stage !== stages.length - 1;
    get('stage-queue').hidden = stage !== stages.length - 1;
    if (stage === stages.length - 1) renderReview();
    if (focus) stages[stage].querySelector('legend').focus();
    syncStudioButtons();
  }
  function checkStage(index) {
    showStage(index, false);
    const invalid = [...stages[index].querySelectorAll('input, select, textarea')]
      .find(control => !control.closest('label[hidden]') && !control.checkValidity());
    if (invalid) { invalid.reportValidity(); return false; }
    let error = '';
    try {
      if (index === 0) {
        const url = new URL(field('storeUrl').value);
        if (url.origin !== 'https://play.google.com' || url.pathname !== '/store/apps/details' || !url.searchParams.get('id')) {
          throw new Error('Enter the Google Play details link for your Android app.');
        }
      }
      if (index === 1) {
        minor(field('budget').value);
        if (field('bid').required) minor(field('bid').value);
        const start = field('start').value, end = field('end').value;
        if (end && Date.parse(end) <= Math.max(Date.now(), Date.parse(start) || 0)) throw new Error('End time must be in the future and after the start.');
      }
      if (index === 3 && field('media').value !== 'existing') {
        // Files still copying into the account or processing on Meta are fine: the queue waits for them.
        if (uploading) throw new Error('Wait for the uploads from this computer to finish.');
        if (!chosenTotal()) throw new Error(mediaKind() === 'video' ? 'Select at least one video.' : 'Select at least one image.');
        if (chosenTotal() > MEDIA_LIMIT) throw new Error(`Select up to ${MEDIA_LIMIT} per campaign.`);
      }
      if (index === 2) {
        const selected = countries(field('countries').value), excluded = countries(field('excludedCountries').value);
        if (selected.length > 70 || selected.some(code => !/^[A-Z]{2}$/.test(code)) || excluded.length > 70 || excluded.some(code => !/^[A-Z]{2}$/.test(code))) throw new Error('Use two-letter country codes such as VN, US, or GB.');
        if (Number(field('ageMin').value) > Number(field('ageMax').value)) throw new Error('Maximum age must be at least the minimum age.');
        if (field('placementMode').value === 'manual' && !field('placements').selectedOptions.length) throw new Error('Select at least one placement.');
      }
    } catch (problem) { error = problem.message; }
    message(error, Boolean(error), 'create-result');
    return !error;
  }
  function nextStage() {
    if (busy || !current() || stage >= stages.length - 1 || !checkStage(stage)) return;
    reached = Math.max(reached, stage + 1);
    showStage(stage + 1);
  }
  get('connect').onsubmit = event => {
    event.preventDefault();
    const token = get('token').value.trim();
    get('token').value = '';
    write(async () => { await api('connect', {}, { token }); await open(); });
  };
  get('disconnect').onclick = () => write(async () => {
    await api('disconnect', {}, {});
    form.reset();
    stage = reached = 0;
    conditionalFields();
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
  get('search').oninput = () => render();
  get('status-filter').onchange = () => render();
  get('refresh').onclick = () => loadRows();
  get('new').onclick = () => showStudio(true, true);
  get('manager-return').onclick = () => goTo('campaigns');
  // After creating: keep every field and start the next campaign from this one, or go back to the list.
  get('again').onclick = () => {
    get('created').hidden = true;
    showStage(0);
    field('name').focus();
    field('name').select();
  };
  get('to-list').onclick = () => {
    get('created').hidden = true;
    form.reset();
    stage = reached = 0;
    conditionalFields();
    goTo('campaigns');
  };
  form.addEventListener('input', () => { get('created').hidden = true; });
  get('locale-search').oninput = () => {
    const query = get('locale-search').value.trim().toLowerCase();
    for (const label of get('locale-list').querySelectorAll('label')) label.hidden = Boolean(query) && !label.textContent.toLowerCase().includes(query);
  };
  get('locale-list').onchange = () => { get('locale-summary').textContent = localeSummary(); };
  get('locale-clear').onclick = () => {
    for (const box of get('locale-list').querySelectorAll('input')) box.checked = false;
    get('locale-summary').textContent = localeSummary();
  };
  get('stage-next').onclick = nextStage;
  get('stage-back').onclick = () => { message('', false, 'create-result'); showStage(stage - 1); };
  stepButtons.forEach(item => {
    item.onclick = () => {
      const next = Number(item.dataset.step);
      if (next > stage && !checkStage(stage)) return;
      message('', false, 'create-result');
      showStage(next);
    };
  });
  get('load-assets').onclick = () => loadAssets();
  const mediaKind = () => field('media').value === 'video' ? 'video' : 'image';
  const mediaSelect = () => field(mediaKind() === 'video' ? 'videoId' : 'imageHash');
  const mediaChosen = () => [...mediaSelect().selectedOptions].filter(option => option.value);
  const clock = seconds => seconds ? Math.floor(seconds / 60) + ':' + String(Math.round(seconds % 60)).padStart(2, '0') : '';
  const megabytes = bytes => bytes >= 1073741824 ? (bytes / 1073741824).toFixed(2) + ' GB' : Math.max(0.1, bytes / 1048576).toFixed(1) + ' MB';
  const libRows = () => library[mediaKind()] || [];
  const libKey = id => mediaKind() + ':' + id;
  // Library items picked but not yet copied into this ad account still count toward the ad total.
  const pendingPicks = () => libRows().filter(row => libPicked.has(libKey(row.id)) && !row.meta_id).length;
  const chosenTotal = () => mediaChosen().length + pendingPicks();
  function mediaCount() {
    const kind = mediaKind(), chosen = mediaChosen(), total = chosenTotal();
    const waiting = kind === 'video' ? chosen.filter(option => !mediaInfo.get('video:' + option.value)?.ready).length : 0;
    const copying = pendingPicks();
    get('media-count').textContent = `${total} selected · ${total} ad${total === 1 ? '' : 's'}` + (copying ? ` · ${copying} copying to this account` : '') + (waiting ? ` · ${waiting} processing` : '') + (total > MEDIA_LIMIT ? ` · max ${MEDIA_LIMIT}` : '');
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
      image.onerror = () => { image.remove(); thumb.prepend(kind === 'video' ? '▶' : '▧'); };
      thumb.append(image);
    } else thumb.textContent = kind === 'video' ? '▶' : '▧';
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
      if (!option.selected && chosenTotal() >= MEDIA_LIMIT) return message(`Select up to ${MEDIA_LIMIT} per campaign.`, true, 'create-result');
      option.selected = !option.selected;
      tile.setAttribute('aria-pressed', String(option.selected));
      mediaCount();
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
    remove.textContent = '×';
    remove.onclick = event => { event.stopPropagation(); deleteLibrary(row); };
    tile.append(remove);
    tile.onclick = () => toggleLibrary(row);
    return tile;
  }
  function renderMedia() {
    const kind = mediaKind(), query = get('media-search').value.trim().toLowerCase();
    const fromLibrary = mediaSource === 'library';
    for (const button of get('media-source').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.source === mediaSource));
    get('media-title').textContent = kind === 'video' ? 'Videos' : 'Images';
    get('media-upload').accept = kind === 'video' ? 'video/mp4,video/quicktime' : 'image/jpeg,image/png';
    get('drop-text').textContent = kind === 'video'
      ? 'Drop videos here or click to upload to the team library · MP4 or MOV up to 4 GB · stays in the library even if an ad account is banned'
      : 'Drop images here or click to upload to the team library · JPG or PNG up to 30 MB · stays in the library even if an ad account is banned';
    const matches = (text, id) => !query || text.toLowerCase().includes(query) || String(id).includes(query);
    const grid = get('media-grid');
    let total, shown;
    if (fromLibrary) {
      total = libRows().length;
      shown = libRows().filter(row => matches(row.name, row.id)).slice(0, 400).map(row => libraryTile(row, kind));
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
        : total ? 'Nothing matches this search.'
        : fromLibrary ? `The team library has no ${kind === 'video' ? 'videos' : 'images'} yet. Upload some above.`
        : `No ${kind === 'video' ? 'videos' : 'images'} in this ad account yet.`;
      grid.append(empty);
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
    } catch (error) {
      libraryError = error.message;
    }
    renderMedia();
  }
  function selectMeta(kind, metaId, name) {
    const select = field(kind === 'video' ? 'videoId' : 'imageHash');
    let option = [...select.options].find(item => item.value === metaId);
    if (!option) { option = new Option(name, metaId); select.add(option, 1); }
    option.selected = true;
    if (kind === 'video' && !mediaInfo.get('video:' + metaId)?.ready) mediaInfo.set('video:' + metaId, { ...mediaInfo.get('video:' + metaId), state: 'processing', ready: false });
  }
  function toggleLibrary(row) {
    const kind = mediaKind(), key = libKey(row.id);
    if (libPicked.has(key)) {
      libPicked.delete(key);
      const option = row.meta_id && [...mediaSelect().options].find(item => item.value === row.meta_id);
      if (option) option.selected = false;
    } else {
      if (chosenTotal() >= MEDIA_LIMIT) return message(`Select up to ${MEDIA_LIMIT} per campaign.`, true, 'create-result');
      libPicked.add(key);
      libState.delete(row.id);
      if (row.meta_id) { selectMeta(kind, row.meta_id, row.name); if (kind === 'video') pollVideos(); }
      else queuePush(row, kind);
    }
    renderMedia();
  }
  // Copies picked library files into the selected ad account, two at a time.
  const pushQueue = [];
  let pushWorkers = 0;
  function queuePush(row, kind) {
    if (libState.get(row.id)?.pushing) return;
    libState.set(row.id, { pushing: true, progress: 0 });
    pushing++;
    pushQueue.push({ row, kind, account: current()?.id });
    while (pushWorkers < 4 && pushQueue.length) runPushes();
  }
  async function runPushes() {
    pushWorkers++;
    while (pushQueue.length) {
      const { row, kind, account } = pushQueue.shift();
      try {
        const show = state => {
          if (current()?.id !== account) throw new Error('Ad account changed.');
          libState.set(row.id, { pushing: true, ...state });
          if (mediaKind() === kind && mediaSource === 'library') renderMedia();
        };
        const result = await VionyxLibrary.copy(row, account, progress => show({ progress }), (seconds, reason) => show({ progress: libState.get(row.id)?.progress || 0, waiting: seconds, reason }));
        const metaId = result.id || result.hash;
        if (current()?.id === account) {
          row.meta_id = metaId;
          libState.delete(row.id);
          if (libPicked.has(kind + ':' + row.id)) selectMeta(kind, metaId, row.name);
          if (kind === 'video') pollVideos(true);
        }
      } catch (error) {
        if (current()?.id === account) {
          libState.set(row.id, { error: error.message });
          libPicked.delete(kind + ':' + row.id);
          message(`${row.name}: ${error.message}`, true, 'create-result');
        }
      } finally {
        pushing--;
        if (mediaKind() === kind) renderMedia();
      }
    }
    pushWorkers--;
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
      progress: (sent, size, left) => {
        row.bar.value = Math.floor(sent * 100 / size);
        row.state.textContent = `${megabytes(sent)} of ${megabytes(size)}` + (left ? ` · ${clock(left)} left` : '');
      },
      state: (step, part) => { row.state.textContent = step === 'retry' ? 'Retrying part ' + part + '…' : 'Finishing…'; }
    });
  }
  async function uploadMedia(files) {
    if (!current() || !files.length) return;
    const kind = mediaKind();
    const types = kind === 'video' ? ['video/mp4', 'video/quicktime'] : ['image/jpeg', 'image/png'];
    const max = kind === 'video' ? 4 * 1073741824 : 30 * 1048576;
    mediaSource = 'library';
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
        row.state.textContent = 'In the team library';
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
    await Promise.all(Array.from({ length: Math.min(2, pending.length) }, async () => { while (pending.length) await work(pending.shift()); }));
  }
  let pollDelay = 10000;
  async function pollVideos(soon = false) {
    clearTimeout(pollTimer);
    const account = current()?.id;
    const waiting = () => [...field('videoId').options].map(option => option.value)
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
      pollDelay = 10000;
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
    if (mediaSource === 'library') {
      for (const row of libRows()) {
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
  };
  get('media-none').onclick = () => {
    for (const option of mediaSelect().options) option.selected = false;
    for (const key of [...libPicked]) if (key.startsWith(mediaKind() + ':')) libPicked.delete(key);
    renderMedia();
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
    if (event.target.name === 'media') loadAssets();
  };
  // --- campaign queue -----------------------------------------------------------------------------------------
  // The form becomes a draft: its payload, its ad account and its media (library file IDs, so another account
  // can get its own copy). Drafts are edited in the queue table, then created one by one in the background:
  // copy media into the account, wait until Meta has processed every video, create. The form stays free.
  const QUEUE_KEY = 'vionyx_campaign_queue_v1';
  const sleep = seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000));
  let queue = [];
  try { queue = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]').map(d => ({ ...d, status: ['done', 'error'].includes(d.status) ? d.status : 'draft', note: d.status === 'done' ? d.note : d.status === 'error' ? d.note : '' })); } catch { queue = []; }
  const saveQueue = () => { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(queue)); } catch {} };
  const draftDecimals = d => new Intl.NumberFormat('en', { style: 'currency', currency: d.currency || 'USD' }).resolvedOptions().maximumFractionDigits;
  const SKIP_STATE = new Set(['videoId', 'imageHash']);
  function formState() {
    const state = {};
    for (const element of form.elements) {
      if (!element.name || SKIP_STATE.has(element.name) || element.type === 'file' || element.type === 'submit' || element.type === 'button') continue;
      if (element.type === 'checkbox' || element.type === 'radio') { if (element.checked) (state[element.name] ||= []).push(element.value); else state[element.name] ||= []; }
      else if (element.multiple) state[element.name] = [...element.selectedOptions].map(option => option.value);
      else state[element.name] = element.value;
    }
    return state;
  }
  function restoreForm(state) {
    for (const element of form.elements) {
      if (!element.name || !(element.name in state) || SKIP_STATE.has(element.name) || element.type === 'file') continue;
      const value = state[element.name];
      if (element.type === 'checkbox' || element.type === 'radio') element.checked = value.includes(element.value);
      else if (element.multiple) for (const option of element.options) option.selected = value.includes(option.value);
      else {
        if (element.tagName === 'SELECT' && value && ![...element.options].some(option => option.value === value)) element.add(new Option(value, value));
        element.value = value;
      }
    }
  }
  // Checks every step and returns the payload the create call needs (media IDs are filled in when it runs).
  function buildDraft() {
    for (let index = 0; index < stages.length; index++) if (!checkStage(index)) return null;
    const data = new FormData(form);
    const input = Object.fromEntries(data);
    try {
      input.budget = minor(input.budget);
      if (input.bidStrategy === 'LOWEST_COST_WITH_BID_CAP') input.bid = minor(input.bid);
      if (input.bidStrategy === 'LOWEST_COST_WITH_MIN_ROAS') input.targetRoas = Number(input.targetRoas);
      else delete input.targetRoas;
      input.countries = countries(input.countries);
      input.excludedCountries = countries(input.excludedCountries);
      input.placements = input.placementMode === 'manual' ? data.getAll('placements') : [];
      if (input.placementMode === 'manual' && !input.placements.length) throw new Error('Select at least one manual placement.');
      input.categories = data.getAll('categories');
      input.thumbnailHash = data.get('thumbnailHash') || '';
      input.locales = data.getAll('locales').map(Number);
      input.advantageAudience = input.advantageAudience === 'yes';
      input.start = iso(input.start);
      input.end = iso(input.end);
      delete input.videoId; delete input.imageHash;
    } catch (error) { message(error.message, true, 'create-result'); return null; }
    const account = current(), kind = field('media').value, media = [];
    if (kind !== 'existing') {
      for (const option of mediaChosen()) {
        const lib = libRows().find(row => row.meta_id === option.value);
        media.push({ lib: lib?.id || '', metaId: option.value, account: account.id, name: option.text.trim() });
      }
      for (const row of libRows()) if (libPicked.has(libKey(row.id)) && !row.meta_id) media.push({ lib: row.id, metaId: '', account: '', name: row.name });
    }
    return { id: crypto.randomUUID(), account: account.id, accountName: account.name, currency: account.currency, kind, input, media, form: formState(), status: 'draft', note: '' };
  }
  function addDraft(draft) {
    queue.push(draft);
    saveQueue();
    renderQueue();
    return draft;
  }
  async function waitVideos(d, ids) {
    let delay = 8;
    for (;;) {
      let rows;
      try { rows = (await api('video-status', { account: d.account, ids: ids.slice(0, 50).join(',') })).rows; delay = 8; }
      catch (error) { if (error.status === 401) throw error; delay = Math.min(120, error.status === 429 ? Math.max(60, delay * 2) : delay * 2); }
      if (rows) {
        const failed = rows.filter(video => video.state === 'error');
        if (failed.length) throw new Error(`Meta could not process ${failed.length} video${failed.length === 1 ? '' : 's'}. Remove ${failed.length === 1 ? 'it' : 'them'} and try again.`);
        const ready = rows.filter(video => video.ready).length;
        if (ready >= ids.length) return;
        d.note = `Meta is processing videos: ${ready}/${ids.length} ready`;
        renderQueue();
      }
      await sleep(delay);
    }
  }
  async function runDraft(d) {
    if (['waiting', 'creating', 'done'].includes(d.status)) return;
    d.status = 'waiting'; d.note = 'Starting…'; renderQueue();
    try {
      const ids = [];
      for (const [index, item] of d.media.entries()) {
        if (item.metaId && item.account === d.account) { ids.push(item.metaId); continue; }
        if (!item.lib) throw new Error(`“${item.name}” exists only in another ad account. Pick it from the team library instead.`);
        const label = `Copying ${index + 1}/${d.media.length} · ${item.name}`;
        d.note = label; renderQueue();
        const result = await VionyxLibrary.copy({ id: item.lib }, d.account,
          share => { d.note = `${label} · ${Math.round(share * 100)}%`; renderQueue(); },
          (seconds, reason, throttled) => { d.note = `${label} · ${VionyxLibrary.waitText(seconds, throttled)}`; renderQueue(); });
        item.metaId = result.id || result.hash; item.account = d.account; saveQueue();
        ids.push(item.metaId);
      }
      if (d.kind === 'video' && ids.length) await waitVideos(d, ids);
      const body = { ...d.input, account: d.account };
      if (d.kind === 'video') { body.videoIds = ids; body.imageHashes = []; }
      if (d.kind === 'image') { body.imageHashes = ids; body.videoIds = []; }
      body.creativeNames = d.kind === 'existing' ? [] : d.media.map(item => item.name);
      for (let attempt = 1; ; attempt++) {
        d.status = 'creating'; d.note = 'Creating on Meta…'; renderQueue();
        try {
          const data = await api('create', {}, { ...body, requestId: crypto.randomUUID() });
          const ads = data.adCount || data.created.ads?.length || 1;
          d.status = 'done'; d.created = data.created.campaign; d.note = `${data.created.campaign} · ${ads} ad${ads === 1 ? '' : 's'} · paused`;
          break;
        } catch (error) {
          if (error.status === 409 && /processing|thumbnail/i.test(error.message) && attempt < 20) {
            d.status = 'waiting'; d.note = 'Meta is still finishing a video, trying again shortly…'; renderQueue();
            await sleep(30); continue;
          }
          throw error;
        }
      }
      say(`Created “${d.input.name}” (paused)`);
      if (typeof campaignsPanel !== 'undefined') campaignsPanel.stale();
    } catch (error) {
      d.status = 'error'; d.note = error.message || 'Could not create the campaign.';
      if (error.status === 401) connection({ connected: false });
    }
    saveQueue(); renderQueue();
  }
  // Up to three drafts run at once; copies into one ad account are throttled by VionyxLibrary.
  let runners = 0;
  const runList = [];
  function runDrafts(list) {
    for (const d of list) if (['draft', 'error'].includes(d.status) && !runList.includes(d)) { d.status = 'draft'; d.note = 'In line…'; runList.push(d); }
    renderQueue();
    while (runners < 3 && runList.length) (async () => { runners++; while (runList.length) await runDraft(runList.shift()); runners--; })();
  }
  const accountOptions = selected => accounts.filter(item => !accountOff(item) || item.id === selected)
    .map(item => `<option value="${esc(item.id)}"${item.id === selected ? ' selected' : ''}>${esc(item.name || item.id)}</option>`).join('');
  function renderQueue() {
    const card = get('queue-card');
    card.hidden = !queue.length;
    if (!queue.length) return;
    const busyCount = queue.filter(d => ['waiting', 'creating'].includes(d.status)).length, open = queue.filter(d => ['draft', 'error'].includes(d.status) && !runList.includes(d)).length;
    get('queue-count').textContent = queue.length;
    get('queue-run').textContent = open ? `Create all (${open})` : busyCount ? `Running ${busyCount}…` : 'Create all';
    get('queue-run').disabled = !open;
    get('queue-clear').disabled = !queue.some(d => d.status === 'done');
    const focusKey = document.activeElement?.closest?.('#meta-queue-body') ? document.activeElement.dataset.q + ':' + document.activeElement.closest('tr')?.dataset.id : '';
    if (focusKey) { // do not re-render the row being typed in; refresh status cells only
      for (const d of queue) {
        const row = get('queue-body').querySelector(`tr[data-id="${d.id}"]`);
        if (row) row.querySelector('.mq-status').innerHTML = statusCell(d);
      }
      return;
    }
    get('queue-body').innerHTML = queue.map((d, index) => {
      const locked = !['draft', 'error'].includes(d.status) || runList.includes(d);
      const movable = d.kind !== 'existing' && d.media.every(item => item.lib);
      const media = d.kind === 'existing' ? '1 existing creative' : `${d.media.length} ${d.kind === 'video' ? 'video' : 'image'}${d.media.length === 1 ? '' : 's'}`;
      return `<tr data-id="${d.id}"><td>${index + 1}</td>`
        + `<td><input class="mq-name" data-q="name" value="${esc(d.input.name)}" ${locked ? 'disabled' : ''} aria-label="Campaign name"></td>`
        + `<td><select class="mq-acc" data-q="account" ${locked || !movable ? 'disabled' : ''} title="${movable ? '' : 'Media picked from this ad account (not the library) cannot move to another account'}" aria-label="Ad account">${accountOptions(d.account)}</select></td>`
        + `<td><span class="mq-budget-box"><input class="mq-budget" data-q="budget" inputmode="decimal" value="${esc(String(Number(d.input.budget) / 10 ** draftDecimals(d)))}" ${locked ? 'disabled' : ''} aria-label="Budget"><small>${esc(d.currency)}</small></span></td>`
        + `<td><input class="mq-geo" data-q="countries" value="${esc(d.input.countries.join(', '))}" placeholder="Worldwide" ${locked ? 'disabled' : ''} aria-label="Countries"></td>`
        + `<td class="mq-media" title="${esc(d.media.map(item => item.name).join('\n'))}">${esc(media)}</td>`
        + `<td class="mq-status">${statusCell(d)}</td>`
        + `<td><div class="mq-actions"><button type="button" data-qa="run" ${locked || d.status === 'done' ? 'disabled' : ''} title="Create this one now">▶</button><button type="button" data-qa="dup" title="Duplicate this campaign">⧉</button><button type="button" data-qa="edit" ${locked ? 'disabled' : ''} title="Open in the form to change everything">✎</button><button type="button" data-qa="remove" ${['waiting', 'creating'].includes(d.status) || runList.includes(d) ? 'disabled' : ''} title="Remove from the queue">×</button></div></td></tr>`;
    }).join('');
  }
  const STATE_TEXT = { draft: 'Draft', waiting: 'Waiting', creating: 'Creating', done: 'Created', error: 'Failed' };
  const statusCell = d => `<span class="mq-state" data-s="${d.status}">${runList.includes(d) ? 'In line' : STATE_TEXT[d.status]}</span>${d.note && !(runList.includes(d) && d.note === 'In line…') ? `<span class="mq-note">${esc(d.note)}</span>` : ''}`;
  get('queue-body').addEventListener('change', event => {
    const control = event.target.closest('[data-q]'), d = queue.find(item => item.id === control?.closest('tr')?.dataset.id);
    if (!d || !['draft', 'error'].includes(d.status)) return;
    const key = control.dataset.q, value = control.value;
    try {
      if (key === 'name') { if (!value.trim()) throw new Error('A campaign needs a name.'); d.input.name = value.trim(); }
      if (key === 'countries') {
        const list = countries(value);
        if (list.length > 70 || list.some(code => !/^[A-Z]{2}$/.test(code))) throw new Error('Use two-letter country codes such as VN, US, or GB.');
        d.input.countries = list;
      }
      if (key === 'budget') {
        const parts = /^(\d+)(?:[.,](\d+))?$/.exec(value.trim()), places = draftDecimals(d);
        if (!parts || (parts[2]?.length || 0) > places) throw new Error('Enter a valid budget in ' + d.currency + '.');
        const amount = Number(parts[1] + (parts[2] || '').padEnd(places, '0'));
        if (!amount) throw new Error('Enter a positive budget.');
        d.input.budget = String(amount);
      }
      if (key === 'account') {
        const account = accounts.find(item => item.id === value);
        if (!account) return;
        if (account.currency !== d.currency) {
          const amount = Number(d.input.budget) / 10 ** draftDecimals(d);
          d.currency = account.currency;
          d.input.budget = String(Math.max(1, Math.round(amount * 10 ** draftDecimals(d))));
          say(`Currency is now ${account.currency}: check the budget.`);
        }
        d.account = account.id; d.accountName = account.name;
        d.input.thumbnailHash = ''; // an image hash belongs to one ad account
      }
      if (d.status === 'error') { d.status = 'draft'; d.note = ''; }
      saveQueue();
    } catch (error) { say(error.message); }
    control.blur();
    renderQueue();
  });
  get('queue-body').addEventListener('click', async event => {
    const button = event.target.closest('[data-qa]'), d = queue.find(item => item.id === button?.closest('tr')?.dataset.id);
    if (!d) return;
    const action = button.dataset.qa;
    if (action === 'run') return runDrafts([d]);
    if (action === 'dup') {
      const copy = JSON.parse(JSON.stringify(d));
      Object.assign(copy, { id: crypto.randomUUID(), status: 'draft', note: '', created: '' });
      copy.input.name = d.input.name + ' copy';
      queue.splice(queue.indexOf(d) + 1, 0, copy);
      saveQueue(); renderQueue();
      get('queue-body').querySelector(`tr[data-id="${copy.id}"] [data-q="name"]`)?.select();
      return;
    }
    if (action === 'remove') { queue = queue.filter(item => item !== d); saveQueue(); return renderQueue(); }
    if (action === 'edit') return loadDraft(d);
  });
  get('queue-run').onclick = () => runDrafts(queue);
  get('queue-clear').onclick = () => { queue = queue.filter(d => d.status !== 'done'); saveQueue(); renderQueue(); };
  // Puts a draft back into the form (same account, every field and its media) and takes it out of the queue.
  async function loadDraft(d) {
    if (!accounts.some(item => item.id === d.account)) return say('This ad account is not available with the current Meta token.');
    if (get('account').value !== d.account) { get('account').value = d.account; renderAccounts(); await setupAccount(); }
    form.reset();
    restoreForm(d.form);
    field('name').value = d.input.name;
    field('countries').value = d.input.countries.join(', ');
    field('budget').value = String(Number(d.input.budget) / 10 ** decimals());
    conditionalFields();
    get('locale-summary').textContent = localeSummary();
    await loadAssets();
    if (d.kind !== 'existing') {
      for (const option of mediaSelect().options) option.selected = false;
      libPicked.clear();
      for (const item of d.media) {
        if (item.metaId && item.account === d.account) selectMeta(mediaKind(), item.metaId, item.name);
        else { const row = libRows().find(entry => entry.id === item.lib); if (row && !libPicked.has(libKey(row.id))) toggleLibrary(row); }
      }
      if (mediaKind() === 'video') pollVideos(true);
      renderMedia();
    }
    queue = queue.filter(item => item !== d); saveQueue(); renderQueue();
    get('created').hidden = true;
    reached = stages.length - 1;
    showStudio(true, true);
    showStage(0);
    message(`Loaded “${d.input.name}” from the queue. Add it back or create it when done.`, false, 'create-result');
  }
  get('stage-queue').onclick = () => {
    if (!current()) return message('Select a Meta ad account first.', true, 'create-result');
    const draft = buildDraft();
    if (!draft) return;
    addDraft(draft);
    message(`Added “${draft.input.name}” to the queue (${queue.length}). The form keeps every field: change what differs and add the next one.`, false, 'create-result');
    get('queue-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!current()) return message('Select a Meta ad account first.', true, 'create-result');
    if (stage !== stages.length - 1) return nextStage();
    const draft = buildDraft();
    if (!draft) return;
    const account = current(), pending = draft.media.filter(item => !item.metaId).length;
    const ads = draft.kind === 'existing' ? 'existing creative' : `${draft.media.length} ad${draft.media.length === 1 ? '' : 's'}`;
    const ok = await confirmDialog({ title: 'Create this campaign?', rows: [['Campaign', `<b>${esc(draft.input.name)}</b>`], ['Ad account', `${esc(account.name)} <small>${esc(account.id)}</small>`],
      ['Budget', `${esc(form.elements.budget.value)} ${esc(currency())}`], ['Countries', esc(draft.input.countries.join(', ') || 'All')], ['Ads', esc(ads)]],
      intro: 'It is created <b>paused</b>: nothing spends until you turn it on in Campaigns.'
        + (pending || draft.kind === 'video' ? ' If videos are still copying or processing on Meta, it waits in the queue and is created as soon as they are ready.' : ''),
      confirmText: 'Create campaign', tone: 'primary' });
    if (!ok) return;
    addDraft(draft);
    runDrafts([draft]);
    message(`“${draft.input.name}” is in the queue and will be created as soon as its media is ready. The form keeps every field for the next one.`, false, 'create-result');
    get('queue-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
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
  // Opens the create form (from the Campaigns screen).
  async function create() {
    goTo('meta-campaigns');
    await open();
    get('created').hidden = true;
    showStudio(true, true);
  }
  // Copies an existing campaign into the create form: same account, app, goal, budget, audience, languages,
  // page, copy and media (ads keep the source ad names). The UA edits what differs, then creates.
  async function duplicate(account, id) {
    goTo('meta-campaigns');
    await open();
    if (!accounts.some(item => item.id === account)) return message('The Meta token in use cannot reach ad account ' + account + '.', true);
    showStudio(true, true);
    get('created').hidden = true;
    message('Copying the campaign…', false, 'create-result');
    let source;
    try { source = await api('source', { account, id }); } catch (error) { return message(error.message, true, 'create-result'); }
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
      mediaSource = 'account';
      localStorage.setItem('vionyx_media_source', mediaSource);
    }
    conditionalFields();
    stage = 0;
    reached = stages.length - 1;
    showStage(0);
    message(`Copied “${campaign.name}”. Change the name, countries or media, then create.${skipped ? ` ${skipped} ad${skipped === 1 ? ' was' : 's were'} not copied (only one media type, up to ${MEDIA_LIMIT}).` : ''}${!adset ? ' The source has no ad set: check the audience.' : ''}`, false, 'create-result');
  }
  conditionalFields();
  renderQueue();
  return { open, create, duplicate, clear: () => { form.reset(); stage = reached = 0; get('connect').reset(); selectConnectionTab(connectionTabs[0]); conditionalFields(); connection({ connected: false }); } };
})();
