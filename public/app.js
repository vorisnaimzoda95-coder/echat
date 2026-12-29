import { BUBBLE, COLORS, colorOf, scene } from './brand.js';
import { qrSvg } from './qr.js';
import * as cloud from './cloud.js';
import { createStories } from './stories.js';
import { openImage, toJpeg } from './photo.js';

const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k in n) n[k] = v; else n.setAttribute(k, v);
  }
  n.append(...kids.filter((x) => x != null && x !== false));
  return n;
}
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  return s;
}

const CLOUD = document.documentElement.hasAttribute('data-cloud'); // GitHub Pages бо Supabase, бе сервери худӣ
if (CLOUD) document.documentElement.setAttribute('data-net', '');
const NET = document.documentElement.hasAttribute('data-net'); // дар интернет (true) ё дар як Wi‑Fi (false)
const ALL = 'all';
let ice = [], maxFile = Infinity;
let blocked = new Set();
let me = null;
let users = new Map();
let messages = [];
let contacts = new Set(); // одамоне, ки ман илова кардам
let current = null; // суҳбати кушода: 'all' ё id-и корбар
let stream = null;
const pending = []; // файлҳое, ки ҳоло фиристода мешаванд
const drafts = new Map();
const narrow = matchMedia('(max-width: 760px)');

