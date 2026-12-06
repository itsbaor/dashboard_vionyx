import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const text = await readFile(new URL('../dist/server/index.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'))).default;
const origin = 'https://dashboard.example.test';
const teamToken = 'team-token-for-local-mock-only-12345678901234567890';
const account = 'act_100001';
const entities = new Map();
const idByEdge = { campaigns: '100002', adsets: '100003', adcreatives: '100004', ads: '100005' };

globalThis.fetch = async (resource, options = {}) => {
  const url = new URL(resource);
  if (url.hostname === 'docs.google.com') return new Response(['Mã App,Tên App,Link APP,UA,Username', 'V004,Drama,https://play.google.com/store/apps/details?id=com.example.drama,Sophie,sophia', 'V009,Nine,https://play.google.com/store/apps/details?id=com.example.nine&hl=en,Đức Anh,ducanh'].join('\n'));
  assert.equal(url.hostname, 'graph.facebook.com');
  assert.equal(options.headers.authorization, 'Bearer ' + teamToken);
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, '');
  if (options.method === 'POST' && path === '') {
    // Graph batch (campaigns overview): every campaign in the fixture account.
    const batch = JSON.parse(Object.fromEntries(options.body).batch);
    return Response.json(batch.map(() => ({ code: 200, body: JSON.stringify({ data: [...entities.values()].filter(item => item.objective).map(item => ({ ...item, adsets: item.adsets || { data: [] } })) }) })));
  }
  if (options.method === 'POST') {
    const body = Object.fromEntries(options.body);
    const edge = path.split('/')[1];
    if (edge) {
      const id = idByEdge[edge];
      entities.set(id, { ...body, id, account_id: '100001', effective_status: body.status });
      return Response.json({ id });
    }
    Object.assign(entities.get(path), body, body.status && { effective_status: body.status });
    return Response.json({ success: true });
  }
  if (path === 'me') return Response.json({ id: '200002', name: 'Fixture system user' });
  if (path === 'me/permissions') return Response.json({ data: [{ permission: 'ads_management', status: 'granted' }] });
  if (path === 'me/adaccounts') return Response.json({ data: [{ id: account, name: 'Fixture account', currency: 'VND', account_status: 1 }] });
  if (path === account) return Response.json({ id: path, currency: 'VND', account_status: 1 });
  if (path === '300001') return Response.json({ id: path });
  if (path === account + '/promote_pages') return Response.json({ data: [{ id: '300001' }] });
  if (path === account + '/campaigns') return Response.json({ data: [...entities.values()].filter(item => item.objective) });
  if (entities.has(path)) return Response.json(entities.get(path));
  throw new Error('Unexpected fixture path ' + path);
};

function d1() {
  const db = new DatabaseSync(':memory:');
  const statement = (sql, args = []) => ({
    sql, args,
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { db.prepare(sql).run(...args); return { success: true }; }
  });
  return {
    raw: db,
    prepare: sql => statement(sql),
    batch: async statements => statements.map(item => { db.prepare(item.sql).run(...item.args); return { success: true }; })
  };
}

const db = d1();
const env = {
  AUTH_SESSION_SECRET: 'fixture-with-no-production-credentials',
  DASHBOARD_ADMIN_EMAIL: 'admin@example.test', DASHBOARD_ADMIN_PASSWORD: 'fixture-admin',
  DASHBOARD_MEMBER_EMAIL: 'member@example.test', DASHBOARD_MEMBER_PASSWORD: 'fixture-member',
  META_MANAGE_TOKEN: teamToken, DB: db
};

async function call(path, { data, cookies, source = origin, environment = env } = {}) {
  const headers = new Headers({ origin: source });
  if (cookies) headers.set('cookie', cookies);
  if (data) headers.set('content-type', 'application/json');
  return worker.fetch(new Request(origin + path, { method: data ? 'POST' : 'GET', headers, body: data && JSON.stringify(data) }), environment);
}
const cookie = response => response.headers.get('set-cookie').split(';')[0];
const login = (email, password, environment = env) => call('/api/auth/login', { data: { email, password }, environment });
const me = async cookies => (await (await call('/api/auth/me', { cookies })).json()).user;

const admin = cookie(await login(env.DASHBOARD_ADMIN_EMAIL, env.DASHBOARD_ADMIN_PASSWORD));
const member = cookie(await login(env.DASHBOARD_MEMBER_EMAIL, env.DASHBOARD_MEMBER_PASSWORD));
assert.equal((await call('/api/users')).status, 401);
assert.equal((await call('/api/users', { cookies: member })).status, 403);
assert.equal((await call('/api/users', { cookies: admin, source: 'https://other.example.test', data: { action: 'create', username: 'ducanh', name: 'Đức Anh' } })).status, 403);
assert.equal((await call('/api/users', { cookies: admin, data: { action: 'create', username: 'Đức Anh', name: 'Đức Anh' } })).status, 400);

