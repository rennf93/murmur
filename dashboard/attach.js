/* Files on a message box: chosen, pasted or dropped, pictures redrawn, uploaded at once, shown as chips. A draft keeps
   their ids and names, never the content; an upload under way lives only as long as this document. */
import { h, icon } from './dom.js';
import { api } from './api.js';
import { OLD } from './rows.js';
import { nextUid } from './picker.js';
import { sizeText } from './export-files.js';
import { SHOWN, fill, forgetFiles, keepPicture } from './attached.js';

export const FILES_MAX = 5;
export const SIZE_MAX = 10 * 1024 * 1024;
const SIDE_MAX = 2000;
const TOO_BIG = 'over 10 MB, the most a file may be';
const isPhoto = (file) => (file.type.startsWith('image/') && file.type !== 'image/svg+xml') || /\.hei[cf]$/i.test(file.name);

/** Which of `files` a box that has `have` takes, and what is said about the rest. A photo is measured after it is redrawn. */
export function sortOut(have, files) {
  const take = [];
  const said = [];
  for (const file of files) {
    if (!file.size) said.push(file.name + ' is empty and was left out.');
    else if (file.size > SIZE_MAX && !isPhoto(file)) said.push(file.name + ' is ' + TOO_BIG + '.');
    else if (have + take.length >= FILES_MAX) said.push('A message takes ' + FILES_MAX + ' files: ' + file.name + ' was left out.');
    else take.push(file);
  }
  return { take, said };
}
/** What a picture is drawn as, or null where it goes up as it is. `keeps` is the type of a PNG or WebP: those are left
    alone unless they are large or hold what a camera wrote. */
export function redrawTo(keeps, width, height, exif) {
  const by = Math.min(1, SIDE_MAX / Math.max(width, height));
  if (keeps && by === 1 && !exif) return null;
  return { type: keeps || 'image/jpeg', width: Math.max(1, Math.round(width * by)), height: Math.max(1, Math.round(height * by)) };
}
const starts = (bytes, text, at = 0) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
const FIRST = [['jpeg', '\xff\xd8\xff'], ['png', '\x89PNG'], ['webp', 'WEBP', 8], ['gif', 'GIF8'], ['ftyp', 'ftyp', 4], ['tiff', 'II*\0'], ['tiff', 'MM\0*']];
/** What a file is by its first bytes, or ''. */
const kindOf = (head) => FIRST.find(([, text, at]) => starts(head, text, at))?.[0] || '';
// The brands of a still HEIF or AVIF picture; any other `ftyp` file is a video or a sound.
const STILL = /^(heic|heix|heim|heis|mif1|avif|avis)$/;
/** Whether `is(name, where its data starts)` holds for a chunk of a PNG or a WebP. */
function someChunk(bytes, webp, is) {
  for (let at = webp ? 12 : 8; at + 8 <= bytes.length;) {
    const size = new DataView(bytes.buffer, bytes.byteOffset + at + (webp ? 4 : 0)).getUint32(0, webp);
    const name = String.fromCharCode(...bytes.subarray(at + (webp ? 0 : 4), at + (webp ? 4 : 8)));
    if (is(name, at + 8)) return true;
    at += webp ? 8 + size + (size & 1) : 12 + size;
  }
  return false;
}
/** Whether a PNG, WebP or GIF holds EXIF or XMP, where the place a picture was taken is written. */
export function hasExif(bytes) {
  const kind = kindOf(bytes);
  if (kind === 'gif') {
    for (let at = bytes.indexOf(88); at >= 0; at = bytes.indexOf(88, at + 1)) if (starts(bytes, 'XMP DataXMP', at)) return true;
    return false;
  }
  if (kind === 'webp') return someChunk(bytes, true, (name) => name === 'EXIF' || name === 'XMP ');
  return someChunk(bytes, false, (name, at) => name === 'eXIf'
    || (/^[izt](TXt|EXt)$/.test(name) && (starts(bytes, 'XML:com.adobe.xmp', at) || starts(bytes, 'Raw profile type', at))));
}
const moves = (bytes, kind) => kind === 'gif' || someChunk(bytes, kind === 'webp', (name) => name === (kind === 'webp' ? 'ANIM' : 'acTL'));
function opaque(ctx, { width, height }) {
  const { data } = ctx.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return false;
  return true;
}
async function draw(bitmap, to, jpeg) {
  const canvas = h('canvas', { width: to.width, height: to.height });
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, to.width, to.height);
  // A JPEG has no transparency: a picture with something clear in it becomes a PNG.
  const type = to.type === 'image/jpeg' && !jpeg && !opaque(ctx, to) ? 'image/png' : to.type;
  const blob = await new Promise((done) => canvas.toBlob(done, type, 0.9));
  if (!blob) throw new Error('no picture');
  return blob;
}
const ENDING = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };
// The name follows what the canvas made: Safari makes a PNG where a WebP was asked for.
const nameAs = (name, type) => (type === 'image/jpeg' && /\.jpe?g$/i.test(name) ? name : name.replace(/\.[^.]*$/, '') + ENDING[type]);
/** What goes up for a chosen file: { blob, name, note?, place? }. `place` marks what may still say where it was taken:
    'failed' could not be redrawn, 'kept' is never redrawn. */