// ---------- Алоқа бо сервер ----------
const photoUrl = (photo) => (CLOUD ? cloud.photoUrl(photo) : '/photos/' + photo);
const fileUrl = async (m, download) => (CLOUD ? cloud.fileUrl(m, download) : `/files/${m.id}${download ? '?download' : ''}`);
async function call(path, body) {
  if (CLOUD) return cloud.call(path, body);
  let r;
  try {
    r = await fetch('/api/' + path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error(`Пайваст нест. ${NET ? 'Интернетро' : 'Wi‑Fi-ро'} санҷед ва аз нав кӯшиш кунед.`); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Хато рӯй дод'), { status: r.status });
  return data;
}
let toastTimer;
function toast(text) {
  const t = $('toast');
  // Равзанаи кушода болои ҳама чиз аст, пас огоҳиро ба даруни он мегузорем
  (document.querySelector('dialog[open]') || document.body).append(t);
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 5000);
}

function connect() {
  stream?.close();
  stream = CLOUD ? new cloud.Stream() : new EventSource('/api/events');
  const on = (name, fn) => stream.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  on('init', (d) => {
    $('offline').hidden = true;
    me = d.me;
    const found = [...users.values()].filter((u) => u.hit); // ёфташудаҳои ҷустуҷӯ баъди пайвасти нав гум нашаванд
    users = new Map([...found, ...d.users].map((u) => [u.id, u]));
    contacts = new Set(d.contacts);
    blocked = new Set(d.blocked);
    ice = d.ice || [];
    maxFile = d.maxFile || Infinity;
    for (const u of d.users) refreshPerson(u.id);
    const changed = d.messages.length !== messages.length || d.messages.at(-1)?.id !== messages.at(-1)?.id;
    messages = d.messages;
    drawMe();
    stories?.draw();
    stories?.load();
    if (current && current !== ALL && !users.has(current)) { current = null; $('app').classList.remove('open'); }
    if (!current && !narrow.matches && !NET) current = ALL;
    if (current && (changed || !$('feed').childElementCount)) openTalk(current, false);
    drawList();
    drawTop();
    openLink();
  });
  on('contacts', (ids) => { contacts = new Set(ids); drawList(); drawFound(); });
  on('online', (ids) => {
    const now = new Set(ids);
    for (const u of [...users.values()]) {
      if (u.id === me.id || u.hit || u.online === now.has(u.id)) continue;
      users.set(u.id, { ...u, online: now.has(u.id) });
      if (u.online && callNow?.peer === u.id && callNow.state !== 'live') endCall('Пайваст канда шуд', false);
    }
    drawList();
    drawTop();
  });
  on('blocked', (ids) => { blocked = new Set(ids); drawList(); stories?.load(); });
  on('added', ({ from }) => { if (!contacts.has(from)) toast(`${nameOf(from)} шуморо илова кард`); stories?.load(); });
  on('story', (s) => stories?.put(s));
  on('story_gone', ({ id }) => stories?.gone(id));
  on('story_news', (n) => stories?.news(n));
  on('user', (u) => {
    users.set(u.id, u);
    if (u.id === me.id) { me = u; drawMe(); }
    refreshPerson(u.id);
    drawFound();
    drawList();
    drawTop();
    stories?.draw();
    if (!u.online && callNow?.peer === u.id && callNow.state !== 'live') endCall('Пайваст канда шуд', false);
  });
  on('message', (m) => {
    if (messages.some((x) => x.id === m.id)) return;
    if (m.from !== me.id && !messages.some((x) => x.from === m.from)) stories?.load(); // навишт, пас сторисаш ба ман кушода шуд
    messages.push(m);
    typing.delete(convOf(m) + m.from);
    if (convOf(m) === current) { appendMessage(m); $('feed').lastElementChild?.classList.add('fresh'); }
    if (m.from !== me.id) {
      if (convOf(m) === current && !document.hidden && $('talk').offsetParent) markRead(); else beep();
    }
    drawList();
    drawTop();
  });
  on('delete', ({ id }) => {
    messages = messages.filter((m) => m.id !== id);
    drawFeed(true);
    drawList();
  });
  on('typing', ({ from, to }) => {
    if (from === me.id) return;
    const key = (to === ALL ? ALL : from) + from;
    clearTimeout(typing.get(key)?.timer);
    typing.set(key, { from, conv: to === ALL ? ALL : from, timer: setTimeout(() => { typing.delete(key); drawTop(); }, 3500) });
    drawTop();
  });
  on('signal', ({ from, data }) => { signals = signals.then(() => onSignal(from, data)).catch((e) => console.error(e)); });
  stream.onerror = () => {
    $('offline').hidden = false;
    if (stream.readyState === 2) {
      setTimeout(() => call('me').then(connect).catch((e) => (e.status === 401 ? showDoor() : connect())), 2500);
    }
  };
}

// ---------- Рӯйхати суҳбатҳо ----------
const typing = new Map();
const convOf = (m) => (m.to === ALL ? ALL : m.from === me.id ? m.to : m.from);
const inConv = (id) => messages.filter((m) => convOf(m) === id);
const readKey = (id) => `read:${me.id}:${id}`;
const lastRead = (id) => Number(localStorage.getItem(readKey(id)) || 0);
function markRead() {
  const last = inConv(current).at(-1);
  if (last) localStorage.setItem(readKey(current), last.at);
}
const nameOf = (id) => users.get(id)?.name || 'Меҳмон';
const time = (at) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const MONTHS = ['январ', 'феврал', 'март', 'апрел', 'май', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
function dayName(at) {
  const d = new Date(at), t = new Date();
  const diff = Math.round((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  if (diff === 0) return 'Имрӯз';
  if (diff === 1) return 'Дирӯз';
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== t.getFullYear() ? ' ' + d.getFullYear() : ''}`;
}
const dur = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const fileSize = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} КБ` : `${(n / 1048576).toFixed(1).replace('.', ',')} МБ`);

function fillAva(node, id, name, online) {
  // Нишона: сурати профил, вагарна ҳарфи аввал дар ранги худи одам
  const u = users.get(id);
  node.dataset.ava = id;
  node.classList.toggle('on', !!online);
  node.classList.toggle('room', id === ALL);
  node.style.setProperty('--c', colorOf(u));
  node.replaceChildren(shape(u?.photo && photoUrl(u.photo), name));
  if (id === ALL) node.replaceChildren(mark());
  return node;
}
function shape(src, name) {
  const letter = () => ([...(name || '').trim()][0] || '').toUpperCase();
  const s = el('span', { className: 'shape' });
  if (!src) { s.textContent = letter(); return s; }
  const img = el('img', { src, alt: '', draggable: false });
  img.onerror = () => { s.textContent = letter(); };
  s.append(img);
  return s;
}
function mark() {
  const s = icon('mark');
  s.firstChild.setAttribute('href', 'logo.svg#mark');
  s.setAttribute('class', 'mark');
  return s;
}
// Ном, ранг ё сурати касе иваз шуд: танҳо ҳамон ҷойҳоро нав мекунем, то видео ва овоз қатъ нашавад
function refreshPerson(id) {
  const u = users.get(id);
  if (!u) return;
  for (const n of document.querySelectorAll(`#feed [data-ava="${id}"]`)) fillAva(n, id, u.name, false);
  for (const n of document.querySelectorAll(`#feed [data-who="${id}"]`)) n.textContent = u.name;
  for (const n of document.querySelectorAll(`#feed [data-from="${id}"]`)) n.style.setProperty('--c', colorOf(u));
}
const ava = (id, cls = '', online = false) => fillAva(el('span', { className: 'ava ' + cls }), id, nameOf(id), online);

const KIND = { image: 'Сурат', video: 'Видео', voice: 'Паёми овозӣ' };
function preview(m) {
  if (!m) return '';
  const body = m.kind === 'text' ? m.text : KIND[m.kind] || m.name;
  return m.from === me.id ? `Шумо: ${body}` : m.to === ALL ? `${nameOf(m.from)}: ${body}` : body;
}
function drawMe() {
  fillAva($('myAva'), me.id, me.name);
  $('myName').textContent = me.name;
  $('myBio').textContent = me.bio || 'Профили ман';
}
function drawList() {
  const last = new Map(), unread = new Map();
  for (const m of messages) {
    const c = convOf(m);
    last.set(c, m);
    if (m.from !== me.id && m.at > lastRead(c)) unread.set(c, (unread.get(c) || 0) + 1);
  }
  const people = [...users.values()]
    .filter((u) => u.id !== me.id && (!blocked.has(u.id) || u.id === current) && ((u.online && !u.hit) || (NET && !u.hit) || contacts.has(u.id) || last.has(u.id) || u.id === current))
    .sort((a, b) => b.online - a.online || (last.get(b.id)?.at || 0) - (last.get(a.id)?.at || 0) || a.name.localeCompare(b.name));
  const row = (id, name, online) => {
    const n = unread.get(id), m = last.get(id);
    const b = el('button', { className: 'row', onclick: () => openTalk(id) },
      fillAva(el('span', { className: 'ava' }), id, name, online),
      el('span', { className: 'row-main' }, el('b', {}, name),
        el('span', {}, preview(m) || (id === ALL ? 'Ҳама инҷо менависанд' : online ? 'Дар шабака' : 'Дар шабака нест'))),
      el('span', { className: 'row-side' }, m ? time(m.at) : '', n ? el('span', { className: 'badge', 'aria-label': `${n} паёми нав` }, String(n)) : null));
    b.setAttribute('aria-current', id === current);
    b.style.setProperty('--c', colorOf(users.get(id)));
    return b;
  };
  // Аввал одамони ман ва онҳое, ки бо онҳо суҳбат дорам, баъд дигарон аз ҳамин Wi‑Fi
  const known = people.filter((u) => contacts.has(u.id) || last.has(u.id));
  const near = people.filter((u) => !known.includes(u));
  const rows = (list) => list.map((u) => row(u.id, u.name, u.online));
  // Маро илова карданд: бо як пахш ӯро ҳам илова мекунам, то сторисҳои ҳамдигарро бинем
  const askRow = (u) => {
    const r = row(u.id, u.name, u.online);
    r.querySelector('.row-main span').textContent = 'Шуморо илова кард';
    r.querySelector('.row-side').remove();
    return el('div', { className: 'ask' }, r, el('button', { className: 'btn primary', 'aria-label': `${u.name}: илова кардан`, onclick: () => setContact(u.id, true) }, 'Илова'));
  };
  $('list').replaceChildren(...(NET ? [] : [row(ALL, 'Чати умумӣ', false)]), ...rows(known));
  if (near.length) $('list').append(el('h3', {}, NET ? 'Одамони нав' : 'Дигарон дар ин Wi‑Fi'), ...(NET ? near.map(askRow) : rows(near)));
  if (NET && known.length < 6) $('list').append(invite());
  else if (!people.length) $('list').append(el('p', { className: 'alone' }, NET ? 'Ҳоло касе нест. «Илова»-ро пахш кунед: одамро бо ном ёбед ё силкаи худро ба дӯстатон фиристед.' : 'Ҳоло каси дигар нест. «Илова»-ро пахш кунед ва QR-коди худро ба дӯстатон нишон диҳед.'));
  const total = [...unread.values()].reduce((a, b) => a + b, 0);
  document.title = total ? `(${total}) echat` : 'echat';
}
// Рӯйхат ҳанӯз кӯтоҳ аст: дӯстонро даъват мекунем
let inviteCard = null;
function invite() {
  if (inviteCard) return inviteCard;
  const art = [[20, 60, 46, 0], [82, 26, 40, 4], [70, 92, 34, 6], [128, 74, 44, 3]].map(([x, y, r, c]) => `<path transform="translate(${x} ${y}) scale(${r / 46}) translate(-68.4 -135.7)" fill="${COLORS[c].hex}" d="${BUBBLE}"/>`).join('');
  inviteCard = el('section', { className: 'invite' },
    el('div', { className: 'invite-art', innerHTML: `<svg viewBox="0 0 160 124" aria-hidden="true">${art}</svg>` }),
    el('h2', {}, 'Дӯстонро даъват кунед'), el('p', {}, 'Силкаатонро фиристед. Онҳо профил месозанд ва шумо гап мезанед.'),
    el('div', { className: 'pair' }, copyButton(el('button', { className: 'btn' }), me.id), el('button', { className: 'btn', onclick: () => openAdd(true) }, icon('qr'), 'QR-код')));
  return inviteCard;
}
function drawTop() {
  if (!current) return;
  const all = current === ALL, u = users.get(current);
  fillAva($('topAva'), current, all ? '' : u.name, !all && u.online);
  $('talk').style.setProperty('--c', all ? '#c9c9c9' : colorOf(u));
  $('topName').textContent = all ? 'Чати умумӣ' : u.name;
  const who = [...typing.values()].filter((t) => t.conv === current).map((t) => nameOf(t.from));
  const online = [...users.values()].filter((x) => x.online).length;
  $('topSub').textContent = who.length ? (all ? `${who.join(', ')} менависад…` : 'менависад…')
    : all ? `${online} нафар дар шабака` : u.online ? 'Дар шабака' : NET && u.hit ? 'Корбари echat' : 'Дар шабака нест';
  $('openWho').disabled = all;
  $('callAudio').hidden = $('callVideo').hidden = all || !u.online;
}
function openTalk(id, focus = true) {
  if (current) drafts.set(current, $('text').value);
  if (rec && id !== current) stopRecording(false);
  current = id;
  $('app').classList.add('open');
  $('text').value = drafts.get(id) || '';
  fitText();
  markRead();
  drawFeed();
  drawTop();
  drawList();
  if (focus && !narrow.matches) $('text').focus();
}
$('back').onclick = () => {
  if (rec) stopRecording(false);
  drafts.set(current, $('text').value);
  current = null;
  $('app').classList.remove('open');
  drawList();
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && current && me) { markRead(); drawList(); } });

// ---------- Паёмҳо ----------
function drawFeed(keep) {
  if (!current) return;
  const feed = $('feed'), top = feed.scrollTop;
  const list = inConv(current);
  feed.replaceChildren();
  let prev;
  for (const m of list) { place(m, prev); prev = m; }
  for (const p of pending) if (p.to === current) feed.append(p.node);
  if (!feed.childElementCount) {
    feed.append(el('p', { className: 'empty' }, el('b', {}, 'Ҳоло паём нест'),
      current === ALL ? 'Салом нависед. Паёмро ҳамаи одамони ин Wi‑Fi мебинанд.' : `Ба ${nameOf(current)} нависед, овоз фиристед ё занг занед. Инро танҳо шумо ду нафар мебинед.`));
  }
  feed.scrollTop = keep ? top : feed.scrollHeight;
}
function place(m, prev, before = null) {
  const feed = $('feed');
  if (!prev || dayName(prev.at) !== dayName(m.at)) { feed.insertBefore(el('div', { className: 'day' }, dayName(m.at)), before); prev = null; }
  const joined = prev && prev.from === m.from && m.at - prev.at < 5 * 6e4;
  if (joined) {
    const last = [...feed.querySelectorAll('.msg.end')].at(-1);
    last?.classList.remove('end');
    last?.querySelector('.person')?.replaceWith(el('span', { className: 'pad' }));
  }
  feed.insertBefore(bubble(m, !joined), before);
}
function appendMessage(m) {
  const feed = $('feed');
  const near = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 160;
  feed.querySelector('.empty')?.remove();
  place(m, inConv(current).at(-2), pending.find((p) => p.to === current)?.node || null);
  if (near || m.from === me.id) feed.scrollTop = feed.scrollHeight;
}
function stickAfterLoad(node, event) {
  const feed = $('feed');
  node.addEventListener(event, () => {
    if (feed.scrollHeight - feed.scrollTop - feed.clientHeight < 560) feed.scrollTop = feed.scrollHeight;
  }, { once: true });
}
function linkify(text) {
  return text.split(/(https?:\/\/[^\s<>"]+)/g).map((p, i) => (i % 2 ? el('a', { href: p, target: '_blank', rel: 'noopener noreferrer' }, p) : p));
}
function bubble(m, start) {
  const mine = m.from === me.id;
  const b = el('div', { className: 'bub' });
  if (start && !mine && m.to === ALL) b.append(el('span', { className: 'who', 'data-who': m.from }, nameOf(m.from)));
  const asFile = () => el('a', { className: 'file', href: CLOUD ? '#' : `/files/${m.id}?download`, download: m.name, onclick: CLOUD ? (e) => { e.preventDefault(); saveFile(m); } : null }, icon('down'),
    el('span', {}, el('b', {}, m.name), el('small', {}, fileSize(m.size))));

  if (m.kind === 'text') b.append(el('span', { className: 'txt' }, ...linkify(m.text)));
  else if (m.kind === 'image') {
    b.classList.add('media');
    const img = el('img', { alt: `Сурат аз ${nameOf(m.from)}` });
    const shot = el('button', { className: 'shot', onclick: () => view(m), 'aria-label': 'Суратро калон кардан' }, img);
    img.onerror = () => { b.classList.remove('media'); shot.replaceWith(asFile()); };
    fileUrl(m).then((u) => { img.src = u; }).catch(img.onerror);
    stickAfterLoad(img, 'load');
    b.append(shot);
  } else if (m.kind === 'video') {
    b.classList.add('media', 'vid');
    const v = el('video', { controls: true, preload: 'metadata' });
    v.setAttribute('playsinline', '');
    let retried = false;
    v.onerror = async () => {
      if (retried) { b.classList.remove('media'); v.replaceWith(asFile()); return; }
      retried = true; // баъзе iPhone-ҳо бо сертификати маҳаллӣ видеоро танҳо ҳамин тавр мекушоянд
      try { v.src = URL.createObjectURL(await (await fetch(await fileUrl(m))).blob()); } catch { b.classList.remove('media'); v.replaceWith(asFile()); }
    };
    fileUrl(m).then((u) => { v.src = u; }).catch(v.onerror);
    stickAfterLoad(v, 'loadedmetadata');
    b.append(v);
  } else if (m.kind === 'voice') b.append(voice(m));
  else b.append(asFile());

  b.append(el('time', { className: 'at', dateTime: new Date(m.at).toISOString() }, time(m.at)));
  const row = el('div', { className: `msg end${mine ? ' mine' : ''}${start ? ' start' : ''}` },
    !mine && m.to === ALL ? personButton(m.from) : null, b,
    mine ? el('button', { className: 'ic del', 'aria-label': 'Нест кардани паём', title: 'Нест кардан', onclick: () => remove(m) }, icon('trash')) : null);
  row.dataset.from = m.from;
  row.style.setProperty('--c', colorOf(users.get(m.from)));
  if (mine) b.addEventListener('click', () => row.classList.toggle('picked')); // дар телефон: пахш кунед, тугмаи несткунӣ мебарояд
  return row;
}
function personButton(id) {
  return el('button', { className: 'person', type: 'button', 'aria-label': `Профили ${nameOf(id)}`, onclick: () => openPerson(id) }, ava(id, 'small'));
}
async function remove(m) {
  if (!confirm('Ин паём барои ҳама нест карда шавад?')) return;
  try { await call('delete', { id: m.id }); } catch (e) { toast(e.message); }
}
async function saveFile(m) {
  try { location.assign(await fileUrl(m, true)); } catch (e) { toast(e.message); } // ҷавоб «attachment» аст, пас саҳифа иваз намешавад
}
async function view(m) {
  try { $('viewerImg').src = await fileUrl(m); } catch (e) { return toast(e.message); }
  $('viewerImg').alt = `Сурат аз ${nameOf(m.from)}`;
  $('viewerSave').href = CLOUD ? '#' : `/files/${m.id}?download`;
  $('viewerSave').onclick = CLOUD ? (e) => { e.preventDefault(); saveFile(m); } : null;
  $('viewer').showModal();
}
$('viewerClose').onclick = () => $('viewer').close();
$('viewerImg').onclick = () => $('viewer').close();

// Паёми овозӣ
let playing = null;
function voice(m) {
  const audio = new Audio();
  const peaks = m.peaks?.length ? m.peaks : new Array(40).fill(30);
  const btn = el('button', { className: 'ic', type: 'button', 'aria-label': 'Гӯш кардан' }, icon('play'));
  const bars = peaks.map((p) => { const i = el('i'); i.style.height = `${Math.max(10, p)}%`; return i; });
  const wave = el('span', { className: 'wave' }, ...bars);
  const t = el('time', {}, dur(m.duration));
  let ready;
  const load = () => (ready ||= fileUrl(m).then((u) => fetch(u)).then((r) => { if (!r.ok) throw 0; return r.blob(); })
    .then((b) => { audio.src = URL.createObjectURL(b); }).catch((e) => { ready = null; throw e; }));
  const draw = () => {
    const f = m.duration ? audio.currentTime / m.duration : 0;
    bars.forEach((b, i) => b.classList.toggle('on', i / bars.length < f));
    t.textContent = dur(audio.currentTime && !audio.ended ? audio.currentTime : m.duration);
  };
  const set = (on) => { btn.replaceChildren(icon(on ? 'pause' : 'play')); btn.setAttribute('aria-label', on ? 'Таваққуф' : 'Гӯш кардан'); };
  audio.onplay = () => { if (playing && playing !== audio) playing.pause(); playing = audio; set(true); };
  audio.onpause = () => set(false);
  audio.onended = () => { audio.currentTime = 0; draw(); set(false); };
  audio.ontimeupdate = draw;
  btn.onclick = async (e) => {
    e.stopPropagation();
    if (!audio.paused) return audio.pause();
    try { await load(); await audio.play(); } catch { toast('Ин овозро кушода натавонистем.'); }
  };
  wave.onclick = async (e) => {
    e.stopPropagation();
    const r = wave.getBoundingClientRect(), f = (e.clientX - r.left) / r.width;
    try { await load(); audio.currentTime = f * m.duration; await audio.play(); } catch { toast('Ин овозро кушода натавонистем.'); }
  };
  return el('div', { className: 'voice' }, btn, wave, t);
}

// ---------- Навиштан ----------
function fitText() {
  const t = $('text');
  t.style.height = '44px';
  t.style.height = Math.min(t.scrollHeight, 160) + 'px';
  const has = !!t.value.trim();
  $('send').hidden = !has;
  $('mic').hidden = has;
}
let lastTyping = 0;
$('text').oninput = () => {
  fitText();
  if (Date.now() - lastTyping > 2000 && $('text').value.trim()) { lastTyping = Date.now(); call('typing', { to: current }).catch(() => {}); }
};
$('text').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(hover: hover)').matches) { e.preventDefault(); $('composer').requestSubmit(); }
};
$('composer').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('text').value.trim(), to = current;
  if (!text) return;
  $('text').value = '';
  drafts.delete(to);
  fitText();
  $('text').focus();
  try { await call('message', { to, text }); } catch (err) {
    // Матн гум намешавад
    if (current === to && !$('text').value) { $('text').value = text; fitText(); } else drafts.set(to, text);
    toast(err.message);
  }
};

// ---------- Файлҳо ----------
$('pickMedia').onclick = () => $('mediaInput').click();
$('pickFile').onclick = () => $('fileInput').click();
for (const id of ['mediaInput', 'fileInput']) {
  $(id).onchange = (e) => { const files = [...e.target.files]; e.target.value = ''; if (id === 'mediaInput') pickPics(files); else files.forEach((f) => sendFile(f, true)); };
}
$('text').onpaste = (e) => { if (e.clipboardData.files.length) { e.preventDefault(); pickPics([...e.clipboardData.files]); } };
$('talk').ondragover = (e) => { e.preventDefault(); $('feed').classList.add('drop'); };
$('talk').ondragleave = () => $('feed').classList.remove('drop');
$('talk').ondrop = (e) => { e.preventDefault(); $('feed').classList.remove('drop'); pickPics([...e.dataTransfer.files]); };

// Пеш аз фиристодан суратҳоро мебинем, зиёдатиро мегирем ва навишта мемонем
let pics = null; // { to, items: [{ file, url }], at }
function pickPics(files) {
  files.filter((f) => !/^(image|video)\//.test(f.type)).forEach((f) => sendFile(f, true));
  const items = files.filter((f) => /^(image|video)\//.test(f.type)).map((file) => ({ file, url: URL.createObjectURL(file) }));
  if (!items.length || !current) return;
  if (pics) { pics.items.push(...items); pics.at = pics.items.length - items.length; } else { pics = { to: current, items, at: 0 }; $('picsText').value = ''; }
  drawPics();
  if (!$('pics').open) $('pics').showModal();
}
function drawPics() {
  const { items, at, to } = pics, it = items[at], video = (x) => x.file.type.startsWith('video/');
  const big = video(it) ? el('video', { src: it.url, controls: true, playsInline: true }) : el('img', { src: it.url, alt: it.file.name });
  big.onerror = () => big.replaceWith(el('p', { className: 'wait' }, `${it.file.name}: намоиш дода намешавад, вале ҳамчун файл меравад.`));
  $('picsMain').replaceChildren(big);
  $('picsStrip').replaceChildren(...items.map((x, i) => {
    const b = el('button', { type: 'button', className: 'thumb', 'aria-label': `${i + 1} аз ${items.length}`, onclick: () => { pics.at = i; drawPics(); } }, video(x) ? el('video', { src: x.url, muted: true, preload: 'metadata' }) : el('img', { src: x.url, alt: '' }));
    b.setAttribute('aria-current', i === at);
    return b;
  }), el('button', { type: 'button', className: 'thumb more', 'aria-label': 'Боз илова кардан', onclick: () => $('mediaInput').click() }, icon('plus')),
  el('button', { type: 'button', className: 'thumb more', 'aria-label': 'Инро гирифтан', onclick: () => {
    URL.revokeObjectURL(it.url);
    items.splice(at, 1);
    if (!items.length) return $('pics').close();
    pics.at = Math.min(at, items.length - 1);
    drawPics();
  } }, icon('trash')));
  $('picsT').textContent = to === ALL ? 'Ба чати умумӣ' : `Ба ${nameOf(to)}`;
  $('picsGo').textContent = items.length > 1 ? `Фиристодани ${items.length} файл` : video(it) ? 'Фиристодани видео' : 'Фиристодани сурат';
}
$('pics').addEventListener('close', () => { pics?.items.forEach((x) => URL.revokeObjectURL(x.url)); pics = null; $('picsMain').replaceChildren(); });
$('picsClose').onclick = () => $('pics').close();
$('picsForm').onsubmit = async (e) => {
  e.preventDefault();
  const { to, items } = pics, text = $('picsText').value.trim();
  $('pics').close();
  for (const { file } of items) upload(await lighter(file), { kind: file.type.split('/')[0], name: file.name }, to);
  if (text) call('message', { to, text }).catch((err) => { drafts.set(to, text); if (current === to && !$('text').value) { $('text').value = text; fitText(); } toast(err.message); });
};
// Дар интернет сурати вазнинро сабук мекунем: зудтар меравад ва ҷойи кам мегирад
async function lighter(file) {
  if (!NET || file.size < 9e5 || !/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try { const b = await toJpeg(await openImage(file, 2048)); return b.size < file.size ? b : file; } catch { return file; }
}
function sendFile(file, plain = false) {
  const kind = !plain && /^(image|video)\//.test(file.type) ? file.type.split('/')[0] : 'file';
  upload(file, { kind, name: file.name });
}
function upload(blob, meta, to = current) {
  if (blob.size > maxFile) return toast(`Файл калон аст: ${fileSize(blob.size)}. То ${Math.round(maxFile / 1048576)} МБ мумкин аст.`);
  const bar = el('progress', { max: 1, value: 0 });
  const label = el('span', {}, KIND[meta.kind] || meta.name);
  const btn = el('button', { type: 'button' }, 'Бекор кардан');
  const item = { to, node: el('div', { className: 'msg mine start end' }, el('div', { className: 'bub prog' }, label, bar, btn)) };
  const done = () => { pending.splice(pending.indexOf(item), 1); item.node.remove(); if (current === to && !$('feed').childElementCount) drawFeed(); };
  const again = (msg) => {
    label.textContent = msg;
    bar.hidden = true;
    btn.textContent = 'Аз нав фиристодан';
    btn.onclick = () => { label.textContent = KIND[meta.kind] || meta.name; bar.hidden = false; bar.value = 0; start(); };
  };
  const start = () => {
    if (CLOUD) {
      const job = cloud.upload(blob, meta, to, (f) => { bar.value = f; });
      btn.textContent = 'Бекор кардан';
      btn.onclick = () => { job.abort(); done(); };
      job.done.then(() => { if (pending.includes(item)) done(); }, (e) => again(e.message));
      return;
    }
    const x = new XMLHttpRequest();
    x.open('POST', '/api/upload');
    x.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
    x.setRequestHeader('X-Meta', encodeURIComponent(JSON.stringify({ ...meta, to })));
    x.upload.onprogress = (e) => { if (e.lengthComputable) bar.value = e.loaded / e.total; };
    const fail = () => {
      let msg = 'Фиристода нашуд';
      try { msg = JSON.parse(x.responseText).error || msg; } catch { /* ҷавоб нест */ }
      again(msg);
    };
    x.onload = () => (x.status === 200 ? done() : fail());
    x.onerror = fail;
    btn.textContent = 'Бекор кардан';
    btn.onclick = () => { x.abort(); done(); };
    x.send(blob);
  };
  pending.push(item);
  if (current === to) {
    $('feed').querySelector('.empty')?.remove();
    $('feed').append(item.node);
    $('feed').scrollTop = $('feed').scrollHeight;
  }
  start();
}

// ---------- Микрофон ва камера ----------
async function getMedia(constraints) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Микрофон ва камера танҳо бо суроғаи https:// кор мекунанд. Чатро аз нав бо QR-код кушоед.');
  try { return await navigator.mediaDevices.getUserMedia(constraints); } catch (e) {
    const what = !constraints.audio ? 'Камера' : constraints.video ? 'Микрофон ё камера' : 'Микрофон';
    if (e.name === 'NotFoundError') throw new Error(`${what} ёфт нашуд.`);
    if (e.name === 'NotReadableError') throw new Error(`${what} дар барномаи дигар банд аст. Онро пӯшед ва аз нав кӯшиш кунед.`);
    throw new Error(`${what} иҷозат надорад. Дар танзимоти браузер барои ин сайт иҷозат диҳед.`);
  }
}
let actx;
const audioCtx = () => { actx ||= new AudioContext(); if (actx.state === 'suspended') actx.resume(); return actx; };

// Сабти овоз
let rec = null, recStarting = false;
$('mic').onclick = async () => {
  if (rec || recStarting) return;
  recStarting = true;
  const to = current;
  try {
    const media = await getMedia({ audio: true });
    if (current !== to) { media.getTracks().forEach((t) => t.stop()); return; }
    playing?.pause();
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(media, type ? { mimeType: type } : {});
    const chunks = [];
    mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const ctx = audioCtx(), src = ctx.createMediaStreamSource(media), an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    rec = { mr, media, chunks, src, an, to, at: Date.now(), levels: [] };
    mr.start(500);
    $('composer').hidden = true;
    $('recorder').hidden = false;
    $('recSend').focus();
    rec.timer = setInterval(drawRecording, 60);
  } catch (e) { toast(e.message); } finally { recStarting = false; }
};
function drawRecording() {
  const c = $('recWave'), g = c.getContext('2d'), dpr = devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const buf = new Uint8Array(rec.an.fftSize);
  rec.an.getByteTimeDomainData(buf);
  rec.levels.push(Math.min(1, Math.max(...buf.map((v) => Math.abs(v - 128))) / 70));
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--ink');
  const n = Math.floor(w / 5);
  rec.levels.slice(-n).forEach((l, i, a) => { const b = Math.max(3, l * h); g.fillRect(w - (a.length - i) * 5, (h - b) / 2, 3, b); });
  $('recTime').textContent = dur((Date.now() - rec.at) / 1000);
}
async function stopRecording(send) {
  const r = rec;
  if (!r) return;
  rec = null;
  clearInterval(r.timer);
  const stopped = new Promise((ok) => { r.mr.onstop = ok; });
  if (r.mr.state !== 'inactive') { r.mr.stop(); await stopped; }
  r.src.disconnect();
  r.media.getTracks().forEach((t) => t.stop());
  $('recorder').hidden = true;
  $('composer').hidden = false;
  if (!send) return;
  const seconds = (Date.now() - r.at) / 1000;
  if (seconds < 0.6) return toast('Сабт хеле кӯтоҳ аст. Каме дарозтар гап занед.');
  const raw = new Blob(r.chunks, { type: r.mr.mimeType.split(';')[0] });
  try {
    const v = await toWav(raw);
    upload(v.blob, { kind: 'voice', name: 'ovoz.wav', duration: v.duration, peaks: v.peaks }, r.to);
  } catch {
    upload(raw, { kind: 'voice', name: 'ovoz', duration: seconds, peaks: [] }, r.to);
  }
}
$('recCancel').onclick = () => stopRecording(false);
$('recSend').onclick = () => stopRecording(true);

// WAV дар ҳама телефонҳо кушода мешавад (Android ва iPhone форматҳои гуногун сабт мекунанд)
async function toWav(blob) {
  const src = await audioCtx().decodeAudioData(await blob.arrayBuffer());
  const rate = 16000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(src.duration * rate)), rate);
  const node = off.createBufferSource();
  node.buffer = src;
  node.connect(off.destination);
  node.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const str = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); out.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVEfmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  str(36, 'data'); out.setUint32(40, pcm.length * 2, true);
  const N = 40, size = pcm.length / N, peaks = new Array(N).fill(0);
  pcm.forEach((s, i) => {
    const v = Math.max(-1, Math.min(1, s)), k = Math.min(N - 1, Math.floor(i / size));
    out.setInt16(44 + i * 2, v * 32767, true);
    if (Math.abs(v) > peaks[k]) peaks[k] = Math.abs(v);
  });
  const max = Math.max(...peaks, 0.02);
  return { blob: new Blob([out.buffer], { type: 'audio/wav' }), duration: src.duration, peaks: peaks.map((p) => Math.round((p / max) * 100)) };
}

// Садоҳо
function tone(freq, at, len, vol = 0.12) {
  const c = actx;
  if (!c || c.state !== 'running') return;
  const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + at;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.001, t + len);
  o.connect(g).connect(c.destination);
  o.start(t); o.stop(t + len);
}
const beep = () => { tone(660, 0, 0.18); tone(880, 0.1, 0.25); };
document.addEventListener('pointerdown', () => audioCtx(), { once: true });