const created = await call('/api/users', { cookies: admin, data: { action: 'create', username: 'ducanh', name: 'Đức Anh' } });
assert.equal(created.status, 201);
const { password } = await created.json();
assert.equal(password.length, 14);
assert.equal((await call('/api/users', { cookies: admin, data: { action: 'create', username: 'ducanh', name: 'Other' } })).status, 409);
const stored = db.raw.prepare('SELECT * FROM dashboard_users WHERE username = ?').get('ducanh');
assert.equal(JSON.stringify(stored).includes(password), false);

assert.equal((await login('ducanh', 'wrong-password')).status, 401);
const signIn = await login('DucAnh', password);
assert.equal(signIn.status, 200);
assert.deepEqual((await signIn.json()).user, { email: 'ducanh', role: 'ua', name: 'Đức Anh' });
const ua = cookie(signIn);
assert.deepEqual(await me(ua), { email: 'ducanh', role: 'ua', name: 'Đức Anh' });
assert.equal((await call('/api/users', { cookies: ua })).status, 403);
assert.equal((await call('/api/meta-activity', { cookies: ua })).status, 403);

assert.deepEqual((({ app_usage, ...rest }) => rest)(await (await call('/api/meta/session', { cookies: ua })).json()), { connected: true, shared: true, name: 'Fixture system user', team_error: '' });
const input = {
  requestId: crypto.randomUUID(), account, name: 'V004 | VN | test', goal: 'APP_INSTALLS', appId: '300002',
  storeUrl: 'https://play.google.com/store/apps/details?id=com.example.install', countries: ['VN'],
  ageMin: 18, ageMax: 65, budgetLevel: 'adset', budgetType: 'daily_budget', budget: '100000',
  bidStrategy: 'LOWEST_COST_WITHOUT_CAP', media: 'image', pageId: '300001', imageHashes: ['1234567890abcdef'],
  headline: 'Install the app', message: 'Fixture body'
};
const campaign = await call('/api/meta/create', { cookies: ua, data: input });
assert.equal(campaign.status, 201);
assert.equal(entities.get('100002').name, input.name);
assert.equal((await call('/api/meta/create', { cookies: ua, data: input })).status, 201);
const listed = await (await call('/api/meta/campaigns?account=' + account, { cookies: ua })).json();
assert.equal(listed.rows[0].created_by, 'Đức Anh');
assert.equal(listed.rows[0].created_by_user, 'ducanh');
// A campaign made from the dashboard belongs to its creator: others (members included) only look at it.
const turnOn = () => ({ account, type: 'campaign', id: '100002', action: 'status', status: 'ACTIVE', confirm: true, requestId: crypto.randomUUID() });
const blocked = await call('/api/meta/update', { cookies: member, data: turnOn() });
assert.equal(blocked.status, 403);
assert.match((await blocked.json()).error, /Only Đức Anh, who created this campaign, or an admin/);
assert.equal(entities.get('100002').status, 'PAUSED');
const toggled = await call('/api/meta/update', { cookies: admin, data: turnOn() });
assert.equal(toggled.status, 200);

