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
      request.onerror = () => reject(new Error('Mất kết nối khi đang up.'));
      // A part that stalls (sleeping laptop, dead Wi-Fi) is retried instead of hanging forever.
      request.timeout = 300000;
      request.ontimeout = () => reject(new Error('Phần này up quá lâu, đang thử lại.'));
      request.send(blob);
    });
  }
  function check(file) {
    if (!Object.hasOwn(TYPES, file.type)) return 'Chỉ nhận video MP4/MOV hoặc ảnh JPG/PNG.';
    if (file.size > TYPES[file.type]) return file.type.startsWith('video/') ? 'Video tối đa 4 GB.' : 'Ảnh tối đa 30 MB.';
    return '';
  }
  // progress(sent, total, secondsLeft) and state('retry' | 'finishing') report back to the caller's UI.
  async function upload(file, { progress = () => {}, state = () => {} } = {}) {
    const info = await probe(file);
    const started = await post('upload/start', { name: file.name, type: file.type, size: file.size, duration: info.duration, width: info.width, height: info.height });
    if (info.thumb) fetch('/api/media/thumb?id=' + started.id, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: info.thumb }).catch(() => {});
    const parts = [], began = Date.now();
    try {
      for (let part = 1; part <= started.parts; part++) {
        const offset = (part - 1) * started.part_size, blob = file.slice(offset, Math.min(file.size, offset + started.part_size));
        for (let attempt = 1; ; attempt++) {
          try {
            parts.push(await sendPart(started.id, part, blob, loaded => {
              const sent = offset + loaded, seconds = (Date.now() - began) / 1000;
              progress(sent, file.size, seconds > 2 && sent ? Math.round((file.size - sent) / (sent / seconds)) : 0);
            }));
            break;
          } catch (error) {
            if (attempt >= 8 || (error.status && error.status < 500 && error.status !== 429)) throw error;
            state('retry', part);
            // Wait for the connection to come back, then back off a little more each time (max 30 s).
            if (!navigator.onLine) await new Promise(resolve => addEventListener('online', resolve, { once: true }));
            await new Promise(resolve => setTimeout(resolve, Math.min(30000, 2000 * attempt)));
          }
        }
      }
      state('finishing');
      const { item } = await post('upload/complete', { id: started.id, parts });
      return { ...item, thumb: info.thumb ? '/api/media/thumb/' + started.id : '' };
    } catch (error) {
      post('upload/abort', { id: started.id }).catch(() => {});
      throw error;
    }
  }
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
  const waitText = (seconds, throttled) => !seconds ? 'Đang chờ lượt…'
    : throttled ? `Meta giới hạn tốc độ acc này, tự chạy tiếp sau ${seconds > 90 ? Math.ceil(seconds / 60) + ' phút' : seconds + 's'}` : `Mạng/Meta chập chờn, tự thử lại sau ${seconds}s`;
  return { megabytes, clock, probe, upload, post, check, copy, waitText };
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
    const check = element('button', 'ml-check', '✓');
    check.type = 'button';
    check.setAttribute('aria-pressed', String(selected.has(item.id)));
    check.setAttribute('aria-label', 'Chọn ' + item.name);
    check.onclick = () => toggle(item.id);
    const open = element('button', 'ml-open');
    open.type = 'button';
    open.setAttribute('aria-label', 'Xem chi tiết ' + item.name);
    open.onclick = event => event.shiftKey || event.ctrlKey || event.metaKey || selected.size ? toggle(item.id) : openDetail(item.id);
    const thumb = element('span', 'ml-thumb');
    if (item.thumb) {
      const image = element('img');
      image.loading = 'lazy'; image.alt = ''; image.src = item.thumb;
      image.onerror = () => { image.remove(); thumb.prepend(item.kind === 'video' ? '▶' : '▧'); };
      thumb.append(image);
    } else thumb.textContent = item.kind === 'video' ? '▶' : '▧';
    if (item.kind === 'video' && item.duration) thumb.append(element('span', 'ml-duration', clock(item.duration)));
    const name = element('span', 'ml-name', item.name);
    const meta = element('span', 'ml-meta', `${megabytes(item.size)} · ${item.uploaded_by}`);
    meta.append(element('small', 'ml-keep', keepText(item)));
    const count = item.accounts.length;
    const badge = element('span', 'ml-badge', count ? `Có trên ${count} acc` : 'Chưa copy');
    badge.dataset.on = String(Boolean(count));
    open.append(thumb, name, meta, badge);
    card.append(open, check);
    return card;
  }
  // Originals stay 48 hours (long enough to copy into ad accounts), then only the copies on Meta remain.
  function keepText(item) {
    if (item.original === false) return 'File gốc đã xoá · chỉ còn trên Meta';
    const hours = Math.max(0, Math.round((item.kept_until - Date.now()) / 3600000));
    return !item.kept_until ? '' : hours >= 1 ? `File gốc tự xoá sau ${hours} giờ` : 'File gốc sắp tự xoá';
  }
  function render() {
    const total = items.reduce((sum, item) => sum + item.size, 0);
    const videos = items.filter(item => item.kind === 'video').length;
    get('stats').textContent = items.length ? `${videos} video · ${items.length - videos} ảnh · ${megabytes(total)}` : 'Chưa có file nào';
    const rows = visible(), grid = get('grid');
    get('drop').dataset.compact = String(items.length > 0);
    grid.dataset.picking = String(selected.size > 0);
    grid.replaceChildren(...rows.slice(0, 600).map(tile));
    if (!rows.length) {
      const empty = element('div', 'ml-empty');
      empty.append(element('b', '', items.length ? 'Không có file nào khớp bộ lọc' : 'Thư viện đang trống'),
        element('span', '', items.length ? 'Thử đổi từ khoá, loại file hoặc chọn "Cả team".' : 'Kéo thả video vào ô phía trên để bắt đầu. File nằm ở đây kể cả khi ad account bị khoá.'));
      grid.append(empty);
    }
    get('select-all').textContent = rows.length && rows.every(item => selected.has(item.id)) ? 'Bỏ chọn tất cả' : 'Chọn tất cả';
    renderBar();
  }
  function renderBar() {
    const chosen = [...selected].map(byId).filter(Boolean);
    get('bar').hidden = !chosen.length;
    get('count').textContent = `${chosen.length} đã chọn · ${megabytes(chosen.reduce((sum, item) => sum + item.size, 0))}`;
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
    const state = element('small', '', 'Đang chờ…');
    const copies = element('div', 'ml-qcopies');
    row.append(name, bar, state, copies);
    get('queue').append(row);
    return { row, bar, state, copies };
  }
  // Ad accounts that receive every new upload right after it lands in the library (remembered on this browser).
  const AUTO = 'vionyx_media_auto';
  const autoKey = () => AUTO + ':' + me();
  const readAuto = () => { try { return (JSON.parse(localStorage.getItem(autoKey())) || []).filter(item => /^act_\d+$/.test(item?.id)); } catch { return []; } };
  let autoAccounts = [];
  function renderAuto() {
    const names = autoAccounts.map(item => item.name || item.id);
    get('auto-list').textContent = names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '') : 'Không, chỉ lưu vào thư viện';
    get('auto-list').title = names.join(', ');
    get('auto-pick').textContent = names.length ? 'Đổi' : 'Chọn ad account';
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
      const line = element('small', '', `→ ${accountName(account)}: chờ…`);
      ui.copies.append(line);
      try {
        line.textContent = `→ ${accountName(account)}: đang copy…`;
        await VionyxLibrary.copy(item, account,
          share => { line.textContent = `→ ${accountName(account)}: ${share ? Math.round(share * 100) + '%' : 'đang copy…'}`; line.title = ''; },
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
        ui.state.textContent = 'Đang chuẩn bị…';
        const item = await VionyxLibrary.upload(file, {
          progress: (sent, size, left) => {
            ui.bar.value = Math.floor(sent * 100 / size);
            ui.state.textContent = `${megabytes(sent)} / ${megabytes(size)}` + (left ? ` · còn ${clock(left)}` : '');
          },
          state: (step, part) => { ui.state.textContent = step === 'retry' ? `Mạng chập chờn, thử lại phần ${part}…` : 'Đang hoàn tất…'; }
        });
        ui.bar.value = 100;
        ui.state.textContent = 'Đã vào thư viện ✓';
        items = [{ ...item, accounts: [] }, ...items.filter(entry => entry.id !== item.id)];
        render();
        const failed = autoAccounts.length ? await autoCopy(item, ui) : 0;
        if (autoAccounts.length) ui.state.textContent = failed ? `Đã vào thư viện ✓ · ${failed} acc lỗi: chọn file trong thư viện rồi bấm Copy để thử lại` : `Đã vào thư viện và ${autoAccounts.length} ad account ✓`;
        ui.row.dataset.done = String(!failed);
        if (!failed) setTimeout(() => ui.row.remove(), autoAccounts.length ? 15000 : 6000);
      } catch (error) {
        ui.state.textContent = error.message;
        ui.state.dataset.error = 'true';
      }
    };
    const pending = [...jobs];
    await Promise.all(Array.from({ length: Math.min(2, pending.length) }, async () => { while (pending.length) await work(pending.shift()); }));
  }
  // ---- detail drawer
  async function openDetail(id) {
    const item = byId(id);
    if (!item) return;
    detail = id;
    const drawer = get('drawer'), body = get('drawer-body');
    drawer.hidden = false;
    get('drawer-title').textContent = item.name;
    body.replaceChildren(element('p', 'ml-sub', 'Đang tải…'));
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
    fact('Dung lượng', megabytes(item.size));
    fact('Thời lượng', item.kind === 'video' ? clock(item.duration) : '');
    fact('Kích thước', item.width ? `${item.width} × ${item.height}` : '');
    fact('Người up', item.uploaded_by);
    fact('Ngày up', new Date(item.created_at).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }));
    fact('File gốc', original
      ? 'Tự xoá lúc ' + new Date(item.kept_until).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
      : 'Đã xoá khỏi tool, video vẫn nằm trên các acc bên dưới');
    const nodes = [preview];
    if (!original) nodes.push(element('p', 'ml-sub', 'Copy sang acc mới vẫn được: tool lấy video từ một acc đã có trên Meta.'));
    if (canEdit(item)) {
      const rename = element('form', 'ml-rename');
      const input = element('input'); input.value = item.name; input.maxLength = 200; input.setAttribute('aria-label', 'Tên file');
      const save = element('button', 'btn', 'Đổi tên'); save.type = 'submit';
      rename.append(input, save);
      rename.onsubmit = async event => {
        event.preventDefault();
        try {
          const result = await request('/api/media/rename', { id, name: input.value });
          item.name = result.name;
          get('drawer-title').textContent = result.name;
          render();
          message('Đã đổi tên.');
        } catch (error) { message(error.message, true); }
      };
      nodes.push(rename);
    }
    nodes.push(facts);
    const copies = element('div', 'ml-copies');
    copies.append(element('h4', '', data.copies.length ? `Đã có trên ${data.copies.length} ad account` : 'Chưa copy sang ad account nào'));
    for (const copy of data.copies) {
      const row = element('div', 'ml-copy-row');
      const link = element('a', '', accountName(copy.account_id)); link.href = adsManager(copy.account_id); link.target = '_blank'; link.rel = 'noopener';
      row.append(link, element('small', '', `${copy.account_id} · ${item.kind === 'video' ? 'video ID' : 'hash'} ${copy.meta_id}`));
      copies.append(row);
    }
    nodes.push(copies);
    const actions = element('div', 'ml-drawer-actions');
    const copyButton = element('button', 'btn primary', 'Copy sang ad account'); copyButton.type = 'button';
    copyButton.onclick = () => openCopy([id]);
    const download = element('a', 'btn', 'Tải về'); download.href = `/api/media/file/${id}?download=1`; download.download = item.name;
    actions.append(copyButton);
    if (original) actions.append(download);
    if (canEdit(item)) {
      const remove = element('button', 'btn ml-danger', 'Xoá'); remove.type = 'button';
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
      const sub = element('small', '', [account.id.slice(4), account.currency, off ? 'không dùng được' : ''].filter(Boolean).join(' · '));
      row.append(box, text, sub);
      if (has) row.append(Object.assign(element('span', 'ml-badge', has === chosenItems.length ? 'Đã có' : `Có ${has}/${chosenItems.length}`), { title: 'Số file đã có sẵn trên acc này' }));
      return row;
    }));
    if (!shown.length) list.append(element('p', 'ml-sub', accounts ? 'Không có ad account nào khớp.' : 'Đang tải danh sách ad account…'));
  }
  function updateCopySummary() {
    if (picking) {
      get('copy-summary').textContent = copyChosen.size ? `File mới sẽ tự copy sang ${copyChosen.size} ad account` : 'Chưa chọn acc nào: file chỉ lưu vào thư viện';
      get('copy-start').disabled = false;
      return;
    }
    const chosenItems = copyIds.map(byId).filter(Boolean);
    get('copy-summary').textContent = `${chosenItems.length} file (${megabytes(chosenItems.reduce((sum, item) => sum + item.size, 0))}) → ${copyChosen.size} ad account`;
    // Nothing left to copy once every chosen account already has every chosen file.
    const allThere = copyChosen.size > 0 && chosenItems.every(item => [...copyChosen].every(account => item.accounts.includes(account)));
    get('copy-start').disabled = !copyChosen.size || copying > 0 || allThere;
    const someThere = chosenItems.some(item => [...copyChosen].some(account => item.accounts.includes(account)));
    get('copy-start').textContent = copying > 0 ? 'Đang copy…' : allThere ? 'Đã có hết ✓' : someThere ? 'Copy phần còn thiếu' : 'Bắt đầu copy';
  }
  let picking = false;
  function dialogMode(pick) {
    picking = pick;
    get('copy-title').textContent = pick ? 'Up xong copy luôn sang ad account' : 'Copy sang ad account';
    get('copy-start').textContent = pick ? 'Lưu lựa chọn' : 'Bắt đầu copy';
    get('copy').querySelector('header p').textContent = pick
      ? 'Mỗi file bạn up vào thư viện sẽ tự copy sang các acc này ngay sau khi up xong. Lựa chọn được nhớ trên trình duyệt này.'
      : 'Chọn một hoặc nhiều ad account. Acc đã có file sẽ hiện "Đã có", copy lại cũng không tốn thêm.';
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
      message(autoAccounts.length ? `File up từ giờ sẽ tự copy sang ${autoAccounts.length} ad account.` : 'Đã tắt tự copy: file chỉ lưu vào thư viện.');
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
      const state = element('small', '', item.accounts.includes(account) ? 'Kiểm tra…' : 'Đang chờ…');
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
        job.state.textContent = 'Đang copy…';
        await VionyxLibrary.copy(job.item, job.account,
          share => { job.bar.value = Math.round(share * 100); job.state.textContent = share ? `Đang copy ${Math.round(share * 100)}%` : 'Đang copy…'; job.state.title = ''; delete job.state.dataset.wait; },
          (seconds, reason, throttled) => { job.state.textContent = VionyxLibrary.waitText(seconds, throttled); job.state.title = reason || ''; job.state.dataset.wait = 'true'; });
        job.bar.value = 100;
        job.state.textContent = 'Xong ✓';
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
    status.replaceChildren(failed ? `${failed} lượt copy lỗi, xem chi tiết ở trên. ` : 'Đã copy xong. Video cần vài phút để Meta xử lý, sau đó vào Ads Manager → Add media → Video là thấy. ');
    for (const account of targets) {
      const link = element('a', '', 'Mở ' + accountName(account)); link.href = adsManager(account); link.target = '_blank'; link.rel = 'noopener';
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
    if (gone) message(`${gone} file đã hết hạn lưu file gốc (48 giờ) nên không tải về được, chỉ còn trên Meta.`, true);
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
    if (!confirm(`Xoá ${targets.length === 1 ? `"${targets[0].name}"` : targets.length + ' file'} khỏi thư viện?\n\nAd đang chạy không bị ảnh hưởng, nhưng sẽ không copy được sang acc mới nữa.`)) return;
    let failed = 0;
    for (const item of targets) {
      try {
        await request('/api/media/delete', { id: item.id });
        items = items.filter(entry => entry.id !== item.id);
        selected.delete(item.id);
      } catch { failed++; }
    }
    if (detail && !byId(detail)) closeDetail();
    message(failed ? `Xoá lỗi ${failed} file.` : `Đã xoá ${targets.length} file.`, Boolean(failed));
    render();
  }
  // ---- wiring
  const savePrefs = () => localStorage.setItem(PREFS, JSON.stringify({ kind: get('kind').value, owner: get('owner').value, sort: get('sort').value }));
  get('search').oninput = render;
  for (const key of ['kind', 'owner', 'sort']) get(key).onchange = () => { savePrefs(); render(); };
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
  get('auto-clear').onclick = () => { saveAuto([]); message('Đã tắt tự copy: file chỉ lưu vào thư viện.'); };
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