export async function prepare(file) {
  const as = { blob: file, name: file.name };
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const kind = kindOf(head);
  const brand = kind === 'ftyp' ? String.fromCharCode(...head.subarray(8, 12)) : '';
  const photo = isPhoto(file);
  if (kind === 'ftyp' ? !STILL.test(brand) && !photo : !kind && (file.type.startsWith('video/') || /\.(mp4|mov|m4v|3gp)$/i.test(file.name))) {
    return { ...as, place: 'kept' };
  }
  if (!kind && !photo) return as;
  // Only a PNG, WebP or GIF can be seen to hold nothing; everything else may.
  let data = true;
  try {
    const all = kind === 'png' || kind === 'webp' || kind === 'gif' ? new Uint8Array(await file.arrayBuffer()) : null;
    if (all) data = hasExif(all);
    // A moving picture would come out as its first frame.
    if (brand === 'avis' || (all && moves(all, kind))) return data ? { ...as, place: 'kept' } : as;
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const to = redrawTo(kind === 'png' || kind === 'webp' ? 'image/' + kind : null, bitmap.width, bitmap.height, data);
    const blob = to ? await draw(bitmap, to, kind === 'jpeg') : file;
    bitmap.close();
    return to ? { blob, name: nameAs(file.name, blob.type) } : as;
  } catch (_) {
    if (!data) return as;
    return { ...as, place: 'failed', note: file.name + ' could not be redrawn: it keeps what the camera wrote into it, the place included.' };
  }
}

const live = new Map(); // key -> item, for as long as this document lives
export function forgetAttached() {
  for (const item of live.values()) item.watch = null;
  live.clear();
  forgetFiles();
}
async function upload(item) {
  Object.assign(item, { busy: true, error: null });
  item.watch?.();
  try {
    if (item.file) {
      const ready = await prepare(item.file);
      Object.assign(item, { blob: ready.blob, name: ready.name, size: ready.blob.size, note: ready.note, place: ready.place, file: null });
    }
    // Taken off meanwhile: it is not sent up.
    if (!live.has(item.key)) return;
    if (item.size > SIZE_MAX) throw Object.assign(new Error('It is ' + TOO_BIG + '.'), { final: true });
    const res = await api('/api/files?name=' + encodeURIComponent(item.name), { method: 'POST', raw: item.blob });
    const { id, name, type, size } = res.file;
    Object.assign(item, { id, name, type, size, secret: !!res.secret });
    if (SHOWN.has(type)) keepPicture(res.file, item.blob);
    item.blob = null;
  } catch (e) {
    item.error = /unknown message type/.test(e.message) ? OLD : e.message;
    item.final = !!e.final;
  }
  item.busy = false;
  item.watch?.();
}