// ---------- Занг (WebRTC, мустақим байни ду дастгоҳ) ----------
let callNow = null, signals = Promise.resolve(), outbox = Promise.resolve();
const signal = (to, data) => (outbox = outbox.catch(() => {}).then(() => call('signal', { to, data })));

function showCall(state, text) {
  const c = callNow, d = $('call');
  c.state = state;
  fillAva($('callAva'), c.peer, nameOf(c.peer));
  $('callName').textContent = nameOf(c.peer);
  d.style.setProperty('--c', colorOf(users.get(c.peer)));
  $('callState').textContent = text;
  const ringing = state === 'ringing';
  $('callYes').hidden = !ringing;
  $('callMic').hidden = ringing;
  $('callCam').hidden = ringing || !c.video;
  $('callNo').setAttribute('aria-label', ringing ? 'Рад кардан' : 'Анҷоми занг');
  d.classList.toggle('calling', state === 'ringing' || state === 'waiting');
  $('local').hidden = !c.video || !c.media;
  if (!d.open) d.showModal();
}
async function startCall(video) {
  if (callNow) return;
  const c = (callNow = { id: crypto.getRandomValues(new Uint32Array(2)).join('-'), peer: current, video, out: true, ice: [] });
  showCall('waiting', 'Омода мешавад…');
  try {
    c.media = await getMedia({ audio: true, video: video && { facingMode: 'user' } });
    if (callNow !== c) return c.media.getTracks().forEach((t) => t.stop());
    $('local').srcObject = c.media;
    await signal(c.peer, { type: 'ring', callId: c.id, video });
    if (callNow !== c) return;
    if (c.state === 'waiting') showCall('waiting', 'Занг мезанем…');
    c.ring = setInterval(() => tone(425, 0, 0.9, 0.06), 3000);
    c.timeout = setTimeout(() => endCall('Ҷавоб надод'), 40000);
  } catch (e) { if (callNow === c) endCall(e.message, false); }
}
$('callAudio').onclick = () => startCall(false);
$('callVideo').onclick = () => startCall(true);

