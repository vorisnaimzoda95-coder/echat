// Кор бо сурат: кушодан, хурд кардан, рангубор ва муҳаррири сторис
export async function openImage(file, max) {
  const url = URL.createObjectURL(file), img = new Image();
  img.src = url;
  try {
    await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } catch { throw new Error('Ин сурат кушода нашуд. Сурати JPG ё PNG интихоб кунед.'); } finally { URL.revokeObjectURL(url); }
}
export const toJpeg = (canvas, q = 0.86) => new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('Сурат тайёр нашуд. Сурати дигарро интихоб кунед.'))), 'image/jpeg', q));

// Ҳар сатр: чанд қисми сурх, сабз, кабуд ва равшанӣ барои як ранги натиҷа
export const FILTERS = [
  { name: 'Аслӣ' },
  { name: 'Равшан', m: [1.14, 0, 0, 8, 0, 1.14, 0, 8, 0, 0, 1.14, 8] },
  { name: 'Гарм', m: [1.12, 0.04, 0, 10, 0, 1.03, 0, 4, 0, 0, 0.84, 0] },
  { name: 'Сард', m: [0.86, 0, 0, 0, 0, 1.02, 0.03, 3, 0, 0.05, 1.14, 10] },
  { name: 'Нуқра', m: [0.36, 0.74, 0.14, -16, 0.36, 0.74, 0.14, -16, 0.36, 0.74, 0.14, -16] },
  { name: 'Ретро', m: [0.55, 0.5, 0.12, 14, 0.3, 0.64, 0.1, 8, 0.24, 0.42, 0.34, 4] },
];
function tint(g, w, h, m) {
  if (!m) return;
  const px = g.getImageData(0, 0, w, h), d = px.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], v = d[i + 1], b = d[i + 2];
    d[i] = r * m[0] + v * m[1] + b * m[2] + m[3];
    d[i + 1] = r * m[4] + v * m[5] + b * m[6] + m[7];
    d[i + 2] = r * m[8] + v * m[9] + b * m[10] + m[11];
  }
  g.putImageData(px, 0, 0);
}

// Муҳаррири 9:16: бо ангушт мекашед, бо ду ангушт ё лағжонак калон мекунед
export function createEditor(view, slider) {
  let img = null, x = 0, y = 0, zoom = 1, filter = 0, frame = 0;
  const base = (w, h) => Math.min(w / img.width, h / img.height);
  function paint(c, w, h, f = filter) {
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    // Пасзамина: худи сурат, хеле хира
    const small = document.createElement('canvas');
    small.width = 9;
    small.height = 16;
    const k = Math.max(9 / img.width, 16 / img.height);
    small.getContext('2d').drawImage(img, (9 - img.width * k) / 2, (16 - img.height * k) / 2, img.width * k, img.height * k);
    g.drawImage(small, 0.5, 0.5, 8, 15, 0, 0, w, h);
    g.fillStyle = 'rgb(0 0 0 / .22)';
    g.fillRect(0, 0, w, h);
    const s = base(w, h) * zoom, iw = img.width * s, ih = img.height * s;
    g.drawImage(img, (w - iw) / 2 + x * w, (h - ih) / 2 + y * h, iw, ih);
    tint(g, w, h, FILTERS[f].m);
    return c;
  }
  function draw() {
    if (!img) return;
    const s = base(9, 16) * zoom, mx = Math.abs(img.width * s / 9 - 1) / 2, my = Math.abs(img.height * s / 16 - 1) / 2;
    x = Math.min(mx, Math.max(-mx, x));
    y = Math.min(my, Math.max(-my, y));
    slider.value = zoom;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => paint(view, 450, 800));
  }
  const setZoom = (z) => { const n = Math.min(4, Math.max(1, z)); x *= n / zoom; y *= n / zoom; zoom = n; draw(); };
  slider.oninput = () => setZoom(Number(slider.value));
  const fingers = new Map();
  const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  view.onpointerdown = (e) => { view.setPointerCapture(e.pointerId); fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); };
  view.onpointermove = (e) => {
    const p = fingers.get(e.pointerId);
    if (!p) return;
    const two = fingers.size === 2, was = two && spread();
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (two) return setZoom(zoom * spread() / was);
    x += dx / view.clientWidth;
    y += dy / view.clientHeight;
    draw();
  };
  view.onpointerup = view.onpointercancel = (e) => fingers.delete(e.pointerId);
  view.onwheel = (e) => { e.preventDefault(); setZoom(zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08)); };
  view.onkeydown = (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (d) { e.preventDefault(); x += d[0] * 0.03; y += d[1] * 0.03; draw(); }
  };
  return {
    set(canvas) {
      img = canvas;
      x = y = filter = 0;
      // Сурати қариб амудӣ тамоми экранро мегирад, дигараш пурра намоён мешавад
      const full = Math.max(9 / img.width, 16 / img.height) / base(9, 16);
      zoom = full < 1.4 ? full : 1;
      draw();
    },
    clear() { img = null; },
    get filter() { return filter; },
    set filter(i) { filter = i; draw(); },
    thumb: (i) => paint(document.createElement('canvas'), 72, 128, i),
    async blob() { const c = paint(document.createElement('canvas'), 1080, 1920); try { return await toJpeg(c, 0.88); } finally { c.width = c.height = 0; } },
  };
}
