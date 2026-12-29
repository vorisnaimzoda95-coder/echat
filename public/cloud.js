// Пайваст бо Supabase: барои сайте, ки дар GitHub Pages бе сервери худӣ меистад.
// Калиди зерин кушода аст ва барои браузер пешбинӣ шудааст. Маълумотро қоидаҳои supabase.sql муҳофизат мекунанд.
const URL_ = 'https://zjuhllmknworkupywpgv.supabase.co';
const KEY = 'sb_publishable_ewmPqzVQtA8EvuWsbya8Kw_rgIqKEvN';
const STORE = 'echat-session';
export const MAX_FILE = 50 * 1024 * 1024;
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];

const fail = (status, message) => Object.assign(new Error(message), { status });
const hex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
const OFFLINE = 'Пайваст нест. Интернетро санҷед ва аз нав кӯшиш кунед.';
const BUSY = 'Хеле зуд. Каме сабр кунед ва аз нав кӯшиш кунед.';

// ---------- Сеанс ----------
let memory = null; // агар браузер localStorage-ро манъ кунад
const load = () => { try { return JSON.parse(localStorage.getItem(STORE)); } catch { return memory; } };
function save(s) {
  memory = s && { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: Date.now() + s.expires_in * 1000 };
  try { if (memory) localStorage.setItem(STORE, JSON.stringify(memory)); else localStorage.removeItem(STORE); } catch { /* дар хотира мемонад */ }
}
async function auth(path, body, token) {
  let r;
  try {
    r = await fetch(`${URL_}/auth/v1/${path}`, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }, body: JSON.stringify(body) });
  } catch { throw fail(0, OFFLINE); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(fail(r.status, data.msg || data.message || 'Хато рӯй дод'), { code: data.error_code });
  return data;
}
const lock = (fn) => (navigator.locks ? navigator.locks.request('echat-refresh', fn) : fn());
let refreshing = null;
async function token(force = false) {
  const s = load();
  if (!s) throw fail(401, 'Аввал дароед');
  if (!force && s.expires_at - Date.now() > 60000) return s.access_token;
  // Ду равзана набояд токенро дар як вақт нав кунанд
  refreshing ||= lock(async () => {
    const now = load();
    if (!now) throw fail(401, 'Аввал дароед');
    if (now.access_token !== s.access_token) return now.access_token;
    try { save(await auth('token?grant_type=refresh_token', { refresh_token: now.refresh_token })); } catch (e) {
      if (e.status >= 400 && e.status < 500 && e.status !== 429) { save(null); throw fail(401, 'Аввал дароед'); }
      throw e;
    }
    return load().access_token;
  }).finally(() => { refreshing = null; });
  return refreshing;
}

async function rpc(name, body = {}, { anon = false, keepalive = false, again = true } = {}) {
  const t = anon ? null : await token();
  let r;
  try {
    r = await fetch(`${URL_}/rest/v1/rpc/echat_${name}`, { method: 'POST', keepalive, headers: { apikey: KEY, 'Content-Type': 'application/json', ...(t && { Authorization: 'Bearer ' + t }) }, body: JSON.stringify(body) });
  } catch { throw fail(0, OFFLINE); }
  const data = await r.json().catch(() => null);
  if (r.ok) return data;
  if (r.status === 401 && t && again && String(data?.code || '').startsWith('PGRST')) { await token(true); return rpc(name, body, { keepalive, again: false }); }
  // Хатоҳои мо бо рамзи PTxxx меоянд ва ба тоҷикӣ навишта шудаанд
  const mine = /[а-яӣӯқғҳҷ]/i.test(data?.message || '');
  throw fail(r.status, mine ? data.message : r.status === 429 ? BUSY : 'Хатои сервер. Аз нав кӯшиш кунед.');
}

