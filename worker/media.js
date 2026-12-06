// Team media library: R2 (binding MEDIA) is a transit stop, not an archive. An original stays MEDIA_KEEP
// after upload (an R2 lifecycle rule on the media/ prefix deletes it), long enough to copy it into ad accounts;
// the row, thumbnail and the list of accounts that have it stay. Copying into another account after that
// pulls the video back from an account that already has it on Meta (images: Meta's copy_from).
// Browsers upload in 16 MiB parts: each request stays far under the platform body limit, and a dropped
// connection loses at most one part. Uploads opened before the change keep their 48 MiB parts (part_size).
const MEDIA_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS media_library (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    size INTEGER NOT NULL,
    upload_id TEXT,
    status TEXT NOT NULL,
    has_thumb INTEGER NOT NULL DEFAULT 0,
    duration REAL,
    width INTEGER,
    height INTEGER,
    uploaded_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS media_meta (
    media_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    meta_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (media_id, account_id)
  )`,
  'CREATE INDEX IF NOT EXISTS media_library_list ON media_library (status, kind, created_at)'
];
const MEDIA_PART = 16 * 1024 * 1024, MEDIA_PART_OLD = 48 * 1024 * 1024;
const mediaPart = row => Number(row.part_size) || MEDIA_PART_OLD;
const MEDIA_TYPES = {
  'video/mp4': ['video', 4 * 1024 * 1024 * 1024],
  'video/quicktime': ['video', 4 * 1024 * 1024 * 1024],
  'image/jpeg': ['image', 30 * 1024 * 1024],
  'image/png': ['image', 30 * 1024 * 1024]
};
const MEDIA_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const mediaError = (message, status = 400) => Object.assign(new Error(message), { status });
const mediaKey = id => 'media/' + id;
const MEDIA_KEEP = 48 * 3600000;
const mediaKept = row => Number(row.created_at) + MEDIA_KEEP > Date.now();
const mediaThumbKey = id => 'thumbs/' + id;
let mediaSchemaReady = null;

async function mediaSchema(db) {
  if (!mediaSchemaReady) {
    mediaSchemaReady = db.batch(MEDIA_SCHEMA.map(sql => db.prepare(sql)))
      .then(() => db.prepare('ALTER TABLE media_library ADD COLUMN part_size INTEGER').run().catch(() => {}))
      // private = 1: uploaded under "Mine", seen and used only by its uploader (and admins).
      .then(() => db.prepare('ALTER TABLE media_library ADD COLUMN private INTEGER NOT NULL DEFAULT 0').run().catch(() => {}))
      .catch(error => {
      mediaSchemaReady = null;
      throw error;
    });
  }
  return mediaSchemaReady;
}

function mediaReady(env) {
  if (!env.MEDIA || !env.DB) throw mediaError('The media library is not configured.', 503);
  return mediaSchema(env.DB);
}

async function mediaRow(env, id) {
  if (!MEDIA_ID.test(String(id || ''))) throw mediaError('Invalid media ID.');
  const row = await env.DB.prepare('SELECT * FROM media_library WHERE id = ?').bind(id).first();
  if (!row) throw mediaError('This media item no longer exists.', 404);
  return row;
}

const mediaOwner = (user, row) => user.role === 'admin' || row.uploaded_by === user.email;
const mediaSeen = (user, row) => !Number(row.private) || mediaOwner(user, row);
async function mediaVisible(env, user, id) {
  const row = await mediaRow(env, id);
  // Said plainly: the usual cause is a tab still showing the uploader's library after another account signed in.
  if (!mediaSeen(user, row)) throw mediaError(`“${row.name}” is in ${row.uploaded_by}'s “Mine” list: only ${row.uploaded_by} and admins can use it. You are signed in as ${user.email}: sign in as ${row.uploaded_by}, or ask them to move it to Whole team.`, 403);
  return row;
}

