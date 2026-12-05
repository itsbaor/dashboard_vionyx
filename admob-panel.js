// AdMob report: filter chips (multi-select, applied by AdMob itself), rows/metrics chosen in a drawer, a table
// with a total row and sortable columns, and a chart by date with a breakdown. Ratios (eCPM, match rate, show
// rate, CTR) are always recomputed from summed counts, so totals and "Others" stay correct.
const admobPanel = (() => {
  const el = id => document.getElementById(id);
  const DIMS = [['APP', 'App'], ['AD_UNIT', 'Ad unit'], ['COUNTRY', 'Country'], ['FORMAT', 'Format'], ['AD_SOURCE', 'Ad source'], ['AD_SOURCE_INSTANCE', 'Ad source instance'],
    ['MEDIATION_GROUP', 'Mediation group'], ['PLATFORM', 'Platform'], ['APP_VERSION_NAME', 'App version'], ['DATE', 'Date'], ['WEEK', 'Week'], ['MONTH', 'Month'],
    ['MOBILE_OS_VERSION', 'OS version'], ['GMA_SDK_VERSION', 'GMA SDK version'], ['SERVING_RESTRICTION', 'Serving restriction']];
  const DIM_LABEL = Object.fromEntries(DIMS);
  const FILTERS = ['APP', 'APP_VERSION_NAME', 'AD_UNIT', 'COUNTRY', 'FORMAT', 'AD_SOURCE', 'MEDIATION_GROUP', 'PLATFORM'];
  const NO_EARNINGS = new Set(['APP_VERSION_NAME', 'MOBILE_OS_VERSION', 'GMA_SDK_VERSION']);
  // [key, label, value(row), format, needs earnings]
  const METRICS = [
    ['earnings', 'Estimated earnings', r => r.e, 'money', true],
    ['ecpm', 'Observed eCPM', r => r.i ? r.e / r.i * 1000 : null, 'money', true],
    ['requests', 'Requests', r => r.q, 'num'],
    ['match_rate', 'Match rate', r => r.q ? r.m / r.q : null, 'pct'],
    ['matched', 'Matched requests', r => r.m, 'num'],
    ['show_rate', 'Show rate', r => r.m ? r.i / r.m : null, 'pct'],
    ['impressions', 'Impressions', r => r.i, 'num'],
    ['ctr', 'CTR', r => r.i ? r.c / r.i : null, 'pct'],
    ['clicks', 'Clicks', r => r.c, 'num'],
    ['rpm', 'Earnings / 1K requests', r => r.q ? r.e / r.q * 1000 : null, 'money', true]
  ];
  const MET = Object.fromEntries(METRICS.map(m => [m[0], m]));
  const DEFAULT = { rows: ['APP'], metrics: ['earnings', 'ecpm', 'requests', 'match_rate', 'matched', 'show_rate', 'impressions', 'ctr', 'clicks'], filters: {}, sort: { key: 'earnings', dir: -1 }, tab: 'table', chart: { metric: 'earnings', breakdown: 'APP', top: 10, type: 'line' } };
  const STORE = 'vionyx_admob_view_v2';
  const clone = value => JSON.parse(JSON.stringify(value));
  let state = load();
  let data = null, seq = 0, chartData = null, chartSeq = 0, fresh = false;
  const cache = new Map(), optionCache = new Map();

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (saved && Array.isArray(saved.rows) && Array.isArray(saved.metrics)) return sanitize(saved);
    } catch {}
    return clone(DEFAULT);
  }
  function sanitize(input) {
    const next = { ...clone(DEFAULT), ...input };
    next.rows = (next.rows || []).filter(d => DIM_LABEL[d]);
    if (!next.rows.length) next.rows = ['APP'];
    next.metrics = (next.metrics || []).filter(m => MET[m]);
    if (!next.metrics.length) next.metrics = clone(DEFAULT.metrics);
    next.filters = Object.fromEntries(Object.entries(next.filters || {}).filter(([d, list]) => FILTERS.includes(d) && Array.isArray(list) && list.length));
    next.chart = { ...DEFAULT.chart, ...(next.chart || {}) };
    next.sort = next.sort?.key ? next.sort : clone(DEFAULT.sort);
    return next;
  }
  const save = () => localStorage.setItem(STORE, JSON.stringify(state));
  const noEarnings = dims => dims.some(d => NO_EARNINGS.has(d)) || Object.keys(state.filters).some(d => NO_EARNINGS.has(d));
  const metricsFor = dims => state.metrics.filter(m => !(MET[m][4] && noEarnings(dims)));

  // --- formatting -------------------------------------------------------------------------------------------
  const fmt = (kind, v) => v == null || Number.isNaN(v) ? '—' : kind === 'money' ? money(v) : kind === 'pct' ? (v * 100).toFixed(2) + '%' : compact(Math.round(v));
  const axisFmt = (kind, v) => {
    if (kind === 'pct') return (v * 100).toFixed(v < 0.1 ? 1 : 0) + '%';
    const a = Math.abs(v), s = a >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'k' : kind === 'money' && a < 10 ? v.toFixed(2) : String(Math.round(v));
    return (kind === 'money' ? '$' : '') + s;
  };
  const regions = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch { return null; } })();
  const dimText = (d, v) => {
    if (d === 'COUNTRY' && regions && /^[A-Z]{2}$/.test(v)) { try { return regions.of(v); } catch {} }
    if (d === 'DATE' && /^\d{8}$/.test(v)) return v.slice(0, 4) + '-' + v.slice(4, 6) + '-' + v.slice(6);
    if (d === 'MONTH' && /^\d{6}$/.test(v)) return v.slice(0, 4) + '-' + v.slice(4);
    return v || '—';
  };
  const singleDay = () => { const p = $('#range').value; return p === 'today' || p === 'yesterday' || (p === 'custom' && $('#rangeStart').value && $('#rangeStart').value === $('#rangeEnd').value); };

  // --- data ---------------------------------------------------------------------------------------------------
  async function report(dims, filters = state.filters) {
    const params = new URLSearchParams(rangeQuery());
    params.set('dimensions', dims.join(','));
    params.set('metrics', ['AD_REQUESTS', 'MATCHED_REQUESTS', 'IMPRESSIONS', 'CLICKS', ...(noEarnings(dims) ? [] : ['ESTIMATED_EARNINGS'])].join(','));
    const ids = Object.fromEntries(Object.entries(filters).map(([d, list]) => [d, list.map(item => item.v)]));
    if (Object.keys(ids).length) params.set('filters', JSON.stringify(ids));
    const key = params.toString();
    if (fresh) { cache.clear(); params.set('fresh', '1'); fresh = false; }
    if (!cache.has(key)) {
      cache.set(key, fetch('/api/admob/mediation?' + params, { cache: 'no-store' }).then(async response => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || 'Unable to load the AdMob report.');
        return {
          truncated: body.truncated,
          rows: (body.rows || []).map(row => ({
            d: Object.fromEntries(dims.map(d => [d, row[d] ?? ''])), id: Object.fromEntries(dims.map(d => [d, row['@' + d] ?? row[d] ?? ''])),
            q: +row.AD_REQUESTS || 0, m: +row.MATCHED_REQUESTS || 0, i: +row.IMPRESSIONS || 0, c: +row.CLICKS || 0, e: +row.ESTIMATED_EARNINGS || 0
          }))
        };
      }).catch(error => { cache.delete(key); throw error; }));
      if (cache.size > 40) cache.delete(cache.keys().next().value);
    }
    return cache.get(key);
  }
  const sum = rows => rows.reduce((t, r) => (t.q += r.q, t.m += r.m, t.i += r.i, t.c += r.c, t.e += r.e, t), { q: 0, m: 0, i: 0, c: 0, e: 0 });

  // --- filter chips -------------------------------------------------------------------------------------------
  let openChip = '';
  function renderFilters() {
    const bar = el('admobFilters');
    bar.innerHTML = '<span class="adm-label">Filter</span>' + FILTERS.map(d => {
      const n = state.filters[d]?.length || 0;
      return `<div class="adm-chip" data-chip="${d}"><button type="button" data-active="${n > 0}" aria-expanded="${openChip === d}">${DIM_LABEL[d]}${n ? ` <b>${n}</b>` : ''}</button><div class="adm-pop" hidden></div></div>`;
    }).join('');
    const tags = Object.entries(state.filters).flatMap(([d, list]) => list.map(item => `<span class="adm-tag" title="${esc(DIM_LABEL[d] + ': ' + dimText(d, item.l))}"><span>${esc(DIM_LABEL[d])}: ${esc(dimText(d, item.l))}</span><button type="button" data-untag="${d}" data-value="${esc(item.v)}" aria-label="Remove">${vxIcon('x')}</button></span>`));
    el('admobActive').hidden = !tags.length;
    el('admobActive').innerHTML = tags.length ? 'Active: ' + tags.join('') + '<button type="button" class="adm-tag-clear" data-clear-filters>Clear all</button>' : '';
    if (openChip) openPop(openChip);
  }
  async function openPop(dim) {
    const chip = el('admobFilters').querySelector(`[data-chip="${dim}"]`);
    if (!chip) return;
    const pop = chip.querySelector('.adm-pop');
    pop.hidden = false;
    const picked = new Map((state.filters[dim] || []).map(item => [item.v, item.l]));
    pop.innerHTML = `<input type="search" placeholder="Search ${esc(DIM_LABEL[dim].toLowerCase())}…" aria-label="Search"><div class="adm-pop-list"><div class="adm-pop-empty">Loading…</div></div><div class="adm-pop-foot"><button class="btn" type="button" data-pop="close">Close</button><button class="btn primary" type="button" data-pop="apply">Apply</button></div>`;
    const search = pop.querySelector('input'), list = pop.querySelector('.adm-pop-list');
    search.focus();
    let options = [];
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const shown = options.filter(o => !q || o.l.toLowerCase().includes(q) || o.v.toLowerCase().includes(q)).slice(0, 400);
      list.innerHTML = shown.length ? `<label class="adm-all"><input type="checkbox" data-all ${shown.every(o => picked.has(o.v)) ? 'checked' : ''}><span>Select all${q ? ' shown' : ''}</span><small>${shown.length}</small></label>`
        + shown.map(o => `<label title="${esc(o.l)}"><input type="checkbox" value="${esc(o.v)}" ${picked.has(o.v) ? 'checked' : ''}><span>${esc(o.l)}</span><small>${o.hint}</small></label>`).join('')
        : '<div class="adm-pop-empty">Nothing found.</div>';
      list.onchange = event => {
        const box = event.target;
        if (box.dataset.all !== undefined) { for (const o of shown) box.checked ? picked.set(o.v, o.l) : picked.delete(o.v); draw(); return; }
        const o = options.find(item => item.v === box.value);
        box.checked ? picked.set(o.v, o.l) : picked.delete(o.v);
      };
    };
    search.oninput = draw;
    pop.onclick = event => {
      const action = event.target.closest('[data-pop]')?.dataset.pop;
      if (action === 'close') closePop();
      if (action === 'apply') {
        const list = [...picked].map(([v, l]) => ({ v, l }));
        if (list.length) state.filters[dim] = list; else delete state.filters[dim];
        closePop(); save(); renderFilters(); refresh();
      }
    };
    try {
      options = await filterOptions(dim);
      if (openChip === dim) draw();
    } catch (error) { list.innerHTML = `<div class="adm-pop-empty">${esc(error.message)}</div>`; }
  }
  // Options for one filter: that dimension under the other active filters, highest earnings first.
  async function filterOptions(dim) {
    const others = Object.fromEntries(Object.entries(state.filters).filter(([d]) => d !== dim));
    const dims = dim === 'AD_UNIT' ? ['AD_UNIT', 'APP'] : [dim];
    const result = await report(dims, others);
    const merged = new Map();
    for (const r of result.rows) {
      const v = r.id[dim], label = dim === 'AD_UNIT' ? `${r.d.AD_UNIT} · ${r.d.APP}` : dimText(dim, r.d[dim]);
      const o = merged.get(v) || { v, l: label, e: 0, q: 0 };
      o.e += r.e; o.q += r.q; merged.set(v, o);
    }
    const earn = !noEarnings(dims);
    for (const item of state.filters[dim] || []) if (!merged.has(item.v)) merged.set(item.v, { v: item.v, l: item.l, e: 0, q: 0 });
    return [...merged.values()].sort((a, b) => (earn ? b.e - a.e : b.q - a.q) || a.l.localeCompare(b.l)).map(o => ({ ...o, hint: earn ? money(o.e) : compact(o.q) }));
  }
  function closePop() {
    openChip = '';
    for (const pop of el('admobFilters').querySelectorAll('.adm-pop')) pop.hidden = true;
    for (const b of el('admobFilters').querySelectorAll('.adm-chip>button')) b.setAttribute('aria-expanded', 'false');
  }
  el('admobFilters').addEventListener('click', event => {
    const button = event.target.closest('.adm-chip>button');
    if (!button) return;
    const dim = button.parentElement.dataset.chip;
    const again = openChip === dim;
    closePop();
    if (!again) { openChip = dim; button.setAttribute('aria-expanded', 'true'); openPop(dim); }
  });
  el('admobActive').addEventListener('click', event => {
    const tag = event.target.closest('[data-untag]');
    if (tag) {
      const d = tag.dataset.untag;
      state.filters[d] = (state.filters[d] || []).filter(item => item.v !== tag.dataset.value);
      if (!state.filters[d].length) delete state.filters[d];
    } else if (event.target.closest('[data-clear-filters]')) state.filters = {};
    else return;
    save(); renderFilters(); refresh();
  });
  document.addEventListener('click', event => { if (openChip && !event.target.closest('.adm-chip')) closePop(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') { if (openChip) closePop(); if (!el('admobDrawer').hidden) closeDrawer(); } });

  // --- table --------------------------------------------------------------------------------------------------
  function shownRows() {
    if (!data) return [];
    const q = el('admobSearch').value.trim().toLowerCase();
    const dims = data.dims, key = state.sort.key, dir = state.sort.dir;
    const value = row => MET[key] ? MET[key][2](row) : dimText(key, row.d[key]);
    return data.rows.filter(row => !q || dims.some(d => (row.d[d] + ' ' + dimText(d, row.d[d])).toLowerCase().includes(q)))
      .sort((a, b) => {
        const x = value(a), y = value(b);
        if (x == null && y == null) return 0;
        if (x == null) return 1;
        if (y == null) return -1;
        return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir || b.e - a.e;
      });
  }
  function renderTable() {
    const head = el('admobHead'), body = el('admobBody');
    if (!data) return;
    const dims = data.dims, mets = data.mets, rows = shownRows(), total = sum(rows);
    const sortAttr = key => state.sort.key === key ? ` aria-sort="${state.sort.dir < 0 ? 'descending' : 'ascending'}"` : '';
    head.innerHTML = `<tr>${dims.map(d => `<th data-sort="${d}"${sortAttr(d)}>${DIM_LABEL[d]}</th>`).join('')}${mets.map(m => `<th class="right" data-sort="${m}"${sortAttr(m)}>${MET[m][1]}</th>`).join('')}</tr>`
      + `<tr class="adm-total"><td${dims.length > 1 ? ` colspan="${dims.length}"` : ''}>Total · ${compact(rows.length)} rows</td>${mets.map(m => `<td class="right">${fmt(MET[m][3], MET[m][2](total))}</td>`).join('')}</tr>`;
    body.innerHTML = rows.length ? rows.map(row => `<tr>${dims.map(d => `<td class="adm-dim" title="${esc(row.d[d])}">${esc(dimText(d, row.d[d]))}</td>`).join('')}${mets.map(m => {
      const v = MET[m][2](row);
      if (m === 'earnings') return `<td class="right adm-num adm-money"><span class="adm-share" title="${total.e ? (v / total.e * 100).toFixed(1) + '% of total' : ''}"><i style="width:${total.e ? Math.max(2, v / total.e * 100) : 0}%"></i></span>${fmt('money', v)}</td>`;
      return `<td class="right adm-num">${fmt(MET[m][3], v)}</td>`;
    }).join('')}</tr>`).join('') : `<tr><td colspan="${dims.length + mets.length}" class="no-data">No AdMob data for this period and these filters.</td></tr>`;
  }
  el('admobHead').addEventListener('click', event => {
    const th = event.target.closest('th[data-sort]');
    if (!th) return;
    const key = th.dataset.sort;
    state.sort = state.sort.key === key ? { key, dir: -state.sort.dir } : { key, dir: MET[key] ? -1 : 1 };
    save(); renderTable();
  });
  el('admobSearch').oninput = () => renderTable();
  tablePager('admobBody', { size: 30 });

  // --- chart --------------------------------------------------------------------------------------------------
  const COLORS = ['#536bed', '#18a77f', '#f59e0b', '#e5484d', '#8b5cf6', '#0ea5e9', '#d946ef', '#84cc16', '#f97316', '#14b8a6', '#6366f1', '#ec4899', '#a3a3a3', '#22c55e', '#eab308', '#94a3b8'];
  function renderChartControls() {
    const metrics = metricsFor([state.chart.breakdown].filter(Boolean));
    if (!metrics.includes(state.chart.metric)) state.chart.metric = metrics[0] || 'impressions';
    el('admobChartMetric').innerHTML = (metrics.length ? metrics : ['impressions']).map(m => `<option value="${m}"${m === state.chart.metric ? ' selected' : ''}>${MET[m][1]}</option>`).join('');
    el('admobChartBreak').innerHTML = `<option value="">None (total)</option>` + DIMS.filter(([d]) => !['DATE', 'WEEK', 'MONTH'].includes(d)).map(([d, l]) => `<option value="${d}"${d === state.chart.breakdown ? ' selected' : ''}>${l}</option>`).join('');
    el('admobChartTop').value = String(state.chart.top);
    for (const b of document.querySelectorAll('[data-chart-type]')) b.setAttribute('aria-pressed', String(b.dataset.chartType === state.chart.type));
  }
  async function loadChart() {
    renderChartControls();
    const box = el('admobChart'), id = ++chartSeq, b = state.chart.breakdown;
    box.firstElementChild.outerHTML = '<div class="no-data">Loading chart…</div>';
    const dims = singleDay() ? (b ? [b] : ['APP']) : ['DATE', ...(b ? [b] : [])];
    try {
      const result = await report(dims);
      if (id !== chartSeq) return;
      chartData = { dims, rows: result.rows, single: singleDay() };
      drawChart();
    } catch (error) {
      if (id === chartSeq) box.firstElementChild.outerHTML = `<div class="no-data">${esc(error.message)}</div>`;
    }
  }
  function drawChart() {
    const box = el('admobChart'), legend = el('admobLegend');
    if (!chartData) return;
    const metric = MET[state.chart.metric], kind = metric[3], b = state.chart.breakdown, top = Number(state.chart.top) || 10;
    const byName = (row, dim) => dim === 'AD_UNIT' ? row.d.AD_UNIT : dimText(dim, row.d[dim]);
    const rankKey = MET.earnings && !noEarnings(chartData.dims) ? 'e' : 'i';
    const W = Math.max(320, box.clientWidth - 24), H = 340, L = 58, R = 12, T = 14, B = 34;
    if (chartData.single) {
      // One day: ranking bars of the breakdown (no time axis).
      const dim = chartData.dims[0];
      const groups = new Map();
      for (const r of chartData.rows) { const k = byName(r, dim); groups.set(k, sum([groups.get(k) || sum([]), r])); }
      const list = [...groups].map(([name, t]) => ({ name, t, v: metric[2](t) })).filter(x => x.v != null).sort((x, y) => y.v - x.v).slice(0, top);
      const max = Math.max(1e-9, ...list.map(x => x.v)), rowH = Math.min(30, (H - 10) / Math.max(1, list.length)), labelW = Math.min(240, W * 0.34);
      box.firstElementChild.outerHTML = list.length ? `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${list.map((x, i) => {
        const y = 5 + i * rowH, w = (W - labelW - 90) * x.v / max;
        return `<text class="ax" x="${labelW - 8}" y="${y + rowH / 2 + 4}" text-anchor="end">${esc(x.name.length > 34 ? x.name.slice(0, 33) + '…' : x.name)}</text><rect x="${labelW}" y="${y + 4}" width="${Math.max(1, w)}" height="${rowH - 8}" rx="4" fill="${COLORS[i % COLORS.length]}"><title>${esc(x.name)}: ${fmt(kind, x.v)}</title></rect><text class="ax" x="${labelW + w + 6}" y="${y + rowH / 2 + 4}">${fmt(kind, x.v)}</text>`;
      }).join('')}</svg>` : '<div class="no-data">No data.</div>';
      legend.innerHTML = `<span>${esc(metric[1])} by ${esc(DIM_LABEL[dim])} · single day, so ranked instead of a time line</span>`;
      return;
    }
    const days = [...new Set(chartData.rows.map(r => r.d.DATE))].sort();
    const series = new Map();
    for (const r of chartData.rows) {
      const name = b ? byName(r, b) : 'Total';
      const s = series.get(name) || { name, days: new Map(), total: sum([]) };
      s.days.set(r.d.DATE, sum([s.days.get(r.d.DATE) || sum([]), r]));
      s.total = sum([s.total, r]);
      series.set(name, s);
    }
    let list = [...series.values()].sort((x, y) => y.total[rankKey] - x.total[rankKey]);
    if (list.length > top) {
      const rest = list.slice(top), others = { other: true, name: `Others (${rest.length})`, days: new Map(), total: sum(rest.map(s => s.total)) };
      for (const day of days) others.days.set(day, sum(rest.map(s => s.days.get(day)).filter(Boolean)));
      list = [...list.slice(0, top), others];
    }
    const colorOf = i => list[i].other ? '#b4bccb' : COLORS[i % COLORS.length];
    const type = state.chart.type, stacked = type !== 'line', share = type === 'share';
    const values = list.map(s => days.map(day => { const t = s.days.get(day); return t ? metric[2](t) ?? 0 : 0; }));
    if (stacked && kind === 'pct' && !share) state.chart.type = 'line';
    const totals = days.map((_, i) => values.reduce((a, v) => a + v[i], 0));
    const plot = share ? values.map(v => v.map((x, i) => totals[i] ? x / totals[i] : 0)) : values;
    const max = Math.max(1e-9, ...(stacked ? (share ? [1] : totals) : plot.flat()));
    const x = i => L + (days.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (days.length - 1));
    const y = v => T + (H - T - B) * (1 - v / max);
    const yKind = share ? 'pct' : kind;
    let svg = '';
    for (let g = 0; g <= 4; g++) { const v = max * g / 4, yy = y(v); svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/><text class="ax" x="${L - 6}" y="${yy + 3}" text-anchor="end">${axisFmt(yKind, v)}</text>`; }
    const every = Math.ceil(days.length / Math.max(2, Math.floor((W - L) / 70)));
    days.forEach((day, i) => { if (i % every === 0 || i === days.length - 1) svg += `<text class="ax" x="${x(i)}" y="${H - 12}" text-anchor="middle">${dimText('DATE', day).slice(5)}</text>`; });
    if (stacked) {
      const bw = Math.max(3, (W - L - R) / days.length * 0.7), base = days.map(() => 0);
      plot.forEach((v, si) => v.forEach((val, i) => {
        const y0 = y(base[i]), y1 = y(base[i] + val); base[i] += val;
        svg += `<rect x="${x(i) - bw / 2}" y="${y1}" width="${bw}" height="${Math.max(0, y0 - y1)}" fill="${colorOf(si)}"/>`;
      }));
    } else {
      plot.forEach((v, si) => { svg += `<polyline fill="none" stroke="${colorOf(si)}" stroke-width="2" stroke-linejoin="round" points="${v.map((val, i) => `${x(i)},${y(val)}`).join(' ')}"/>` + (days.length < 40 ? v.map((val, i) => `<circle cx="${x(i)}" cy="${y(val)}" r="2.5" fill="${colorOf(si)}"/>`).join('') : ''); });
    }
    svg += `<line id="admobCursor" x1="0" x2="0" y1="${T}" y2="${H - B}" stroke="#94a3b8" stroke-dasharray="3 3" visibility="hidden"/><rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent" data-hover/>`;
    box.firstElementChild.outerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${svg}</svg>`;
    legend.innerHTML = list.map((s, i) => `<span title="${esc(s.name)}"><i style="background:${colorOf(i)}"></i><em>${esc(s.name)}</em> ${fmt(kind, metric[2](s.total))}</span>`).join('');
    const svgEl = box.querySelector('svg'), tip = el('admobTip'), cursor = svgEl.querySelector('#admobCursor');
    svgEl.onmousemove = event => {
      const rect = svgEl.getBoundingClientRect(), px = (event.clientX - rect.left) * W / rect.width;
      if (px < L - 5 || px > W - R + 5) { tip.hidden = true; cursor.setAttribute('visibility', 'hidden'); return; }
      const i = Math.max(0, Math.min(days.length - 1, Math.round((px - L) / Math.max(1e-9, (W - L - R) / Math.max(1, days.length - 1)))));
      cursor.setAttribute('x1', x(i)); cursor.setAttribute('x2', x(i)); cursor.setAttribute('visibility', 'visible');
      const lines = list.map((s, si) => ({ name: s.name, v: values[si][i], color: colorOf(si) })).sort((p, q) => q.v - p.v).slice(0, 12);
      tip.innerHTML = `<b>${dimText('DATE', days[i])}</b>` + lines.map(l => `<div><span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${l.color};margin-right:5px"></i>${esc(l.name)}</span><b style="display:inline;margin:0">${fmt(kind, l.v)}</b></div>`).join('');
      tip.hidden = false;
      const left = (event.clientX - box.getBoundingClientRect().left) + 14;
      tip.style.left = Math.min(left, box.clientWidth - tip.offsetWidth - 6) + 'px';
      tip.style.top = '18px';
    };
    svgEl.onmouseleave = () => { tip.hidden = true; cursor.setAttribute('visibility', 'hidden'); };
  }
  el('admobChartMetric').onchange = event => { state.chart.metric = event.target.value; save(); drawChart(); };
  el('admobChartBreak').onchange = event => { state.chart.breakdown = event.target.value; save(); loadChart(); };
  el('admobChartTop').onchange = event => { state.chart.top = Number(event.target.value); save(); drawChart(); };
  for (const b of document.querySelectorAll('[data-chart-type]')) b.onclick = () => { state.chart.type = b.dataset.chartType; save(); renderChartControls(); drawChart(); };
  window.addEventListener('resize', () => { if (state.tab === 'chart' && el('admob-data').classList.contains('active')) drawChart(); });

  // --- rows & metrics drawer ----------------------------------------------------------------------------------
  let draft = null;
  function drawerList(kind) {
    const isDim = kind === 'rows', all = isDim ? DIMS.map(d => d[0]) : METRICS.map(m => m[0]);
    const chosen = draft[kind], order = [...chosen, ...all.filter(k => !chosen.includes(k))];
    const blocked = k => !isDim && MET[k][4] && draft.rows.some(d => NO_EARNINGS.has(d));
    el(isDim ? 'admobDimList' : 'admobMetList').innerHTML = order.map(k => {
      const on = chosen.includes(k), index = chosen.indexOf(k);
      return `<label class="adm-field" data-off="${blocked(k)}"><input type="checkbox" data-kind="${kind}" value="${k}" ${on ? 'checked' : ''} ${blocked(k) ? 'disabled' : ''}><span>${isDim ? DIM_LABEL[k] : MET[k][1]}</span><button type="button" data-move="-1" data-kind="${kind}" data-key="${k}" ${on && index > 0 ? '' : 'disabled'} aria-label="Move up">↑</button><button type="button" data-move="1" data-kind="${kind}" data-key="${k}" ${on && index < chosen.length - 1 ? '' : 'disabled'} aria-label="Move down">↓</button></label>`;
    }).join('');
    el(isDim ? 'admobDimCount' : 'admobMetCount').textContent = `${chosen.length}/${all.length}`;
  }
  function openDrawer() { draft = clone({ rows: state.rows, metrics: state.metrics }); drawerList('rows'); drawerList('metrics'); el('admobDrawer').hidden = el('admobShade').hidden = false; }
  function closeDrawer() { el('admobDrawer').hidden = el('admobShade').hidden = true; }
  el('admobDrawer').addEventListener('change', event => {
    const box = event.target.closest('input[data-kind]');
    if (!box) return;
    const list = draft[box.dataset.kind];
    if (box.checked && !list.includes(box.value)) list.push(box.value);
    if (!box.checked) draft[box.dataset.kind] = list.filter(k => k !== box.value);
    drawerList('rows'); drawerList('metrics');
  });
  el('admobDrawer').addEventListener('click', event => {
    const move = event.target.closest('[data-move]');
    if (!move) return;
    event.preventDefault();
    const list = draft[move.dataset.kind], i = list.indexOf(move.dataset.key), j = i + Number(move.dataset.move);
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    drawerList(move.dataset.kind);
  });
  el('admobEdit').onclick = openDrawer;
  el('admobDrawerClose').onclick = closeDrawer;
  el('admobShade').onclick = closeDrawer;
  el('admobReset').onclick = () => { draft = clone({ rows: DEFAULT.rows, metrics: DEFAULT.metrics }); drawerList('rows'); drawerList('metrics'); };
  el('admobApply').onclick = () => {
    if (!draft.rows.length) return say('Choose at least one row dimension.');
    const metrics = draft.metrics.filter(m => !(MET[m][4] && draft.rows.some(d => NO_EARNINGS.has(d))));
    if (!metrics.length) return say('Choose at least one metric.');
    state.rows = draft.rows; state.metrics = draft.metrics;
    if (!MET[state.sort.key] && !state.rows.includes(state.sort.key)) state.sort = { key: metrics.includes('earnings') ? 'earnings' : metrics[0], dir: -1 };
    closeDrawer(); save(); refresh();
  };

  // --- tabs, link, csv ----------------------------------------------------------------------------------------
  function showTab(tab) {
    state.tab = tab; save();
    for (const b of document.querySelectorAll('[data-adm-tab]')) b.setAttribute('aria-selected', String(b.dataset.admTab === tab));
    el('admobTablePane').hidden = tab !== 'table';
    el('admobChartPane').hidden = tab !== 'chart';
    el('admobSearch').hidden = tab !== 'table';
    if (tab === 'chart') loadChart();
  }
  for (const b of document.querySelectorAll('[data-adm-tab]')) b.onclick = () => showTab(b.dataset.admTab);
  el('admobLink').onclick = async () => {
    const link = location.origin + '/#admob=' + btoa(unescape(encodeURIComponent(JSON.stringify({ ...state, period: $('#range').value }))));
    try { await navigator.clipboard.writeText(link); say('Link copied'); } catch { prompt('Copy this link', link); }
  };
  el('admobCsv').onclick = () => {
    if (!data) return;
    const rows = shownRows(), total = sum(rows);
    const lines = [[...data.dims.map(d => DIM_LABEL[d]), ...data.mets.map(m => MET[m][1])], ['Total', ...data.dims.slice(1).map(() => ''), ...data.mets.map(m => MET[m][2](total) ?? '')],
      ...rows.map(r => [...data.dims.map(d => dimText(d, r.d[d])), ...data.mets.map(m => MET[m][2](r) ?? '')])];
    const csv = lines.map(line => line.map(v => '"' + String(v).replaceAll('"', '""') + '"').join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), a = document.createElement('a');
    a.href = url; a.download = `admob-${$('#range').value}-${data.dims.join('-').toLowerCase()}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  const reload = () => { fresh = true; optionCache.clear(); refresh(); };

  // --- load ---------------------------------------------------------------------------------------------------
  async function refresh() {
    if (!sessionUser || !el('admob-data').classList.contains('active')) return;
    const dims = [...state.rows], mets = metricsFor(dims), id = ++seq;
    el('admobSummary').innerHTML = `Rows: <b>${dims.map(d => DIM_LABEL[d]).join(' → ')}</b> · Metrics: <b>${mets.length}</b> · ${esc($('#periodLabel').textContent)}`;
    el('admobStatus').textContent = 'Loading…';
    el('admobStatus').dataset.error = 'false';
    if (!data) el('admobBody').innerHTML = '<tr><td class="no-data"><span class="spin">↻</span> Loading AdMob report…</td></tr>';
    if (state.tab === 'chart') loadChart();
    try {
      const result = await report(dims);
      if (id !== seq) return;
      data = { dims, mets, rows: result.rows };
      el('admobStatus').textContent = result.truncated ? 'Hit the 100,000-row limit: add filters or fewer rows.' : '';
      renderTable();
    } catch (error) {
      if (id !== seq) return;
      el('admobStatus').textContent = error.message;
      el('admobStatus').dataset.error = 'true';
      if (!data) el('admobBody').innerHTML = `<tr><td class="no-data">${esc(error.message)}</td></tr>`;
    }
  }
  function open() {
    renderFilters();
    showTab(state.tab);
    refresh();
  }
  // A copied link: #admob=<view>. Opens the AdMob tab with that exact view once signed in.
  function fromLink() {
    const match = location.hash.match(/^#admob=(.+)$/);
    if (!match) return false;
    try {
      const view = JSON.parse(decodeURIComponent(escape(atob(match[1]))));
      state = sanitize(view); save();
      history.replaceState(null, '', location.pathname);
      if (view.period && view.period !== 'custom' && view.period !== $('#range').value && typeof setPeriod === 'function') setPeriod(view.period);
    } catch { return false; }
    document.querySelector('.nav button[data-view="admob-data"]')?.click();
    return true;
  }
  return { open, refresh, reload, fromLink };
})();
function loadAdmobDetail() { admobPanel.open(); }