// ---------- Даромадан ----------
async function signup({ name, password, color }) {
  name = String(name || '').replace(/\s+/g, ' ').trim();
  if (!name) throw fail(400, 'Номи худро нависед');
  if (password.length < 8) throw fail(400, 'Парол бояд ақаллан 8 аломат бошад');
  if (password.toLowerCase() === name.toLowerCase()) throw fail(400, 'Парол набояд ҳамон ном бошад');
  const taken = async () => { if (await rpc('login', { name }, { anon: true })) throw fail(409, 'Ин ном банд аст. Номи дигар нависед'); };
  await taken();
  try {
    // Почта пурсида намешавад: ин суроғаи тасодуфӣ танҳо барои Supabase лозим аст
    save(await auth('signup', { email: hex(16) + '@echat.invalid', password, data: { name, color } }));
  } catch (e) {
    if (e.status === 500) await taken();
    throw translate(e);
  }
}
async function login({ name, password }) {
  const email = await rpc('login', { name }, { anon: true });
  if (!email) throw fail(403, 'Ном ё парол нодуруст аст');
  try { save(await auth('token?grant_type=password', { email, password })); } catch (e) { throw translate(e); }
}
function translate(e) {
  if (e.status === 0) return e;
  if (e.status === 429) return fail(429, 'Кӯшишҳои зиёд. Баъди чанд дақиқа аз нав кӯшиш кунед.');
  if (e.code === 'invalid_credentials') return fail(403, 'Ном ё парол нодуруст аст');
  if (e.code === 'weak_password') return fail(400, 'Ин парол хеле осон аст. Пароли дигар нависед.');
  console.error(e);
  return fail(e.status, 'Хатои сервер. Аз нав кӯшиш кунед.');
}

let me = null; // id-и ман, баъди init
const live = new Set(); // пайвастҳои кушода

export async function call(path, body) {
  switch (path) {
    case 'me': if (!load()) throw fail(401, 'Аввал дароед'); await token(); return {};
    case 'signup': return signup(body);
    case 'login': return login(body);
    case 'logout': {
      const t = await token().catch(() => null);
      if (t) {
        await rpc('leave').catch(() => {});
        await auth('logout?scope=local', {}, t).catch(() => {});
      }
      save(null);
      return {};
    }
    case 'join': return rpc('profile', { name: body.name, bio: body.bio ?? null, color: body.color ?? null });
    case 'message': return rpc('send', { target: body.to, body: body.text });
    case 'delete': {
      const { file } = await rpc('delete', { id: body.id });
      if (file) await drop('files', file);
      return {};
    }
    case 'contacts': return rpc('contact', { id: body.id, add: body.add });
    case 'block': return rpc('block', body);
    case 'search': return { users: await rpc('search', { q: body.q }) };
    case 'user': return rpc('user', { id: body.id });
    case 'typing': return rpc('typing', { target: body.to });
    case 'signal': return rpc('signal', { target: body.to, data: body.data });
    case 'photo/remove': return setPhoto(null);
    case 'stories': {
      const { stories, expired } = await rpc('stories');
      for (const id of expired) call('story/delete', { id }).catch(() => {}); // мӯҳлаташ гузашт: ҷойро холӣ мекунем
      return stories;
    }
    case 'story/text': return rpc('story', { sid: '', skind: 'text', words: body.text, tone: body.color });
    case 'story/view': return rpc('story_view', { sid: body.id });
    case 'story/like': return rpc('story_like', { sid: body.id, liked: body.liked });
    case 'story/comment': return rpc('story_comment', { sid: body.id, words: body.text });
    case 'story/uncomment': return rpc('story_uncomment', { cid: body.id });
    case 'story/delete': {
      const { file } = await rpc('story_delete', { sid: body.id });
      if (file) await drop('files', file);
      return {};
    }
    default: throw fail(404, 'Ёфт нашуд');
  }
}

// ---------- Файлҳо ----------
async function storage(method, path, body, headers = {}) {
  const t = await token();
  const r = await fetch(`${URL_}/storage/v1/${path}`, { method, headers: { apikey: KEY, Authorization: 'Bearer ' + t, ...headers }, body }).catch(() => { throw fail(0, OFFLINE); });
  if (!r.ok) throw fail(r.status, 'Файл дастрас нест');
  return r.json().catch(() => ({}));
}
const drop = (bucket, path) => storage('DELETE', `object/${bucket}/${path}`).catch(() => {});