function mediaPublic(row, metaIds = {}) {
  return {
    id: row.id, kind: row.kind, name: row.name, type: row.type, size: row.size,
    duration: row.duration || 0, width: row.width || 0, height: row.height || 0,
    thumb: row.has_thumb ? '/api/media/thumb/' + row.id : '', uploaded_by: row.uploaded_by, private: Boolean(Number(row.private)),
    created_at: row.created_at, meta_id: metaIds[row.id] || '',
    kept_until: Number(row.created_at) + MEDIA_KEEP, original: mediaKept(row),
    accounts: String(row.account_ids || '').split(',').filter(Boolean)
  };
}
const mediaName = value => String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);

async function mediaJson(request, limit = 20000) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw mediaError('Expected a JSON request.', 415);
  const source = await request.text();
  if (source.length > limit) throw mediaError('Request too large.', 413);
  try {
    const data = JSON.parse(source);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw mediaError('Invalid request.');
  }
}

const mediaNumber = (value, max) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= max ? number : null;
};

async function mediaRoute(request, env, user) {
  const url = new URL(request.url);
  const path = url.pathname.slice('/api/media/'.length);
  const method = request.method;
  try {
    if (!['GET', 'POST', 'PUT'].includes(method)) throw mediaError('Method not allowed.', 405);
    if (method !== 'GET' && request.headers.get('origin') !== url.origin) throw mediaError('Invalid request origin.', 403);
    // Uploads ask this while the connection is down, to know when to resume.
    if (method === 'GET' && path === 'ping') return json({ ok: true });
    await mediaReady(env);
    if (method === 'GET' && path === 'list') {
      await mediaSweep(env);
      const kind = url.searchParams.get('kind');
      if (!['video', 'image', 'all'].includes(kind)) throw mediaError('Choose video, image or all.');
      const { results } = await env.DB.prepare(`SELECT media_library.*, (SELECT group_concat(account_id) FROM media_meta WHERE media_meta.media_id = media_library.id) AS account_ids
        FROM media_library WHERE status = 'ready' AND (? = 'all' OR kind = ?) AND (private = 0 OR uploaded_by = ? OR ? = 1)
        ORDER BY created_at DESC LIMIT 2000`).bind(kind, kind, user.email, user.role === 'admin' ? 1 : 0).all();
      const account = String(url.searchParams.get('account') || '');
      let metaIds = {};
      if (/^act_\d{5,32}$/.test(account)) {
        const pushed = await env.DB.prepare('SELECT media_id, meta_id FROM media_meta WHERE account_id = ?').bind(account).all();
        metaIds = Object.fromEntries(pushed.results.map(item => [item.media_id, item.meta_id]));
      }
      return json({ rows: results.map(row => mediaPublic(row, metaIds)), part_size: MEDIA_PART });
    }
    if (method === 'GET' && path === 'item') {
      const row = await mediaVisible(env, user, url.searchParams.get('id'));
      if (row.status !== 'ready') throw mediaError('This file is still uploading.', 409);
      const { results } = await env.DB.prepare('SELECT account_id, meta_id, created_at FROM media_meta WHERE media_id = ? ORDER BY created_at DESC').bind(row.id).all();
      return json({ item: mediaPublic({ ...row, account_ids: results.map(item => item.account_id).join(',') }), copies: results });
    }
    // Original file for preview (supports Range so videos can seek) or download.
    if (method === 'GET' && path.startsWith('file/')) {
      const row = await mediaVisible(env, user, path.slice('file/'.length));
      return mediaServe(request, env, row, url.searchParams.get('download') === '1');
    }
    if (method === 'POST' && path === 'rename') {
      const input = await mediaJson(request);
      const row = await mediaRow(env, input.id);
      if (!mediaOwner(user, row)) throw mediaError('Only the uploader or an admin can rename this file.', 403);
      const name = mediaName(input.name);
      if (!name) throw mediaError('Enter a name.');
      await env.DB.prepare('UPDATE media_library SET name = ? WHERE id = ?').bind(name, row.id).run();
      return json({ ok: true, name });
    }
    if (method === 'POST' && path === 'visibility') {
      const input = await mediaJson(request);
      const row = await mediaRow(env, input.id);
      if (!mediaOwner(user, row)) throw mediaError('Only the uploader or an admin can change who sees this file.', 403);
      if (typeof input.private !== 'boolean') throw mediaError('Choose Mine or Whole team.');
      await env.DB.prepare('UPDATE media_library SET private = ? WHERE id = ?').bind(input.private ? 1 : 0, row.id).run();
      return json({ ok: true, private: input.private });
    }
    if (method === 'GET' && path.startsWith('thumb/')) {
      const row = await mediaVisible(env, user, path.slice('thumb/'.length));
      const object = row.has_thumb && await env.MEDIA.get(mediaThumbKey(row.id));
      if (!object) throw mediaError('No thumbnail.', 404);
      return new Response(object.body, { headers: { ...SECURITY_HEADERS, 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
    }
    if (method === 'POST' && path === 'upload/start') {
      const input = await mediaJson(request);
      const type = String(input.type || '').toLowerCase();
      if (!Object.hasOwn(MEDIA_TYPES, type)) throw mediaError('Use an MP4 or MOV video, or a JPG or PNG image.');
      const [kind, max] = MEDIA_TYPES[type];
      const size = Number(input.size);
      if (!Number.isSafeInteger(size) || size <= 0 || size > max) throw mediaError(kind === 'video' ? 'Videos can be up to 4 GB.' : 'Images can be up to 30 MB.');
      const name = mediaName(input.name) || 'Untitled';
      const id = crypto.randomUUID();
      const hidden = input.private === true ? 1 : 0;
      const upload = await env.MEDIA.createMultipartUpload(mediaKey(id), { httpMetadata: { contentType: type }, customMetadata: { name, uploaded_by: user.email } });
      await env.DB.prepare(`INSERT INTO media_library (id, kind, name, type, size, upload_id, status, duration, width, height, uploaded_by, created_at, part_size, private)
        VALUES (?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?, ?, ?, ?, ?)`).bind(
        id, kind, name, type, size, upload.uploadId,
        mediaNumber(input.duration, 86400), mediaNumber(input.width, 20000) && Math.round(input.width), mediaNumber(input.height, 20000) && Math.round(input.height),
        user.email, Date.now(), MEDIA_PART, hidden
      ).run();
      return json({ id, part_size: MEDIA_PART, parts: Math.ceil(size / MEDIA_PART) }, 201);
    }
    if (method === 'PUT' && path === 'upload/part') {
      const row = await mediaRow(env, url.searchParams.get('id'));
      if (row.status !== 'uploading' || row.uploaded_by !== user.email) throw mediaError('This upload is not open.', 409);
      const size = mediaPart(row), parts = Math.ceil(row.size / size), part = Number(url.searchParams.get('part'));
      if (!Number.isSafeInteger(part) || part < 1 || part > parts) throw mediaError('Invalid part number.');
      const expected = part < parts ? size : row.size - size * (parts - 1);
      if (Number(request.headers.get('content-length')) !== expected || !request.body) throw mediaError('Part size does not match the file.', 400);
      const uploaded = await env.MEDIA.resumeMultipartUpload(mediaKey(row.id), row.upload_id).uploadPart(part, request.body);
      return json({ part: uploaded.partNumber, etag: uploaded.etag });
    }
    if (method === 'PUT' && path === 'thumb') {
      const row = await mediaRow(env, url.searchParams.get('id'));
      if (row.uploaded_by !== user.email) throw mediaError('Only the uploader can set the thumbnail.', 403);
      const size = Number(request.headers.get('content-length'));
      if (request.headers.get('content-type') !== 'image/jpeg' || !(size > 0 && size <= 600000)) throw mediaError('Thumbnail must be a JPEG under 600 KB.');
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > 600000) throw mediaError('Thumbnail must be a JPEG under 600 KB.');
      await env.MEDIA.put(mediaThumbKey(row.id), bytes, { httpMetadata: { contentType: 'image/jpeg' } });
      await env.DB.prepare('UPDATE media_library SET has_thumb = 1 WHERE id = ?').bind(row.id).run();
      return json({ ok: true });
    }
    if (method === 'POST' && path === 'upload/complete') {
      const input = await mediaJson(request, 200000);
      const row = await mediaRow(env, input.id);
      if (row.status !== 'uploading' || row.uploaded_by !== user.email) throw mediaError('This upload is not open.', 409);
      const count = Math.ceil(row.size / mediaPart(row));
      const parts = Array.isArray(input.parts) ? input.parts.map(item => ({ partNumber: Number(item?.part), etag: String(item?.etag || '') })) : [];
      parts.sort((a, b) => a.partNumber - b.partNumber);
      if (parts.length !== count || parts.some((item, index) => item.partNumber !== index + 1 || !item.etag)) throw mediaError('Some parts are missing. Upload the file again.');
      const object = await env.MEDIA.resumeMultipartUpload(mediaKey(row.id), row.upload_id).complete(parts);
      if (object.size !== row.size) {
        await env.MEDIA.delete(mediaKey(row.id));
        await env.DB.prepare('DELETE FROM media_library WHERE id = ?').bind(row.id).run();
        throw mediaError('The stored file size does not match. Upload the file again.', 409);
      }
      await env.DB.prepare("UPDATE media_library SET status = 'ready', upload_id = NULL WHERE id = ?").bind(row.id).run();
      return json({ item: mediaPublic({ ...row, status: 'ready' }) });
    }
    if (method === 'POST' && (path === 'upload/abort' || path === 'delete')) {
      const input = await mediaJson(request);
      const row = await mediaRow(env, input.id);
      if (path === 'upload/abort' ? row.status !== 'uploading' || row.uploaded_by !== user.email : !mediaOwner(user, row)) {
        throw mediaError(path === 'delete' ? 'Only the uploader or an admin can delete this item.' : 'This upload is not open.', 403);
      }
      if (row.status === 'uploading') await env.MEDIA.resumeMultipartUpload(mediaKey(row.id), row.upload_id).abort().catch(() => {});
      await env.MEDIA.delete([mediaKey(row.id), mediaThumbKey(row.id)]);
      await env.DB.batch([
        env.DB.prepare('DELETE FROM media_library WHERE id = ?').bind(row.id),
        env.DB.prepare('DELETE FROM media_meta WHERE media_id = ?').bind(row.id)
      ]);
      return json({ ok: true });
    }
    throw mediaError('Not found.', 404);
  } catch (error) {
    return json({ error: error.status ? error.message : 'Unable to complete the media request.' }, error.status || 500);
  }
}

async function mediaPrivateGuard(env, user, ids) {
  if (!env.DB || !user || user.role === 'admin') return;
  const wanted = [...new Set(ids.map(String).filter(id => MEDIA_ID.test(id)))];
  if (!wanted.length) return;
  await mediaReady(env);
  const { results } = await env.DB.prepare(`SELECT name, uploaded_by FROM media_library WHERE private = 1 AND uploaded_by != ? AND id IN (${wanted.map(() => '?').join(',')})`)
    .bind(user.email, ...wanted).all();
  if (results.length) throw metaError(`“${results[0].name}” is ${results[0].uploaded_by}'s private file. Pick a file from your own or the team library.`, 403);
}

// Rows whose original has expired and that never reached any ad account point at nothing, and uploads
// abandoned for a day are dead: both are removed (with their thumbnails) when the list is read.
let mediaSweptAt = 0;
async function mediaSweep(env) {
  if (Date.now() - mediaSweptAt < 600000) return;
  mediaSweptAt = Date.now();
  const { results } = await env.DB.prepare(`SELECT id, upload_id, status FROM media_library
    WHERE (status = 'ready' AND created_at < ? AND NOT EXISTS (SELECT 1 FROM media_meta WHERE media_meta.media_id = media_library.id))
       OR (status = 'uploading' AND created_at < ?) LIMIT 500`).bind(Date.now() - MEDIA_KEEP, Date.now() - 86400000).all();
  if (!results.length) return;
  for (const row of results) {
    if (row.status === 'uploading' && row.upload_id) await env.MEDIA.resumeMultipartUpload(mediaKey(row.id), row.upload_id).abort().catch(() => {});
  }
  await env.MEDIA.delete(results.flatMap(row => [mediaKey(row.id), mediaThumbKey(row.id)])).catch(() => {});
  await env.DB.batch(results.map(row => env.DB.prepare('DELETE FROM media_library WHERE id = ?').bind(row.id)));
}

// Once the original is gone, a copy into a new account comes from an account that already has the file.
async function metaPushFromMeta(env, token, account, row, remember) {
  const { results } = await env.DB.prepare('SELECT account_id, meta_id FROM media_meta WHERE media_id = ? AND account_id != ? ORDER BY created_at DESC LIMIT 5').bind(row.id, account).all();
  let lastError = null;
  for (const copy of results) {
    try {
      if (row.kind === 'image') {
        const payload = await metaGraph(token, account + '/adimages', { body: { copy_from: { source_account_id: copy.account_id.replace(/^act_/, ''), hash: copy.meta_id } } });
        const image = Object.values(payload.images || {})[0];
        if (!image?.hash) throw metaError('Meta did not return the copied image hash.', 502);
        await remember(image.hash);
        return { done: true, kind: 'image', hash: image.hash };
      }
      const video = await metaGraph(token, copy.meta_id, { params: { fields: 'source' } });
      if (!/^https:\/\//.test(String(video.source || ''))) throw metaError('Meta has no downloadable file for this video yet.', 409);
      const made = await metaGraph(token, account + '/advideos', { body: { file_url: video.source, name: row.name, title: row.name }, timeout: 90000 });
      if (!metaId(made.id)) throw metaError('Meta did not return the copied video ID.', 502);
      await remember(made.id);
      return { done: true, kind: 'video', id: String(made.id), from: copy.account_id };
    } catch (error) {
      if ([401, 429].includes(error.status)) throw error;
      lastError = error;
    }
  }
  throw metaError("The original expired from the tool (48 hours) and couldn't be fetched from any account that has this video"
    + (lastError ? ` (${String(lastError.message).slice(0, 160)})` : '') + '. Please upload the file again.', 410);
}

// Copies one library item into an ad account. Images go up in one request. Videos use Meta's
// chunked upload; each call moves as many chunks as fit in ~20 s and returns where it stopped,
// so the browser keeps calling until done (a 4 GB file never has to fit in one request).
async function mediaServe(request, env, row, download = false) {
  if (row.status !== 'ready') throw mediaError('This file is still uploading.', 409);
  const headers = { ...SECURITY_HEADERS, 'content-type': row.type, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600' };
  if (download) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}`;
  if (request.method === 'HEAD') {
    const head = await env.MEDIA.head(mediaKey(row.id));
    if (!head) throw mediaError('The library file is missing.', 404);
    headers['content-length'] = String(head.size);
    return new Response(null, { headers });
  }
  const wanted = request.headers.get('range');
  const object = await env.MEDIA.get(mediaKey(row.id), wanted ? { range: request.headers } : {});
  if (!object) throw mediaError('The library file is missing.', 404);
  const range = object.range;
  if (wanted && range) {
    const offset = 'suffix' in range ? object.size - range.suffix : range.offset || 0;
    const length = 'suffix' in range ? range.suffix : range.length ?? object.size - offset;
    headers['content-range'] = `bytes ${offset}-${offset + length - 1}/${object.size}`;
    headers['content-length'] = String(length);
    return new Response(object.body, { status: 206, headers });
  }
  headers['content-length'] = String(object.size);
  return new Response(object.body, { headers });
}

// A signed, one-hour link to one library file, so Meta can download a video itself (fast) instead of the
// worker pushing it chunk by chunk. Only the holder of the link can read that one file until it expires.
const MEDIA_LINK_TTL = 3600000;
const mediaLinkPayload = (id, exp) => new TextEncoder().encode(`vionyx-media-link:${id}:${exp}`);
async function mediaLink(env, origin, row) {
  const exp = Date.now() + MEDIA_LINK_TTL;
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(env), mediaLinkPayload(row.id, exp));
  const file = encodeURIComponent(row.name.replace(/[^\w.-]+/g, '_').slice(-80) || 'video.mp4');
  return `${origin}/media-link/${row.id}/${exp}/${base64url(new Uint8Array(signature))}/${file}`;
}
async function mediaLinkRoute(request, env) {
  try {
    if (!['GET', 'HEAD'].includes(request.method)) throw mediaError('Method not allowed.', 405);
    await mediaReady(env);
    const [, , id, exp, signature] = new URL(request.url).pathname.split('/');
    let valid = false;
    if (MEDIA_ID.test(id || '') && /^\d{13}$/.test(exp || '') && Number(exp) > Date.now() && /^[\w-]{20,100}$/.test(signature || '')) {
      valid = await crypto.subtle.verify('HMAC', await hmacKey(env), fromBase64url(signature), mediaLinkPayload(id, exp));
    }
    if (!valid) throw mediaError('This link is invalid or has expired.', 403);
    return await mediaServe(request, env, await mediaRow(env, id));
  } catch (error) {
    return json({ error: error.status ? error.message : 'Unable to read this file.' }, error.status || 500);
  }
}

// Jobs check private files when they are submitted (mediaPrivateGuard); the browser's copy passes its user.
async function metaPush(env, token, account, input, origin = '', user = null) {
  await mediaReady(env);
  const row = user ? await mediaVisible(env, user, input.mediaId) : await mediaRow(env, input.mediaId);
  if (row.status !== 'ready') throw metaError('This file is still uploading to the library.', 409);
  const known = await env.DB.prepare('SELECT meta_id, created_at FROM media_meta WHERE media_id = ? AND account_id = ?').bind(row.id, account).first();
  if (known && !input.upload) {
    if (row.kind === 'image') return { done: true, kind: 'image', hash: known.meta_id };
    // A copy made in the last 30 days is trusted without asking Meta (each check costs a call of the app's
    // hourly limit, and copying a batch again used to check every file).
    if (Date.now() - Number(known.created_at) < 30 * 86400000) return { done: true, kind: 'video', id: known.meta_id };
    // Reading the video by its ID counts against the app's small hourly Meta limit: near that limit the copy is trusted.
    if (await metaAppBusy()) return { done: true, kind: 'video', id: known.meta_id };
    // Only a video Meta says is gone is uploaded again; a throttled or failed check is reported instead.
    const alive = await metaGraph(token, known.meta_id, { params: { fields: 'id' } }).catch(error => {
      if (error.status === 400) return null;
      throw error;
    });
    if (alive?.id) return { done: true, kind: 'video', id: known.meta_id };
    await env.DB.prepare('DELETE FROM media_meta WHERE media_id = ? AND account_id = ?').bind(row.id, account).run();
  }
  const remember = id => env.DB.prepare('INSERT OR REPLACE INTO media_meta (media_id, account_id, meta_id, created_at) VALUES (?, ?, ?, ?)')
    .bind(row.id, account, id, Date.now()).run();
  if (!input.upload && !await env.MEDIA.head(mediaKey(row.id))) return metaPushFromMeta(env, token, account, row, remember);
  if (row.kind === 'image') {
    const object = await env.MEDIA.get(mediaKey(row.id));
    if (!object) throw metaError('The library file is missing.', 404);
    const file = new File([await object.arrayBuffer()], row.name, { type: row.type });
    const payload = await metaGraphUpload(token, account + '/adimages', file);
    const image = Object.values(payload.images || {})[0];
    if (!image?.hash) throw metaError('Meta did not return the uploaded image hash.', 502);
    await remember(image.hash);
    return { done: true, kind: 'image', hash: image.hash };
  }
  let state = input.upload;
  // Fast path: Meta downloads the file from a signed link in one call. If Meta cannot (link blocked,
  // unsupported file), the chunked upload below still works. Auth and rate-limit errors are reported as is.
  if (!state && origin && !input.chunked) {
    try {
      const made = await metaGraph(token, account + '/advideos', { body: { file_url: await mediaLink(env, origin, row), name: row.name, title: row.name }, timeout: 90000 });
      if (metaId(made.id)) {
        await remember(made.id);
        return { done: true, kind: 'video', id: String(made.id) };
      }
    } catch (error) {
      if ([401, 403, 429].includes(error.status)) throw error;
      console.warn('Meta file_url copy failed, using chunked upload', JSON.stringify({ media: row.id, status: error.status, message: String(error.message || '').slice(0, 200) }));
    }
  }
  if (!state) {
    const started = await metaGraph(token, account + '/advideos', { body: { upload_phase: 'start', file_size: row.size } });
    state = { session: String(started.upload_session_id || ''), video: String(started.video_id || ''), start: Number(started.start_offset), end: Number(started.end_offset) };
  } else {
    state = { session: String(state.session || ''), video: String(state.video || ''), start: Number(state.start), end: Number(state.end) };
  }
  const valid = /^\d{1,40}$/.test(state.session) && metaId(state.video) && Number.isSafeInteger(state.start) && Number.isSafeInteger(state.end)
    && state.start >= 0 && state.start <= state.end && state.end <= row.size;
  if (!valid) throw metaError('Meta returned an unexpected upload session. Try again.', 502);
  const began = Date.now();
  let sentNow = 0;
  // About 20 s of work per call; Meta picks the chunk size. A failure after some progress hands the
  // progress back instead of an error, so the browser resumes from there instead of starting over.
  while (state.start < state.end && Date.now() - began < 20000 && sentNow < 60) {
    let next;
    try {
      const object = await env.MEDIA.get(mediaKey(row.id), { range: { offset: state.start, length: state.end - state.start } });
      if (!object) throw metaError('The library file is missing.', 404);
      const chunk = new Blob([await object.arrayBuffer()], { type: 'application/octet-stream' });
      next = await metaGraphForm(token, account + '/advideos', {
        upload_phase: 'transfer', upload_session_id: state.session, start_offset: String(state.start)
      }, ['video_file_chunk', chunk, 'chunk']);
    } catch (error) {
      if (!sentNow || error.status === 401 || error.status === 404) throw error;
      return { done: false, upload: state, sent: state.start, size: row.size, retry: error.message };
    }
    sentNow++;
    const start = Number(next.start_offset), end = Number(next.end_offset);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < state.start || end < start || end > row.size) {
      throw metaError('Meta returned an unexpected upload offset. Try again.', 502);
    }
    state = { ...state, start, end };
  }
  if (state.start < state.end) return { done: false, upload: state, sent: state.start, size: row.size };
  await metaGraph(token, account + '/advideos', { body: { upload_phase: 'finish', upload_session_id: state.session, title: row.name } });
  await remember(state.video);
  return { done: true, kind: 'video', id: state.video };
}

async function metaGraphForm(token, path, fields, file) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  if (file) body.append(...file);
  let response;
  try {
    response = await metaFetch(token, new URL(path, META_GRAPH), { method: 'POST', headers: { authorization: 'Bearer ' + token, accept: 'application/json' }, body, redirect: 'manual', signal: AbortSignal.timeout(120000) });
  } catch {
    throw metaError('Could not reach Meta while copying the video. Try again.', 502);
  }
  if (response.status >= 300 && response.status < 400) throw metaError('Meta returned an unexpected upload redirect.', 502);
  const payload = await response.json().catch(() => ({}));
  const usage = metaUsage(response.headers);
  if (usage) metaLastUsage = usage;
  await metaAccountNote(path, usage, [80000, 80003, 80004, 80014, 17, 613].includes(Number(payload.error?.code)));
  if (!response.ok || payload.error) {
    const error = payload.error || {};
    const message = String(error.message || '').replaceAll(token, '[redacted]').slice(0, 300);
    console.warn('Meta upload error', JSON.stringify({ path, phase: fields.upload_phase, http: response.status, code: error.code, subcode: error.error_subcode, message }));
    await metaLogError({ path: `${path} (${fields.upload_phase})`, code: error.code, subcode: error.error_subcode, message, usage });
    const throttled = META_THROTTLE_HINTS[error.code] || (error.code === 80004 && 'Meta (#80004): this ad account is being rate-limited. Wait a few minutes and try again.');
    if (throttled) throw metaThrottle(throttled, usage);
    const detail = String(error.error_user_msg || error.message || 'Meta rejected this upload.').replaceAll(token, '[redacted]').slice(0, 450);
    throw metaError(detail, error.code === 190 ? 401 : response.status === 429 ? 429 : response.status >= 500 ? 502 : 400);
  }
  return payload;
}
