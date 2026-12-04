import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const text = await readFile(new URL('../dist/server/index.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'))).default;
const origin = 'https://dashboard.example.test';
const teamToken = 'team-token-for-local-mock-only-12345678901234567890';
const account = 'act_100001';
const PART = 48 * 1024 * 1024;
const CHUNK = 16 * 1024 * 1024 + 3;

// ---- in-memory D1
const sqlite = new DatabaseSync(':memory:');
const statement = (sql, args = []) => ({
  sql, args,
  bind: (...values) => statement(sql, values),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
  run: async () => { sqlite.prepare(sql).run(...args); return { success: true }; }
});
const db = { prepare: sql => statement(sql), batch: async list => list.map(item => { sqlite.prepare(item.sql).run(...item.args); return { success: true }; }) };

// ---- in-memory R2
const objects = new Map(), uploads = new Map();
const bytesOf = async body => Buffer.from(body instanceof ReadableStream ? await new Response(body).arrayBuffer() : body);
const r2 = {
  async createMultipartUpload(key) { const uploadId = 'u' + uploads.size; uploads.set(uploadId, { key, parts: new Map() }); return { uploadId }; },
  resumeMultipartUpload(key, uploadId) {
    const upload = uploads.get(uploadId);
    assert.equal(upload.key, key);
    return {
      async uploadPart(n, body) { upload.parts.set(n, await bytesOf(body)); return { partNumber: n, etag: 'e' + n }; },
      async complete(parts) { const data = Buffer.concat(parts.map(p => { assert.equal(p.etag, 'e' + p.partNumber); return upload.parts.get(p.partNumber); })); objects.set(key, data); uploads.delete(uploadId); return { size: data.length }; },
      async abort() { uploads.delete(uploadId); }
    };
  },
  async put(key, body) { objects.set(key, await bytesOf(body)); },
  async head(key) { const data = objects.get(key); return data ? { size: data.length } : null; },
  async get(key, options = {}) {
    const data = objects.get(key);
    if (!data) return null;
    let range = options.range;
    if (range instanceof Headers) {
      const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(range.get('range'));
      range = from === '' ? { suffix: Number(to) } : { offset: Number(from), ...(to !== '' && { length: Number(to) - Number(from) + 1 }) };
    }
    const start = !range ? 0 : 'suffix' in range ? data.length - range.suffix : range.offset;
    const slice = range ? data.subarray(start, range.length === undefined ? data.length : start + range.length) : data;
    return { body: new Blob([slice]).stream(), arrayBuffer: async () => slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.length), size: data.length, ...(range && { range }) };
  },
  async delete(keys) { for (const key of [].concat(keys)) objects.delete(key); }
};

// ---- fake Meta: chunked video upload in ~16 MB steps, image upload, video existence
const metaVideos = new Map();
let session = null, failNextTransfer = false, throttleReads = false, linkMode = 'fail', linkUrl = '', linkFetched = null;
globalThis.fetch = async (resource, options = {}) => {
  const url = new URL(resource);
  assert.equal(url.hostname, 'graph.facebook.com');
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, '');
  if (options.method === 'POST') {
    const body = options.body instanceof FormData ? options.body : new URLSearchParams(options.body);
    if (path === account + '/adimages') return Response.json({ images: { 'x.jpg': { hash: 'abcdef0123456789' } } });
    assert.equal(path, account + '/advideos');
    if (body.get('file_url')) {
      // Meta downloads the file itself from the signed link.
      linkUrl = body.get('file_url');
      if (linkMode === 'fail') return Response.json({ error: { code: 100, message: 'Unable to fetch the file from the URL.' } }, { status: 400 });
      const download = await worker.fetch(new Request(linkUrl), env);
      assert.equal(download.status, 200);
      linkFetched = Buffer.from(await download.arrayBuffer());
      assert.equal(body.get('name'), 'Quick clip.mp4');
      return Response.json({ id: '400200' });
    }
    const phase = body.get('upload_phase');
    if (phase === 'start') {
      session = { id: '777001', video: '400100', size: Number(body.get('file_size')), data: [] };
      return Response.json({ upload_session_id: session.id, video_id: session.video, start_offset: '0', end_offset: String(Math.min(CHUNK, session.size)) });
    }
    assert.equal(body.get('upload_session_id'), session.id);
    if (phase === 'transfer') {
      if (failNextTransfer && session.data.length) { failNextTransfer = false; return Response.json({ error: { code: 1, message: 'An unknown error occurred' } }, { status: 500 }); }
      const start = Number(body.get('start_offset'));
      const chunk = Buffer.from(await body.get('video_file_chunk').arrayBuffer());
      session.data.push(chunk);
      const next = start + chunk.length;
      return Response.json({ start_offset: String(next), end_offset: String(Math.min(next + CHUNK, session.size)) });
    }
    assert.equal(phase, 'finish');
    metaVideos.set(session.video, Buffer.concat(session.data));
    return Response.json({ success: true });
  }
  if (path === 'me') return Response.json({ id: '200002', name: 'Fixture system user' });
  if (path === 'me/permissions') return Response.json({ data: [{ permission: 'ads_management', status: 'granted' }] });
  if (path === account) return Response.json({ id: path, currency: 'USD', account_status: 1 });
  if (throttleReads) return Response.json({ error: { code: 80004, message: 'There have been too many calls to this ad-account.' } }, { status: 400 });
  if (metaVideos.has(path)) return Response.json({ id: path });
  throw new Error('Unexpected fixture path ' + path);
};

