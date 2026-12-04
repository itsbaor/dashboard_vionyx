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
  let uploading = 0, pollTimer = 0;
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
      apps = [];
      get('app-pick').replaceChildren(new Option('Select an ad account first', ''));
      closeEditor();
      showStudio(false);
      message('');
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
  async function open() {
    try {
      const session = await api('session');
      connection(session);
      if (!session.connected) return;
      accounts = await collect('accounts');
      renderAccounts();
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
    const prompt = (active ? 'Pause ' : 'Turn on ') + item.name + '?' + (active ? '' : ' Eligible ads may begin spending.');
    if (!window.confirm(prompt)) return;
    write(async () => {
      const result = await api('update', {}, { account: current().id, type, id: item.id, action: 'status', status, confirm: true, requestId: crypto.randomUUID() });
      message(result.updated ? `${item.name}: ${result.updated.status} (${result.updated.effective_status || 'delivery pending'})` : 'Meta accepted the update. Delivery status is still being verified.');
      await loadRows();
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
    for (const key of ['pageId', 'headline', 'message']) field(key).required = mode !== 'existing';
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
        const chosen = mediaChosen();
        if (uploading) throw new Error('Wait for the uploads to finish.');
        if (!chosen.length) throw new Error(mediaKind() === 'video' ? 'Select at least one video.' : 'Select at least one image.');
        if (chosen.length > MEDIA_LIMIT) throw new Error(`Select up to ${MEDIA_LIMIT} per campaign.`);
        const waiting = mediaKind() === 'video' ? chosen.filter(option => !mediaInfo.get('video:' + option.value)?.ready).length : 0;
        if (waiting) { pollVideos(true); throw new Error(`${waiting} video${waiting === 1 ? ' is' : 's are'} still processing on Meta. This page checks every few seconds; continue once ${waiting === 1 ? 'it is' : 'they are'} ready.`); }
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
  get('manager-return').onclick = () => showStudio(false, true);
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
  function mediaCount() {
    const kind = mediaKind(), chosen = mediaChosen();
    const waiting = kind === 'video' ? chosen.filter(option => !mediaInfo.get('video:' + option.value)?.ready).length : 0;
    get('media-count').textContent = `${chosen.length} selected · ${chosen.length} ad${chosen.length === 1 ? '' : 's'}` + (waiting ? ` · ${waiting} processing` : '') + (chosen.length > MEDIA_LIMIT ? ` · max ${MEDIA_LIMIT}` : '');
    get('media-count').dataset.error = String(chosen.length > MEDIA_LIMIT);
  }
  function mediaTile(option, kind) {
    const info = mediaInfo.get(kind + ':' + option.value) || {};
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'meta-media-item';
    tile.title = option.text;
    tile.setAttribute('aria-pressed', String(option.selected));
    const thumb = document.createElement('span');
    thumb.className = 'meta-media-thumb';
    if (info.thumb) {
      const image = document.createElement('img');
      image.loading = 'lazy'; image.alt = ''; image.src = info.thumb;
      image.onerror = () => { image.remove(); thumb.prepend(kind === 'video' ? '▶' : '▧'); };
      thumb.append(image);
    } else thumb.textContent = kind === 'video' ? '▶' : '▧';
    if (kind === 'video') {
      const badge = document.createElement('span');
      badge.className = 'meta-media-badge';
      badge.dataset.state = info.ready ? 'ready' : info.state === 'error' ? 'error' : 'processing';
      badge.textContent = info.ready ? (clock(info.length) || 'Ready') : info.state === 'error' ? 'Error' : 'Processing…';
      thumb.append(badge);
    }
    const name = document.createElement('span');
    name.className = 'meta-media-name';
    name.textContent = option.text;
    tile.append(thumb, name);
    tile.onclick = () => {
      option.selected = !option.selected;
      tile.setAttribute('aria-pressed', String(option.selected));
      mediaCount();
    };
    return tile;
  }
  function renderMedia() {
    const kind = mediaKind(), query = get('media-search').value.trim().toLowerCase();
    const options = [...mediaSelect().options].filter(option => option.value);
    const shown = options.filter(option => !query || option.text.toLowerCase().includes(query) || option.value.includes(query));
    get('media-title').textContent = kind === 'video' ? 'Videos' : 'Images';
    get('media-upload').accept = kind === 'video' ? 'video/mp4,video/quicktime' : 'image/jpeg,image/png';
    get('drop-text').textContent = kind === 'video'
      ? 'Drop videos here or click to upload · MP4 or MOV up to 50 MB · each video becomes one ad'
      : 'Drop images here or click to upload · JPG or PNG up to 50 MB · each image becomes one ad';
    const grid = get('media-grid');
    grid.replaceChildren(...shown.slice(0, 400).map(option => mediaTile(option, kind)));
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'meta-media-empty';
      empty.textContent = !current() ? 'Select an ad account first.' : options.length ? 'Nothing matches this search.' : `No ${kind === 'video' ? 'videos' : 'images'} in this ad account yet. Upload some above.`;
      grid.append(empty);
    }
    mediaCount();
  }
  function uploadFile(file, account, row) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('POST', '/api/meta/upload');
      request.responseType = 'json';
      request.upload.onprogress = event => { if (event.lengthComputable) row.bar.value = Math.round(event.loaded * 90 / event.total); };
      request.upload.onload = () => { row.bar.value = 90; row.state.textContent = 'Sending to Meta…'; };
      request.onload = () => request.status >= 200 && request.status < 300 ? resolve(request.response || {}) : reject(new Error(request.response?.error || 'Meta upload failed.'));
      request.onerror = () => reject(new Error('Network error while uploading.'));
      const payload = new FormData();
      payload.append('account', account);
      payload.append('file', file, file.name);
      request.send(payload);
    });
  }
  function queueRow(file) {
    const row = document.createElement('div');
    row.className = 'meta-upload-row';
    const name = document.createElement('span'); name.textContent = file.name;
    const bar = document.createElement('progress'); bar.max = 100; bar.value = 0;
    const state = document.createElement('small'); state.textContent = 'Waiting…';
    row.append(name, bar, state);
    get('upload-queue').append(row);
    return { row, bar, state };
  }
  async function uploadMedia(files) {
    const account = current()?.id;
    if (!account || !files.length) return;
    const kind = mediaKind(), select = mediaSelect();
    const types = kind === 'video' ? ['video/mp4', 'video/quicktime'] : ['image/jpeg', 'image/png'];
    const jobs = files.map(file => ({ file, row: queueRow(file) }));
    uploading += jobs.length;
    const work = async ({ file, row }) => {
      try {
        if (!types.includes(file.type)) throw new Error(kind === 'video' ? 'Use an MP4 or MOV video.' : 'Use a JPG or PNG image.');
        if (file.size > 50 * 1024 * 1024) throw new Error('Over the 50 MB limit.');
        row.state.textContent = 'Uploading…';
        const result = await uploadFile(file, account, row);
        if (current()?.id !== account) return;
        const value = kind === 'video' ? result.id : result.hash;
        if (!value) throw new Error('Meta did not return the asset.');
        mediaInfo.set(kind + ':' + value, kind === 'video' ? { state: 'processing', ready: false } : { thumb: URL.createObjectURL(file) });
        let option = [...select.options].find(item => item.value === value);
        if (!option) { option = new Option(file.name, value); select.add(option, 1); }
        option.selected = mediaChosen().length < MEDIA_LIMIT;
        row.bar.value = 100;
        row.state.textContent = kind === 'video' ? 'Uploaded · processing' : 'Uploaded';
        renderMedia();
      } catch (error) {
        row.state.textContent = error.message;
        row.state.dataset.error = 'true';
      } finally {
        uploading--;
      }
    };
    const pending = [...jobs];
    await Promise.all(Array.from({ length: Math.min(3, pending.length) }, async () => { while (pending.length) await work(pending.shift()); }));
    if (kind === 'video') pollVideos(true);
  }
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
      if (mediaKind() === 'video') renderMedia();
    } catch {}
    if (waiting().length) pollTimer = setTimeout(() => pollVideos(), 6000);
  }
  get('media-search').oninput = renderMedia;
  get('media-all').onclick = () => {
    const query = get('media-search').value.trim().toLowerCase();
    let room = MEDIA_LIMIT - mediaChosen().length;
    for (const option of mediaSelect().options) {
      if (!option.value || option.selected || room <= 0) continue;
      if (query && !option.text.toLowerCase().includes(query) && !option.value.includes(query)) continue;
      option.selected = true; room--;
    }
    renderMedia();
  };
  get('media-none').onclick = () => { for (const option of mediaSelect().options) option.selected = false; renderMedia(); };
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
  form.onsubmit = event => {
    event.preventDefault();
    if (busy || !current()) return message('Select a Meta ad account first.', true, 'create-result');
    if (stage !== stages.length - 1) return nextStage();
    for (let index = 0; index < stages.length; index++) if (!checkStage(index)) return;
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
      input.imageHashes = data.getAll('imageHash');
      input.videoIds = data.getAll('videoId');
      input.thumbnailHash = data.get('thumbnailHash') || '';
      input.advantageAudience = input.advantageAudience === 'yes';
      input.start = iso(input.start);
      input.end = iso(input.end);
    } catch (error) { return message(error.message, true, 'create-result'); }
    const account = current();
    if (!window.confirm(`Create paused campaign “${input.name}” in ${account.name}?`)) return;
    write(async () => {
      const data = await api('create', {}, { ...input, account: account.id, requestId: crypto.randomUUID() });
      const adCount = data.adCount || data.created.ads?.length || 1;
      message(`Created paused campaign ${data.created.campaign} with ${adCount} ad${adCount === 1 ? '' : 's'}.`);
      form.reset();
      stage = reached = 0;
      conditionalFields();
      showStudio(false, true);
      trail = []; cursors = [''];
      await Promise.all([loadRows(), loadAssets()]);
    }, 'create-result');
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
    if (!window.confirm('Save changes to “' + item.name + '” on Meta?')) return;
    write(async () => {
      const result = await api('update', {}, input);
      message(result.updated ? 'Updated ' + result.updated.name + '.' : 'Meta accepted the change. Refresh to verify the current fields.');
      closeEditor();
      await loadRows();
    }, 'edit-result');
  };
  conditionalFields();
  return { open, clear: () => { form.reset(); stage = reached = 0; get('connect').reset(); selectConnectionTab(connectionTabs[0]); conditionalFields(); connection({ connected: false }); } };
})();