const activity = await (await call('/api/meta-activity', { cookies: admin })).json();
assert.deepEqual(activity.rows.map(row => [row.username, row.action, row.campaign_id]), [
  [env.DASHBOARD_ADMIN_EMAIL, 'turn_on', '100002'],
  ['ducanh', 'create', '100002']
]);
assert.equal(activity.rows[1].name, 'Đức Anh');
assert.equal(activity.rows[1].detail.name, input.name);
const filtered = await (await call('/api/meta-activity?username=ducanh', { cookies: admin })).json();
assert.deepEqual(filtered.rows.map(row => row.action), ['create']);
const own = await call('/api/meta/update', { cookies: ua, data: { ...turnOn(), status: 'PAUSED' } });
assert.equal(own.status, 200);
assert.equal(entities.get('100002').status, 'PAUSED');
// Campaigns made from the shared admin/member sign-ins (before UAs had their own accounts) stay open to every UA.
// The app is read from what the campaign promotes (ad sets, or the campaign itself), matched to the roster's Link APP.
entities.set('100009', { id: '100009', name: 'Via camp, no app code', adsets: { data: [{ promoted_object: { application_id: '1', object_store_url: 'http://play.google.com/store/apps/details?id=com.example.nine' } }] }, objective: 'OUTCOME_APP_PROMOTION', status: 'PAUSED', effective_status: 'PAUSED', account_id: '100001' });
db.raw.prepare('INSERT INTO meta_activity (created_at, username, action, account_id, object_type, object_id, campaign_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  .run(Date.now(), env.DASHBOARD_ADMIN_EMAIL, 'create', account, 'campaign', '100009', '100009', '{}');
const shared = (await (await call('/api/meta/campaigns?account=' + account, { cookies: ua })).json()).rows.find(row => row.id === '100009');
assert.ok(shared.created_by);
assert.equal(shared.created_by_user, undefined);
const sharedOn = await call('/api/meta/update', { cookies: ua, data: { ...turnOn(), id: '100009' } });
assert.equal(sharedOn.status, 200);
assert.equal(entities.get('100009').status, 'ACTIVE');
// Campaigns tab: a UA's overview lists only campaigns of their apps (roster Username column) or ones they made.
entities.set('100010', { id: '100010', name: 'V009 | named for V009, promotes V004', promoted_object: { object_store_url: 'https://play.google.com/store/apps/details?id=com.example.drama' }, objective: 'OUTCOME_APP_PROMOTION', status: 'PAUSED', effective_status: 'PAUSED', account_id: '100001' });
const overviewIds = async cookies => (await (await call('/api/meta/overview?fresh=1', { cookies })).json()).rows.map(row => row.id).sort();
assert.deepEqual(await overviewIds(admin), ['100002', '100009', '100010']);
assert.deepEqual(await overviewIds(member), ['100002', '100009', '100010']);
assert.deepEqual(await overviewIds(ua), ['100002', '100009']);
// The same rule on every Meta read and write by ID: the account's campaign list, duplicate, ad sets, turn on/off.
const listIds = async cookies => (await (await call('/api/meta/campaigns?account=' + account, { cookies })).json()).rows.map(row => row.id).sort();
assert.deepEqual(await listIds(admin), ['100002', '100009', '100010']);
assert.deepEqual(await listIds(ua), ['100002', '100009']);
assert.equal((await call(`/api/meta/source?account=${account}&id=100009`, { cookies: ua })).status, 200);
const notMine = await call(`/api/meta/source?account=${account}&id=100010`, { cookies: ua });
assert.equal(notMine.status, 403);
assert.match((await notMine.json()).error, /not yours/);
assert.equal((await call(`/api/meta/source?account=${account}&id=100010`, { cookies: admin })).status, 200);
assert.equal((await call(`/api/meta/children?account=${account}&type=campaign&id=100010`, { cookies: ua })).status, 403);
assert.equal((await call('/api/meta/update', { cookies: ua, data: { ...turnOn(), id: '100010' } })).status, 403);
assert.equal(entities.get('100010').status, 'PAUSED');
assert.equal((await call('/api/meta/update', { cookies: member, data: { ...turnOn(), id: '100010' } })).status, 200);

// Pages: an admin gives a Page to one UA; nobody else (but admins) can advertise with it. Unassigned Pages stay open.
const lan = await (await call('/api/users', { cookies: admin, data: { action: 'create', username: 'lan', name: 'Lan' } })).json();
const lanCookie = cookie(await login('lan', lan.password));
assert.equal((await call('/api/page-owners', { cookies: ua, data: { pageId: '300001', username: 'ducanh' } })).status, 403);
assert.equal((await call('/api/page-owners', { cookies: admin, data: { pageId: '300001', pageName: 'Fixture Page', username: 'nobody' } })).status, 404);
assert.equal((await call('/api/page-owners', { cookies: admin, data: { pageId: '300001', pageName: 'Fixture Page', username: 'lan' } })).status, 200);
assert.deepEqual((await (await call('/api/page-owners', { cookies: ua })).json()).rows, [{ page_id: '300001', page_name: 'Fixture Page', username: 'lan', name: 'Lan' }]);
const tagged = await (await call('/api/meta/pages?account=' + account, { cookies: ua })).json();
assert.deepEqual(tagged.rows.map(row => [row.id, row.owner, row.owner_name]), [['300001', 'lan', 'Lan']]);
const taken = await call('/api/meta/create', { cookies: ua, data: { ...input, requestId: crypto.randomUUID() } });
assert.equal(taken.status, 403);
assert.match((await taken.json()).error, /Page Fixture Page is assigned to Lan/);
assert.equal((await call('/api/meta/create', { cookies: lanCookie, data: { ...input, requestId: crypto.randomUUID() } })).status, 201);
assert.equal((await call('/api/meta/create', { cookies: admin, data: { ...input, requestId: crypto.randomUUID() } })).status, 201);
assert.equal((await call('/api/page-owners', { cookies: admin, data: { pageId: '300001', username: '' } })).status, 200);
assert.equal((await call('/api/meta/create', { cookies: ua, data: { ...input, requestId: crypto.randomUUID() } })).status, 201);

const reset = await call('/api/users', { cookies: admin, data: { action: 'reset', username: 'ducanh' } });
const fresh = (await reset.json()).password;
assert.notEqual(fresh, password);
assert.equal((await login('ducanh', password)).status, 401);
assert.equal((await login('ducanh', fresh)).status, 200);

assert.equal((await call('/api/users', { cookies: admin, data: { action: 'active', username: 'ducanh', active: false } })).status, 200);
assert.equal(await me(ua), null);
assert.equal((await call('/api/meta/session', { cookies: ua })).status, 401);
assert.equal((await login('ducanh', fresh)).status, 401);
assert.equal((await call('/api/users', { cookies: admin, data: { action: 'active', username: 'ducanh', active: true } })).status, 200);
assert.deepEqual(await me(ua), { email: 'ducanh', role: 'ua', name: 'Đức Anh' });
const list = await (await call('/api/users', { cookies: admin })).json();
assert.deepEqual(list.users.map(user => [user.username, user.name, user.active]), [['lan', 'Lan', 1], ['ducanh', 'Đức Anh', 1]]);

// A UA changes their own password; the admin can still reset it.
const change = data => call('/api/account/password', { cookies: ua, data });
assert.equal((await call('/api/account/password', { cookies: ua, source: 'https://other.example.test', data: { current: fresh, password: 'new-password-1' } })).status, 403);
assert.equal((await change({ current: 'wrong', password: 'new-password-1' })).status, 403);
assert.equal((await change({ current: fresh, password: 'short' })).status, 400);
assert.equal((await change({ current: fresh, password: fresh })).status, 400);
assert.equal((await change({ current: fresh, password: 'new-password-1' })).status, 200);
assert.equal((await login('ducanh', fresh)).status, 401);
assert.equal((await login('ducanh', 'new-password-1')).status, 200);
assert.equal((await call('/api/account/password', { cookies: admin, data: { current: 'x', password: 'new-password-1' } })).status, 409);
assert.equal((await call('/api/account/password', { cookies: member, data: { current: 'x', password: 'new-password-1' } })).status, 409);
const again = (await (await call('/api/users', { cookies: admin, data: { action: 'reset', username: 'ducanh' } })).json()).password;
assert.equal((await login('ducanh', 'new-password-1')).status, 401);
assert.equal((await login('ducanh', again)).status, 200);
assert.equal(JSON.stringify(list).includes('password'), false);

const noDb = { ...env, DB: undefined };
assert.equal((await login('ducanh', again, noDb)).status, 401);
assert.equal((await call('/api/users', { cookies: admin, environment: noDb })).status, 409);
assert.equal((await login(env.DASHBOARD_MEMBER_EMAIL, env.DASHBOARD_MEMBER_PASSWORD, noDb)).status, 200);

const html = await (await call('/', { cookies: admin })).text();
assert.match(html, /data-view="users"/);
assert.match(html, /id="users-create"/);
assert.match(html, /const usersPanel = /);
assert.match(html, /id="passwordDialog"/);
assert.match(html, /id="users-pages-rows"/);
// One token for every Business Manager: META_TOKEN replaces the manage, spend and extra tokens (the fixture
// fetch only accepts the team token, so a call made with any other token fails the test).
const single = { ...env, META_TOKEN: teamToken, META_MANAGE_TOKEN: 'stale-manage-token-0000000000000000000000000000', META_SPEND_TOKEN: 'stale-spend-token-00000000000000000000000000000', META_EXTRA_TOKENS: 'stale-extra-token-00000000000000000000000000000' };
assert.deepEqual((await (await call('/api/meta/accounts', { cookies: admin, environment: single })).json()).rows.map(row => row.id), [account]);
const secretCheck = await (await call('/api/meta/app-secret', { cookies: admin, environment: single })).json();
assert.deepEqual(secretCheck.tokens.map(row => row.name), ['META_TOKEN']);
assert.deepEqual(secretCheck.tokens[0].permissions, ['ads_management']);
assert.deepEqual(secretCheck.tokens[0].ad_accounts, { total: 1, active: 1 });
console.log('UA accounts: create, login, lock, reset, own password, Page assignment, campaign owner lock (shared sign-ins open), per-UA campaigns overview and Meta activity log passed.');
