/* Files on a message: pictures in a row, the rest as chips, a picture shown whole. The content is loaded with the key
   and shown from a data: address, the one the page's policy allows. */
import { h, icon } from './dom.js';
import { api } from './api.js';
import { closeLayer, openLayer, toast } from './windows.js';
import { download } from './download.js';
import { sizeText, wordOf } from './export-files.js';

// The types the server hands out to be shown; everything else is only ever saved.
export const SHOWN = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const CACHE_MAX = 40 * 1024 * 1024;
const cache = new Map(); // id -> { size, at: promise of the address }, the least used first
let whole = null; // the layer of a picture shown whole

export function addressOfBytes(type, buffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  // In pieces: a call takes only so many arguments.
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  return 'data:' + type + ';base64,' + btoa(text);
}
function remember(file, at) {
  const drops = cache.get(file.id)?.drops || new Set();
  cache.delete(file.id);
  cache.set(file.id, { size: file.size, at, drops });
  let sum = [...cache.values()].reduce((n, x) => n + x.size, 0);
  for (const [id, x] of cache) {
    if (sum <= CACHE_MAX || id === file.id) break;
    cache.delete(id);
    sum -= x.size;
    for (const drop of x.drops) drop();
  }
  return at;
}
const content = (file) => api('/api/files/' + file.id, { bytes: true });
/** The address of a picture, fetched once. */
export function address(file) {
  const hit = cache.get(file.id);
  if (hit) return remember(file, hit.at);
  const at = content(file).then((b) => addressOfBytes(file.type, b));
  at.catch(() => cache.delete(file.id));
  return remember(file, at);
}
/** A picture this page has just uploaded is not fetched again. */
export function keepPicture(file, blob) {
  const at = blob.arrayBuffer().then((b) => addressOfBytes(file.type, b));
  at.catch(() => cache.delete(file.id));
  remember(file, at);
}
export function forgetFiles() {
  cache.clear();
  if (whole) closeLayer(whole);
}
export async function saveFile(file) {
  try {
    download(file.name, new Blob([await content(file)], { type: 'application/octet-stream' }));
  } catch (e) { toast(e.message, 'err'); }
}

let watcher = null;
const waiting = new WeakMap();
/** Says whether `node` is near the screen, now and on every change. */
function whenNear(node, fn) {
  if (typeof IntersectionObserver === 'undefined') { fn(true); return; }
  watcher ||= new IntersectionObserver((entries) => {
    for (const e of entries) waiting.get(e.target)(e.isIntersecting);
  // The messages scroll in a box of their own: the second margin is the one that reaches into it.
  }, { rootMargin: '200px', scrollMargin: '200px' });
  waiting.set(node, fn);
  watcher.observe(node);
}
const said = (file) => file.name + ' (' + wordOf(file.type) + ', ' + sizeText(file.size) + ')';
const chip = (file, tip, onclick) => h('button', { type: 'button', class: 'file-chip', 'data-k': 'file:' + file.id, tip, onclick },
  icon('file', 's'), h('span', { class: 'file-n', text: file.name }), h('small', { text: sizeText(file.size) }));
/** Fills `img` when `node` comes near the screen; failed() when the content cannot be had. Far from the screen, `img`
    gives the address back once the cache has dropped it, so that the page holds no more than the cache and what is near. */
export function fill(node, img, file, failed) {
  let near = false;
  const drop = () => { if (!near) img.removeAttribute('src'); };
  const hold = () => cache.get(file.id)?.drops.add(drop);
  whenNear(node, (is) => {
    near = is;
    if (!is) {
      if (!cache.has(file.id)) drop();
      else if (node.isConnected) hold();
      else cache.get(file.id).drops.delete(drop);
      return;
    }
    if (img.getAttribute('src')) return;
    address(file).then((src) => { if (near || cache.has(file.id)) img.setAttribute('src', src); }, failed);
    hold();
  });
}
function thumb(pictures, i) {
  const file = pictures[i];
  const img = h('img', { alt: file.name });
  const node = h('button', { type: 'button', class: 'pic', 'data-k': 'file:' + file.id, tip: 'Show ' + said(file),
    onclick: () => showPicture(pictures, i) }, img);
  const failed = () => {
    cache.delete(file.id);
    node.replaceWith(chip(file, file.name + ' did not load. Press to try again', (e) => e.currentTarget.replaceWith(thumb(pictures, i))));
  };
  img.addEventListener('error', failed);
  fill(node, img, file, failed);
  return node;
}
/** What stands under the text of a message with files. */
export function fileRow(files) {
  const pictures = files.filter((f) => SHOWN.has(f.type));
  const others = files.filter((f) => !SHOWN.has(f.type));
  return h('div', { class: 'files' },
    pictures.length ? h('div', { class: 'files-row' }, pictures.map((_, i) => thumb(pictures, i))) : null,
    others.length ? h('div', { class: 'files-row' }, others.map((f) => chip(f, 'Download ' + said(f), () => saveFile(f)))) : null);
}

/** One picture whole, with a way to the others of its message. */
export function showPicture(pictures, first) {
  let i = first;
  const title = h('h2', { id: 'pic-title' });
  const size = h('span', { class: 'muted whole-s', role: 'status' });
  const img = h('img', { alt: '' });
  const paint = () => {
    const file = pictures[i];
    title.textContent = file.name;
    size.textContent = sizeText(file.size) + (pictures.length > 1 ? ', ' + (i + 1) + ' of ' + pictures.length : '');
    img.removeAttribute('src');
    img.setAttribute('alt', file.name);
    address(file).then((src) => { if (pictures[i] === file) img.src = src; }, (e) => { if (pictures[i] === file) size.textContent = e.message; });
  };
  const step = (by) => { i = (i + by + pictures.length) % pictures.length; paint(); };
  const arrow = (by, name, label) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, onclick: () => step(by) }, icon(name));
  const layer = h('div', { class: 'layer mid', id: 'picture-layer', hidden: true });
  const close = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => closeLayer(layer) }, icon('x'));
  layer.append(h('div', { class: 'layer-scrim', onclick: () => closeLayer(layer) }),
    h('div', { class: 'dialog whole', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pic-title' },
      h('div', { class: 'sheet-head' }, title, close),
      h('div', { class: 'whole-b' }, img),
      h('div', { class: 'sheet-foot' }, size, h('span', { class: 'spacer' }),
        pictures.length > 1 ? [arrow(-1, 'left', 'Previous picture'), arrow(1, 'right', 'Next picture')] : null,
        h('button', { type: 'button', class: 'btn btn-outline btn-s', tip: 'Save the picture to this device', onclick: () => saveFile(pictures[i]) },
          icon('download', 's'), 'Download'))));
  layer.addEventListener('keydown', (e) => {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (by && pictures.length > 1) { e.preventDefault(); step(by); }
  });
  document.body.append(layer);
  paint();
  whole = layer;
  openLayer(layer, close, () => { whole = null; setTimeout(() => layer.remove(), 260); });
}
