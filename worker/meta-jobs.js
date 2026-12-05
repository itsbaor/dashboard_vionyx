// --- Campaign jobs: the builder submits campaigns, the server creates them ---------------------------------
// Each campaign is one job row in D1. A job copies its library media into the ad account, waits until Meta has
// processed every video, then creates the campaign, its ad sets (each checked with validate_only first) and one
// ad per media file. Every step is written to the job's log, and what Meta created is saved as soon as it
// exists, so a retry continues where the job stopped instead of creating things twice.
// Jobs advance in "ticks": POST /api/jobs/tick (a one-minute cron worker, and any open dashboard tab, call it).
// A job is leased while a tick works on it, so two ticks never run the same job at once.
const JOB_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta_job (
    id TEXT PRIMARY KEY,
    batch TEXT NOT NULL,
    created_by TEXT NOT NULL,
    account TEXT NOT NULL,
    account_name TEXT,
    name TEXT NOT NULL,
    origin TEXT NOT NULL,
    spec TEXT NOT NULL,
    progress TEXT NOT NULL DEFAULT '{}',
    state TEXT NOT NULL,
    step TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    log TEXT NOT NULL DEFAULT '[]',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL,
    lease INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS meta_job_due ON meta_job (state, next_at)',
  'CREATE INDEX IF NOT EXISTS meta_job_owner ON meta_job (created_by, created_at)',
  `CREATE TABLE IF NOT EXISTS meta_template (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    name TEXT NOT NULL,
    data TEXT NOT NULL,
    shared INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`
];
const JOB_ACTIVE = ['queued', 'waiting', 'running'];
const JOB_LEASE = 150000;
const JOB_TICK_BUDGET = 25000;
const JOB_MAX_CAMPAIGNS = 50, JOB_MAX_ADSETS = 20, JOB_MAX_ADS = 50;
const JOB_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let jobSchemaReady = null;
async function jobSchema(env) {
  if (!env.DB) throw metaError('Background creation needs the database.', 503);
  jobSchemaReady ||= env.DB.batch(JOB_SCHEMA.map(sql => env.DB.prepare(sql))).catch(error => { jobSchemaReady = null; throw error; });
  return jobSchemaReady;
}
const jobParse = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };
const jobChanges = result => Number(result?.meta?.changes ?? result?.changes ?? 0);

async function jobBody(request, limit = 2000000) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw metaError('Expected a JSON request.', 415);
  const source = await request.text();
  if (source.length > limit) throw metaError('Too much at once: submit fewer campaigns.', 413);
  try {
    const data = JSON.parse(source);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw metaError('Invalid request.');
  }
}