const env = {
  AUTH_SESSION_SECRET: 'fixture-with-no-production-credentials',
  DASHBOARD_ADMIN_EMAIL: 'admin@example.test', DASHBOARD_ADMIN_PASSWORD: 'fixture-admin',
  DASHBOARD_MEMBER_EMAIL: 'member@example.test', DASHBOARD_MEMBER_PASSWORD: 'fixture-member',
  META_MANAGE_TOKEN: teamToken, DB: db, MEDIA: r2
};
async function call(path, { data, body, method, cookies, headers = {}, source = origin } = {}) {
  const all = new Headers({ origin: source, ...headers });
  if (cookies) all.set('cookie', cookies);
  if (data) all.set('content-type', 'application/json');
  return worker.fetch(new Request(origin + path, { method: method || (data ? 'POST' : 'GET'), headers: all, body: data ? JSON.stringify(data) : body, duplex: 'half' }), env);
}
const cookie = response => response.headers.get('set-cookie').split(';')[0];
const login = (email, password) => call('/api/auth/login', { data: { email, password } });
const member = cookie(await login(env.DASHBOARD_MEMBER_EMAIL, env.DASHBOARD_MEMBER_PASSWORD));
const admin = cookie(await login(env.DASHBOARD_ADMIN_EMAIL, env.DASHBOARD_ADMIN_PASSWORD));

assert.equal((await call('/api/media/list?kind=video')).status, 401);
assert.equal((await call('/api/media/upload/start', { cookies: member, source: 'https://evil.example.test', data: { name: 'a.mp4', type: 'video/mp4', size: 10 } })).status, 403);
assert.equal((await call('/api/media/upload/start', { cookies: member, data: { name: 'a.gif', type: 'image/gif', size: 10 } })).status, 400);
assert.equal((await call('/api/media/upload/start', { cookies: member, data: { name: 'big.mp4', type: 'video/mp4', size: 5 * 1024 ** 3 } })).status, 400);

// Two-part video: 48 MiB + 30 bytes, uploaded part by part.
const video = Buffer.alloc(PART + 30);
for (let i = 0; i < video.length; i += 4096) video[i] = i % 251;
video.write('TAIL-OF-VIDEO-FILE', video.length - 18);
const started = await call('/api/media/upload/start', { cookies: member, data: { name: 'Hook 30 min.mp4', type: 'video/mp4', size: video.length, duration: 1800.5, width: 1080, height: 1920 } });
assert.equal(started.status, 201);
const { id, part_size, parts } = await started.json();
assert.equal(part_size, PART);
assert.equal(parts, 2);
const put = (part, bytes, cookies = member) => call(`/api/media/upload/part?id=${id}&part=${part}`, { method: 'PUT', cookies, body: bytes, headers: { 'content-length': String(bytes.length) } });
assert.equal((await put(2, video.subarray(PART, PART + 10))).status, 400);
assert.equal((await put(1, video.subarray(0, PART), admin)).status, 409);
const etags = [];
for (const [part, bytes] of [[2, video.subarray(PART)], [1, video.subarray(0, PART)]]) {
  const response = await put(part, bytes);
  assert.equal(response.status, 200);
  etags.push(await response.json());
}
assert.equal((await (await call('/api/media/list?kind=video', { cookies: member })).json()).rows.length, 0);
assert.equal((await call('/api/media/upload/complete', { cookies: member, data: { id, parts: etags.slice(0, 1) } })).status, 400);
const thumb = Buffer.from('fake-jpeg');
assert.equal((await call('/api/media/thumb?id=' + id, { method: 'PUT', cookies: member, body: thumb, headers: { 'content-type': 'image/jpeg', 'content-length': String(thumb.length) } })).status, 200);
const completed = await call('/api/media/upload/complete', { cookies: member, data: { id, parts: etags } });
assert.equal(completed.status, 200);
assert.equal((await completed.json()).item.size, video.length);
assert.ok(objects.get('media/' + id).equals(video));
const listed = (await (await call('/api/media/list?kind=video&account=' + account, { cookies: admin })).json()).rows;
assert.deepEqual(listed.map(row => [row.name, row.duration, row.width, row.thumb, row.meta_id]), [['Hook 30 min.mp4', 1800.5, 1080, '/api/media/thumb/' + id, '']]);
const thumbResponse = await call('/api/media/thumb/' + id, { cookies: member });
assert.equal(thumbResponse.headers.get('content-type'), 'image/jpeg');
assert.equal(Buffer.from(await thumbResponse.arrayBuffer()).toString(), 'fake-jpeg');