export const photoUrl = (photo) => `${URL_}/storage/v1/object/public/photos/${photo}`;
let myPhoto = null;
async function setPhoto(path) {
  const old = myPhoto;
  await rpc('photo', { photo: path });
  myPhoto = path;
  if (old && old !== path) await drop('photos', old);
  return {};
}
export async function savePhoto(blob) {
  me ||= await rpc('id');
  const path = `${me}/${hex(12)}`;
  await storage('POST', 'object/photos/' + path, blob, { 'Content-Type': blob.type, 'cache-control': 'max-age=31536000' });
  await setPhoto(path);
}

// Файлҳо пӯшидаанд: барои ҳар кадом силкаи муваққатӣ мегирем
const signed = new Map();
export async function fileUrl(m, download = false) {
  let s = signed.get(m.id);
  if (!s || s.until < Date.now()) {
    const p = storage('POST', `object/sign/files/${m.from}/${m.id}`, JSON.stringify({ expiresIn: 43200 }), { 'Content-Type': 'application/json' });
    s = { until: Date.now() + 6 * 36e5, url: p.then((d) => `${URL_}/storage/v1${d.signedURL}`) };
    s.url.catch(() => signed.delete(m.id));
    signed.set(m.id, s);
  }
  const url = await s.url;
  return download ? `${url}&download=${encodeURIComponent(m.name)}` : url;
}

export function upload(blob, meta, to, onProgress) {
  const x = new XMLHttpRequest();
  let stopped = false;
  const done = (async () => {
    const t = await token();
    me ||= await rpc('id');
    if (stopped) return;
    const id = hex(12), path = `${me}/${id}`;
    await new Promise((ok, no) => {
      x.open('POST', `${URL_}/storage/v1/object/files/${path}`);
      x.setRequestHeader('apikey', KEY);
      x.setRequestHeader('Authorization', 'Bearer ' + t);
      x.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
      x.setRequestHeader('cache-control', 'max-age=31536000');
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onerror = () => no(fail(0, OFFLINE));
      x.onload = () => {
        if (x.status === 200) return ok();
        // Қоидаи echat_can_upload рад кард: ҷой пур аст
        const full = /row-level security|Unauthorized/i.test(x.responseText);
        no(fail(x.status, full ? 'Ҷойи шумо пур шуд. Файлҳои кӯҳнаи худро нест кунед.' : /size|large/i.test(x.responseText) ? 'Файл аз 50 МБ калон аст' : 'Фиристода нашуд'));
      };
      x.send(blob);
    });
    if (stopped) return drop('files', path);
    try {
      if (meta.story) await rpc('story', { sid: id, skind: meta.kind, words: meta.text, tone: 0 });
      else await rpc('send_file', { target: to, file_id: id, kind: meta.kind, name: meta.name, duration: meta.duration ?? null, peaks: meta.peaks ?? null });
    } catch (e) { await drop('files', path); throw e; }
  })();
  return { done, abort() { stopped = true; x.abort(); } };
}

// Равзана пӯшида мешавад
export function bye(call) {
  if (!load()) return;
  if (call) rpc('signal', { target: call.peer, data: { type: 'end', callId: call.id } }, { keepalive: true }).catch(() => {});
  rpc('leave', {}, { keepalive: true }).catch(() => {});
}