// One media file of an ad set: a team-library file (copied into the account when the job runs) or a file
// already in this ad account.
function jobMedia(item, account) {
  const lib = String(item?.lib || '');
  const metaRef = String(item?.metaId || '');
  const name = String(item?.name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  const adName = String(item?.adName || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  if (lib && !JOB_UUID.test(lib)) throw metaError('Invalid library file.');
  if (!lib) {
    if (!(metaId(metaRef) || /^[a-f0-9]{16,64}$/i.test(metaRef))) throw metaError(`“${name || 'A file'}” has no library copy or Meta ID.`);
    if (String(item?.account || '') !== account) throw metaError(`“${name || 'A file'}” exists only in another ad account. Pick it from the team library instead.`);
  }
  return { lib, metaId: lib ? '' : metaRef, name, adName };
}

// Checks one campaign of the builder and returns the job spec, or throws with the reason.
function jobSpec(campaign) {
  const account = String(campaign?.account || '');
  if (!/^act_\d{5,32}$/.test(account)) throw metaError('Choose an ad account.');
  const adsets = Array.isArray(campaign?.adsets) ? campaign.adsets : [];
  if (!adsets.length || adsets.length > JOB_MAX_ADSETS) throw metaError(`A campaign needs 1 to ${JOB_MAX_ADSETS} ad sets.`);
  const sets = adsets.map((set, index) => {
    const label = adsets.length > 1 ? `Ad set ${index + 1}: ` : '';
    try {
      const input = set?.input && typeof set.input === 'object' && !Array.isArray(set.input) ? { ...set.input } : null;
      if (!input) throw metaError('Missing settings.');
      const media = input.media === 'existing' ? [] : (Array.isArray(set.media) ? set.media : []).map(item => jobMedia(item, account));
      if (input.media !== 'existing' && (!media.length || media.length > JOB_MAX_ADS)) throw metaError(`Choose 1 to ${JOB_MAX_ADS} ${input.media === 'video' ? 'videos' : 'images'}.`);
      // Media IDs are not known yet: placeholders let every other field be checked now.
      metaCampaignSpec({ ...input, ...jobMediaInput(input, media.map((_, i) => input.media === 'video' ? String(1000000 + i) : 'a'.repeat(31) + (i % 10))) });
      return { input, media };
    } catch (error) {
      throw metaError(label + error.message, error.status || 400);
    }
  });
  const name = String(sets[0].input.name || '').trim();
  if (sets.some(set => String(set.input.name || '').trim() !== name || set.input.budgetLevel !== sets[0].input.budgetLevel || set.input.appId !== sets[0].input.appId)) {
    throw metaError('Every ad set of a campaign must share its name, app and budget level.');
  }
  // The builder's own copy of the campaign, so "Edit a copy" can reopen it later (kept only when small).
  const draft = campaign.draft && typeof campaign.draft === 'object' && !Array.isArray(campaign.draft) && JSON.stringify(campaign.draft).length <= 100000 ? campaign.draft : null;
  return { account, name, adsets: sets, ...(draft ? { draft } : {}) };
}
function jobMediaInput(input, ids, media = []) {
  const kind = input.media;
  return {
    videoIds: kind === 'video' ? ids : [], imageHashes: kind === 'image' ? ids : [],
    creativeNames: kind === 'existing' ? [] : media.map(item => item.name),
    adNames: kind === 'existing' ? [] : media.map(item => item.adName || '')
  };
}

// Readiness of one campaign in its ad account, read before anything is created: the account is active, the
// app can be advertised from it, and the Page can be used. Answers are shared within one submit.
// Problems that block a campaign. A rate limit (429) is not one: the job is queued and the server waits for
// Meta, so those are returned apart in issues.busy.
// Private library files and Pages assigned to another user are refused before anything is queued.
async function jobAccess(env, user, spec) {
  await mediaPrivateGuard(env, user, spec.adsets.flatMap(set => set.media.map(item => item.lib).filter(Boolean)));
  await metaPageGuard(env, user, spec.adsets.filter(set => set.input.media !== 'existing').map(set => set.input.pageId));
}

async function jobReadiness(token, spec, memo) {
  const issues = [], busy = [];
  issues.busy = busy;
  const note = (error, text) => (error?.status === 429 ? busy : issues).push(text);
  const once = (key, load) => { if (!memo.has(key)) memo.set(key, load().then(value => ({ value }), error => ({ error }))); return memo.get(key); };
  const account = await once('account:' + spec.account, () => metaAccount(token, spec.account));
  if (account.error) { note(account.error, account.error.message); return issues; }
  const first = spec.adsets[0].input;
  const apps = await once('apps:' + spec.account, async () => {
    const rows = [];
    let after = '';
    for (let page = 0; page < 5; page++) {
      const batch = await metaEdge(token, spec.account + '/advertisable_applications', 'id', after);
      rows.push(...batch.rows.map(row => String(row.id)));
      if (!batch.next) break;
      after = batch.next;
    }
    return rows;
  });
  if (apps.error) note(apps.error, 'Could not list the apps of this ad account: ' + apps.error.message);
  else if (!apps.value.includes(String(first.appId))) issues.push(`App ${first.appId} cannot be advertised from this ad account. Add the ad account to the app in Meta, or pick another account.`);
  const pageIds = new Set(spec.adsets.filter(set => set.input.media !== 'existing').map(set => String(set.input.pageId)));
  if (pageIds.size) {
    const pages = await once('pages:' + spec.account, () => metaPromotePages(token, spec.account));
    if (pages.error) note(pages.error, 'Could not list the Pages of this ad account: ' + pages.error.message);
    else for (const pageId of pageIds) {
      const page = await once(`page:${spec.account}:${pageId}`, () => metaPageCheck(token, spec.account, pageId, pages.value));
      if (page.error) note(page.error, `Page ${pageId}: ${page.error.message}`);
    }
  }
  return issues;
}

function jobLog(progress, step, message, ok = true) {
  progress.log ||= [];
  progress.log.push({ at: Date.now(), step, ok, message: String(message).slice(0, 400) });
  if (progress.log.length > 300) progress.log.splice(0, progress.log.length - 300);
}

async function jobSave(env, job, fields) {
  Object.assign(job, fields);
  const log = job.progress.log || [];
  const progress = { ...job.progress };
  delete progress.log;
  await env.DB.prepare('UPDATE meta_job SET progress = ?, log = ?, state = ?, step = ?, note = ?, attempts = ?, next_at = ?, lease = ?, updated_at = ? WHERE id = ?')
    .bind(JSON.stringify(progress), JSON.stringify(log), job.state, job.step || '', String(job.note || '').slice(0, 500), job.attempts || 0, job.next_at || 0, job.lease || 0, Date.now(), job.id).run();
}

// A wait that is not a failure: Meta still processing, a rate limit, or a network error worth retrying.
const jobWait = (message, seconds, transient = false) => Object.assign(new Error(message), { wait: seconds, transient });
// The ad account (or the app) is near Meta's hourly call limit: the job stops calling and resumes on its own.
function jobLimitWait(account, ms) {
  const pct = metaAccountPct(account), min = Math.max(1, Math.ceil(ms / 60000));
  return Object.assign(jobWait(`Paused for Meta's hourly call limit on this ad account${pct ? ` (${pct}% used)` : ''}. Resumes by itself in about ${min} min.`, Math.ceil(ms / 1000) + 5), { limit: true });
}
// Checked before every Meta call of a job, from what Meta's last answers said about the account.
function jobGate(job) {
  const ms = metaAccountWaitMs(job.account);
  if (ms > 0) throw jobLimitWait(job.account, ms);
}

async function jobMediaStep(env, token, job, spec, deadline) {
  job.progress.media ||= spec.adsets.map(set => set.media.map(() => null));
  const total = spec.adsets.reduce((sum, set) => sum + set.media.length, 0);
  const copiedCount = () => job.progress.media.flat().filter(item => item?.id).length;
  while (copiedCount() < total && Date.now() < deadline) await jobMediaRound(env, token, job, spec, deadline);
  if (copiedCount() < total) throw jobWait(`Copying media into the ad account: ${copiedCount()}/${total}`, 1);
  if (!job.progress.mediaLogged) {
    job.progress.mediaLogged = true;
    jobLog(job.progress, 'media', total ? `All ${total} media file${total === 1 ? '' : 's'} are in the ad account.` : 'No media to copy.');
  }
}
async function jobMediaRound(env, token, job, spec, deadline) {
  const pending = [];
  spec.adsets.forEach((set, s) => set.media.forEach((item, m) => { if (!job.progress.media[s][m]?.id) pending.push({ s, m, item }); }));
  // Files already in the ad account need no copy.
  for (const { s, m, item } of pending.filter(entry => !entry.item.lib)) job.progress.media[s][m] = { id: item.metaId };
  // The same library file used twice is copied once.
  const byLib = new Map();
  for (const entry of pending.filter(entry => entry.item.lib)) (byLib.get(entry.item.lib) || byLib.set(entry.item.lib, []).get(entry.item.lib)).push(entry);
  const libs = [...byLib.keys()];
  let index = 0;
  const runOne = async lib => {
    jobGate(job);
    const entries = byLib.get(lib);
    const state = job.progress.uploads?.[lib];
    const result = await metaPush(env, token, job.account, { mediaId: lib, ...(state && { upload: state }) }, job.origin);
    const kind = spec.adsets[entries[0].s].input.media;
    if (result.done) {
      if ((kind === 'video') !== (result.kind === 'video')) throw metaError(`“${entries[0].item.name}” is ${result.kind === 'video' ? 'a video' : 'an image'}, but its ad set uses ${kind === 'video' ? 'videos' : 'images'}.`);
      for (const entry of entries) job.progress.media[entry.s][entry.m] = { id: String(result.id || result.hash) };
      if (job.progress.uploads) delete job.progress.uploads[lib];
      jobLog(job.progress, 'media', `Copied “${entries[0].item.name}” into the ad account${result.from ? ' (from ' + result.from + ')' : ''}.`);
    } else {
      (job.progress.uploads ||= {})[lib] = result.upload;
      job.progress.share = { ...(job.progress.share || {}), [lib]: result.size ? result.sent / result.size : 0 };
    }
  };
  // Two copies at a time per job: Meta downloads each file itself (file_url) in one call when it can.
  const workers = Array.from({ length: Math.min(2, libs.length) }, async () => {
    while (index < libs.length && Date.now() < deadline) await runOne(libs[index++]);
  });
  await Promise.all(workers);
  job.note = `Copying media into the ad account: ${job.progress.media.flat().filter(item => item?.id).length}/${job.progress.media.flat().length}`;
  await jobSave(env, job, {});
}

async function jobVideoStep(env, token, job, spec) {
  const ids = [...new Set(spec.adsets.flatMap((set, s) => set.input.media === 'video' ? job.progress.media[s].map(item => item.id) : []))];
  if (!ids.length) return;
  jobGate(job);
  const rows = [];
  for (let start = 0; start < ids.length; start += 50) rows.push(...await metaVideoPoll(token, job.account, ids.slice(start, start + 50)));
  const failed = rows.filter(video => video.state === 'error');
  if (failed.length) throw metaError(`Meta could not process ${failed.length} video${failed.length === 1 ? '' : 's'} (${failed.map(video => video.id).join(', ')}). Remove ${failed.length === 1 ? 'it' : 'them'} or upload again.`, 409);
  // A video Meta gave an ID for but no longer has (not in the account's list, "does not exist" when read) is
  // copied again after 15 minutes, twice at most, instead of being polled for hours (each poll is an error).
  const lost = rows.filter(video => video.state === 'unreadable' && /does not exist/i.test(video.error || ''));
  const missing = job.progress.missing ||= {};
  for (const id of Object.keys(missing)) if (!lost.some(video => video.id === id)) delete missing[id];
  const gone = [];
  for (const video of lost) {
    missing[video.id] ||= Date.now();
    if (Date.now() - missing[video.id] > 15 * 60000) gone.push(video.id);
  }
  if (gone.length) {
    const recopies = job.progress.recopies ||= {}, libs = new Map();
    spec.adsets.forEach((set, s) => set.media.forEach((item, m) => {
      const id = job.progress.media[s][m]?.id;
      if (!gone.includes(id)) return;
      if (!item.lib || (recopies[item.lib] || 0) >= 2) throw metaError(`Meta lost the video “${item.name}” (${id}). Remove it from the ad set or upload it again, then retry.`, 409);
      libs.set(item.lib, item.name);
      job.progress.media[s][m] = null;
    }));
    for (const [lib, name] of libs) {
      recopies[lib] = (recopies[lib] || 0) + 1;
      await env.DB.prepare('DELETE FROM media_meta WHERE media_id = ? AND account_id = ?').bind(lib, job.account).run();
      if (job.progress.uploads) delete job.progress.uploads[lib];
      jobLog(job.progress, 'videos', `Meta no longer has “${name}”: copying it into the ad account again.`, false);
    }
    for (const id of gone) delete missing[id];
    job.progress.mediaLogged = false;
    throw jobWait(`Copying ${libs.size} lost video${libs.size === 1 ? '' : 's'} into the ad account again`, 1);
  }
  const ready = rows.filter(video => video.ready).length;
  if (ready < ids.length) {
    // Polled every 1 to 5 minutes: each check is a call on the ad account's hourly limit.
    job.progress.waits = (job.progress.waits || 0) + 1;
    job.progress.videosSince ||= Date.now();
    if (Date.now() - job.progress.videosSince > 3 * 3600000) throw metaError('Meta has not finished these videos after 3 hours. Check them in Ads Manager, then retry.', 409);
    throw jobWait(`Meta is processing videos: ${ready}/${ids.length} ready`, Math.min(300, 60 + job.progress.waits * 20));
  }
  jobLog(job.progress, 'videos', `Meta finished processing ${ids.length} video${ids.length === 1 ? '' : 's'}.`);
}

async function jobCreateStep(env, token, job, spec, deadline) {
  const specs = spec.adsets.map((set, s) => metaCampaignSpec({ ...set.input, ...jobMediaInput(set.input, (job.progress.media?.[s] || []).map(item => item.id), set.media) }));
  const created = job.progress.created ||= { campaign: '', adsets: [] };
  if (!created.campaign) {
    jobGate(job);
    await metaGraph(token, job.account + '/campaigns', { body: { ...specs[0].campaign, execution_options: ['validate_only'] } });
    jobLog(job.progress, 'campaign', 'Meta validated the campaign (validate_only).');
    const campaign = await metaGraph(token, job.account + '/campaigns', { body: specs[0].campaign });
    if (!metaId(campaign.id)) throw metaError('Meta did not return a campaign ID. Check Ads Manager before retrying.', 502);
    created.campaign = String(campaign.id);
    jobLog(job.progress, 'campaign', `Created campaign ${campaign.id} (paused).`);
    await jobSave(env, job, {});
  }
  for (let s = 0; s < specs.length; s++) {
    const one = specs[s];
    const set = created.adsets[s] ||= { id: '', creatives: [], ads: [] };
    if (!set.id) {
      jobGate(job);
      job.note = `Creating ad set ${s + 1}/${specs.length}`;
      await metaGraph(token, job.account + '/adsets', { body: { ...one.adset, campaign_id: created.campaign, execution_options: ['validate_only'] } });
      jobLog(job.progress, 'adset', `Meta validated ad set ${s + 1} (validate_only).`);
      const adset = await metaGraph(token, job.account + '/adsets', { body: { ...one.adset, campaign_id: created.campaign } });
      if (!metaId(adset.id)) throw metaError('Meta did not return an ad set ID.', 502);
      set.id = String(adset.id);
      jobLog(job.progress, 'adset', `Created ad set ${adset.id} “${one.adset.name}”.`);
      await jobSave(env, job, {});
    }
    if (one.creativeId) {
      if (!set.ads[0]) {
        jobGate(job);
        const existing = await metaGraph(token, one.creativeId, { params: { fields: 'id,account_id' } });
        if ('act_' + existing.account_id !== job.account) throw metaError('Creative belongs to another ad account.', 403);
        const ad = await metaGraph(token, job.account + '/ads', { body: { name: one.adName, adset_id: set.id, creative: { creative_id: one.creativeId }, status: 'ACTIVE' } });
        if (!metaId(ad.id)) throw metaError('Meta did not return an ad ID.', 502);
        set.ads[0] = String(ad.id);
        jobLog(job.progress, 'ad', `Created ad ${ad.id} from creative ${one.creativeId}.`);
        await jobSave(env, job, {});
      }
      continue;
    }
    if (one.videos.length && set.ads.filter(Boolean).length < one.creatives.length) { jobGate(job); await metaVideoThumbnails(token, one, job.account); }
    const todo = one.creatives.map((creative, index) => ({ creative, index })).filter(entry => !set.ads[entry.index]);
    let made = 0;
    await metaPool(todo, 4, async ({ creative, index }) => {
      if (Date.now() > deadline) return;
      jobGate(job);
      if (!set.creatives[index]) {
        const result = await metaGraph(token, job.account + '/adcreatives', { body: creative });
        if (!metaId(result.id)) throw metaError('Meta did not return a creative ID.', 502);
        set.creatives[index] = String(result.id);
      }
      const ad = await metaGraph(token, job.account + '/ads', { body: { name: creative.name, adset_id: set.id, creative: { creative_id: set.creatives[index] }, status: 'ACTIVE' } });
      if (!metaId(ad.id)) throw metaError('Meta did not return an ad ID.', 502);
      set.ads[index] = String(ad.id);
      made++;
      job.note = `Creating ads in ad set ${s + 1}: ${set.ads.filter(Boolean).length}/${one.creatives.length}`;
      await jobSave(env, job, {});
    }).finally(() => { if (made) jobLog(job.progress, 'ads', `Created ${made} ad${made === 1 ? '' : 's'} in ad set ${s + 1} (${set.ads.filter(Boolean).length}/${one.creatives.length}).`); });
    if (set.ads.filter(Boolean).length < one.creatives.length) throw jobWait(job.note, 1);
  }
  return specs;
}

// Runs one leased job until it is done, has to wait, fails, or this tick's time is up.
async function jobRun(env, token, job, deadline) {
  const spec = jobParse(job.spec, null);
  job.progress = jobParse(job.progress, {});
  job.progress.log = jobParse(job.log, []);
  delete job.log;
  if (!spec) return jobSave(env, job, { state: 'failed', step: 'check', note: 'This job is damaged. Build the campaign again.', lease: 0 });
  try {
    // Near the account's limit: wait without calling Meta at all.
    const limited = await metaAccountWait(job.account);
    if (limited > 0) throw jobLimitWait(job.account, limited);
    if (!job.progress.started) {
      job.progress.started = Date.now();
      jobLog(job.progress, 'start', `Started by the server: ${spec.adsets.length} ad set${spec.adsets.length === 1 ? '' : 's'}, ${spec.adsets.reduce((sum, set) => sum + Math.max(set.media.length, set.input.media === 'existing' ? 1 : 0), 0)} ads.`);
    }
    await jobSave(env, job, { state: 'running', step: 'media', note: 'Copying media into the ad account' });
    await jobMediaStep(env, token, job, spec, deadline);
    job.step = 'videos';
    await jobVideoStep(env, token, job, spec);
    job.step = 'create';
    job.note = 'Creating on Meta';
    await jobCreateStep(env, token, job, spec, deadline);
    const ads = job.progress.created.adsets.reduce((sum, set) => sum + set.ads.filter(Boolean).length, 0);
    jobLog(job.progress, 'done', `Done: campaign ${job.progress.created.campaign}, ${job.progress.created.adsets.length} ad set${job.progress.created.adsets.length === 1 ? '' : 's'}, ${ads} ad${ads === 1 ? '' : 's'}. The campaign is paused.`);
    await jobSave(env, job, { state: 'done', step: 'done', note: `${ads} ad${ads === 1 ? '' : 's'} · paused`, lease: 0, attempts: 0 });
    await metaLog(env, { email: job.created_by }, {
      action: 'create', account: job.account, type: 'campaign', id: job.progress.created.campaign, campaign: job.progress.created.campaign,
      detail: { name: job.name.slice(0, 200), ads, adsets: job.progress.created.adsets.length, job: job.id }
    });
    metaOverviewCache.clear();
    await metaOverviewForget(token);
  } catch (error) {
    if (error.wait) {
      // Waiting for Meta or for more time: not a failure, no attempt used.
      // A limit pause is logged once, not again each time it is extended.
      if (error.message !== job.note && !(error.limit && String(job.note).startsWith('Paused for Meta'))) jobLog(job.progress, job.step, error.message);
      return jobSave(env, job, { state: 'waiting', note: error.message, next_at: Date.now() + error.wait * 1000, lease: 0 });
    }
    const status = error.status || 502;
    if (status === 409 && /still processing|thumbnail/i.test(error.message) && (job.progress.waits || 0) < 240) {
      job.progress.waits = (job.progress.waits || 0) + 1;
      jobLog(job.progress, job.step, error.message);
      return jobSave(env, job, { state: 'waiting', note: error.message, next_at: Date.now() + 120000, lease: 0 });
    }
    if (status === 429) {
      // Rate limit: a wait, not a failure. The account is marked busy (metaAccountNote), so every job on it waits.
      const pause = jobLimitWait(job.account, Math.max(metaAccountWaitMs(job.account), (error.retryAfter || 60) * 1000));
      if (!String(job.note).startsWith('Paused for Meta')) jobLog(job.progress, job.step, `${error.message} ${pause.message}`, false);
      return jobSave(env, job, { state: 'waiting', note: pause.message, next_at: Date.now() + pause.wait * 1000, lease: 0 });
    }
    const transient = status >= 500;
    if (transient && (job.attempts || 0) < 8) {
      const wait = Math.min(600, 30 * 2 ** (job.attempts || 0));
      jobLog(job.progress, job.step, `${error.message} Retrying in ${Math.ceil(wait / 60)} min.`, false);
      return jobSave(env, job, { state: 'waiting', note: `${error.message} Retrying automatically.`, next_at: Date.now() + wait * 1000, lease: 0, attempts: (job.attempts || 0) + 1 });
    }
    jobLog(job.progress, job.step, error.message || 'Unknown error.', false);
    await jobSave(env, job, { state: 'failed', note: error.message || 'Could not create the campaign.', lease: 0 });
  }
}

let jobTicking = null;
async function jobTick(env, limit = 4) {
  metaLogDb = env.DB || metaLogDb;
  await jobSchema(env);
  const now = Date.now();
  // One job per ad account at a time: jobs of the same account share its hourly call limit.
  const { results: due } = await env.DB.prepare(`SELECT id, account FROM meta_job WHERE state IN ('queued', 'waiting', 'running') AND next_at <= ? AND lease < ? ORDER BY next_at LIMIT 50`).bind(now, now).all();
  if (!due.length) return { ran: 0 };
  const { results: working } = await env.DB.prepare(`SELECT DISTINCT account FROM meta_job WHERE state IN ('queued', 'waiting', 'running') AND lease >= ?`).bind(now).all();
  const taken = new Set(working.map(row => row.account)), results = [];
  for (const row of due) {
    if (results.length >= limit || taken.has(row.account)) continue;
    taken.add(row.account);
    results.push(row);
  }
  if (!results.length) return { ran: 0 };
  const team = await metaTeamSession(env);
  if (!team) {
    await env.DB.prepare(`UPDATE meta_job SET note = ?, next_at = ? WHERE state IN ('queued', 'waiting', 'running')`).bind('Waiting for the team Meta token (ask an admin).', now + 300000).run();
    return { ran: 0 };
  }
  const deadline = now + JOB_TICK_BUDGET;
  let ran = 0;
  await Promise.all(results.map(async ({ id }) => {
    const leased = await env.DB.prepare('UPDATE meta_job SET lease = ? WHERE id = ? AND lease < ?').bind(Date.now() + JOB_LEASE, id, Date.now()).run();
    if (jobChanges(leased) !== 1) return;
    const job = await env.DB.prepare('SELECT * FROM meta_job WHERE id = ?').bind(id).first();
    if (!job || !JOB_ACTIVE.includes(job.state)) return;
    ran++;
    await jobRun(env, await metaTokenFor(env, team, job.account), job, deadline).catch(async error => {
      console.warn('Job tick error', JSON.stringify({ id, message: String(error?.message || error).slice(0, 200) }));
      await env.DB.prepare('UPDATE meta_job SET lease = 0, next_at = ? WHERE id = ?').bind(Date.now() + 60000, id).run().catch(() => {});
    });
  }));
  return { ran };
}
async function jobTickRoute(request, env) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  metaLogDb = env.DB || null;
  try {
    // One tick at a time per instance; a second caller just waits for it.
    jobTicking ||= jobTick(env).finally(() => { jobTicking = null; });
    return json(await jobTicking);
  } catch (error) {
    return json({ error: error.status ? error.message : 'Tick failed.' }, error.status || 500);
  }
}

function jobPublic(row, full = false) {
  const progress = jobParse(row.progress, {});
  const spec = full ? jobParse(row.spec, null) : null;
  const log = jobParse(row.log, []);
  const created = progress.created || { campaign: '', adsets: [] };
  return {
    id: row.id, batch: row.batch, account: row.account, account_name: row.account_name || '', name: row.name, created_by: row.created_by,
    state: row.state, step: row.step, note: row.note, attempts: row.attempts, next_at: row.next_at, created_at: row.created_at, updated_at: row.updated_at,
    campaign: created.campaign || '', deleted: Boolean(progress.deleted), adsets: created.adsets.map(set => ({ id: set.id, ads: set.ads.filter(Boolean).length })),
    media: progress.media ? { done: progress.media.flat().filter(item => item?.id).length, total: progress.media.flat().length } : null,
    log: full ? log : log.slice(-3), ...(spec && { spec })
  };
}

async function jobOwned(env, user, id) {
  if (!JOB_UUID.test(String(id || ''))) throw metaError('Invalid job.');
  const row = await env.DB.prepare('SELECT * FROM meta_job WHERE id = ?').bind(id).first();
  if (!row) throw metaError('This job no longer exists.', 404);
  if (user.role !== 'admin' && row.created_by !== user.email) throw metaError('Only the creator or an admin can change this job.', 403);
  return row;
}

async function metaJobsRoute(request, env, user) {
  const url = new URL(request.url);
  const path = url.pathname.slice('/api/meta-jobs/'.length);
  const method = request.method;
  metaLogDb = env.DB || null;
  try {
    if (!['GET', 'POST'].includes(method)) throw metaError('Method not allowed.', 405);
    if (method === 'POST' && request.headers.get('origin') !== url.origin) throw metaError('Invalid request origin.', 403);
    await jobSchema(env);
    if (method === 'GET' && path === 'list') {
      const all = url.searchParams.get('scope') === 'all' && user.role === 'admin';
      const since = Date.now() - 14 * 86400000;
      const { results } = all
        ? await env.DB.prepare('SELECT * FROM meta_job WHERE created_at > ? ORDER BY created_at DESC LIMIT 200').bind(since).all()
        : await env.DB.prepare('SELECT * FROM meta_job WHERE created_by = ? AND created_at > ? ORDER BY created_at DESC LIMIT 200').bind(user.email, since).all();
      return json({ rows: results.map(row => jobPublic(row)), active: results.some(row => JOB_ACTIVE.includes(row.state)), admin: user.role === 'admin' });
    }
    if (method === 'GET' && path === 'item') {
      const row = await jobOwned(env, user, url.searchParams.get('id'));
      return json({ job: jobPublic(row, true) });
    }
    if (method === 'POST' && path === 'submit') {
      const input = await jobBody(request);
      const campaigns = Array.isArray(input.campaigns) ? input.campaigns : [];
      if (!campaigns.length || campaigns.length > JOB_MAX_CAMPAIGNS) throw metaError(`Submit 1 to ${JOB_MAX_CAMPAIGNS} campaigns at once.`);
      const team = await metaTeamSession(env);
      if (!team) throw metaError('Creating in the background needs the team Meta token. Ask an admin to set it.', 503);
      const memo = new Map();
      const results = await metaPool(campaigns, 4, async (campaign, index) => {
        const key = String(campaign?.key || index);
        let spec;
        try { spec = jobSpec(campaign); await jobAccess(env, user, spec); } catch (error) { return { key, ok: false, issues: [error.message] }; }
        const issues = await jobReadiness(await metaTokenFor(env, team, spec.account), spec, memo);
        return { key, ok: !issues.length, issues: [...issues], busy: issues.busy, spec };
      });
      const failed = results.filter(item => !item.ok);
      if (input.dryRun || failed.length) {
        return json({ ok: !failed.length, results: results.map(({ spec, ...rest }) => rest) }, failed.length && !input.dryRun ? 400 : 200);
      }
      const accounts = await metaTokenAccounts(env, team).then(groups => groups.flatMap(group => group.rows)).catch(() => []);
      const batch = crypto.randomUUID(), now = Date.now();
      const rows = results.map(item => ({ id: crypto.randomUUID(), key: item.key, spec: item.spec }));
      await env.DB.batch(rows.map(({ id, spec }) => env.DB.prepare(`INSERT INTO meta_job (id, batch, created_by, account, account_name, name, origin, spec, progress, state, step, note, log, attempts, next_at, lease, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', 'queued', 'queued', 'In line', '[]', 0, ?, 0, ?, ?)`).bind(
        id, batch, user.email, spec.account, accounts.find(item => item.id === spec.account)?.name || '', spec.name.slice(0, 200), url.origin, JSON.stringify(spec), now, now, now)));
      return json({ ok: true, batch, jobs: rows.map(({ id, key }) => ({ id, key })) }, 201);
    }
    if (method === 'POST' && (path === 'retry' || path === 'cancel')) {
      const input = await jobBody(request, 2000);
      const row = await jobOwned(env, user, input.id);
      if (path === 'retry') {
        if (!['failed', 'canceled'].includes(row.state)) throw metaError('Only a failed or canceled job can be retried.', 409);
        const log = jobParse(row.log, []);
        log.push({ at: Date.now(), step: row.step, ok: true, message: `Retry requested by ${user.email}. Continues from the last finished step.` });
        await env.DB.prepare("UPDATE meta_job SET state = 'queued', note = 'In line (retry)', attempts = 0, next_at = ?, lease = 0, log = ?, updated_at = ? WHERE id = ?").bind(Date.now(), JSON.stringify(log.slice(-300)), Date.now(), row.id).run();
      } else {
        if (!['queued', 'waiting'].includes(row.state)) throw metaError(row.state === 'running' ? 'This job is working on Meta right now. Cancel it in a moment.' : 'This job has already finished.', 409);
        const log = jobParse(row.log, []);
        log.push({ at: Date.now(), step: row.step, ok: false, message: `Canceled by ${user.email}.` });
        const changed = await env.DB.prepare("UPDATE meta_job SET state = 'canceled', note = 'Canceled', log = ?, updated_at = ? WHERE id = ? AND lease < ? AND state IN ('queued', 'waiting')").bind(JSON.stringify(log.slice(-300)), Date.now(), row.id, Date.now()).run();
        if (jobChanges(changed) !== 1) throw metaError('This job is working on Meta right now. Cancel it in a moment.', 409);
      }
      return json({ ok: true });
    }
    // Deletes on Meta the campaign a job created (its ad sets and ads go with it). Only campaigns this dashboard
    // created, only by their creator or an admin; the request must say the campaign ID it confirms.
    if (method === 'POST' && path === 'delete-campaign') {
      const input = await jobBody(request, 2000);
      const row = await jobOwned(env, user, input.id);
      if (JOB_ACTIVE.includes(row.state)) throw metaError('Cancel the job before deleting its campaign.', 409);
      const progress = jobParse(row.progress, {});
      const campaign = String(progress.created?.campaign || '');
      if (!campaign) throw metaError('This job did not create a campaign on Meta.', 409);
      if (progress.deleted) throw metaError('This campaign was already deleted on Meta.', 409);
      if (String(input.campaign || '') !== campaign) throw metaError('Confirm the campaign ID to delete.', 400);
      const team = await metaTeamSession(env);
      if (!team) throw metaError('Deleting needs the team Meta token. Ask an admin to set it.', 503);
      const token = await metaTokenFor(env, team, row.account);
      const found = await metaGraph(token, campaign, { params: { fields: 'id,account_id' } });
      if ('act_' + found.account_id !== row.account) throw metaError('This campaign is not in the ad account of this job.', 409);
      await metaGraph(token, campaign, { body: { status: 'DELETED' } });
      const log = jobParse(row.log, []);
      log.push({ at: Date.now(), step: 'deleted', ok: true, message: `Campaign ${campaign} deleted on Meta by ${user.email} (its ad sets and ads with it).` });
      await env.DB.prepare('UPDATE meta_job SET note = ?, progress = ?, log = ?, updated_at = ? WHERE id = ?')
        .bind('Deleted on Meta', JSON.stringify({ ...progress, deleted: Date.now() }), JSON.stringify(log.slice(-300)), Date.now(), row.id).run();
      await metaLog(env, user, { action: 'delete', account: row.account, type: 'campaign', id: campaign, campaign, detail: { name: row.name.slice(0, 200), job: row.id } });
      metaOverviewCache.clear();
      await metaOverviewForget(token);
      return json({ ok: true });
    }
    if (method === 'POST' && path === 'remove') {
      const input = await jobBody(request, 2000);
      const row = await jobOwned(env, user, input.id);
      if (JOB_ACTIVE.includes(row.state)) throw metaError('Cancel the job before removing it from the list.', 409);
      await env.DB.prepare('DELETE FROM meta_job WHERE id = ?').bind(row.id).run();
      return json({ ok: true });
    }
    // Templates: campaign settings (without media) saved for reuse. Shared templates are visible to everyone.
    if (method === 'GET' && path === 'templates') {
      const { results } = await env.DB.prepare('SELECT id, owner, name, data, shared, updated_at FROM meta_template WHERE owner = ? OR shared = 1 ORDER BY updated_at DESC LIMIT 200').bind(user.email).all();
      return json({ rows: results.map(row => ({ id: row.id, owner: row.owner, name: row.name, shared: Boolean(row.shared), mine: row.owner === user.email, updated_at: row.updated_at, data: jobParse(row.data, null) })) });
    }
    if (method === 'POST' && path === 'templates/save') {
      const input = await jobBody(request, 200000);
      const name = String(input.name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
      if (!name) throw metaError('Name the template.');
      if (!input.data || typeof input.data !== 'object' || Array.isArray(input.data)) throw metaError('Nothing to save.');
      const data = JSON.stringify(input.data);
      if (data.length > 150000) throw metaError('This template is too large.', 413);
      const now = Date.now();
      const existing = await env.DB.prepare('SELECT id FROM meta_template WHERE owner = ? AND name = ?').bind(user.email, name).first();
      const id = existing?.id || crypto.randomUUID();
      await env.DB.prepare('INSERT OR REPLACE INTO meta_template (id, owner, name, data, shared, created_at, updated_at) VALUES (?, ?, ?, ?, ?, COALESCE((SELECT created_at FROM meta_template WHERE id = ?), ?), ?)')
        .bind(id, user.email, name, data, input.shared ? 1 : 0, id, now, now).run();
      return json({ ok: true, id, replaced: Boolean(existing) });
    }
    if (method === 'POST' && path === 'templates/delete') {
      const input = await jobBody(request, 2000);
      if (!JOB_UUID.test(String(input.id || ''))) throw metaError('Invalid template.');
      const row = await env.DB.prepare('SELECT owner FROM meta_template WHERE id = ?').bind(input.id).first();
      if (!row) throw metaError('This template no longer exists.', 404);
      if (row.owner !== user.email && user.role !== 'admin') throw metaError('Only its owner or an admin can delete this template.', 403);
      await env.DB.prepare('DELETE FROM meta_template WHERE id = ?').bind(input.id).run();
      return json({ ok: true });
    }
    throw metaError('Not found.', 404);
  } catch (error) {
    return json({ error: error.status ? error.message : 'Unable to complete the request.' }, error.status || 500);
  }
}
