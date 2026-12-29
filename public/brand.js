// Рангҳои одамон ва манзараи саҳифаи даромад. Матни сиёҳ дар ҳамаи ин рангҳо хуб хонда мешавад.
export const COLORS = [
  { hex: '#ff7461', name: 'Марҷонӣ' },
  { hex: '#ffa638', name: 'Норанҷӣ' },
  { hex: '#ffd63d', name: 'Зард' },
  { hex: '#3ecb84', name: 'Сабз' },
  { hex: '#35c8cf', name: 'Фирӯзӣ' },
  { hex: '#6b9bff', name: 'Кабуд' },
  { hex: '#b196ff', name: 'Бунафш' },
  { hex: '#ff8fc4', name: 'Гулобӣ' },
];
export const colorOf = (u) => COLORS[u?.color]?.hex || '#c9c9c9';

// Ҳубобчаи логотип: доира бо думчаи поёни чап
export const BUBBLE = 'M57 169.2A35.4 35.4 0 1 0 36.9 151.6L39 155.5L34.1 171.9L51.5 167.2Z';

const wave = [14, 34, 58, 40, 70, 48, 26, 52, 30, 14]
  .map((h, i) => `<path d="M${-63 + i * 14} ${-h / 2}v${h}"/>`).join('');
const ART = {
  hi: '<text text-anchor="middle" y="13" font-size="44" font-weight="800" letter-spacing="-1.5" fill="#111" stroke="none">Салом!</text>',
  wave,
  play: '<path fill="#111" d="M-16-24 26 0-16 24z"/>',
  photo: '<rect x="-46" y="-36" width="92" height="72" rx="12"/><circle cx="-18" cy="-10" r="8"/><path d="M-44 26-10-2 12 18 26 8 44 24"/>',
  phone: '<path d="M-30-38h16l8 24-11 8a64 64 0 0 0 23 23l8-11 24 8v16a11 11 0 0 1-12 11A90 90 0 0 1-41-26a11 11 0 0 1 11-12z"/>',
  video: '<rect x="-44" y="-26" width="58" height="52" rx="11"/><path d="M14-6 42-22v44L14 6"/>',
};
// [x, y, радиус, ранг, расм, андозаи расм]
const CROWD = [
  [150, 180, 105, 2, 'hi', 1.12], [400, 150, 112, 0, 'wave', 1.1], [75, 400, 85, 4, 'photo', 0.82],
  [540, 380, 82, 7, 'play', 1], [170, 640, 118, 5, 'video', 1.35], [430, 655, 112, 3, 'phone', 1.15],
  [560, 215, 50, 1], [560, 520, 46, 6], [35, 270, 36, 6], [15, 540, 48, 1], [300, 14, 46, 6], [578, 58, 58, 5],
  [40, 56, 54, 7], [298, 790, 58, 2], [588, 766, 70, 0], [26, 768, 58, 3],
];
export function scene() {
  const at = (x, y, r) => `translate(${x} ${y}) scale(${(r / 35.4).toFixed(3)}) translate(-68.4 -135.7)`;
  let s = '<svg viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">';
  CROWD.forEach(([x, y, r, c, art, k], i) => {
    s += `<g class="pop p${i}"><path transform="${at(x, y, r)}" fill="${COLORS[c].hex}" stroke="none" d="${BUBBLE}"/>` +
      (art ? `<g transform="translate(${x} ${y}) scale(${k})" stroke="#111" stroke-width="7">${ART[art]}</g>` : '') + '</g>';
  });
  return s + '<g class="pop main"><use href="logo.svg#mark" x="170" y="264" width="280" height="284" stroke="none"/></g></svg>';
}
