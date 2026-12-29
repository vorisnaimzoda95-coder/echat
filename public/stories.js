// Сторис: 24 соат меистад. Навор дар болои рӯйхат, тамошо, лайк, коммент ва сохтан.
import { COLORS, colorOf, BUBBLE } from './brand.js';
import { upload } from './cloud.js';
import { createEditor, FILTERS, openImage } from './photo.js';

const DAY = 864e5, MAX_VIDEO = 60;
const NS = 'http://www.w3.org/2000/svg';

// Ҳалқа ҳамон ҳубобчаи логотип аст. Ҳар қисми он як сторис, хокистарӣ = дида шуд
function ring(items) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '29 96 79 80');
  svg.setAttribute('class', 'ring');
  svg.setAttribute('aria-hidden', 'true');
  const n = Math.min(items.length, 12), part = 100 / n, gap = n > 1 ? 3.5 : 0;
  for (let i = 0; i < n; i++) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', BUBBLE);
    p.setAttribute('pathLength', 100);
    p.setAttribute('stroke-dasharray', `${part - gap} ${100 - part + gap}`);
    p.setAttribute('stroke-dashoffset', -i * part);
    if (items[i].seen) p.setAttribute('class', 'seen');
    svg.append(p);
  }
  return svg;
}
// Матни кӯтоҳ калон, матни дароз хурд
const sizeOf = (text) => (text.length < 30 ? 'xl' : text.length < 90 ? 'l' : text.length < 180 ? 'm' : 's');
function ago(at) {
  const m = Math.floor((Date.now() - at) / 6e4);
  return m < 1 ? 'Ҳозир' : m < 60 ? `${m} дақиқа пеш` : `${Math.floor(m / 60)} соат пеш`;
}

