const usersPanel = (() => {
  const get = id => document.getElementById('users-' + id);
  const actionNames = { create: 'Create campaign', edit: 'Edit', turn_on: 'Turn on', turn_off: 'Turn off' };
  const typeNames = { campaign: 'Campaign', adset: 'Ad set', ad: 'Ad' };
  let users = [];
  let pages = [];
  let busy = false;
  const time = value => value ? new Date(Number(value)).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' }) : '—';
  function message(text, error = false, id = 'feedback') {
    get(id).textContent = text;
    get(id).dataset.error = String(error);
  }
  async function request(path, body) {
    const response = await fetch(path, {
      cache: 'no-store',
      ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Request failed.');
    return data;
  }
  function cell(row, value) {
    const item = row.insertCell();
    item.setAttribute('role', 'cell');
    if (value instanceof Node) item.append(value);
    else item.textContent = value;
    return item;
  }
  function button(label, handler) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'btn';
    item.textContent = label;
    item.onclick = handler;
    item.disabled = busy;
    return item;
  }
  function emptyRow(body, columns, text) {
    const row = body.insertRow();
    const item = cell(row, text);
    item.colSpan = columns;
  }
  function showSecret(username, password) {
    get('secret-user').textContent = username;
    get('secret-value').textContent = password;
    get('secret').hidden = false;
  }
  function hideSecret() {
    get('secret').hidden = true;
    get('secret-user').textContent = '';
    get('secret-value').textContent = '';
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    for (const control of document.querySelectorAll('#users button, #users input, #users select')) control.disabled = true;
    try {
      await action();
    } catch (error) {
      message(error.message || 'Request failed.', true);
    } finally {
      busy = false;
      for (const control of document.querySelectorAll('#users button, #users input, #users select')) control.disabled = false;
    }
  }
  function renderUsers() {
    const body = get('rows');
    body.replaceChildren();
    for (const user of users) {
      const row = body.insertRow();
      row.setAttribute('role', 'row');
      cell(row, user.username);
      cell(row, user.name);
      const state = document.createElement('span');
      const active = Boolean(Number(user.active));
      state.className = 'users-state';
      state.dataset.active = String(active);
      state.textContent = active ? 'Active' : 'Locked';
      cell(row, state);
      cell(row, time(user.last_login_at));
      const actions = document.createElement('div');
      actions.className = 'meta-buttons';
      actions.append(
        button('Reset password', () => {
          if (!window.confirm('Generate a new password for ' + user.username + '? The old one will stop working.')) return;
          run(async () => {
            const result = await request('/api/users', { action: 'reset', username: user.username });
            showSecret(result.username, result.password);
            message('Password reset for ' + result.username + '.');
          });
        }),
        button(active ? 'Lock' : 'Unlock', () => {
          if (active && !window.confirm('Lock ' + user.username + '? They will be signed out within 30 seconds.')) return;
          run(async () => {
            await request('/api/users', { action: 'active', username: user.username, active: !active });
            message((active ? 'Locked ' : 'Unlocked ') + user.username + '.');
            await loadUsers();
          });
        })
      );
      cell(row, actions);
    }
    if (!users.length) emptyRow(body, 5, 'No UA accounts yet.');
    const filter = get('activity-filter');
    const selected = filter.value;
    filter.replaceChildren(new Option('All', ''), ...users.map(user => new Option(user.name + ' (' + user.username + ')', user.username)));
    filter.value = users.some(user => user.username === selected) ? selected : '';
  }
  async function loadUsers() {
    users = (await request('/api/users')).users || [];
    renderUsers();
    renderPages();
  }
  // Pages: an admin gives a Page to one UA, who is then the only one (besides admins) who can advertise with
  // it. Pages nobody was given stay open to everyone.
  function renderPages() {
    const body = get('pages-rows');
    if (!body) return;
    body.replaceChildren();
    const query = get('pages-search').value.trim().toLowerCase();
    const onlyAssigned = get('pages-assigned').checked;
    const rows = pages.filter(page => (!onlyAssigned || page.username) && (!query || page.name.toLowerCase().includes(query) || page.id.includes(query)));
    for (const page of rows.slice(0, 300)) {
      const row = body.insertRow();
      row.setAttribute('role', 'row');
      cell(row, page.name || 'Page ' + page.id);
      cell(row, page.id);
      const pick = document.createElement('select');
      pick.className = 'users-page-owner';
      pick.setAttribute('aria-label', 'Assign ' + (page.name || page.id));
      pick.append(new Option('Anyone (not assigned)', ''), ...users.map(user => new Option(user.name + ' (' + user.username + ')', user.username)));
      if (page.username && !users.some(user => user.username === page.username)) pick.add(new Option(page.username, page.username));
      pick.value = page.username || '';
      pick.disabled = busy;
      pick.onchange = () => run(async () => {
        try {
          await request('/api/page-owners', { pageId: page.id, pageName: page.name, username: pick.value });
        } catch (error) {
          pick.value = page.username || '';
          return message(error.message, true, 'pages-feedback');
        }
        page.username = pick.value;
        message(pick.value ? `${page.name || page.id} now belongs to ${pick.value}.` : `${page.name || page.id} is open to everyone again.`, false, 'pages-feedback');
      });
      cell(row, pick);
    }
    if (!rows.length) emptyRow(body, 3, pages.length ? 'No Page matches.' : 'No Pages loaded.');
    else if (rows.length > 300) emptyRow(body, 3, `Showing 300 of ${rows.length}. Search to narrow the list.`);
  }
  // Refresh asks Meta again (the server otherwise keeps the Page list for 6 hours), so a newly added Page shows up.
  async function loadPages(fresh = false) {
    message('Loading Pages…', false, 'pages-feedback');
    try {
      const [owners, list] = await Promise.all([
        request('/api/page-owners'),
        request('/api/meta/pages?all=1' + (fresh ? '&refresh=1' : '')).catch(error => ({ rows: [], error: error.message }))
      ]);
      const byId = new Map();
      for (const page of list.rows || []) byId.set(String(page.id), { id: String(page.id), name: page.name || '', username: '' });
      for (const owner of owners.rows || []) byId.set(owner.page_id, { id: owner.page_id, name: byId.get(owner.page_id)?.name || owner.page_name || '', username: owner.username });
      pages = [...byId.values()].sort((a, b) => Boolean(b.username) - Boolean(a.username) || a.name.localeCompare(b.name, 'vi'));
      const assigned = pages.filter(page => page.username).length;
      message(list.error ? "Couldn't load Pages from Meta: " + list.error : `${pages.length} Pages · ${assigned} assigned`, Boolean(list.error), 'pages-feedback');
    } catch (error) {
      message(error.message, true, 'pages-feedback');
    }
    renderPages();
  }
  function detailText(row) {
    const detail = row.detail || {};
    if (row.action === 'create') return [detail.name, detail.ads ? detail.ads + ' ad' : '', detail.error ? 'Error: ' + detail.error : ''].filter(Boolean).join(' · ');
    if (row.action === 'edit') return (detail.fields || []).join(', ');
    return detail.status || '';
  }
  async function loadActivity() {
    const body = get('activity-rows');
    message('Loading…', false, 'activity-feedback');
    try {
      const username = get('activity-filter').value;
      const data = await request('/api/meta-activity?' + new URLSearchParams({ limit: '200', ...(username && { username }) }));
      body.replaceChildren();
      for (const item of data.rows || []) {
        const row = body.insertRow();
        row.setAttribute('role', 'row');
        cell(row, time(item.created_at));
        cell(row, item.name ? item.name + ' (' + item.username + ')' : item.username);
        cell(row, actionNames[item.action] || item.action);
        cell(row, item.account_id);
        cell(row, (typeNames[item.object_type] || item.object_type) + ' ' + item.object_id
          + (item.campaign_id && item.campaign_id !== item.object_id ? ' · campaign ' + item.campaign_id : ''));
        cell(row, detailText(item));
      }
      if (!body.rows.length) emptyRow(body, 6, 'No activity yet.');
      message('', false, 'activity-feedback');
    } catch (error) {
      message(error.message, true, 'activity-feedback');
    }
  }
  get('create').onsubmit = event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(get('create')));
    run(async () => {
      const result = await request('/api/users', { action: 'create', username: data.username.trim().toLowerCase(), name: data.name });
      get('create').reset();
      showSecret(result.username, result.password);
      message('Created account ' + result.username + '.');
      await loadUsers();
    });
  };
  get('secret-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(get('secret-value').textContent);
      message('Password copied.');
    } catch {
      message("Couldn't copy. Select the password and copy it manually.", true);
    }
  };
  get('secret-hide').onclick = hideSecret;
  get('activity-filter').onchange = loadActivity;
  searchSelect(get('activity-filter'));
  get('activity-refresh').onclick = loadActivity;
  get('pages-search').oninput = renderPages;
  get('pages-assigned').onchange = renderPages;
  get('pages-refresh').onclick = () => loadPages(true);
  return {
    open: () => run(async () => {
      message('');
      await loadUsers();
      loadPages();
      await loadActivity();
    }),
    clear: () => {
      hideSecret();
      users = [];
      get('rows').replaceChildren();
      get('activity-rows').replaceChildren();
      pages = [];
      get('pages-rows').replaceChildren();
      message('');
    }
  };
})();
