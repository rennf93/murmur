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
/** What a picture is drawn as, or null where it goes up as it is. A PNG is left alone unless it is large or has EXIF. */
export function redrawTo(png, width, height, exif) {
  const by = Math.min(1, SIDE_MAX / Math.max(width, height));
  if (png && by === 1 && !exif) return null;
  return { type: png ? 'image/png' : 'image/jpeg', width: Math.max(1, Math.round(width * by)), height: Math.max(1, Math.round(height * by)) };
}
const starts = (bytes, text, at = 0) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
export function hasExif(bytes) {
  for (let at = 8; at + 8 <= bytes.length; at += 12 + new DataView(bytes.buffer, bytes.byteOffset + at).getUint32(0)) {
    if (starts(bytes, 'eXIf', at + 4)) return true;
  }
  return false;
}
async function draw(bitmap, to) {
  const canvas = h('canvas', { width: to.width, height: to.height });
  const ctx = canvas.getContext('2d');
  // A JPEG has no transparency: what was clear would come out black.
  if (to.type === 'image/jpeg') { ctx.fillStyle = 'white'; ctx.fillRect(0, 0, to.width, to.height); }
  ctx.drawImage(bitmap, 0, 0, to.width, to.height);
  const blob = await new Promise((done) => canvas.toBlob(done, to.type, 0.9));
  if (!blob) throw new Error('no picture');
  return blob;
}
/** What goes up for a chosen file: { blob, name, note? }. */
export async function prepare(file) {
  const as = { blob: file, name: file.name };
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const png = starts(head, '\x89PNG');
  if (starts(head, 'GIF8') || (!png && !isPhoto(file))) return as;
  try {
    const exif = png && hasExif(new Uint8Array(await file.arrayBuffer()));
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const to = redrawTo(png, bitmap.width, bitmap.height, exif);
    const blob = to ? await draw(bitmap, to) : file;
    bitmap.close();
    const ending = !to ? null : png ? '.png' : /\.jpe?g$/i.test(file.name) ? null : '.jpg';
    return { blob, name: ending ? file.name.replace(/\.[^.]*$/, '') + ending : file.name };
  } catch (_) {
    return { ...as, note: file.name + ' could not be redrawn: it keeps what the camera wrote into it, the place included.' };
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
      Object.assign(item, { blob: ready.blob, name: ready.name, size: ready.blob.size, note: ready.note, file: null });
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
    why: () => (items.some((x) => x.busy) ? 'A file is still going up' : items.some((x) => x.error) ? 'A file did not go up: try again or take it off' : ''),
    remove: (id) => { const item = items.find((x) => x.id === id); if (item) takeOff(item); },
    save: () => items.map(({ key, id, name, type, size, secret }) => ({ key, id, name, type, size, secret })),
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
  const add = boxes.get(zone?.querySelector('textarea.attaches'));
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
