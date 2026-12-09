// Review Center admin API — Cloudflare Pages Function.
// Content and media live in a GitHub repository; this function is the only
// place the write token exists (env.GITHUB_TOKEN). Nothing secret ships to the browser.

const JSON_PATH = 'content/index.json';
const COOKIE = 'rc_admin';
const MAX_UPLOAD = 12 * 1024 * 1024;

function json(data, status, extra) {
    const headers = Object.assign({
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
    }, extra || {});
    return new Response(JSON.stringify(data), { status: status || 200, headers });
}

function parseCookies(request) {
    const raw = request.headers.get('cookie') || '';
    const out = {};
    raw.split(';').forEach((part) => {
        const i = part.indexOf('=');
        if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    });
    return out;
}

async function hmac(secret, message) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
    return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function same(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

async function isAdmin(request, env) {
    if (!env.ADMIN_PASSWORD) return false;
    const value = parseCookies(request)[COOKIE];
    if (!value) return false;
    return same(value, await hmac(env.ADMIN_PASSWORD, 'rc-admin-v1'));
}

function b64(bytes) {
    const arr = new Uint8Array(bytes);
    let out = '';
    for (let i = 0; i < arr.length; i += 0x8000) out += String.fromCharCode.apply(null, arr.subarray(i, i + 0x8000));
    return btoa(out);
}

function unb64(text) {
    const bin = atob(String(text).replace(/\s/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
}

function repoPath(env, path) {
    return `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/${path}`;
}

function ghHeaders(env, withBody) {
    const h = {
        authorization: `Bearer ${env.GITHUB_TOKEN}`,
        accept: 'application/vnd.github+json',
        'user-agent': 'review-center-admin',
        'x-github-api-version': '2022-11-28',
    };
    if (withBody) h['content-type'] = 'application/json';
    return h;
}

async function readIndex(env) {
    const res = await fetch(repoPath(env, JSON_PATH), { headers: ghHeaders(env, false) });
    if (res.status === 404) return { data: { version: 1, site: {}, items: [] }, sha: null };
    if (!res.ok) throw new Error(`read ${res.status}`);
    const body = await res.json();
    const text = new TextDecoder().decode(unb64(body.content));
    let data;
    try {
        data = JSON.parse(text);
    } catch (error) {
        throw new Error('index.json is not valid JSON');
    }
    if (!data || !Array.isArray(data.items)) data = { version: 1, site: (data && data.site) || {}, items: [] };
    return { data, sha: body.sha };
}

async function writeIndex(env, data, sha, message) {
    const payload = {
        message,
        content: b64(new TextEncoder().encode(JSON.stringify(data, null, 2))),
        branch: env.GITHUB_BRANCH || 'main',
    };
    if (sha) payload.sha = sha;
    const res = await fetch(repoPath(env, JSON_PATH), { method: 'PUT', headers: ghHeaders(env, true), body: JSON.stringify(payload) });
    if (!res.ok) throw new Error(`write ${res.status}`);
    return res.json();
}

async function readBody(request) {
    try {
        return await request.json();
    } catch (error) {
        return {};
    }
}

export async function onRequest(context) {
    const { request, env, params } = context;
    const url = new URL(request.url);
    const rest = '/' + (Array.isArray(params.path) ? params.path.join('/') : (params.path || ''));
    const method = request.method;
    const configured = !!(env.ADMIN_PASSWORD && env.GITHUB_TOKEN && env.GITHUB_REPO && env.GITHUB_OWNER);

    if (rest === '/state') {
        return json({
            admin: await isAdmin(request, env),
            configured,
            owner: env.GITHUB_OWNER || '',
            repo: env.GITHUB_REPO || '',
            branch: env.GITHUB_BRANCH || 'main',
        });
    }

    if (rest === '/login' && method === 'POST') {
        if (!env.ADMIN_PASSWORD) return json({ error: 'not_configured' }, 503);
        const body = await readBody(request);
        const given = String(body.password || '');
        const expected = await hmac(env.ADMIN_PASSWORD, 'rc-admin-v1');
        if (!given || !same(await hmac(given, 'rc-admin-v1'), expected)) return json({ error: 'bad_password' }, 401);
        const maxAge = 60 * 60 * 24 * 180;
        return json({ ok: true }, 200, {
            'set-cookie': `${COOKIE}=${expected}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`,
        });
    }

    if (rest === '/logout' && method === 'POST') {
        // Expire the cookie with an absolute date as well as Max-Age: browsers that
        // ignore Max-Age on a deletion, or that kept a duplicate copy of the cookie,
        // would otherwise stay signed in after a sign-out.
        const clear = `${COOKIE}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax`;
        return json({ ok: true }, 200, { 'set-cookie': clear });
    }

    // Everything below writes content and needs a signed-in admin.
    if (!configured) return json({ error: 'not_configured' }, 503);
    if (!(await isAdmin(request, env))) return json({ error: 'forbidden' }, 403);

    try {
        if (rest === '/site' && method === 'POST') {
            const body = await readBody(request);
            const { data, sha } = await readIndex(env);
            data.site = Object.assign({}, data.site || {}, body.site || {});
            await writeIndex(env, data, sha, 'site: update center info');
            return json({ ok: true, site: data.site });
        }

        if (rest === '/item' && method === 'POST') {
            const body = await readBody(request);
            const item = body.item || {};
            if (!item.id) return json({ error: 'missing_id' }, 400);
            const { data, sha } = await readIndex(env);
            const index = data.items.findIndex((x) => x && x.id === item.id);
            if (index > -1) data.items[index] = Object.assign({}, data.items[index], item);
            else data.items.unshift(item);
            await writeIndex(env, data, sha, `${index > -1 ? 'item: update' : 'item: add'} ${item.id}`);
            return json({ ok: true, item: index > -1 ? data.items[index] : item });
        }

        if (rest === '/delete' && method === 'POST') {
            const body = await readBody(request);
            const id = String(body.id || '');
            if (!id) return json({ error: 'missing_id' }, 400);
            const { data, sha } = await readIndex(env);
            const before = data.items.length;
            data.items = data.items.filter((x) => !(x && x.id === id));
            if (data.items.length === before) return json({ ok: true, removed: false });
            await writeIndex(env, data, sha, `item: delete ${id}`);
            return json({ ok: true, removed: true });
        }

        if (rest === '/upload' && method === 'POST') {
            const buffer = await request.arrayBuffer();
            if (!buffer.byteLength) return json({ error: 'empty' }, 400);
            if (buffer.byteLength > MAX_UPLOAD) return json({ error: 'too_large' }, 413);
            const kind = url.searchParams.get('kind') === 'cover' ? 'cover' : 'file';
            const name = String(url.searchParams.get('name') || '');
            const fromName = (name.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
            const type = (request.headers.get('content-type') || '').toLowerCase();
            const fromType = type.indexOf('pdf') > -1 ? 'pdf' : type.indexOf('png') > -1 ? 'png' : type.indexOf('webp') > -1 ? 'webp' : type.indexOf('jpeg') > -1 || type.indexOf('jpg') > -1 ? 'jpg' : '';
            const ext = fromName || fromType || (kind === 'cover' ? 'jpg' : 'pdf');
            const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
            const path = `media/${id}.${ext}`;
            const payload = { message: `media: add ${path}`, content: b64(buffer), branch: env.GITHUB_BRANCH || 'main' };
            const res = await fetch(repoPath(env, path), { method: 'PUT', headers: ghHeaders(env, true), body: JSON.stringify(payload) });
            if (!res.ok) throw new Error(`upload ${res.status}`);
            return json({ ok: true, path, kind });
        }
    } catch (error) {
        return json({ error: String((error && error.message) || error) }, 500);
    }

    return json({ error: 'not_found' }, 404);
}