// ---------- Паёмҳои зинда. Мисли EventSource истифода мешавад ----------
export class Stream {
  constructor() {
    this.readyState = 0;
    this.on = new Map();
    this.tries = 0;
    this.ref = 0;
    live.add(this);
    this.wake = () => { if (!document.hidden && this.readyState !== 2) { if (this.ws?.readyState === 1 && this.joined) this.ping(); else this.start(); } };
    addEventListener('online', this.wake);
    document.addEventListener('visibilitychange', this.wake);
    this.start();
  }
  addEventListener(name, fn) { this.on.set(name, fn); }
  emit(name, data) { this.on.get(name)?.({ data: JSON.stringify(data) }); }
  send(event, payload = {}, topic = this.topic) {
    const ref = String(++this.ref);
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ topic, event, payload, ref, join_ref: topic === 'phoenix' ? null : this.joinRef }));
    return ref;
  }
  async start() {
    if (this.readyState === 2 || this.starting) return;
    this.starting = true;
    clearTimeout(this.retry);
    this.drop();
    let ws;
    try {
      const t = await token();
      me ||= await rpc('id');
      if (this.readyState === 2) return;
      if (!me) { save(null); throw fail(401, 'Аввал дароед'); }
      this.topic = 'realtime:user:' + me;
      ws = this.ws = new WebSocket(`${URL_.replace('https', 'wss')}/realtime/v1/websocket?apikey=${KEY}&vsn=1.0.0`);
      ws.onopen = () => {
        this.token = t;
        this.joinRef = String(this.ref + 1);
        this.send('phx_join', { config: { broadcast: { ack: false, self: false }, presence: { key: '' }, postgres_changes: [], private: true }, access_token: t });
      };
      ws.onmessage = (e) => { if (this.ws === ws) this.receive(JSON.parse(e.data)); };
      ws.onclose = () => { if (this.ws === ws) this.lost(); };
      this.wait = setTimeout(() => { if (this.ws === ws && !this.joined) this.lost(); }, 15000);
    } catch (e) { this.lost(e.status === 401); } finally { this.starting = false; }
  }
  receive({ event, payload, ref, topic }) {
    if (event === 'phx_reply') {
      if (ref === this.beat) this.beat = null;
      if (ref === this.joinRef && topic === this.topic) { if (payload.status === 'ok') this.ready(); else { console.error('realtime', payload.response); this.lost(); } }
    } else if (event === 'broadcast') {
      const x = [payload.event, payload.payload.d];
      if (this.queue) this.queue.push(x); else this.emit(...x);
    } else if ((event === 'phx_error' || event === 'phx_close') && topic === this.topic) this.lost();
  }
  async ready() {
    const ws = this.ws;
    this.queue = []; // то омадани таърих паёмҳои навро нигоҳ медорем
    try {
      const d = await rpc('init');
      if (this.ws !== ws || this.readyState === 2) return;
      clearTimeout(this.wait);
      this.joined = true;
      this.readyState = 1;
      this.tries = 0;
      me = d.me.id;
      myPhoto = d.me.photo;
      this.emit('init', { ...d, ice: ICE, maxFile: MAX_FILE });
      const q = this.queue;
      this.queue = null;
      for (const x of q) this.emit(...x);
      this.timer = setInterval(() => this.tick(), 30000);
    } catch (e) { if (this.ws === ws) this.lost(e.status === 401); }
  }
  async tick() {
    if (this.beat) return this.lost(); // ба набзи пештара ҷавоб наомад
    this.beat = this.send('heartbeat', {}, 'phoenix');
    await this.ping();
  }
  async ping() {
    const ws = this.ws;
    try {
      const ids = new Set(await rpc('ping'));
      if (this.ws !== ws || this.readyState === 2) return;
      this.emit('online', [...ids]);
      const t = await token();
      if (t !== this.token) { this.token = t; this.send('access_token', { access_token: t }); }
    } catch (e) { if (e.status === 401 && this.ws === ws) this.lost(true); }
  }
  drop() {
    clearInterval(this.timer);
    clearTimeout(this.wait);
    this.joined = false;
    this.beat = this.queue = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = ws.onmessage = ws.onopen = null; ws.close(); }
  }
  lost(out = false) {
    if (this.readyState === 2) return;
    this.drop();
    if (out) { this.close(); me = null; } else {
      this.readyState = 0;
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.start(), Math.min(30000, 1000 * 2 ** this.tries++) * (0.7 + Math.random() * 0.6));
    }
    this.onerror?.();
  }
  close() {
    this.readyState = 2;
    clearTimeout(this.retry);
    this.drop();
    live.delete(this);
    removeEventListener('online', this.wake);
    document.removeEventListener('visibilitychange', this.wake);
  }
}
addEventListener('storage', (e) => { if (e.key === STORE && !e.newValue) for (const s of [...live]) s.lost(true); }); // дар равзанаи дигар баромаданд
