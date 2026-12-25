/* The drawing of the map as a file of its own: what is on screen, zoom and all, with its looks written into it. */
import { h } from './dom.js';
const SVG = 'http://www.w3.org/2000/svg';
const LOOKS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linejoin', 'paint-order',
  'opacity', 'font-family', 'font-size', 'font-weight', 'text-anchor'];
// Where things are. Classes and data- attributes are the page's own and stay there.
const PLACES = ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'width', 'height'];
// What XML does not allow at all.
const BAD = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

/** The page's colors are oklch and mixes, which a drawing opened elsewhere may not know: each as red, green, blue. */
function colors() {
  const dot = h('canvas', { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  return (color) => {
    if (color === 'none') return color;
    dot.clearRect(0, 0, 1, 1);
    dot.fillStyle = color;
    dot.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = dot.getImageData(0, 0, 1, 1).data;
    return 'rgba(' + [r, g, b, Math.round(a / 2.55) / 100].join(',') + ')';
  };
}
const put = (tag, attrs) => {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
};

export function mapPicture(svg, title) {
  const plain = colors();
  const { width, height } = svg.getBoundingClientRect();
  const copy = svg.cloneNode(true);
  const shown = [...svg.querySelectorAll('*')];
  [...copy.querySelectorAll('*')].forEach((to, i) => {
    const style = getComputedStyle(shown[i]);
    if (style.display === 'none') { to.remove(); return; }
    for (const name of to.getAttributeNames()) if (!PLACES.includes(name)) to.removeAttribute(name);
    for (const look of LOOKS) {
      const value = style.getPropertyValue(look);
      to.setAttribute(look, look === 'fill' || look === 'stroke' ? plain(value) : value);
    }
  });
  for (const name of copy.getAttributeNames()) copy.removeAttribute(name);
  for (const [k, v] of Object.entries({ width: Math.round(width), height: Math.round(height),
    viewBox: '0 0 ' + Math.round(width) + ' ' + Math.round(height) })) copy.setAttribute(k, String(v));
  const name = put('title', {});
  name.textContent = title;
  copy.prepend(name, put('rect', { width: '100%', height: '100%', fill: plain(getComputedStyle(svg.closest('.panel')).backgroundColor) }));
  return new XMLSerializer().serializeToString(copy).replace(BAD, '\uFFFD');
}