const NO_ROUTE = NET ? 'Занг пайваст нашуд. Шабакаи яке аз шумо онро намегузаронад. Wi‑Fi ё интернети дигарро санҷед.' : 'Пайваст нашуд. Ҳар ду бояд дар як Wi‑Fi бошанд.';
function makePeer(c) {
  const pc = (c.pc = new RTCPeerConnection({ iceServers: ice })); // дар Wi‑Fi бе сервери берунӣ, дар интернет бо STUN/TURN
  c.media.getTracks().forEach((t) => pc.addTrack(t, c.media));
  pc.onicecandidate = (e) => { if (e.candidate) signal(c.peer, { type: 'ice', callId: c.id, ice: e.candidate.toJSON() }).catch(() => {}); };
  pc.ontrack = (e) => {
    $('remote').srcObject = e.streams[0];
    $('remote').play().catch(() => {});
    if (e.track.kind === 'video') $('call').classList.add('has-video');
  };
  pc.onconnectionstatechange = () => {
    if (callNow !== c) return;
    if (pc.connectionState === 'connected' && !c.since) {
      c.since = Date.now();
      clearTimeout(c.timeout);
      showCall('live', '0:00');
      c.clock = setInterval(() => { $('callState').textContent = dur((Date.now() - c.since) / 1000); }, 1000);
    }
    if (pc.connectionState === 'failed') endCall(NO_ROUTE);
  };
  clearInterval(c.ring);
  clearTimeout(c.timeout);
  c.timeout = setTimeout(() => endCall(NO_ROUTE), 25000);
}
async function flushIce(c) { for (const i of c.ice.splice(0)) await c.pc.addIceCandidate(i).catch(() => {}); }