// Copy into the ad account through Meta's chunked upload; the bytes Meta receives match the original.
// A Meta error after some chunks went through hands back the progress, so the browser resumes instead of failing.
failNextTransfer = true;
let step = await call('/api/meta/push', { cookies: member, data: { account, mediaId: id } });
assert.equal(step.status, 200);
let result = await step.json();
assert.equal(result.done, false);
assert.match(result.retry, /unknown error/);
assert.equal(result.sent, CHUNK);
while (!result.done) result = await (await call('/api/meta/push', { cookies: member, data: { account, mediaId: id, upload: result.upload } })).json();
assert.deepEqual(result, { done: true, kind: 'video', id: '400100' });
assert.ok(metaVideos.get('400100').equals(video));
assert.equal((await (await call('/api/media/list?kind=video&account=' + account, { cookies: member })).json()).rows[0].meta_id, '400100');
const before = session;
assert.deepEqual(await (await call('/api/meta/push', { cookies: member, data: { account, mediaId: id } })).json(), { done: true, kind: 'video', id: '400100' });
assert.equal(session, before);
// A throttled check of the existing copy is reported, never treated as "gone" and uploaded a second time.
throttleReads = true;
assert.equal((await call('/api/meta/push', { cookies: member, data: { account, mediaId: id } })).status, 429);
throttleReads = false;
assert.equal(session, before);

// Images upload in one part and are copied with adimages.
const image = Buffer.from('png-bytes');
const imageStart = await (await call('/api/media/upload/start', { cookies: member, data: { name: 'banner.png', type: 'image/png', size: image.length } })).json();
const imagePart = await (await call(`/api/media/upload/part?id=${imageStart.id}&part=1`, { method: 'PUT', cookies: member, body: image, headers: { 'content-length': String(image.length) } })).json();
assert.equal((await call('/api/media/upload/complete', { cookies: member, data: { id: imageStart.id, parts: [imagePart] } })).status, 200);
assert.deepEqual(await (await call('/api/meta/push', { cookies: member, data: { account, mediaId: imageStart.id } })).json(), { done: true, kind: 'image', hash: 'abcdef0123456789' });

// Fast path: Meta pulls the video from a signed one-hour link in a single call.
linkMode = 'ok';
const small = Buffer.from('small-video-bytes-for-the-link');
const smallStart = await (await call('/api/media/upload/start', { cookies: member, data: { name: 'Quick clip.mp4', type: 'video/mp4', size: small.length } })).json();
const smallPart = await (await call(`/api/media/upload/part?id=${smallStart.id}&part=1`, { method: 'PUT', cookies: member, body: small, headers: { 'content-length': String(small.length) } })).json();
assert.equal((await call('/api/media/upload/complete', { cookies: member, data: { id: smallStart.id, parts: [smallPart] } })).status, 200);
const sessionBefore = session;
assert.deepEqual(await (await call('/api/meta/push', { cookies: member, data: { account, mediaId: smallStart.id } })).json(), { done: true, kind: 'video', id: '400200' });
assert.equal(session, sessionBefore);
assert.ok(linkFetched.equals(small));
assert.match(linkUrl, new RegExp('^' + origin + '/media-link/' + smallStart.id + '/\\d{13}/[\\w-]+/Quick_clip\\.mp4$'));
const linkHead = await worker.fetch(new Request(linkUrl, { method: 'HEAD' }), env);
assert.equal(linkHead.headers.get('content-length'), String(small.length));
const forged = linkUrl.split('/');
forged[6] = forged[6].replace(/^./, c => c === 'A' ? 'B' : 'A');
assert.equal((await worker.fetch(new Request(forged.join('/')), env)).status, 403);
const otherFile = linkUrl.replace(smallStart.id, id);
assert.equal((await worker.fetch(new Request(otherFile), env)).status, 403);
const realNow = Date.now;
Date.now = () => realNow() + 2 * 3600000;
assert.equal((await worker.fetch(new Request(linkUrl), env)).status, 403);
Date.now = realNow;
linkMode = 'fail';
assert.equal((await call('/api/media/delete', { cookies: member, data: { id: smallStart.id } })).status, 200);

