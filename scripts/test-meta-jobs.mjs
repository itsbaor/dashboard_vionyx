import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const text = await readFile(new URL('../dist/server/index.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'))).default;
const origin = 'https://dashboard.example.test';
const teamToken = 'team-token-for-local-mock-only-12345678901234567890';
const account = 'act_100001', other = 'act_100009';
const LIB = '11111111-2222-4333-8444-555555555555';

// ---- in-memory D1 (run reports changed rows, as D1 does)
const sqlite = new DatabaseSync(':memory:');
const statement = (sql, args = []) => ({
  sql, args,
  bind: (...values) => statement(sql, values),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
  run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } })
});
const db = { prepare: sql => statement(sql), batch: async list => list.map(item => ({ success: true, meta: { changes: Number(sqlite.prepare(item.sql).run(...item.args).changes) } })) };
const r2 = {
  async head(key) { return key === 'media/' + LIB ? { size: 10 } : null; },
  async get() { return null; }, async put() {}, async delete() {}
};

// ---- fake Meta
const videos = new Map([['500100', 'ready']]);
const posts = [], pageReads = [];
let nextId = 700000, rejectAdset = false, fileUrls = 0;
globalThis.fetch = async (resource, options = {}) => {
  const url = new URL(resource);
  assert.equal(url.hostname, 'graph.facebook.com');
  assert.equal(options.headers.authorization, 'Bearer ' + teamToken);
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, '');
  if (options.method === 'POST') {
    const body = Object.fromEntries(options.body);
    posts.push({ path, body });
    const validate = body.execution_options === JSON.stringify(['validate_only']);
    if (path === account + '/advideos') {
      assert.match(body.file_url, /\/media-link\//);
      fileUrls++;
      videos.set('500001', 'processing');
      return Response.json({ id: '500001' });
    }
    if (path === account + '/campaigns') return Response.json(validate ? { success: true } : { id: '600001' });
    if (path === account + '/adsets') {
      if (rejectAdset) return Response.json({ error: { message: 'Fixture: invalid targeting', error_user_msg: 'Fixture: invalid targeting' } }, { status: 400 });
      return Response.json(validate ? { success: true } : { id: String(++nextId) });
    }
    if (path === account + '/adcreatives' || path === account + '/ads') return Response.json({ id: String(++nextId) });
    if (path === '600001' && body.status === 'DELETED') return Response.json({ success: true });
    throw new Error('Unexpected POST ' + path);
  }
  if (path === '600001') return Response.json({ id: '600001', account_id: account.slice(4) });
  if (path === '500001' && !videos.has('500001')) return Response.json({ error: { message: "Unsupported get request. Object with ID '500001' does not exist, cannot be loaded due to missing permissions, or does not support this operation.", code: 100, error_subcode: 33 } }, { status: 400 });
  if (path === 'me') return Response.json({ id: '200002', name: 'Fixture system user' });
  if (path === 'me/permissions') return Response.json({ data: [{ permission: 'ads_management', status: 'granted' }] });
  if (path === 'me/adaccounts') return Response.json({ data: [{ id: account, name: 'Fixture account', account_status: 1, currency: 'USD' }, { id: other, name: 'Other', account_status: 1, currency: 'USD' }] });
  if (path === account || path === other) return Response.json({ id: path, currency: 'USD', account_status: 1 });
  if (path === account + '/advertisable_applications') return Response.json({ data: [{ id: '300001' }] });
  if (path === other + '/advertisable_applications') return Response.json({ data: [] });
  if (path === '400001') { pageReads.push(path); return Response.json({ id: '400001' }); }
  if (path === account + '/promote_pages') return Response.json({ data: [{ id: '400001' }] });
  if (path === other + '/promote_pages') return Response.json({ data: [] });
  if (path === 'me/accounts') return Response.json({ data: [{ id: '400001', name: 'Fixture Page' }] });
  if (path === account + '/advideos') return Response.json({ data: [...videos].map(([id, state]) => ({ id, status: { video_status: state }, picture: 'https://example.test/p.jpg', thumbnails: { data: [{ uri: 'https://example.test/t.jpg', is_preferred: true }] } })) });
  throw new Error('Unexpected GET ' + path);
};