async function onSignal(from, s) {
  if (s.type === 'ring') {
    if (callNow) return signal(from, { type: 'decline', callId: s.callId, busy: true }).catch(() => {});
    callNow = { id: s.callId, peer: from, video: !!s.video, ice: [] };
    showCall('ringing', s.video ? 'Занги видеоӣ меояд' : 'Занг меояд');
    const ring = () => { tone(520, 0, 0.35, 0.2); tone(660, 0.4, 0.5, 0.2); navigator.vibrate?.([300, 150, 300]); };
    ring();
    callNow.ring = setInterval(ring, 2000);
    callNow.timeout = setTimeout(() => endCall('Занги беҷавоб', false), 45000);
    return;
  }
  const c = callNow;
  if (!c || c.id !== s.callId) return;
  if (s.type === 'handled') { if (c.state === 'ringing') endCall('', false); return; } // дар равзанаи дигар ҷавоб дода шуд
  if (from !== c.peer) return;
  if (s.type === 'accept' && c.out && !c.pc) {
    showCall('connecting', 'Пайваст мешавад…');
    makePeer(c);
    await c.pc.setLocalDescription(await c.pc.createOffer());
    await signal(c.peer, { type: 'offer', callId: c.id, sdp: c.pc.localDescription.sdp });
  } else if (s.type === 'offer' && c.pc && !c.out) {
    await c.pc.setRemoteDescription({ type: 'offer', sdp: s.sdp });
    await flushIce(c);
    await c.pc.setLocalDescription(await c.pc.createAnswer());
    await signal(c.peer, { type: 'answer', callId: c.id, sdp: c.pc.localDescription.sdp });
  } else if (s.type === 'answer' && c.pc && c.out) {
    await c.pc.setRemoteDescription({ type: 'answer', sdp: s.sdp });
    await flushIce(c);
  } else if (s.type === 'ice') {
    if (c.pc?.remoteDescription) await c.pc.addIceCandidate(s.ice).catch(() => {}); else c.ice.push(s.ice);
  } else if (s.type === 'decline') endCall(s.busy ? `${nameOf(from)} ҳоло дар занги дигар аст` : `${nameOf(from)} занги шуморо нагирифт`, false);
  else if (s.type === 'end') endCall(c.state === 'ringing' ? 'Занги беҷавоб' : 'Занг анҷом ёфт', false);
}
$('callYes').onclick = async () => {
  const c = callNow;
  if (!c || c.state !== 'ringing') return;
  clearInterval(c.ring);
  showCall('connecting', 'Пайваст мешавад…');
  try {
    c.media = await getMedia({ audio: true, video: c.video && { facingMode: 'user' } });
    if (callNow !== c) return c.media.getTracks().forEach((t) => t.stop());
    $('local').srcObject = c.media;
    makePeer(c);
    showCall('connecting', 'Пайваст мешавад…');
    await signal(c.peer, { type: 'accept', callId: c.id });
  } catch (e) {
    if (callNow !== c) return;
    signal(c.peer, { type: 'decline', callId: c.id }).catch(() => {});
    endCall(e.message, false);
  }
};
$('callNo').onclick = () => endCall('');
$('call').oncancel = (e) => { e.preventDefault(); endCall(''); };
for (const [id, kind, off, on] of [['callMic', 'audio', 'Хомӯш кардани микрофон', 'Фаъол кардани микрофон'], ['callCam', 'video', 'Хомӯш кардани камера', 'Фаъол кардани камера']]) {
  $(id).onclick = () => {
    const t = callNow?.media?.getTracks().find((x) => x.kind === kind);
    if (!t) return;
    t.enabled = !t.enabled;
    $(id).setAttribute('aria-pressed', !t.enabled);
    $(id).setAttribute('aria-label', t.enabled ? off : on);
  };
}
function endCall(text, tell = true) {
  const c = callNow;
  if (!c) return;
  callNow = null;
  clearInterval(c.ring); clearInterval(c.clock); clearTimeout(c.timeout);
  if (tell) signal(c.peer, { type: c.state === 'ringing' ? 'decline' : 'end', callId: c.id }).catch(() => {});
  c.pc?.close();
  c.media?.getTracks().forEach((t) => t.stop());
  $('remote').srcObject = $('local').srcObject = null;
  $('callMic').setAttribute('aria-pressed', false);
  $('callCam').setAttribute('aria-pressed', false);
  $('call').classList.remove('has-video', 'calling');
  $('call').close();
  if (text) toast(text);
}
addEventListener('pagehide', () => {
  if (CLOUD) return cloud.bye(callNow && { id: callNow.id, peer: callNow.peer });
  if (callNow) navigator.sendBeacon('/api/signal', JSON.stringify({ to: callNow.peer, data: { type: 'end', callId: callNow.id } }));
});