// The library page: every kind with the accounts each file is on, detail, preview with seeking, download and rename.
const all = (await (await call('/api/media/list?kind=all', { cookies: member })).json()).rows;
assert.deepEqual(all.map(row => [row.name, row.kind, row.accounts]), [['banner.png', 'image', [account]], ['Hook 30 min.mp4', 'video', [account]]]);
const detail = await (await call('/api/media/item?id=' + id, { cookies: admin })).json();
assert.equal(detail.item.name, 'Hook 30 min.mp4');
assert.deepEqual(detail.copies.map(copy => [copy.account_id, copy.meta_id]), [[account, '400100']]);
const partial = await call('/api/media/file/' + id, { cookies: member, headers: { range: 'bytes=' + (video.length - 18) + '-' } });
assert.equal(partial.status, 206);
assert.equal(partial.headers.get('content-range'), `bytes ${video.length - 18}-${video.length - 1}/${video.length}`);
assert.equal(Buffer.from(await partial.arrayBuffer()).toString(), 'TAIL-OF-VIDEO-FILE');
const head = await call('/api/media/file/' + id, { cookies: member, headers: { range: 'bytes=0-9' } });
assert.equal(head.headers.get('content-length'), '10');
assert.ok(Buffer.from(await head.arrayBuffer()).equals(video.subarray(0, 10)));
const whole = await call('/api/media/file/' + imageStart.id + '?download=1', { cookies: member });
assert.equal(whole.status, 200);
assert.equal(whole.headers.get('content-disposition'), "attachment; filename*=UTF-8''banner.png");
assert.equal(Buffer.from(await whole.arrayBuffer()).toString(), 'png-bytes');
assert.equal((await call('/api/media/file/' + id)).status, 401);
assert.equal((await call('/api/media/file/' + crypto.randomUUID(), { cookies: member })).status, 404);
const adminImage = await (await call('/api/media/upload/start', { cookies: admin, data: { name: 'admin.png', type: 'image/png', size: 3 } })).json();
assert.equal((await call('/api/media/rename', { cookies: member, data: { id: adminImage.id, name: 'mine now' } })).status, 403);
assert.equal((await call('/api/media/rename', { cookies: member, data: { id, name: '   ' } })).status, 400);
assert.deepEqual(await (await call('/api/media/rename', { cookies: member, data: { id, name: '  Hook\u0007 v2.mp4 ' } })).json(), { ok: true, name: 'Hook v2.mp4' });
assert.equal((await call('/api/media/rename', { cookies: admin, data: { id, name: 'Hook final.mp4' } })).status, 200);
assert.equal((await (await call('/api/media/item?id=' + id, { cookies: member })).json()).item.name, 'Hook final.mp4');
assert.equal((await call('/api/media/item?id=' + adminImage.id, { cookies: member })).status, 409);
assert.equal((await call('/api/media/upload/abort', { cookies: admin, data: { id: adminImage.id } })).status, 200);

// Only the uploader or an admin can delete; deleting removes the file, thumbnail and account links.
const otherUa = { ...env };
assert.equal((await call('/api/media/delete', { cookies: admin, data: { id: imageStart.id } })).status, 200);
assert.equal(objects.has('media/' + imageStart.id), false);
assert.equal((await call('/api/media/delete', { cookies: member, data: { id } })).status, 200);
assert.equal(objects.has('thumbs/' + id), false);
assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM media_meta').get().n, 0);
assert.equal((await call('/api/media/list?kind=video', { cookies: member, })).status, 200);
assert.equal((await worker.fetch(new Request(origin + '/api/media/list?kind=video', { headers: { cookie: member } }), { ...otherUa, MEDIA: undefined })).status, 503);
console.log('Media library: chunked R2 upload, thumbnails, list, chunked Meta push, image push, library page (all kinds, detail, ranged preview, download, rename), delete passed.');