// Meta's usage header for the ad account (x-business-use-case-usage), when a test sets one.
let usage = null;
const plainFetch = globalThis.fetch;
globalThis.fetch = async (resource, options) => {
  const response = await plainFetch(resource, options);
  if (!usage) return response;
  const headers = new Headers(response.headers);
  headers.set('x-business-use-case-usage', JSON.stringify(usage));
  return new Response(response.body, { status: response.status, headers });
};

const env = {
  AUTH_SESSION_SECRET: 'fixture-with-no-production-credentials',
  DASHBOARD_ADMIN_EMAIL: 'admin@example.test', DASHBOARD_ADMIN_PASSWORD: 'fixture-admin',
  DASHBOARD_MEMBER_EMAIL: 'member@example.test', DASHBOARD_MEMBER_PASSWORD: 'fixture-member',
  META_MANAGE_TOKEN: teamToken, DB: db, MEDIA: r2
};
async function login(email, password) {
  const response = await worker.fetch(new Request(origin + '/api/auth/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }), env);
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}
const member = await login(env.DASHBOARD_MEMBER_EMAIL, env.DASHBOARD_MEMBER_PASSWORD);
const admin = await login(env.DASHBOARD_ADMIN_EMAIL, env.DASHBOARD_ADMIN_PASSWORD);
const call = async (path, cookie, body) => {
  const response = await worker.fetch(new Request(origin + path, { method: body ? 'POST' : 'GET', headers: { origin, cookie, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) }), env);
  return { status: response.status, data: await response.json() };
};
const tick = async () => (await worker.fetch(new Request(origin + '/api/jobs/tick', { method: 'POST' }), env)).json();
const due = () => sqlite.prepare('UPDATE meta_job SET next_at = 0').run();

// A library file the job copies into the ad account by itself.
await call('/api/media/list?kind=video', member);
sqlite.prepare(`INSERT INTO media_library (id, kind, name, type, size, status, uploaded_by, created_at) VALUES (?, 'video', 'Win clip.mp4', 'video/mp4', 10, 'ready', 'member@example.test', ?)`).run(LIB, Date.now());

const base = {
  name: 'VIO_TEST_US', adsetName: 'US_18-65', appId: '300001', storeUrl: 'https://play.google.com/store/apps/details?id=com.example.app',
  goal: 'APP_INSTALLS', budgetLevel: 'adset', budgetType: 'daily_budget', budget: '2000', bidStrategy: 'LOWEST_COST_WITHOUT_CAP',
  countries: ['US'], excludedCountries: [], ageMin: 18, ageMax: 65, gender: '', locales: [], placements: [], categories: [],
  media: 'video', pageId: '400001', message: 'Try it', headline: '', description: '', clickWindow: '0', viewWindow: '0'
};
const campaign = {
  key: 'c1', account,
  adsets: [
    { input: { ...base }, media: [{ lib: LIB, name: 'Win clip.mp4', adName: 'WIN_01' }] },
    { input: { ...base, adsetName: 'US_25-45', ageMin: 25, ageMax: 45 }, media: [{ metaId: '500100', account, name: 'Old clip' }, { lib: LIB, name: 'Win clip.mp4' }] }
  ]
};

// Check only: field errors and readiness problems come back per campaign, nothing is stored.
let result = await call('/api/meta-jobs/submit', member, { dryRun: true, campaigns: [
  campaign,
  { key: 'bad', account, adsets: [{ input: { ...base, pageId: '' }, media: [{ lib: LIB, name: 'x' }] }] },
  { key: 'noapp', account: other, adsets: [{ input: { ...base }, media: [{ lib: LIB, name: 'x' }] }] },
  { key: 'foreign', account: other, adsets: [{ input: { ...base }, media: [{ metaId: '500100', account, name: 'Old clip' }] }] }
] });
assert.equal(result.status, 200);
assert.equal(result.data.ok, false);
const byKey = Object.fromEntries(result.data.results.map(item => [item.key, item]));
assert.equal(byKey.c1.ok, true);
assert.match(byKey.bad.issues[0], /Facebook Page/);
assert.match(byKey.noapp.issues[0], /cannot be advertised/);
assert.match(byKey.foreign.issues[0], /another ad account/);
// The Page is found in the ad account's own list; only the account that does not list it reads the Page by ID.
assert.ok(pageReads.length <= 1);
// A real submit with one broken campaign creates nothing.
result = await call('/api/meta-jobs/submit', member, { campaigns: [campaign, { key: 'bad', account, adsets: [{ input: { ...base, pageId: '' }, media: [{ lib: LIB, name: 'x' }] }] }] });
assert.equal(result.status, 400);
assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM meta_job').get().n, 0);

// Another user's private library file and a Page assigned to someone else are refused before anything is queued.
const lanAccount = (await call('/api/users', admin, { action: 'create', username: 'lan', name: 'Lan' })).data;
const lan = await login('lan', lanAccount.password);
const PRIVATE_LIB = '11111111-2222-4333-8444-666666666666';
sqlite.prepare(`INSERT INTO media_library (id, kind, name, type, size, status, uploaded_by, created_at, private) VALUES (?, 'video', 'Secret.mp4', 'video/mp4', 10, 'ready', 'member@example.test', ?, 1)`).run(PRIVATE_LIB, Date.now());
const privateJob = { key: 'p', account, adsets: [{ input: { ...base }, media: [{ lib: PRIVATE_LIB, name: 'Secret.mp4' }] }] };
result = await call('/api/meta-jobs/submit', lan, { dryRun: true, campaigns: [privateJob] });
assert.match(result.data.results[0].issues[0], /member@example.test's private file/);
assert.equal((await call('/api/meta-jobs/submit', member, { dryRun: true, campaigns: [privateJob] })).data.ok, true);
assert.equal((await call('/api/page-owners', admin, { pageId: '400001', pageName: 'Win Page', username: 'lan' })).status, 200);
result = await call('/api/meta-jobs/submit', member, { dryRun: true, campaigns: [campaign] });
assert.match(result.data.results[0].issues[0], /Page Win Page is assigned to Lan/);
assert.equal((await call('/api/meta-jobs/submit', lan, { dryRun: true, campaigns: [campaign] })).data.ok, true);
assert.equal((await call('/api/meta-jobs/submit', admin, { dryRun: true, campaigns: [campaign] })).data.ok, true);
assert.equal((await call('/api/page-owners', admin, { pageId: '400001', username: '' })).status, 200);
sqlite.prepare('DELETE FROM media_library WHERE id = ?').run(PRIVATE_LIB);

result = await call('/api/meta-jobs/submit', member, { campaigns: [campaign] });
assert.equal(result.status, 201);
const jobId = result.data.jobs[0].id;

// Tick 1: the library file is copied (Meta downloads it from a signed link), then the job waits for processing.
assert.equal((await tick()).ran, 1);
let job = (await call('/api/meta-jobs/item?id=' + jobId, member)).data.job;
assert.equal(job.state, 'waiting');
assert.match(job.note, /processing videos: 1\/2/);
assert.equal(fileUrls, 1, 'the same library file used in two ad sets is copied once');
assert.equal(posts.filter(item => item.path.endsWith('/campaigns')).length, 0, 'nothing is created before the videos are ready');
// Not due yet: a tick does nothing.
assert.equal((await tick()).ran, 0);

// Tick 2: videos ready, everything is created, validate_only first.
videos.set('500001', 'ready');
due();
await tick();
job = (await call('/api/meta-jobs/item?id=' + jobId, member)).data.job;
assert.equal(job.state, 'done', JSON.stringify(job.log.slice(-3)));
assert.equal(job.campaign, '600001');
assert.deepEqual(job.adsets.map(set => set.ads), [1, 2]);
const campaignPosts = posts.filter(item => item.path === account + '/campaigns');
assert.equal(campaignPosts.length, 2);
assert.equal(campaignPosts[0].body.execution_options, JSON.stringify(['validate_only']));
assert.equal(campaignPosts[1].body.status, 'PAUSED');
assert.equal(posts.filter(item => item.path === account + '/adsets' && item.body.execution_options).length, 2);
const adNames = posts.filter(item => item.path === account + '/ads').map(item => item.body.name);
assert.deepEqual(adNames.sort(), ['Old clip', 'WIN_01', 'Win clip.mp4'].sort(), 'a name typed for one ad wins, others use the file name');
const creatives = posts.filter(item => item.path === account + '/adcreatives').map(item => JSON.parse(item.body.object_story_spec).video_data);
assert.ok(creatives.every(item => item.image_url === 'https://example.test/t.jpg'));
assert.ok(job.log.some(entry => /validate_only/.test(entry.message)));
assert.ok(job.log.some(entry => entry.step === 'done'));

// Delete on Meta: only with the campaign ID confirmed, once, and the job remembers it.
assert.equal((await call('/api/meta-jobs/delete-campaign', member, { id: jobId, campaign: '999' })).status, 400);
assert.equal((await call('/api/meta-jobs/delete-campaign', member, { id: jobId, campaign: '600001' })).status, 200);
assert.equal(posts.filter(item => item.path === '600001' && item.body.status === 'DELETED').length, 1);
job = (await call('/api/meta-jobs/item?id=' + jobId, member)).data.job;
assert.equal(job.deleted, true);
assert.equal(job.note, 'Deleted on Meta');
assert.equal((await call('/api/meta-jobs/delete-campaign', member, { id: jobId, campaign: '600001' })).status, 409);

// Meta loses a copied video (no longer listed, "does not exist" when read): after 15 minutes the job copies
// the library file again instead of polling for hours, then finishes.
{
  posts.length = 0;
  const made = await call('/api/meta-jobs/submit', member, { campaigns: [{ key: 'lost', account, adsets: [{ input: { ...base, name: 'VIO_LOST' }, media: [{ lib: LIB, name: 'Win clip.mp4' }] }] }] });
  assert.equal(made.status, 201);
  const lostId = made.data.jobs[0].id;
  videos.delete('500001');
  due();
  await tick();
  let lost = (await call('/api/meta-jobs/item?id=' + lostId, member)).data.job;
  assert.equal(lost.state, 'waiting');
  assert.match(lost.note, /processing videos: 0\/1/);
  const copiesBefore = fileUrls;
  const stored = JSON.parse(sqlite.prepare('SELECT progress FROM meta_job WHERE id = ?').get(lostId).progress);
  stored.missing['500001'] = Date.now() - 16 * 60000;
  sqlite.prepare('UPDATE meta_job SET progress = ? WHERE id = ?').run(JSON.stringify(stored), lostId);
  due();
  await tick();
  lost = (await call('/api/meta-jobs/item?id=' + lostId, member)).data.job;
  assert.ok(lost.log.some(entry => /no longer has “Win clip.mp4”/.test(entry.message)), JSON.stringify(lost.log.slice(-3)));
  due();
  await tick();
  assert.equal(fileUrls, copiesBefore + 1, 'the lost video is copied again');
  videos.set('500001', 'ready');
  due();
  await tick();
  lost = (await call('/api/meta-jobs/item?id=' + lostId, member)).data.job;
  assert.equal(lost.state, 'done', JSON.stringify(lost.log.slice(-3)));
  assert.equal((await call('/api/meta-jobs/remove', member, { id: lostId })).status, 200);
}

// A failed ad set: the job stops with the reason; a retry continues without creating the campaign again.
posts.length = 0;
rejectAdset = true;
result = await call('/api/meta-jobs/submit', member, { campaigns: [{ key: 'c2', account, adsets: [{ input: { ...base, name: 'VIO_RETRY' }, media: [{ metaId: '500100', account, name: 'Old clip' }] }] }] });
const retryId = result.data.jobs[0].id;
await tick();
job = (await call('/api/meta-jobs/item?id=' + retryId, member)).data.job;
assert.equal(job.state, 'failed');
assert.match(job.note, /invalid targeting/);
assert.equal(posts.filter(item => item.path === account + '/campaigns' && !item.body.execution_options).length, 1);
rejectAdset = false;
assert.equal((await call('/api/meta-jobs/retry', member, { id: retryId })).status, 200);
await tick();
job = (await call('/api/meta-jobs/item?id=' + retryId, member)).data.job;
assert.equal(job.state, 'done');
assert.equal(posts.filter(item => item.path === account + '/campaigns' && !item.body.execution_options).length, 1, 'the retry reuses the created campaign');

// Cancel a queued job; only its creator or an admin sees and changes it.
result = await call('/api/meta-jobs/submit', member, { campaigns: [{ key: 'c3', account, adsets: [{ input: { ...base, name: 'VIO_CANCEL' }, media: [{ metaId: '500100', account, name: 'Old clip' }] }] }] });
const cancelId = result.data.jobs[0].id;
assert.equal((await call('/api/meta-jobs/cancel', member, { id: cancelId })).status, 200);
assert.equal((await tick()).ran, 0);
let list = (await call('/api/meta-jobs/list', member)).data;
assert.equal(list.rows.length, 3);
assert.equal(list.rows.find(row => row.id === cancelId).state, 'canceled');
assert.equal((await call('/api/meta-jobs/list?scope=all', admin)).data.rows.length, 3);
assert.equal((await call('/api/meta-jobs/list', admin)).data.rows.length, 0);
assert.equal((await call('/api/meta-jobs/remove', member, { id: cancelId })).status, 200);
assert.equal((await call('/api/meta-jobs/list', member)).data.rows.length, 2);
// The tick needs POST; the jobs API needs a session.
assert.equal((await worker.fetch(new Request(origin + '/api/jobs/tick'), env)).status, 405);
assert.equal((await worker.fetch(new Request(origin + '/api/meta-jobs/list'), env)).status, 401);

// Near the ad account's hourly limit: one job per account runs, it stops calling Meta at 85 %, and the
// other jobs of the account wait without calling Meta at all.
const paced = await call('/api/meta-jobs/submit', member, { campaigns: ['VIO_PACE_1', 'VIO_PACE_2'].map(name => ({ key: name, account, adsets: [{ input: { ...base, name }, media: [{ metaId: '500100', account, name: 'Old clip' }] }] })) });
assert.equal(paced.status, 201);
usage = { [account.slice(4)]: [{ type: 'ads_management', call_count: 92, total_cputime: 5, total_time: 5, estimated_time_to_regain_access: 0 }] };
posts.length = 0;
assert.equal((await tick()).ran, 1, 'one job per ad account at a time');
const pacedJobs = await Promise.all(paced.data.jobs.map(async item => (await call('/api/meta-jobs/item?id=' + item.id, member)).data.job));
const pausedJob = pacedJobs.find(item => item.state === 'waiting');
assert.ok(pausedJob, JSON.stringify(pacedJobs.map(item => [item.state, item.note])));
assert.match(pausedJob.note, /Paused for Meta's hourly call limit on this ad account \(92% used\)\. Resumes by itself in about 5 min\./);
assert.ok(pausedJob.next_at > Date.now() + 4 * 60000);
assert.ok(posts.length <= 2, 'stops right after the call that reported 92 %: ' + posts.map(item => item.path).join(', '));
const before = posts.length;
due();
await tick();
assert.equal(posts.length, before, 'a paused account gets no calls');
for (const item of paced.data.jobs) {
  const one = (await call('/api/meta-jobs/item?id=' + item.id, member)).data.job;
  assert.equal(one.state, 'waiting');
  assert.match(one.note, /^Paused for Meta/);
  assert.equal(one.log.filter(entry => /Paused for Meta/.test(entry.message)).length, 1, 'the pause is logged once');
  assert.equal((await call('/api/meta-jobs/cancel', member, { id: item.id })).status, 200);
}
usage = null;

// Templates: save, replace by name, shared visibility, delete.
assert.equal((await call('/api/meta-jobs/templates/save', member, { name: 'US installs', data: { campaign: { budgetLevel: 'adset' } } })).status, 200);
const saved = await call('/api/meta-jobs/templates/save', member, { name: 'US installs', data: { campaign: { budgetLevel: 'campaign' } }, shared: true });
assert.equal(saved.data.replaced, true);
let templates = (await call('/api/meta-jobs/templates', admin)).data.rows;
assert.equal(templates.length, 1);
assert.equal(templates[0].data.campaign.budgetLevel, 'campaign');
assert.equal(templates[0].mine, false);
assert.equal((await call('/api/meta-jobs/templates/delete', admin, { id: templates[0].id })).status, 200);
assert.equal((await call('/api/meta-jobs/templates', member)).data.rows.length, 0);

const html = await (await worker.fetch(new Request(origin + '/', { headers: { cookie: member } }), env)).text();
assert.match(html, /id="meta-tree"/);
console.log('Meta jobs: check before submit, background copy and wait, validate_only, per-ad names, failure and retry without duplicates, cancel, visibility, templates passed.');