// ---------- Илова кардани одам: ном, силка, QR ----------
async function setContact(id, add) {
  try {
    contacts = new Set((await call('contacts', { id, add })).contacts);
    if (NET && !add && !inConv(id).length) users.set(id, { ...users.get(id), hit: true }); // худам гирифтам: дигар дар рӯйхат нишон намедиҳем
    stories?.load();
    drawList();
    drawFound();
    return true;
  } catch (e) { toast(e.message); return false; }
}
// Силкаи шахсӣ: http://192.168.1.5:8080/#u=<id>
const idInLink = (text) => /[#&]u=([a-f0-9]{24})(?![a-f0-9])/.exec(text)?.[1];

async function addByLink(text) {
  const id = idInLink(text);
  if (!id) { toast('Ин силка ё QR-коди echat нест.'); return false; }
  if (id === me.id) { toast('Ин силкаи худи шумост. Онро ба дӯстатон фиристед.'); return false; }
  if (NET && !users.has(id)) await call('user', { id }).then(remember).catch(() => {});
  if (!users.has(id)) { toast('Соҳиби ин силка дар ин echat ёфт нашуд.'); return false; }
  if (!contacts.has(id)) {
    if (!(await setContact(id, true))) return false;
    toast(`${nameOf(id)} илова шуд`);
  }
  $('add').close();
  openPerson(id);
  return true;
}
// Касе сайтро бо силкаи шахсӣ кушод
function openLink() {
  if (!idInLink(location.hash)) return;
  const link = location.hash;
  history.replaceState(null, '', location.pathname);
  addByLink(link);
}
addEventListener('hashchange', () => { if (me && !$('app').hidden) openLink(); });

// Одамоне, ки дар ҷустуҷӯ ёфт шуданд: онҳоро медонем, вале дар рӯйхат нишон намедиҳем
function remember(u) { if (!users.has(u.id) || users.get(u.id).hit) users.set(u.id, { ...u, hit: true }); }
let hits = [], searchTimer, asked = '';
function searchNet() {
  clearTimeout(searchTimer);
  const text = $('find').value.trim(), id = idInLink(text);
  if (!id && text.length < 2) { hits = []; asked = ''; return drawFound(); }
  searchTimer = setTimeout(async () => {
    try {
      const list = id ? (id === me.id ? [] : [await call('user', { id })]) : (await call('search', { q: text })).users;
      if ($('find').value.trim() !== text) return;
      list.forEach(remember);
      hits = list.map((u) => u.id);
    } catch (e) { if ($('find').value.trim() !== text) return; hits = []; if (e.status !== 404) toast(e.message); }
    asked = text;
    drawFound();
  }, 250);
}

function drawFound() {
  if (!$('add').open || !me) return;
  if (NET && $('find').value.trim().length >= 2 && asked !== $('find').value.trim()) return; // ҷавоби сервер ҳанӯз наомадааст
  const q = $('find').value.trim().toLowerCase(), linked = idInLink(q);
  const list = (NET ? hits.map((x) => users.get(x)).filter(Boolean) : [...users.values()])
    .filter((u) => NET || u.id !== me.id && (linked ? u.id === linked : q ? u.name.toLowerCase().includes(q) : u.online && !contacts.has(u.id)))
    .sort((a, b) => (NET ? 0 : b.online - a.online || a.name.localeCompare(b.name))).slice(0, 50);
  const box = $('found');
  box.replaceChildren(...list.map((u) => {
    const has = contacts.has(u.id);
    const btn = el('button', { type: 'button', className: has ? 'btn text' : 'btn primary', disabled: has, 'aria-label': has ? `${u.name} илова шудааст` : `${u.name}: илова кардан`, onclick: () => setContact(u.id, true) }, has ? 'Илова шуд' : 'Илова');
    if (has) btn.prepend(icon('check'));
    return el('div', { className: 'hit' },
      el('button', { type: 'button', className: 'hit-who', onclick: () => { $('add').close(); openPerson(u.id); } },
        fillAva(el('span', { className: 'ava' }), u.id, u.name, u.online),
        el('span', { className: 'row-main' }, el('b', {}, u.name), el('span', {}, u.bio || (u.online ? 'Дар шабака' : NET && u.hit ? 'Корбари echat' : 'Дар шабака нест')))), btn);
  }));
  if (!list.length) {
    box.append(el('p', { className: 'alone' }, linked === me.id ? 'Ин силкаи худи шумост.'
      : linked ? 'Соҳиби ин силка дар ин echat ёфт нашуд.'
        : q && (!NET || q.length > 1) ? 'Чунин ном ёфт нашуд. Навишти номро санҷед ё «QR-коди ман»-ро ба ӯ нишон диҳед.'
          : NET ? 'Ақаллан 2 ҳарфи номро нависед.' : 'Ҳамаи одамони ин Wi‑Fi аллакай дар рӯйхати шумо ҳастанд ё ҳоло касе нест.'));
  } else if (!q) box.prepend(el('h3', {}, 'Ҳоло дар ин Wi‑Fi'));
}
$('find').oninput = NET ? searchNet : drawFound;

function showTab(mine) {
  stopScan();
  $('tabFind').setAttribute('aria-pressed', !mine);
  $('tabMine').setAttribute('aria-pressed', mine);
  $('paneFind').hidden = mine;
  $('paneMine').hidden = !mine;
  if (mine) drawMyCode(); else drawFound();
}
function openAdd(mine) {
  $('find').value = '';
  hits = [];
  asked = '';
  $('add').showModal();
  showTab(mine);
}
$('addBtn').onclick = $('blankAdd').onclick = () => openAdd(false);
$('myQr').onclick = () => { $('mine').close(); openAdd(true); };
$('tabFind').onclick = () => showTab(false);
$('tabMine').onclick = () => showTab(true);
$('addClose').onclick = () => $('add').close();
$('add').addEventListener('close', () => stopScan());

// Суроғаро пешакӣ мегирем: Safari нусхаро танҳо дарҳол баъди пахш иҷозат медиҳад
let net = null;
const loadNet = () => NET ? Promise.resolve(net = { addresses: [{}] }) : call('info').then((i) => { net = i; });
const myAddress = () => net.addresses.find((a) => a.address === location.hostname) || net.addresses[0];
const linkOf = (id, a) => NET ? `${location.origin}${location.pathname}#u=${id}` : `http://${a.address}:${net.port}/#u=${id}`;

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* роҳи дуюм барои браузерҳое, ки инро манъ мекунанд */ }
  const box = el('textarea', { value: text, readOnly: true, className: 'copy-box' });
  const back = document.activeElement;
  ([...document.querySelectorAll('dialog[open]')].at(-1) || document.body).append(box);
  box.select();
  const ok = document.execCommand('copy');
  box.remove();
  back?.focus();
  return ok;
}
function copyButton(btn, id) {
  const label = (name, text) => btn.replaceChildren(icon(name), text);
  label('copy', 'Нусхаи силка');
  loadNet().catch(() => {});
  btn.onclick = async () => {
    if (!net) await loadNet().catch(() => {});
    const a = net && myAddress();
    if (!a) return toast('Компютер ба ягон Wi‑Fi пайваст нест, барои ҳамин силка нест.');
    const url = linkOf(id, a);
    if (!(await copyText(url))) return prompt('Нусха нашуд. Силкаро худатон нусха кунед:', url);
    label('check', 'Нусха шуд');
    setTimeout(() => label('copy', 'Нусхаи силка'), 2000);
  };
  return btn;
}