function chip(item, takeOff) {
  const img = item.id && SHOWN.has(item.type) ? h('img', { alt: '' }) : null;
  const state = item.error || (item.busy ? 'Uploading' : sizeText(item.size));
  const node = h('li', { class: 'tray-chip' + (item.busy ? ' busy' : item.error ? ' bad' : '') },
    img || icon(item.error ? 'alert' : 'file', 's'),
    h('span', { class: 'tray-n', text: item.name }),
    h('small', { role: item.error ? 'alert' : null, text: state }),
    item.error && !item.final ? h('button', { type: 'button', class: 'text-btn', tip: 'Upload it again', onclick: () => upload(item) }, 'Try again') : null,
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Take ' + item.name + ' off', onclick: () => takeOff(item) }, icon('x', 's')));
  if (img) fill(node, img, item, () => img.replaceWith(icon('file', 's')));
  return node;
}

const boxes = new WeakMap(); // textarea -> add() of its box
/** Takes the files pasted into a box, and marks it for those dropped. */
function listen(body, add) {
  body.classList.add('attaches');
  boxes.set(body, add);
  body.addEventListener('paste', (e) => {
    const files = [...e.clipboardData?.files || []];
    const text = e.clipboardData?.getData('text/plain');
    // Copied cells and the like bring a picture along with their text: the text is what was meant.
    if (!files.length || (text && !files.every((f) => text.includes(f.name)))) return;
    e.preventDefault();
    add(files);
  });
}
/** The files of one box. changed() is called when what a send would carry is another. */
export function makeTray(changed) {
  let items = [];
  let refused = [];
  const list = h('ul', { class: 'tray-list', 'aria-label': 'Attached files' });
  const line = h('p', { class: 'hint-l tray-said', role: 'status' });
  const node = h('div', { class: 'tray', hidden: true }, list, line);
  const input = h('input', { type: 'file', multiple: true, hidden: true });
  const button = h('button', { type: 'button', class: 'tb', 'aria-label': 'Attach files', tip: 'Attach files; you can also paste or drop them',
    onclick: () => input.click() }, icon('clip', 's'));
  const paint = () => {
    list.replaceChildren(...items.map((item) => chip(item, takeOff)));
    line.textContent = [...refused, ...items.map((x) => x.note).filter(Boolean)].join(' ');
    list.hidden = !items.length;
    line.hidden = !line.textContent;
    node.hidden = list.hidden && line.hidden;
  };
  const update = () => { paint(); changed(); };
  const hold = (item) => { item.watch = update; live.set(item.key, item); return item; };
  function takeOff(item) {
    live.delete(item.key);
    items = items.filter((x) => x !== item);
    refused = [];
    update();
    button.focus();
  }
  function add(files) {
    const sorted = sortOut(items.length, files);
    refused = sorted.said;
    const fresh = sorted.take.map((file) => hold({ key: Date.now() + '.' + nextUid(), file, name: file.name, size: file.size, type: file.type, busy: true }));
    items.push(...fresh);
    update();
    return Promise.all(fresh.map(upload));
  }
  input.addEventListener('change', () => { add([...input.files]); input.value = ''; });
  return {
    node, input, button, add,
    count: () => items.length,
    names: () => items.map((x) => (x.name.includes('@') ? '`' + x.name + '`' : x.name)).join(', '),
    ids: () => items.map((x) => x.id),
    secrets: () => items.filter((x) => x.secret).map((x) => x.name),
    placed: () => items.filter((x) => x.place),
    why: () => (items.some((x) => x.busy) ? 'A file is still going up' : items.some((x) => x.error) ? 'A file did not go up: try again or take it off' : ''),
    remove: (id) => { const item = items.find((x) => x.id === id); if (item) takeOff(item); },
    save: () => items.map(({ key, id, name, type, size, secret, place }) => ({ key, id, name, type, size, secret, place })),
    load: (kept) => {
      const gone = [];
      items = (kept || []).flatMap((x) => {
        const item = live.get(x.key) || (x.id ? { ...x } : null);
        if (!item) gone.push(x.name + ' was still going up when the page was left: attach it again.');
        return item ? [hold(item)] : [];
      });
      refused = gone;
      paint();
    },
    listen: (body) => listen(body, add),
  };
}

/* Files dragged over the page: a box or its thread takes them; anywhere else nothing happens, where the browser would
   leave the page to open the file. */
const ZONES = '.ans, .dialog.compose, #tv-conv, .tv';
let marked = null;
function mark(zone) {
  if (zone === marked) return;
  marked?.classList.remove('dropping');
  zone?.classList.add('dropping');
  marked = zone;
}
function target(e) {
  const zone = (e.target.closest ? e.target : e.target.parentElement)?.closest(ZONES);
  const body = zone?.querySelector('textarea.attaches');
  // A window whose message is leaving is inert: what it took then would be lost with it.
  const add = body && !body.closest('[inert]') && boxes.get(body);
  return add ? { zone, add } : null;
}
const carries = (e) => [...e.dataTransfer?.types || []].includes('Files');
function over(e) {
  if (!carries(e)) return;
  e.preventDefault();
  const at = target(e);
  mark(at?.zone || null);
  e.dataTransfer.dropEffect = at ? 'copy' : 'none';
}
window.addEventListener('dragenter', over);
window.addEventListener('dragover', over);
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) mark(null); });
window.addEventListener('dragend', () => mark(null));
window.addEventListener('drop', (e) => {
  if (!carries(e)) return;
  e.preventDefault();
  mark(null);
  target(e)?.add([...e.dataTransfer.files]);
});