// c: чизҳои умумии app.js (me, users ва ғайра)
export function createStories(c) {
  const { $, el, icon, toast, call } = c;
  let list = [];
  const fresh = () => list.filter((s) => s.at > Date.now() - DAY);
  const of = (id) => fresh().filter((s) => s.from === id).sort((a, b) => a.at - b.at);
  function put(s) {
    const i = list.findIndex((x) => x.id === s.id);
    if (i < 0) list.push(s); else list[i] = s;
    if (now?.story.id === s.id) { now.story = s; drawBar(); }
    draw();
  }
  function gone(id) {
    list = list.filter((s) => s.id !== id);
    if (now?.story.id === id) step(1, true);
    draw();
  }

  // ---------- Навор ----------
  function draw() {
    if (!c.me) return;
    const box = $('stories'), left = box.scrollLeft;
    const authors = [...new Set(fresh().map((s) => s.from))].filter((id) => id !== c.me.id && c.users.has(id))
      .map((id) => ({ id, items: of(id) }))
      .sort((a, b) => a.items.every((s) => s.seen) - b.items.every((s) => s.seen) || b.items.at(-1).at - a.items.at(-1).at);
    const mine = of(c.me.id);
    const item = (id, name, items, label, open) => {
      const b = el('button', { className: 'story', onclick: open, 'aria-label': label },
        el('span', { className: 'story-ava' }, items.length ? ring(id === c.me.id ? items.map(() => ({})) : items) : null, c.ava(id)), el('span', { className: 'story-name' }, name));
      b.style.setProperty('--c', colorOf(c.users.get(id)));
      return b;
    };
    const add = item(c.me.id, 'Сторис', [], 'Сторис гузоштан', compose);
    add.classList.add('new');
    add.firstChild.append(el('span', { className: 'plus' }, icon('plus')));
    const order = [...(mine.length ? [c.me.id] : []), ...authors.map((a) => a.id)];
    box.replaceChildren(add,
      ...(mine.length ? [item(c.me.id, 'Шумо', mine, 'Сториси ман', () => open(c.me.id, order))] : []),
      ...authors.map(({ id, items }) => item(id, c.users.get(id).name, items, `Сториси ${c.users.get(id).name}${items.every((s) => s.seen) ? ', дида шуд' : ''}`, () => open(id, order))));
    box.scrollLeft = left;
  }
  let timer;
  const load = () => { clearTimeout(timer); timer = setTimeout(async () => { try { list = await call('stories'); draw(); } catch (e) { console.error(e); } }, 150); };
  setInterval(() => { if (c.me && !document.hidden) draw(); }, 60000);

  // ---------- Тамошо ----------
  let now = null; // { order, author, items, i, story, node, spent, len, stop:Set }
  const view = $('story');
  const isMine = () => now.story.from === c.me.id;
  function open(id, order = [id]) {
    const items = of(id);
    if (!items.length) return;
    now = { order, author: id, items, stop: new Set() };
    if (!view.open) view.showModal();
    show(Math.max(0, items.findIndex((s) => !s.seen)));
  }
  function show(i) {
    const s = now.items[i], u = c.users.get(s.from);
    clear();
    Object.assign(now, { i, story: list.find((x) => x.id === s.id) || s, spent: 0, len: 6, ready: false, stop: new Set(), data: null });
    view.style.setProperty('--c', colorOf(u));
    c.fillAva($('storyAva'), s.from, u?.name || '', false);
    $('storyName').textContent = isMine() ? 'Сториси шумо' : u?.name || '';
    $('storyTime').textContent = ago(s.at);
    $('storyBars').replaceChildren(...now.items.map((_, k) => { const b = el('i'); b.style.setProperty('--f', k < i ? 1 : 0); return b; }));
    $('storyText').value = '';
    $('storyPanel').hidden = true;
    $('storySound').hidden = true;
    $('storyDel').hidden = !isMine();
    $('storyForm').hidden = false;
    view.classList.toggle('words', s.kind === 'text');
    drawBar();
    fill(s, now);
    call('story/view', { id: s.id }).then((d) => {
      put(d.story);
      if (now?.story.id !== s.id) return;
      now.data = d;
      drawPanel();
    }).catch((e) => { if (e.status === 404) { toast(e.message); gone(s.id); } });
  }
  async function fill(s, run) {
    const stage = $('storyStage'), here = () => now === run && run.story.id === s.id;
    if (s.kind === 'text') {
      const p = el('p', { className: 'words-in ' + sizeOf(s.text) }, s.text);
      stage.style.setProperty('--b', COLORS[s.color].hex);
      stage.replaceChildren(p);
      run.len = Math.max(6, s.text.length / 14);
      run.ready = true;
      return;
    }
    stage.replaceChildren(el('span', { className: 'wait', role: 'status' }, 'Бор мешавад…'));
    try {
      const url = await c.fileUrl(s);
      if (!here()) return;
      let node;
      if (s.kind === 'image') {
        node = el('img', { alt: s.text || 'Сториси сурат', src: url, draggable: false });
        await node.decode();
      } else {
        node = el('video', { src: url, playsInline: true, preload: 'auto' });
        node.setAttribute('playsinline', '');
        await new Promise((ok, no) => { node.onloadeddata = ok; node.onerror = no; node.load(); });
      }
      if (!here()) return;
      run.node = node;
      stage.replaceChildren(...[node, s.text && el('p', { className: 'caption' }, s.text)].filter(Boolean));
      if (s.kind === 'video') {
        run.len = Math.min(node.duration || 15, MAX_VIDEO);
        $('storySound').hidden = false;
        // Баъзе браузерҳо видеои овоздорро худкор намекушоянд: он гоҳ бе овоз, бо тугмаи овоз
        if (!run.stop.size) await node.play().catch(() => { node.muted = true; return node.play().catch(() => {}); });
        soundIcon();
      }
      run.ready = true;
    } catch { if (here()) { stage.replaceChildren(el('span', { className: 'wait' }, 'Ин сторис кушода нашуд. Интернетро санҷед.')); run.ready = true; } }
  }
  function clear() {
    if (now?.node?.pause) { now.node.pause(); now.node.removeAttribute('src'); now.node.load(); }
    if (now) now.node = null;
    $('storyStage').replaceChildren();
  }
  // Сториси дигар, баъд одами дигар
  function step(d, removed) {
    if (!now) return;
    const id = now.story.id;
    now.items = now.items.filter((s) => list.some((x) => x.id === s.id));
    const at = removed ? (d > 0 ? now.i - 1 : now.i) : now.items.findIndex((s) => s.id === id);
    if (now.items[at + d]) return show(at + d);
    const k = now.order.indexOf(now.author) + d;
    const next = now.order.slice(...(d > 0 ? [k] : [0, k + 1])).filter((x) => of(x).length);
    const to = d > 0 ? next[0] : next.at(-1);
    if (d < 0 && !to) return now.items.length ? show(0) : view.close();
    if (!to) return view.close();
    open(to, now.order);
  }
  function hold(why, on) {
    if (!now) return;
    const was = now.stop.size;
    now.stop[on ? 'add' : 'delete'](why);
    if (now.node?.pause && !!was !== !!now.stop.size) { if (now.stop.size) now.node.pause(); else now.node.play().catch(() => {}); }
  }
  let last = 0;
  function tick(t) {
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    if (!now) return;
    if (now.ready && !now.stop.size) {
      now.spent = now.node?.play ? now.node.currentTime : now.spent + dt;
      if (now.spent >= now.len || now.node?.ended) step(1);
      else $('storyBars').children[now.i]?.style.setProperty('--f', now.spent / now.len);
    }
    if (now) requestAnimationFrame(tick);
  }
  new MutationObserver(() => { if (view.open) requestAnimationFrame((t) => { last = t; tick(t); }); }).observe(view, { attributeFilter: ['open'] });
  view.addEventListener('close', () => { clear(); now = null; draw(); });
  view.oncancel = (e) => { if (!$('storyPanel').hidden) { e.preventDefault(); panel(false); } };
  $('storyClose').onclick = () => view.close();
  $('storyWho').onclick = () => { const id = now.story.from; view.close(); if (id !== c.me.id) c.openPerson(id); };
  // Пахши кӯтоҳ: пеш ё қафо. Нигоҳ доштан: ист
  let pressed = 0;
  const zones = $('storyZones');
  zones.onpointerdown = () => { pressed = Date.now(); hold('press', true); };
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) zones.addEventListener(ev, () => hold('press', false));
  const tap = (d) => (e) => { if (e.detail && Date.now() - pressed > 350) return; if (!$('storyPanel').hidden) return panel(false); step(d); };
  $('storyPrev').onclick = tap(-1);
  $('storyNext').onclick = tap(1);
  zones.oncontextmenu = (e) => e.preventDefault();
  view.onkeydown = (e) => {
    if (e.target === $('storyText') || !now) return;
    if (e.key === 'ArrowRight') step(1); else if (e.key === 'ArrowLeft') step(-1);
  };
  function soundIcon() {
    const off = now.node.muted;
    $('storySound').setAttribute('aria-pressed', off);
    $('storySound').setAttribute('aria-label', off ? 'Овозро фаъол кардан' : 'Овозро хомӯш кардан');
  }
  $('storySound').onclick = () => { if (now?.node) { now.node.muted = !now.node.muted; soundIcon(); } };
  $('storyDel').onclick = async () => {
    hold('ask', true);
    const s = now.story;
    if (confirm('Ин сторис барои ҳама нест карда шавад?')) {
      try { await call('story/delete', { id: s.id }); gone(s.id); } catch (e) { toast(e.message); }
    }
    hold('ask', false);
  };

  // ---------- Лайк ва коммент ----------
  function drawBar() {
    const s = now.story, like = $('storyLike'), talk = $('storyTalk');
    like.classList.toggle('on', s.liked || (isMine() && s.likes > 0));
    like.setAttribute('aria-label', isMine() ? `Кӣ дид. Лайкҳо: ${s.likes}` : s.liked ? 'Лайкро гирифтан' : 'Лайк мондан');
    if (isMine()) like.removeAttribute('aria-pressed'); else like.setAttribute('aria-pressed', s.liked);
    like.lastChild.textContent = s.likes || '';
    talk.setAttribute('aria-label', `Комментҳо: ${s.comments}`);
    talk.lastChild.textContent = s.comments || '';
  }
  $('storyLike').onclick = async () => {
    if (isMine()) return panel(true, 'viewers');
    const s = now.story, liked = !s.liked;
    put({ ...s, liked, likes: s.likes + (liked ? 1 : -1) });
    if (liked) { const h = $('storyLike'); h.classList.remove('burst'); void h.offsetWidth; h.classList.add('burst'); }
    try { put(await call('story/like', { id: s.id, liked })); } catch (e) { put(s); toast(e.message); }
  };
  $('storyTalk').onclick = () => panel($('storyPanel').hidden || now.tab !== 'comments', 'comments');
  $('storyPanelClose').onclick = () => panel(false);
  function panel(on, tab = now?.tab) {
    $('storyPanel').hidden = !on;
    now.tab = tab;
    hold('panel', on);
    if (on) drawPanel();
  }
  function person(u, body, side) {
    c.remember(u);
    const a = el('button', { type: 'button', className: 'person', 'aria-label': `Профили ${u.name}`, onclick: () => { if (u.id === c.me.id) return; view.close(); c.openPerson(u.id); } }, c.ava(u.id, 'small'));
    return el('div', { className: 'say' }, a, el('div', { className: 'say-in' }, el('b', {}, u.name), body), side);
  }
  function drawPanel() {
    if (!now || $('storyPanel').hidden) return;
    const d = now.data, box = $('storyPeople'), viewers = now.tab === 'viewers';
    $('storyPanelT').textContent = viewers ? 'Кӣ дид' : 'Комментҳо';
    if (!d) return box.replaceChildren(el('p', { className: 'alone' }, 'Бор мешавад…'));
    if (viewers) {
      box.replaceChildren(...(d.viewers || []).map((v) => { const h = icon('heart'); h.setAttribute('class', 'liked'); return person(v.who, el('span', {}, v.liked ? 'Лайк монд' : 'Дид'), v.liked ? h : null); }));
      if (!d.viewers?.length) box.append(el('p', { className: 'alone' }, 'Ҳоло касе надидааст. Сторис 24 соат меистад.'));
      return;
    }
    const end = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    box.replaceChildren(...d.comments.map((m) => person(m.who, el('span', {}, m.text), m.who.id === c.me.id || isMine()
      ? el('button', { type: 'button', className: 'ic', 'aria-label': 'Нест кардани коммент', onclick: () => uncomment(m) }, icon('trash')) : null)));
    if (!d.comments.length) box.append(el('p', { className: 'alone' }, 'Ҳоло коммент нест. Аввалин шуда нависед.'));
    if (end) box.scrollTop = box.scrollHeight;
  }
  async function uncomment(m) {
    const { data, story } = now;
    try {
      await call('story/uncomment', { id: m.id });
      data.comments = data.comments.filter((x) => x.id !== m.id);
      put({ ...story, comments: Math.max(0, story.comments - 1) });
      drawPanel();
    } catch (e) { toast(e.message); }
  }
  const text = $('storyText');
  text.onfocus = () => hold('type', true);
  text.onblur = () => hold('type', false);
  $('storyForm').onsubmit = async (e) => {
    e.preventDefault();
    const words = text.value.trim(), run = now, s = now.story;
    if (!words) return text.focus();
    text.value = '';
    try {
      const m = await call('story/comment', { id: s.id, text: words });
      if (now !== run || now.story.id !== s.id) return;
      now.data ||= { comments: [] };
      if (!now.data.comments.some((x) => x.id === m.id)) now.data.comments.push(m);
      put({ ...now.story, comments: now.story.comments + 1 });
      panel(true, 'comments');
      $('storyPeople').scrollTop = 1e6;
    } catch (err) { if (now?.story.id === s.id && !text.value) text.value = words; toast(err.message); }
  };
  function news({ story, who, what, text: words }) {
    c.remember(who);
    put(story);
    toast(what === 'like' ? `${who.name} ба сториси шумо лайк монд` : `${who.name}: ${words.length > 80 ? words.slice(0, 80) + '…' : words}`);
    if (now?.story.id === story.id) call('story/view', { id: story.id }).then((d) => { if (now?.story.id === story.id) { now.data = d; drawPanel(); } }).catch(() => {});
  }

  // ---------- Сохтан ----------
  const draft = { kind: 'text', color: 5, media: null, file: null, url: null }; // media: 'image' ё 'video'
  const editor = createEditor($('draftCanvas'), $('draftZoom'));
  let sending = null;
  const words = $('draftText');
  function drawDraft() {
    const isText = draft.kind === 'text';
    $('kindText').setAttribute('aria-pressed', isText);
    $('kindMedia').setAttribute('aria-pressed', !isText);
    $('draftBox').style.setProperty('--b', COLORS[draft.color].hex);
    $('draftBox').className = 'draft' + (isText ? ' words' : '');
    words.hidden = !isText;
    $('draftDots').hidden = !isText;
    $('draftCap').hidden = isText || !draft.media;
    $('draftPick').hidden = isText || !!draft.media;
    $('draftSwap').hidden = isText || !draft.media;
    $('draftCanvas').hidden = $('draftTools').hidden = isText || draft.media !== 'image';
    $('draftVideo').hidden = isText || draft.media !== 'video';
    if (isText) $('draftVideo').firstChild?.pause();
    for (const [i, b] of [...$('draftFilters').children].entries()) b.setAttribute('aria-pressed', i === editor.filter);
    words.className = 'words-in ' + sizeOf(words.value);
    words.style.height = '0';
    words.style.height = words.scrollHeight + 'px';
    $('draftGo').disabled = !!sending || (isText ? !words.value.trim() : !draft.media);
  }
  function compose() {
    $('draftErr').textContent = '';
    if (!$('draftDots').childElementCount) {
      draft.color = c.me.color;
      $('draftDots').append(...COLORS.map((x, i) => {
        const l = el('label', { className: 'dot', title: x.name }, el('input', { type: 'radio', name: 'draftColor', checked: i === draft.color, 'aria-label': x.name, onchange: () => { draft.color = i; drawDraft(); } }), el('span'));
        l.style.setProperty('--c', x.hex);
        return l;
      }));
    }
    $('newStory').showModal();
    drawDraft();
    if (draft.kind === 'text' && matchMedia('(hover: hover)').matches) words.focus();
  }
  words.oninput = drawDraft;
  $('kindText').onclick = () => { draft.kind = 'text'; drawDraft(); words.focus(); };
  $('kindMedia').onclick = () => { draft.kind = 'media'; drawDraft(); };
  $('draftPick').onclick = $('draftSwap').onclick = () => $('draftFile').click();
  $('draftFile').onchange = () => { take($('draftFile').files[0]); $('draftFile').value = ''; };
  // Дар компютер: суратро кашида партоед ё аз хотира гузоред
  $('newStory').ondragover = (e) => e.preventDefault();
  $('newStory').ondrop = (e) => { e.preventDefault(); take(e.dataTransfer.files[0]); };
  $('newStory').addEventListener('paste', (e) => { if (e.clipboardData.files.length) { e.preventDefault(); take(e.clipboardData.files[0]); } });
  function dropDraft() {
    $('draftVideo').replaceChildren();
    if (draft.url) URL.revokeObjectURL(draft.url);
    draft.media = draft.file = draft.url = null;
    editor.clear();
  }
  let taking = 0;
  async function take(f) {
    if (!f || sending) return;
    const turn = ++taking;
    draft.kind = 'media';
    $('draftErr').textContent = '';
    $('draftBox').classList.add('busy');
    try {
      if (f.type.startsWith('video/')) {
        const node = await readVideo(f);
        if (turn !== taking) return URL.revokeObjectURL(node.src);
        dropDraft();
        Object.assign(draft, { media: 'video', file: f, url: node.src });
        $('draftVideo').replaceChildren(node);
      } else {
        const img = await openImage(f, 2200);
        if (turn !== taking) return;
        dropDraft();
        draft.media = 'image';
        editor.set(img);
        $('draftFilters').replaceChildren(...FILTERS.map((x, i) => el('button', { type: 'button', onclick: () => { editor.filter = i; drawDraft(); } }, el('span', { className: 'shape' }, editor.thumb(i)), x.name)));
      }
    } catch (e) { $('draftErr').textContent = e.message; } finally { if (turn === taking) drawDraft(); }
  }
  async function readVideo(f) {
    if (f.size > c.maxFile) throw new Error('Видео аз 50 МБ калон аст. Видеои кӯтоҳтар интихоб кунед.');
    const node = el('video', { src: URL.createObjectURL(f), muted: true, loop: true, controls: true });
    node.setAttribute('playsinline', '');
    try { await new Promise((ok, no) => { node.onloadedmetadata = ok; node.onerror = no; }); } catch { throw new Error('Ин видео кушода нашуд. Видеои MP4 интихоб кунед.'); }
    // Баъзе видеоҳои сабтшуда дарозии худро намегӯянд: то охир меравем ва меёбем
    if (node.duration === Infinity) {
      await new Promise((ok) => { node.ondurationchange = () => node.duration < Infinity && ok(); setTimeout(ok, 4000); node.currentTime = 1e7; });
      node.currentTime = 0;
    }
    if (node.duration > MAX_VIDEO + 1) throw new Error('Видео аз 1 дақиқа дароз аст. Видеои кӯтоҳтар интихоб кунед.');
    return node;
  }
  $('draftForm').onsubmit = async (e) => {
    e.preventDefault();
    if (sending) return;
    const go = $('draftGo');
    $('draftErr').textContent = '';
    try {
      if (draft.kind === 'text') {
        sending = {};
        drawDraft();
        await call('story/text', { text: words.value, color: draft.color });
        words.value = '';
      } else {
        sending = {};
        drawDraft();
        go.textContent = 'Омода мешавад…';
        const blob = draft.media === 'image' ? await editor.blob() : draft.file;
        sending = upload(blob, { story: true, kind: draft.media, text: $('draftWords').value }, null, (f) => { go.textContent = `Фиристода мешавад: ${Math.round(f * 100)}%`; });
        drawDraft();
        await sending.done;
        dropDraft();
        $('draftWords').value = '';
      }
      $('newStory').close();
      toast('Сторис гузошта шуд');
    } catch (err) { $('draftErr').textContent = err.message; }
    sending = null;
    go.textContent = 'Сторисро гузоштан';
    drawDraft();
  };
  $('draftClose').onclick = () => $('newStory').close();

  return { load, draw, put, gone, news, open, has: (id) => of(id).length > 0 };
}