async function drawMyCode() {
  const body = $('mineBody');
  try { await loadNet(); } catch (e) { toast(e.message); return; }
  const { addresses } = net;
  const show = (a) => {
    const url = linkOf(me.id, a);
    body.replaceChildren();
    if (addresses.length > 1) {
      body.append(el('div', { className: 'nets' }, ...addresses.map((x) => {
        const b = el('button', { className: 'btn soft', type: 'button', onclick: () => show(x) }, x.wifi ? 'Wi‑Fi' : x.name);
        b.setAttribute('aria-pressed', x === a);
        return b;
      })));
    }
    const link = el('input', { className: 'link', readOnly: true, value: url, 'aria-label': 'Силкаи ман', onfocus: () => link.select() });
    const copy = el('button', { type: 'button', className: 'btn primary', onclick: async () => {
      if (!(await copyText(url))) { link.select(); return toast('Нусха нашуд. Силкаи интихобшударо худатон нусха кунед.'); }
      copy.textContent = 'Нусха шуд';
      setTimeout(() => { copy.textContent = 'Нусхаи силка'; }, 2000);
    } }, 'Нусхаи силка');
    const share = navigator.share && el('button', { type: 'button', className: 'btn soft', onclick: () => navigator.share({ title: 'echat', text: `${me.name} дар echat`, url }).catch(() => {}) }, 'Фиристодан');
    body.append(el('div', { className: 'qr', innerHTML: qrSvg(url) }), link, el('div', { className: 'pair' + (share ? '' : ' one') }, ...[copy, share].filter(Boolean)));
  };
  const here = myAddress();
  if (here) show(here); else body.replaceChildren(el('p', { className: 'alone' }, 'Компютер ба ягон Wi‑Fi пайваст нест. Пайваст кунед ё hotspot-ро фаъол кунед.'));
}

// Скан дар дохили сайт. Дар браузере, ки инро надорад (масалан iPhone), камераи худи телефон силкаро мекушояд
let scanning = null;
(async () => {
  const ok = 'BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats().catch(() => [])).includes('qr_code');
  $('scanBtn').hidden = !ok;
  $('scanHint').hidden = ok;
})();
$('scanBtn').onclick = async () => {
  if (scanning) return;
  const s = (scanning = {});
  try {
    s.media = await getMedia({ video: { facingMode: 'environment' } });
    if (scanning !== s) return s.media.getTracks().forEach((t) => t.stop());
    const v = $('scanVideo'), det = new BarcodeDetector({ formats: ['qr_code'] });
    v.srcObject = s.media;
    $('scan').hidden = false;
    $('scanBtn').hidden = true;
    await v.play();
    let wrong = '';
    while (scanning === s) {
      const hit = (await det.detect(v).catch(() => []))[0]?.rawValue;
      if (scanning !== s) return;
      if (hit && hit !== wrong) {
        if (await addByLink(hit)) return stopScan();
        wrong = hit; // ҳамон кодро такрор ба такрор хабар надиҳем
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  } catch (e) { if (scanning === s) { stopScan(); toast(e.message); } }
};
$('scanStop').onclick = () => stopScan();
function stopScan() {
  if (!scanning) return;
  scanning.media?.getTracks().forEach((t) => t.stop());
  scanning = null;
  $('scanVideo').srcObject = null;
  $('scan').hidden = true;
  $('scanBtn').hidden = false;
}

// ---------- Профил ----------
let doorForm = null, uid = 0;

// Майдонҳои профил: ҳам дар саҳифаи даромад, ҳам дар равзанаи «Профили ман»
function profileFields(box, user, full) {
  const v = { name: user.name, bio: user.bio || '', color: user.color, blob: null, removed: false };
  const k = 'f' + ++uid;
  let url = null;
  const face = el('span', { className: 'ava big' });
  const pick = el('input', { type: 'file', accept: 'image/*', hidden: true });
  const change = el('button', { type: 'button', className: 'btn soft', onclick: () => pick.click() });
  const drop = el('button', { type: 'button', className: 'btn text', onclick: () => { v.blob = null; v.removed = true; draw(); change.focus(); } }, 'Суратро гирифтан');
  const src = () => (v.blob ? url : user.photo && !v.removed ? photoUrl(user.photo) : null);
  function draw() {
    box.style.setProperty('--c', COLORS[v.color].hex);
    face.replaceChildren(shape(src(), v.name));
    if (!src() && !v.name.trim()) face.firstChild.append(icon('camera'));
    change.textContent = src() ? 'Сурати дигар' : 'Сурат гузоштан';
    drop.hidden = !src();
  }
  pick.onchange = async () => {
    const f = pick.files[0];
    pick.value = '';
    if (!f) return;
    const blob = await cropPhoto(f);
    if (!blob) return;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(blob);
    v.blob = blob;
    v.removed = false;
    draw();
  };
  const name = el('input', { id: k + 'n', value: v.name, maxLength: 30, required: true, autocomplete: 'given-name', oninput: () => { v.name = name.value; if (!src()) draw(); } });
  const bio = full && el('input', { id: k + 'b', value: v.bio, maxLength: 140, placeholder: 'Масалан: хонаи 12, ошёнаи 3', oninput: () => { v.bio = bio.value; } });
  const colors = COLORS.map((c, i) => {
    const r = el('input', { type: 'radio', name: k + 'c', checked: i === v.color, 'aria-label': c.name, onchange: () => { v.color = i; draw(); } });
    const l = el('label', { className: 'dot', title: c.name }, r, el('span'));
    l.style.setProperty('--c', c.hex);
    return l;
  });
  box.replaceChildren(
    el('div', { className: 'face' }, el('button', { type: 'button', className: 'face-btn', 'aria-label': 'Интихоби сурат', onclick: () => pick.click() }, face), el('div', {}, change, drop), pick),
    ...[el('div', { className: 'field' }, el('label', { htmlFor: k + 'n' }, 'Номи шумо'), name),
      full && el('div', { className: 'field' }, el('label', { htmlFor: k + 'b' }, 'Дар бораи худ'), bio),
      el('fieldset', { className: 'field' }, el('legend', {}, 'Ранги шумо'), el('div', { className: 'dots' }, ...colors))].filter(Boolean));
  draw();
  return v;
}
async function saveProfile(v) {
  await call('join', { name: v.name, bio: v.bio, color: v.color });
  await savePhoto(v);
}
async function savePhoto(v) {
  if (v.blob && CLOUD) {
    try { await cloud.savePhoto(v.blob); } catch { throw new Error('Сурат сабт нашуд. Аз нав кӯшиш кунед.'); }
    v.blob = null;
  } else if (v.blob) {
    const r = await fetch('/api/photo', { method: 'POST', headers: { 'Content-Type': v.blob.type }, body: v.blob }).catch(() => null);
    if (!r?.ok) throw new Error('Сурат сабт нашуд. Аз нав кӯшиш кунед.');
    v.blob = null;
  } else if (v.removed) await call('photo/remove', {});
}

// Буридани сурат: бо ангушт ҷойгир кунед, бо лағжонак калон кунед
async function cropPhoto(file) {
  const img = $('cropImg'), box = $('cropBox'), zoom = $('cropZoom');
  const url = URL.createObjectURL(file);
  img.src = url;
  try { await img.decode(); } catch { URL.revokeObjectURL(url); toast('Ин сурат кушода нашуд. Сурати JPG ё PNG интихоб кунед.'); return null; }
  const w = img.naturalWidth, h = img.naturalHeight;
  let x = 0, y = 0, V = 0;
  zoom.value = 1;
  const scale = () => (V / Math.min(w, h)) * zoom.value;
  const place = () => {
    const s = scale(), mx = Math.max(0, (w * s - V) / 2), my = Math.max(0, (h * s - V) / 2);
    x = Math.min(mx, Math.max(-mx, x));
    y = Math.min(my, Math.max(-my, y));
    img.style.width = w * s + 'px';
    img.style.height = h * s + 'px';
    img.style.transform = `translate(${(V - w * s) / 2 + x}px, ${(V - h * s) / 2 + y}px)`;
  };
  $('crop').showModal();
  V = box.clientWidth;
  place();
  let last = zoom.value;
  zoom.oninput = () => { x *= zoom.value / last; y *= zoom.value / last; last = zoom.value; place(); };
  box.onpointerdown = (e) => { box.setPointerCapture(e.pointerId); };
  box.onpointermove = (e) => { if (box.hasPointerCapture(e.pointerId)) { x += e.movementX; y += e.movementY; place(); } };
  box.onkeydown = (e) => {
    const d = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }[e.key];
    if (d) { e.preventDefault(); x += d[0]; y += d[1]; place(); }
  };
  const ok = await new Promise((done) => {
    $('cropOk').onclick = () => done(true);
    $('cropNo').onclick = () => done(false);
    $('crop').oncancel = () => done(false);
  });
  let blob = null;
  if (ok) {
    const c = el('canvas', { width: 512, height: 512 }), g = c.getContext('2d'), k = 512 / V, s = scale();
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 512, 512);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, ((V - w * s) / 2 + x) * k, ((V - h * s) / 2 + y) * k, w * s * k, h * s * k);
    blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  }
  $('crop').close();
  img.removeAttribute('src');
  URL.revokeObjectURL(url);
  return blob;
}

