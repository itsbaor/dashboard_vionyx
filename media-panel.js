// Shared upload helpers for the team media library (this page and the Meta creative step).
const VionyxLibrary = (() => {
  const megabytes = bytes => bytes >= 1073741824 ? (bytes / 1073741824).toFixed(2) + ' GB' : Math.max(0.1, bytes / 1048576).toFixed(1) + ' MB';
  const clock = seconds => seconds ? Math.floor(seconds / 60) + ':' + String(Math.round(seconds % 60)).padStart(2, '0') : '';
  const TYPES = { 'video/mp4': 4 * 1073741824, 'video/quicktime': 4 * 1073741824, 'image/jpeg': 30 * 1048576, 'image/png': 30 * 1048576 };
  // Reads duration, size and a small JPEG preview in the browser before the upload starts.
  function probe(file) {
    return new Promise(resolve => {
      const url = URL.createObjectURL(file), done = info => { clearTimeout(timer); URL.revokeObjectURL(url); resolve(info); };
      const timer = setTimeout(() => done({}), 10000);
      const snapshot = (source, width, height, extra) => {
        const scale = Math.min(1, 360 / Math.max(width, height, 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
        try {
          canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(blob => done({ ...extra, width, height, thumb: blob }), 'image/jpeg', 0.78);
        } catch { done({ ...extra, width, height }); }
      };
      if (file.type.startsWith('image/')) {
        const image = new Image();
        image.onload = () => snapshot(image, image.naturalWidth, image.naturalHeight, {});
        image.onerror = () => done({});
        image.src = url;
        return;
      }
      const video = document.createElement('video');
      video.muted = true; video.preload = 'metadata'; video.playsInline = true;
      video.onloadedmetadata = () => { video.currentTime = Math.min(1, (video.duration || 2) / 2); };
      video.onseeked = () => snapshot(video, video.videoWidth, video.videoHeight, { duration: video.duration });
      video.onerror = () => done({});
      video.src = url;
    });
  }
  async function post(path, body) {
    const response = await fetch('/api/media/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Library request failed.');
    return data;
  }
  function sendPart(id, part, blob, onProgress) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('PUT', `/api/media/upload/part?id=${id}&part=${part}`);
      request.responseType = 'json';
      request.upload.onprogress = event => onProgress(event.loaded);
      request.onload = () => request.status >= 200 && request.status < 300 ? resolve(request.response) : reject(Object.assign(new Error(request.response?.error || 'Upload failed.'), { status: request.status }));
      request.onerror = () => reject(new Error('Connection lost during upload.'));
      // A part that stalls (sleeping laptop, dead Wi-Fi) is retried instead of hanging forever.
      request.timeout = 300000;
      request.ontimeout = () => reject(new Error('This part is taking too long; retrying.'));
      request.send(blob);
    });
  }
  function check(file) {
    if (!Object.hasOwn(TYPES, file.type)) return 'Only MP4/MOV videos and JPG/PNG images are accepted.';
    if (file.size > TYPES[file.type]) return file.type.startsWith('video/') ? 'Videos can be up to 4 GB.' : 'Images can be up to 30 MB.';
    return '';
  }
  // A lost connection pauses every upload on this page at one shared gate, which asks the dashboard every
  // 5 seconds and opens as soon as it answers. Wi-Fi that stays "connected" without internet counts as lost too.
  // After 30 minutes without an answer the uploads stop, keeping what is already sent for Retry.
  const OFFLINE_LIMIT = 30 * 60000, PART_LANES = 2, FILE_LANES = 3;
  let gate = null, offlineSince = 0;
  function waitForNetwork() {
    offlineSince ||= Date.now();
    gate ||= (async () => {
      try {
        for (;;) {
          await new Promise(resolve => setTimeout(resolve, 5000));
          let response = null;
          try { response = await fetch('/api/media/ping', { cache: 'no-store' }); } catch {}
          if (response?.status === 401) throw Object.assign(new Error('Signed out. Sign in again, then click Retry.'), { status: 401 });
          if (response?.ok) { offlineSince = 0; return; }
          if (Date.now() - offlineSince > OFFLINE_LIMIT) throw new Error('No connection for 30 minutes. Check the network, then click Retry.');
        }
      } finally { gate = null; }
    })();
    return gate;
  }
  // Library calls that die on the network (not on an answer from the server) wait for the network, then go again.
  async function steady(call, state) {
    for (;;) {
      try { return await call(); } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        state('offline');
        await waitForNetwork();
        state('resume');
      }
    }
  }
  // Uploads still open on the server, per file, so Retry continues from the first part not yet sent.
  const open = new Map();
  // progress(sent, total, secondsLeft) and state('retry' | 'offline' | 'resume' | 'finishing') report back to the caller's UI.
  async function upload(file, { progress = () => {}, state = () => {}, hidden = false } = {}) {
    let job = open.get(file);
    if (!job) {
      const info = await probe(file);
      const started = await steady(() => post('upload/start', { name: file.name, type: file.type, size: file.size, duration: info.duration, width: info.width, height: info.height, private: Boolean(hidden) }), state);
      if (info.thumb) fetch('/api/media/thumb?id=' + started.id, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: info.thumb }).catch(() => {});
      job = { id: started.id, size: started.part_size, count: started.parts, done: [], thumb: Boolean(info.thumb) };
      open.set(file, job);
    }
    // Two parts of a file go up at once (one connection reaches about 2/3 of a 100 Mbps line; several fill it).
    // job.done[i] holds part i + 1 once the server has it, so Retry sends only the gaps.
    const partBytes = part => Math.min(job.size, file.size - (part - 1) * job.size);
    const sentBefore = job.done.reduce((sum, item, index) => item ? sum + partBytes(index + 1) : sum, 0);
    const began = Date.now(), inFlight = new Map(), todo = [];
    for (let part = 1; part <= job.count; part++) if (!job.done[part - 1]) todo.push(part);
    const report = () => {
      const sent = job.done.reduce((sum, item, index) => item ? sum + partBytes(index + 1) : sum, 0) + [...inFlight.values()].reduce((a, b) => a + b, 0);
      const seconds = (Date.now() - began) / 1000, rate = (sent - sentBefore) / seconds;
      progress(sent, file.size, seconds > 2 && rate > 0 ? Math.round((file.size - sent) / rate) : 0);
    };
    let stopped = false;
    async function sendOne(part) {
      const offset = (part - 1) * job.size, blob = file.slice(offset, offset + partBytes(part));
      for (let failures = 0; ;) {
        try {
          inFlight.set(part, 0);
          const done = await sendPart(job.id, part, blob, loaded => { inFlight.set(part, loaded); report(); });
          inFlight.delete(part);
          job.done[part - 1] = done;
          report();
          return;
        } catch (error) {
          inFlight.delete(part);
          if (error.status && error.status < 500 && error.status !== 429) throw Object.assign(error, { final: true });
          if (!error.status) {
            // No answer at all: the connection dropped. Wait for it; this part goes again from its start.
            // A drop while the dashboard answers at once is not the network: give up after a few.
            state('offline', part);
            const waited = Date.now();
            await waitForNetwork();
            if (Date.now() - waited < 9000 && ++failures >= 8) throw new Error('The upload keeps getting cut off. Click Retry.');
            state('resume', part);
            continue;
          }
          // The server answered with an error: try a few more times, a little later each time.
          if (++failures >= 8) throw error;
          state('retry', part);
          await new Promise(resolve => setTimeout(resolve, Math.min(30000, 2000 * failures)));
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(PART_LANES, todo.length) }, async () => {
        while (todo.length && !stopped) {
          try { await sendOne(todo.shift()); } catch (error) { stopped = true; throw error; }
        }
      }));
      state('finishing');
      const { item } = await steady(() => post('upload/complete', { id: job.id, parts: job.done }), state);
      open.delete(file);
      return { ...item, thumb: job.thumb ? '/api/media/thumb/' + job.id : '' };
    } catch (error) {
      // Kept open for Retry unless the server refused the upload itself (closed, too big, signed out).
      if (error.final || error.status === 401) {
        open.delete(file);
        if (error.status !== 401) post('upload/abort', { id: job.id }).catch(() => {});
      }
      throw error;
    }
  }
  // What each upload state shows in a queue row.
  const stateText = (step, part) => step === 'retry' ? `Server hiccup, retrying part ${part}…`
    : step === 'offline' ? 'No connection, waiting for the network…'
    : step === 'resume' ? 'Connection back, resuming…' : 'Finishing…';
  // Copies one library file into one ad account, step by step, until Meta has all of it.
  // Rate limits, network drops and Meta hiccups are retried from the last confirmed offset, not from zero.
  const sleep = seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000));
  // When Meta rate-limits one ad account, every copy into that account pauses together (instead of each
  // retrying on its own and keeping the limit on), and at most four copies run into the same account at once.
  const cooldown = new Map(), running = new Map();
  async function countdown(seconds, onWait, reason, throttled) {
    for (let left = Math.ceil(seconds); left > 0; left--) { onWait(left, reason, throttled); await sleep(1); }
  }
  async function pauseFor(account, onWait) {
    let waited = false;
    for (;; waited = true) {
      const hold = cooldown.get(account);
      if (hold && hold.until > Date.now()) await countdown((hold.until - Date.now()) / 1000, onWait, hold.reason, true);
      else if ((running.get(account) || 0) >= 4) { onWait(0, '', false); await sleep(1); }
      else { running.set(account, (running.get(account) || 0) + 1); return waited; }
    }
  }
  async function copy(item, account, onProgress = () => {}, onWait = () => {}) {
    let upload = null, failures = 0, share = 0;
    for (;;) {
      if (await pauseFor(account, onWait)) onProgress(share);
      let data, retry = null;
      try {
        const response = await fetch('/api/meta/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account, mediaId: item.id, ...(upload && { upload }) }) });
        data = await response.json().catch(() => ({}));
        if (!response.ok) throw Object.assign(new Error(data.error || 'Copy failed.'), { status: response.status, retryAfter: Number(data.retry_after) || 0 });
      } catch (error) {
        const transient = !error.status || error.status === 429 || error.status >= 500;
        if (!transient || ++failures > (error.status === 429 ? 30 : 8)) throw error;
        if (error.status === 429) {
          const hold = cooldown.get(account);
          const wait = error.retryAfter ? error.retryAfter * 1000 : 60000 * Math.min(failures, 3);
          if (!hold || hold.until < Date.now() + wait / 2) cooldown.set(account, { until: Date.now() + wait, reason: error.message });
          continue;
        }
        retry = error.message;
      } finally {
        running.set(account, running.get(account) - 1);
      }
      if (retry) { await countdown(5 * failures, onWait, retry, false); continue; }
      if (data.done) return data;
      upload = data.upload;
      share = data.size ? data.sent / data.size : 0;
      onProgress(share);
      if (data.retry) {
        if (++failures > 8) throw new Error(data.retry);
        await countdown(5 * failures, onWait, data.retry, false);
      } else failures = 0;
    }
  }
  const waitText = (seconds, throttled) => !seconds ? 'Waiting for a slot…'
    : throttled ? `Meta is rate-limiting this account; resuming in ${seconds > 90 ? Math.ceil(seconds / 60) + ' min' : seconds + 's'}` : `Network or Meta hiccup; retrying in ${seconds}s`;
  return { megabytes, clock, probe, upload, post, check, copy, waitText, stateText, FILE_LANES };
})();