$('meBtn').onclick = () => {
  const v = profileFields($('myFields'), me, true);
  $('myErr').textContent = '';
  $('myForm').onsubmit = async (e) => {
    e.preventDefault();
    $('mySave').disabled = true;
    try { await saveProfile(v); $('mine').close(); toast('Профил нигоҳ дошта шуд'); } catch (err) { $('myErr').textContent = err.message; }
    $('mySave').disabled = false;
  };
  copyButton($('myCopy'), me.id);
  $('mine').showModal();
};
$('mineClose').onclick = () => $('mine').close();

function openPerson(id) {
  const u = users.get(id);
  if (!u) return;
  const d = $('person');
  d.style.setProperty('--c', colorOf(u));
  fillAva($('personAva'), id, u.name, false);
  $('personName').textContent = u.name;
  $('personState').textContent = blocked.has(id) ? 'Манъ карда шудааст' : u.online ? 'Дар шабака' : NET && u.hit ? 'Корбари echat' : 'Дар шабака нест';
  $('personBio').textContent = u.bio;
  $('personBio').hidden = !u.bio;
  const go = (fn) => () => { d.close(); openTalk(id); fn?.(); };
  $('personChat').onclick = go();
  $('personCall').onclick = go(() => startCall(false));
  $('personVideo').onclick = go(() => startCall(true));
  $('personCall').hidden = $('personVideo').hidden = !u.online;
  const label = () => {
    const has = contacts.has(id);
    $('personAdd').replaceChildren(icon(has ? 'close' : 'plus'), has ? 'Аз рӯйхати ман гирифтан' : 'Ба рӯйхати ман илова кардан');
  };
  $('personStory').hidden = !stories?.has(id) || blocked.has(id);
  $('personStory').onclick = () => { d.close(); stories.open(id); };
  copyButton($('personCopy'), id);
  $('personAdd').hidden = $('personBlock').hidden = id === me.id;
  if (NET && id !== me.id) {
    const no = blocked.has(id);
    $('personAdd').hidden = $('personChat').hidden = no;
    if (no) $('personCall').hidden = $('personVideo').hidden = true;
    $('personBlock').textContent = no ? 'Аз манъ баровардан' : 'Манъ кардан';
    $('personBlock').onclick = async () => {
      if (!no && !confirm(`${u.name}-ро манъ мекунед? Ӯ ба шумо навишта ва занг зада наметавонад.`)) return;
      try { blocked = new Set((await call('block', { id, block: !no })).blocked); } catch (e) { return toast(e.message); }
      if (!no) contacts.delete(id);
      if (!no && !inConv(id).length) users.set(id, { ...users.get(id), hit: true });
      if (!no && current === id) $('back').click();
      drawList();
      openPerson(id);
    };
  }
  $('personAdd').onclick = async () => { await setContact(id, !contacts.has(id)); label(); };
  label();
  if (!d.open) d.showModal();
}
$('openWho').onclick = () => openPerson(current);
$('personClose').onclick = () => $('person').close();
for (const id of ['mine', 'person', 'add', 'newStory']) $(id).addEventListener('click', (e) => { if (e.target === $(id)) $(id).close(); });

// ---------- Сторис (дар сайти GitHub Pages) ----------
const stories = CLOUD ? createStories({ $, el, icon, toast, call, ava, fillAva, fileUrl, remember, openPerson, get me() { return me; }, get users() { return users; }, get maxFile() { return maxFile; } }) : null;
if (NET) $('blankArt').innerHTML = scene();

// ---------- Даромад ----------
function showDoor() {
  stream?.close();
  $('app').hidden = true;
  $('scene').innerHTML = scene();
  doorForm ||= profileFields($('doorFields'), { name: '', color: Math.floor(Math.random() * COLORS.length) }, false);
  if (NET) doorMode(oldUser);
  $('door').hidden = false;
}
let oldUser = false;
function doorMode(old) {
  oldUser = old;
  $('tabNew').setAttribute('aria-pressed', !old);
  $('tabOld').setAttribute('aria-pressed', old);
  $('doorFields').hidden = old;
  for (const i of $('doorFields').querySelectorAll('input')) i.disabled = old;
  $('loginBox').hidden = !old;
  $('loginName').required = old;
  $('passHint').hidden = old;
  $('pass').autocomplete = old ? 'current-password' : 'new-password';
  $('pass').minLength = old ? 0 : 8;
  $('joinBtn').textContent = old ? 'Даромадан' : 'Сохтани профил';
  $('joinErr').textContent = '';
}
if (NET) {
  $('pass').required = true;
  $('tabNew').onclick = () => doorMode(false);
  $('tabOld').onclick = () => doorMode(true);
  $('logout').onclick = async () => {
    if (!confirm('Аз echat мебароед? Барои аз нав даромадан ном ва парол лозим мешаванд.')) return;
    try { await call('logout', {}); location.reload(); } catch (e) { toast(e.message); }
  };
}
function enter() {
  $('door').hidden = true;
  $('app').hidden = false;
  connect();
}
$('join').onsubmit = async (e) => {
  e.preventDefault();
  $('joinErr').textContent = '';
  $('joinBtn').disabled = true;
  try {
    if (!NET) await saveProfile(doorForm);
    else if (oldUser) await call('login', { name: $('loginName').value, password: $('pass').value });
    else {
      await call('signup', { name: doorForm.name, color: doorForm.color, password: $('pass').value });
      await savePhoto(doorForm).catch((err) => toast(err.message)); // профил сохта шуд, суратро баъд ҳам гузоштан мумкин аст
    }
    $('pass').value = '';
    enter();
  } catch (err) { $('joinErr').textContent = err.message; }
  $('joinBtn').disabled = false;
};
call('me').then(enter).catch(showDoor);