const mediaLibrary = (() => {
  const get = id => document.getElementById('media-' + id);
  const { megabytes, clock } = VionyxLibrary;
  const PREFS = 'vionyx_media_prefs';
  let items = [], accounts = null, loading = null, detail = null, copying = 0;
  const selected = new Set();
  const prefs = (() => { try { return JSON.parse(localStorage.getItem(PREFS)) || {}; } catch { return {}; } })();
  for (const key of ['kind', 'owner', 'sort']) if (prefs[key]) get(key).value = prefs[key];
  const me = () => sessionUser?.email || '';
  const canEdit = item => sessionUser?.role === 'admin' || item.uploaded_by === me();
  const byId = id => items.find(item => item.id === id);
  const accountName = id => accounts?.find(item => item.id === id)?.name || id;
  const adsManager = id => 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=' + id.replace(/^act_/, '');
  function message(text, error = false) {
    get('feedback').textContent = text;
    get('feedback').dataset.error = String(error);
  }
  async function request(path, body) {
    const response = await fetch(path, { cache: 'no-store', ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Request failed.');
    return data;
  }
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  async function load() {
    if (loading) return loading;
    loading = (async () => {
      try {
        items = (await request('/api/media/list?kind=all')).rows;
        for (const id of [...selected]) if (!byId(id)) selected.delete(id);
        message('');
      } catch (error) {
        message(error.message, true);
      } finally {
        loading = null;
        render();
      }
    })();
    return loading;
  }
  function visible() {
    const query = get('search').value.trim().toLowerCase(), kind = get('kind').value, owner = get('owner').value, sort = get('sort').value;
    const rows = items.filter(item => (kind === 'all' || item.kind === kind) && (owner === 'all' || item.uploaded_by === me()) && (!query || item.name.toLowerCase().includes(query)));
    const order = { new: (a, b) => b.created_at - a.created_at, old: (a, b) => a.created_at - b.created_at, big: (a, b) => b.size - a.size, name: (a, b) => a.name.localeCompare(b.name, 'vi') }[sort];
    return rows.sort(order);
  }
  function tile(item) {
    const card = element('article', 'ml-tile');
    card.dataset.selected = String(selected.has(item.id));
    const check = element('button', 'ml-check');
    check.innerHTML = vxIcon('check');
    check.type = 'button';
    check.setAttribute('aria-pressed', String(selected.has(item.id)));
    check.setAttribute('aria-label', 'Select file: ' + item.name);
    check.onclick = () => toggle(item.id);
    const open = element('button', 'ml-open');
    open.type = 'button';
    open.setAttribute('aria-label', 'View details: ' + item.name);
    open.onclick = event => event.shiftKey || event.ctrlKey || event.metaKey || selected.size ? toggle(item.id) : openDetail(item.id);
    const thumb = element('span', 'ml-thumb');
    if (item.thumb) {
      const image = element('img');
      image.loading = 'lazy'; image.alt = ''; image.src = item.thumb;
      image.onerror = () => { image.remove(); thumb.insertAdjacentHTML('afterbegin', vxIcon(item.kind === 'video' ? 'play' : 'image')); };
      thumb.append(image);
    } else thumb.innerHTML = vxIcon(item.kind === 'video' ? 'play' : 'image');
    if (item.kind === 'video' && item.duration) thumb.append(element('span', 'ml-duration', clock(item.duration)));
    const name = element('span', 'ml-name', item.name);
    const meta = element('span', 'ml-meta', `${megabytes(item.size)} · ${item.uploaded_by}${item.private ? ' · Mine only' : ''}`);
    meta.append(element('small', 'ml-keep', keepText(item)));
    const count = item.accounts.length;
    const badge = element('span', 'ml-badge', count ? `On ${count} account${count === 1 ? '' : 's'}` : 'Not copied');
    badge.dataset.on = String(Boolean(count));
    open.append(thumb, name, meta, badge);
    card.append(open, check);
    return card;
  }
  // Originals stay 48 hours (long enough to copy into ad accounts), then only the copies on Meta remain.
  function keepText(item) {
    if (item.original === false) return 'Original deleted · on Meta only';
    const hours = Math.max(0, Math.round((item.kept_until - Date.now()) / 3600000));
    return !item.kept_until ? '' : hours >= 1 ? `Original auto-deletes in ${hours}h` : 'Original auto-deletes soon';
  }
  function render() {
    const total = items.reduce((sum, item) => sum + item.size, 0);
    const videos = items.filter(item => item.kind === 'video').length;
    get('stats').textContent = items.length ? `${videos} video${videos === 1 ? '' : 's'} · ${items.length - videos} image${items.length - videos === 1 ? '' : 's'} · ${megabytes(total)}` : 'No files yet';
    const rows = visible(), grid = get('grid');
    get('drop').dataset.compact = String(items.length > 0);
    grid.dataset.picking = String(selected.size > 0);
    grid.replaceChildren(...rows.slice(0, 600).map(tile));
    if (!rows.length) {
      const empty = element('div', 'ml-empty');
      empty.append(element('b', '', items.length ? 'No files match the filters' : 'The library is empty'),
        element('span', '', items.length ? 'Try another keyword or file type, or pick "Whole team".' : 'Drop videos into the box above to get started. Files stay here even if an ad account gets disabled.'));
      grid.append(empty);
    }
    get('select-all').textContent = rows.length && rows.every(item => selected.has(item.id)) ? 'Deselect all' : 'Select all';
    renderBar();
  }
  function renderBar() {
    const chosen = [...selected].map(byId).filter(Boolean);
    get('bar').hidden = !chosen.length;
    get('count').textContent = `${chosen.length} selected · ${megabytes(chosen.reduce((sum, item) => sum + item.size, 0))}`;
    get('delete').hidden = !chosen.length || !chosen.every(canEdit);
  }
  function toggle(id) {
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    render();
  }
  // ---- upload
  function queueRow(file) {
    const row = element('div', 'ml-qrow');
    const name = element('span', 'ml-qname', `${file.name} · ${megabytes(file.size)}`);
    const bar = element('progress'); bar.max = 100; bar.value = 0;
    const state = element('small', '', 'Waiting…');
    const copies = element('div', 'ml-qcopies');
    row.append(name, bar, state, copies);
    get('queue').append(row);
    return { row, bar, state, copies, file };
  }
  // Ad accounts that receive every new upload right after it lands in the library (remembered on this browser).
  const AUTO = 'vionyx_media_auto';
  const autoKey = () => AUTO + ':' + me();
  const readAuto = () => { try { return (JSON.parse(localStorage.getItem(autoKey())) || []).filter(item => /^act_\d+$/.test(item?.id)); } catch { return []; } };
  let autoAccounts = [];
  function renderAuto() {
    const names = autoAccounts.map(item => item.name || item.id);
    get('auto-list').textContent = names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '') : 'None, library only';
    get('auto-list').title = names.join(', ');
    get('auto-pick').textContent = names.length ? 'Change' : 'Choose ad accounts';
    get('auto-clear').hidden = !names.length;
    get('auto-pick').closest('.ml-auto').dataset.on = String(Boolean(names.length));
  }
  function saveAuto(ids) {
    const known = new Map(autoAccounts.map(entry => [entry.id, entry.name]));
    autoAccounts = ids.map(id => ({ id, name: accounts?.some(item => item.id === id) ? accountName(id) : known.get(id) || id }));
    localStorage.setItem(autoKey(), JSON.stringify(autoAccounts));
    renderAuto();
  }
  async function autoCopy(item, ui) {
    const targets = autoAccounts.map(entry => entry.id);
    let failed = 0;
    const accountName = id => autoAccounts.find(entry => entry.id === id)?.name || id;
    for (const account of targets) {
      const line = element('small', '', `→ ${accountName(account)}: waiting…`);
      ui.copies.append(line);
      try {
        line.textContent = `→ ${accountName(account)}: copying…`;
        await VionyxLibrary.copy(item, account,
          share => { line.textContent = `→ ${accountName(account)}: ${share ? Math.round(share * 100) + '%' : 'copying…'}`; line.title = ''; },
          (seconds, reason, throttled) => { line.textContent = `→ ${accountName(account)}: ${VionyxLibrary.waitText(seconds, throttled)}`; line.title = reason || ''; });
        line.textContent = `→ ${accountName(account)} ✓`;
        line.dataset.done = 'true';
        const current = byId(item.id);
        if (current && !current.accounts.includes(account)) current.accounts.push(account);
        render();
      } catch (error) {
        failed++;
        line.textContent = `→ ${accountName(account)}: ${error.message}`;
        line.dataset.error = 'true';
      }
    }
    return failed;
  }
  async function uploadFiles(files) {
    if (!files.length) return;
    const jobs = files.map(file => ({ file, ui: queueRow(file) }));
    const work = async ({ file, ui }) => {
      try {
        const problem = VionyxLibrary.check(file);
        if (problem) throw new Error(problem);
        ui.state.textContent = 'Preparing…';
        const item = await VionyxLibrary.upload(file, {
          hidden: get('owner').value === 'me',
          progress: (sent, size, left) => {
            ui.bar.value = Math.floor(sent * 100 / size);
            ui.state.textContent = `${megabytes(sent)} / ${megabytes(size)}` + (left ? ` · ${clock(left)} left` : '');
          },
          state: (step, part) => { ui.state.textContent = VionyxLibrary.stateText(step, part); ui.state.dataset.wait = String(step === 'offline'); }
        });
        ui.bar.value = 100;
        ui.state.textContent = 'Added to library ✓';
        items = [{ ...item, accounts: [] }, ...items.filter(entry => entry.id !== item.id)];
        render();
        const failed = autoAccounts.length ? await autoCopy(item, ui) : 0;
        if (autoAccounts.length) ui.state.textContent = failed ? `Added to library ✓ · ${failed} account${failed === 1 ? '' : 's'} failed: select the file in the library and click Copy to retry` : `Added to library and ${autoAccounts.length} ad account${autoAccounts.length === 1 ? '' : 's'} ✓`;
        ui.row.dataset.done = String(!failed);
        if (!failed) setTimeout(() => ui.row.remove(), autoAccounts.length ? 15000 : 6000);
      } catch (error) {
        ui.state.textContent = error.message;
        ui.state.dataset.error = 'true';
        ui.state.dataset.wait = 'false';
        failedUploads.add(ui);
        const retry = element('button', 'ml-qretry', 'Retry');
        retry.type = 'button';
        retry.onclick = () => runUploads([ui]);
        ui.state.append(' ', retry);
      }
      renderRetryAll();
    };
    await runUploads(jobs.map(job => job.ui), work);
  }
  // Failed uploads keep what was sent: Retry (one row, or all) goes on from the first missing part.
  const failedUploads = new Set();
  let uploadWork = null;
  async function runUploads(rows, work = uploadWork) {
    uploadWork = work;
    for (const ui of rows) {
      failedUploads.delete(ui);
      delete ui.state.dataset.error;
      ui.state.textContent = 'Waiting…';
    }
    renderRetryAll();
    const pending = rows.map(ui => ({ file: ui.file, ui }));
    await Promise.all(Array.from({ length: Math.min(VionyxLibrary.FILE_LANES, pending.length) }, async () => { while (pending.length) await work(pending.shift()); }));
  }
  function renderRetryAll() {
    let bar = get('queue').querySelector('.ml-qhead');
    if (!failedUploads.size) { bar?.remove(); return; }
    if (!bar) {
      bar = element('div', 'ml-qhead');
      const button = element('button', 'btn', '');
      button.type = 'button';
      button.onclick = () => runUploads([...failedUploads].filter(ui => ui.row.isConnected));
      bar.append(button);
      get('queue').prepend(bar);
    }
    bar.firstChild.textContent = `Retry ${failedUploads.size} failed upload${failedUploads.size === 1 ? '' : 's'}`;
  }
  // ---- detail drawer
  async function openDetail(id) {
    const item = byId(id);
    if (!item) return;
    detail = id;
    const drawer = get('drawer'), body = get('drawer-body');
    drawer.hidden = false;
    get('drawer-title').textContent = item.name;
    body.replaceChildren(element('p', 'ml-sub', 'Loading…'));
    get('drawer-close').focus();
    let data;
    try { data = await request('/api/media/item?id=' + id); } catch (error) { body.replaceChildren(element('p', 'meta-status', error.message)); return; }
    if (detail !== id) return;
    const original = item.original !== false;
    const preview = item.kind === 'video' && original ? element('video', 'ml-preview') : element('img', 'ml-preview');
    if (!original) { preview.alt = item.name; if (item.thumb) preview.src = item.thumb; else preview.hidden = true; }
    else if (item.kind === 'video') { preview.controls = true; preview.preload = 'metadata'; if (item.thumb) preview.poster = item.thumb; preview.src = '/api/media/file/' + id; }
    else { preview.alt = item.name; preview.src = '/api/media/file/' + id; }
    const facts = element('dl', 'ml-facts');
    const fact = (label, value) => { if (value) facts.append(element('dt', '', label), element('dd', '', value)); };
    fact('Size', megabytes(item.size));
    fact('Duration', item.kind === 'video' ? clock(item.duration) : '');
    fact('Dimensions', item.width ? `${item.width} × ${item.height}` : '');
    fact('Uploaded by', item.uploaded_by);
    fact('Who sees it', item.private ? 'Only the uploader and admins' : 'Whole team');
    fact('Uploaded', new Date(item.created_at).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }));
    fact('Original', original
      ? 'Auto-deletes ' + new Date(item.kept_until).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
      : 'Deleted from the tool; the video is still on the accounts below');
    const nodes = [preview];
    if (!original) nodes.push(element('p', 'ml-sub', 'You can still copy it to new accounts: the tool pulls the video from an account that already has it.'));
    if (canEdit(item)) {
      const rename = element('form', 'ml-rename');
      const input = element('input'); input.value = item.name; input.maxLength = 200; input.setAttribute('aria-label', 'File name');
      const save = element('button', 'btn', 'Rename'); save.type = 'submit';
      rename.append(input, save);
      rename.onsubmit = async event => {
        event.preventDefault();
        try {
          const result = await request('/api/media/rename', { id, name: input.value });
          item.name = result.name;
          get('drawer-title').textContent = result.name;
          render();
          message('Renamed.');
        } catch (error) { message(error.message, true); }
      };
      nodes.push(rename);
      const share = element('button', 'btn', item.private ? 'Share with the whole team' : 'Make it mine only'); share.type = 'button';
      share.onclick = async () => {
        share.disabled = true;
        try {
          const result = await request('/api/media/visibility', { id, private: !item.private });
          item.private = result.private;
          render();
          openDetail(id);
          message(item.private ? 'Only you and admins see this file now.' : 'The whole team sees this file now.');
        } catch (error) { share.disabled = false; message(error.message, true); }
      };
      nodes.push(share);
    }
    nodes.push(facts);
    const copies = element('div', 'ml-copies');
    copies.append(element('h4', '', data.copies.length ? `On ${data.copies.length} ad account${data.copies.length === 1 ? '' : 's'}` : 'Not copied to any ad account yet'));
    for (const copy of data.copies) {
      const row = element('div', 'ml-copy-row');
      const link = element('a', '', accountName(copy.account_id)); link.href = adsManager(copy.account_id); link.target = '_blank'; link.rel = 'noopener';
      row.append(link, element('small', '', `${copy.account_id} · ${item.kind === 'video' ? 'video ID' : 'hash'} ${copy.meta_id}`));
      copies.append(row);
    }
    nodes.push(copies);
    const actions = element('div', 'ml-drawer-actions');
    const copyButton = element('button', 'btn primary', 'Copy to ad accounts'); copyButton.type = 'button';
    copyButton.onclick = () => openCopy([id]);
    const download = element('a', 'btn', 'Download'); download.href = `/api/media/file/${id}?download=1`; download.download = item.name;
    actions.append(copyButton);
    if (original) actions.append(download);
    if (canEdit(item)) {
      const remove = element('button', 'btn ml-danger', 'Delete'); remove.type = 'button';
      remove.onclick = () => removeItems([id]);
      actions.append(remove);
    }
    nodes.push(actions);
    body.replaceChildren(...nodes);
  }
  function closeDetail() {
    detail = null;
    get('drawer').hidden = true;
    get('drawer-body').querySelector('video')?.pause();
    get('drawer-body').replaceChildren();
  }
  // ---- copy to ad accounts
  async function loadAccounts() {
    if (accounts) return accounts;
    const rows = [];
    let after = '';
    for (let page = 0; page < 20; page++) {
      const data = await request('/api/meta/accounts' + (after ? '?after=' + encodeURIComponent(after) : ''));
      rows.push(...data.rows);
      if (!data.next) break;
      after = data.next;
    }
    accounts = rows.sort((a, b) => (Number(a.account_status) !== 1) - (Number(b.account_status) !== 1) || String(a.name).localeCompare(String(b.name)));
    return accounts;
  }
  let copyIds = [];
  const copyChosen = new Set();
  function renderAccounts() {
    const list = get('acc-list'), query = get('acc-search').value.trim().toLowerCase();
    const chosenItems = copyIds.map(byId).filter(Boolean);
    const shown = (accounts || []).filter(account => !query || `${account.name} ${account.id}`.toLowerCase().includes(query)).slice(0, 300);
    list.replaceChildren(...shown.map(account => {
      const off = Number(account.account_status) !== 1;
      const has = chosenItems.filter(item => item.accounts.includes(account.id)).length;
      const row = element('label', 'ml-acc');
      row.dataset.off = String(off);
      const box = element('input'); box.type = 'checkbox'; box.checked = copyChosen.has(account.id); box.disabled = off || copying > 0;
      box.onchange = () => { if (box.checked) copyChosen.add(account.id); else copyChosen.delete(account.id); updateCopySummary(); };
      const text = element('span', 'ml-acc-name', account.name || account.id);
      const sub = element('small', '', [account.id.slice(4), account.currency, off ? 'unavailable' : ''].filter(Boolean).join(' · '));
      row.append(box, text, sub);
      if (has) row.append(Object.assign(element('span', 'ml-badge', has === chosenItems.length ? 'Already there' : `Has ${has}/${chosenItems.length}`), { title: 'Files already on this account' }));
      return row;
    }));
    if (!shown.length) list.append(element('p', 'ml-sub', accounts ? 'No matching ad accounts.' : 'Loading ad accounts…'));
  }
  function updateCopySummary() {
    if (picking) {
      get('copy-summary').textContent = copyChosen.size ? `New uploads will auto-copy to ${copyChosen.size} ad account${copyChosen.size === 1 ? '' : 's'}` : 'No accounts selected: uploads stay in the library only';
      get('copy-start').disabled = false;
      return;
    }
    const chosenItems = copyIds.map(byId).filter(Boolean);
    get('copy-summary').textContent = `${chosenItems.length} file${chosenItems.length === 1 ? '' : 's'} (${megabytes(chosenItems.reduce((sum, item) => sum + item.size, 0))}) → ${copyChosen.size} ad account${copyChosen.size === 1 ? '' : 's'}`;
    // Nothing left to copy once every chosen account already has every chosen file.
    const allThere = copyChosen.size > 0 && chosenItems.every(item => [...copyChosen].every(account => item.accounts.includes(account)));
    get('copy-start').disabled = !copyChosen.size || copying > 0 || allThere;
    const someThere = chosenItems.some(item => [...copyChosen].some(account => item.accounts.includes(account)));
    get('copy-start').textContent = copying > 0 ? 'Copying…' : allThere ? 'All there ✓' : someThere ? 'Copy missing only' : 'Start copy';
  }
  let picking = false;
  function dialogMode(pick) {
    picking = pick;
    get('copy-title').textContent = pick ? 'Auto-copy new uploads to' : 'Copy to ad accounts';
    get('copy-start').textContent = pick ? 'Save selection' : 'Start copy';
    get('copy').querySelector('header p').textContent = pick
      ? 'Every file you upload is copied to these accounts as soon as the upload finishes. Your choice is saved in this browser.'
      : 'Pick one or more ad accounts. Accounts that already have the file show "Already there"; copying again costs nothing.';
  }
  async function openPick() {
    if (copying) return openCopy(copyIds);
    dialogMode(true);
    copyIds = [];
    copyChosen.clear();
    for (const entry of autoAccounts) copyChosen.add(entry.id);
    get('copy-progress').replaceChildren(); get('copy-status').textContent = '';
    get('acc-search').value = '';
    updateCopySummary();
    renderAccounts();
    get('copy').showModal();
    get('acc-search').focus();
    try { await loadAccounts(); } catch (error) { get('copy-status').textContent = error.message; get('copy-status').dataset.error = 'true'; }
    renderAccounts();
  }
  async function openCopy(ids) {
    dialogMode(false);
    copyIds = ids;
    if (!copying) { copyChosen.clear(); get('copy-progress').replaceChildren(); get('copy-status').textContent = ''; }
    get('acc-search').value = '';
    updateCopySummary();
    renderAccounts();
    get('copy').showModal();
    get('acc-search').focus();
    try { await loadAccounts(); } catch (error) { get('copy-status').textContent = error.message; get('copy-status').dataset.error = 'true'; }
    renderAccounts();
  }
  async function startCopy() {
    if (picking) {
      saveAuto([...copyChosen]);
      get('copy').close();
      message(autoAccounts.length ? `New uploads will now auto-copy to ${autoAccounts.length} ad account${autoAccounts.length === 1 ? '' : 's'}.` : 'Auto-copy off: uploads stay in the library only.');
      return;
    }
    const chosenItems = copyIds.map(byId).filter(Boolean), targets = [...copyChosen];
    if (!chosenItems.length || !targets.length) return;
    const progress = get('copy-progress');
    progress.replaceChildren();
    const jobs = [];
    for (const account of targets) for (const item of chosenItems) {
      const row = element('div', 'ml-qrow');
      const bar = element('progress'); bar.max = 100; bar.value = 0;
      const state = element('small', '', item.accounts.includes(account) ? 'Checking…' : 'Waiting…');
      row.append(element('span', 'ml-qname', `${item.name} → ${accountName(account)}`), bar, state);
      progress.append(row);
      jobs.push({ item, account, bar, state });
    }
    copying = jobs.length;
    get('copy-status').textContent = '';
    updateCopySummary();
    renderAccounts();
    let failed = 0;
    const work = async job => {
      try {
        job.state.textContent = 'Copying…';
        await VionyxLibrary.copy(job.item, job.account,
          share => { job.bar.value = Math.round(share * 100); job.state.textContent = share ? `Copying ${Math.round(share * 100)}%` : 'Copying…'; job.state.title = ''; delete job.state.dataset.wait; },
          (seconds, reason, throttled) => { job.state.textContent = VionyxLibrary.waitText(seconds, throttled); job.state.title = reason || ''; job.state.dataset.wait = 'true'; });
        job.bar.value = 100;
        job.state.textContent = 'Done ✓';
        job.state.title = '';
        delete job.state.dataset.wait;
        if (!job.item.accounts.includes(job.account)) job.item.accounts.push(job.account);
        renderAccounts();
      } catch (error) {
        failed++;
        job.state.textContent = error.message;
        job.state.dataset.error = 'true';
      } finally {
        copying--;
      }
    };
    const pending = [...jobs];
    await Promise.all(Array.from({ length: Math.min(6, pending.length) }, async () => { while (pending.length) await work(pending.shift()); }));
    const status = get('copy-status');
    status.dataset.error = String(Boolean(failed));
    status.replaceChildren(failed ? `${failed} cop${failed === 1 ? 'y' : 'ies'} failed; see details above. ` : 'Copy complete. Meta needs a few minutes to process videos, then they appear in Ads Manager → Add media → Video. ');
    for (const account of targets) {
      const link = element('a', '', 'Open ' + accountName(account)); link.href = adsManager(account); link.target = '_blank'; link.rel = 'noopener';
      status.append(link, ' ');
    }
    updateCopySummary();
    renderAccounts();
    render();
    if (detail) openDetail(detail);
  }
  // ---- download and delete
  async function downloadItems(ids) {
    const gone = ids.map(byId).filter(item => item && item.original === false).length;
    if (gone) message(`${gone} file${gone === 1 ? '' : 's'} can't be downloaded: the original expired after 48 hours and only the copies on Meta remain.`, true);
    for (const id of ids) {
      const item = byId(id);
      if (!item || item.original === false) continue;
      const link = element('a'); link.href = `/api/media/file/${id}?download=1`; link.download = item.name;
      document.body.append(link); link.click(); link.remove();
      await new Promise(resolve => setTimeout(resolve, 700));
    }
  }
  async function removeItems(ids) {
    const targets = ids.map(byId).filter(item => item && canEdit(item));
    if (!targets.length) return;
    if (!confirm(`Delete ${targets.length === 1 ? `"${targets[0].name}"` : targets.length + ' files'} from the library?\n\nRunning ads are not affected, but the file can no longer be copied to new accounts.`)) return;
    let failed = 0;
    for (const item of targets) {
      try {
        await request('/api/media/delete', { id: item.id });
        items = items.filter(entry => entry.id !== item.id);
        selected.delete(item.id);
      } catch { failed++; }
    }
    if (detail && !byId(detail)) closeDetail();
    message(failed ? `Couldn't delete ${failed} file${failed === 1 ? '' : 's'}.` : `Deleted ${targets.length} file${targets.length === 1 ? '' : 's'}.`, Boolean(failed));
    render();
  }
  // ---- wiring
  const savePrefs = () => localStorage.setItem(PREFS, JSON.stringify({ kind: get('kind').value, owner: get('owner').value, sort: get('sort').value }));
  get('search').oninput = render;
  // Files uploaded while "Mine" is chosen stay private to the uploader; under "Whole team" they are shared.
  const scopeNote = () => { get('scope').textContent = get('owner').value === 'me' ? 'Uploading to Mine: only you and admins will see these files.' : 'Uploading to the whole team library. Choose Mine below to keep files private.'; };
  scopeNote();
  for (const key of ['kind', 'owner', 'sort']) get(key).onchange = () => { savePrefs(); scopeNote(); render(); };
  get('select-all').onclick = () => {
    const rows = visible(), all = rows.length && rows.every(item => selected.has(item.id));
    for (const item of rows) if (all) selected.delete(item.id); else selected.add(item.id);
    render();
  };
  get('clear').onclick = () => { selected.clear(); render(); };
  get('copy-btn').onclick = () => openCopy([...selected]);
  get('download').onclick = () => downloadItems([...selected]);
  get('delete').onclick = () => removeItems([...selected]);
  get('input').onchange = event => { const files = [...event.target.files]; event.target.value = ''; uploadFiles(files); };
  const view = document.getElementById('media-library'), drop = get('drop');
  // The content column is its own stacking context, so the drawer lives on <body> to sit above the top bar.
  document.body.append(get('drawer'));
  document.querySelectorAll('.nav button').forEach(button => button.addEventListener('click', () => { if (button.dataset.view !== 'media-library') closeDetail(); }));
  document.addEventListener('pointerdown', event => {
    if (!get('drawer').hidden && !get('drawer').contains(event.target) && !get('copy').contains(event.target) && !event.target.closest?.('.ml-tile')) closeDetail();
  });
  view.addEventListener('dragover', event => { if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); drop.classList.add('dragging'); } });
  view.addEventListener('dragleave', event => { if (!view.contains(event.relatedTarget)) drop.classList.remove('dragging'); });
  view.addEventListener('drop', event => { event.preventDefault(); drop.classList.remove('dragging'); uploadFiles([...event.dataTransfer.files]); });
  get('drawer-close').onclick = closeDetail;
  get('acc-search').oninput = renderAccounts;
  get('copy-start').onclick = startCopy;
  get('auto-pick').onclick = openPick;
  get('auto-clear').onclick = () => { saveAuto([]); message('Auto-copy off: uploads stay in the library only.'); };
  renderAuto();
  get('copy-cancel').onclick = () => get('copy').close();
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !view.classList.contains('active') || get('copy').open) return;
    if (!get('drawer').hidden) closeDetail(); else if (selected.size) { selected.clear(); render(); }
  });
  return {
    open: () => { autoAccounts = readAuto(); renderAuto(); return load(); },
    clear: () => {
      items = []; accounts = null; selected.clear(); copyChosen.clear();
      closeDetail();
      if (get('copy').open) get('copy').close();
      get('queue').replaceChildren();
      render();
    }
  };
})();
