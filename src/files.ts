// Files and pictures on a message: what one is, where its content is kept, and how it travels in pieces.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MurmurClient } from './client.js';
import { MurmurError } from './protocol.js';
import type { FileGetMessage, FileGetResult, FileInfo, FilePutMessage, FilePutResult } from './protocol.js';
import { keyIn } from './secrets.js';

export const FILE_MAX = 10 * 1024 * 1024;
export const FILES_A_MESSAGE = 5;
export const FILES_TOTAL_MAX = 1024 * 1024 * 1024;
// A request is one line of at most 1 MiB, so a piece stays well under it in base64.
export const FILE_PIECE = 512 * 1024;
export const UNSENT_MS = 24 * 60 * 60_000;
export const FETCHED_MS = 7 * 24 * 60 * 60_000;
const NAME_MAX = 120;

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'application/pdf': '.pdf', 'text/plain': '.txt',
};

// The name on disk: from the content and its type alone, never from the name given.
export const diskName = (sha: string, type: string): string => sha + (EXTENSIONS[type] ?? '');

export const shaOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

// By the first bytes, never by the name.
export function typeOf(bytes: Buffer): string {
  const starts = (text: string, at = 0): boolean => bytes.subarray(at, at + text.length).toString('latin1') === text;
  if (starts('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (starts('\xff\xd8\xff')) return 'image/jpeg';
  if (starts('RIFF') && starts('WEBP', 8)) return 'image/webp';
  if (starts('GIF87a') || starts('GIF89a')) return 'image/gif';
  if (starts('%PDF-')) return 'application/pdf';
  if (!bytes.includes(0)) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return 'text/plain';
    } catch {
      // Not UTF-8.
    }
  }
  return 'application/octet-stream';
}

// The last part of a path, without what could break a line, a mark or a header.
export function cleanName(name: string): string {
  const last = name.normalize('NFKC').split(/[/\\]/).at(-1)!;
  const chars = [...last.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}[\]()<>"'`]/gu, '').trim()];
  if (chars.length > NAME_MAX) {
    const ending = [.../\.[^.]{0,19}$|$/.exec(chars.join(''))![0]];
    chars.splice(NAME_MAX - ending.length, Infinity, ...ending);
  }
  const clean = chars.join('');
  return clean === '' || clean === '.' || clean === '..' ? 'file' : clean;
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return String(bytes) + ' B';
  if (bytes < 1024 ** 2) return String(Math.round(bytes / 1024)) + ' KB';
  if (bytes < 1024 ** 3) return String(Math.round(bytes / 1024 ** 2 * 10) / 10) + ' MB';
  return String(Math.round(bytes / 1024 ** 3 * 10) / 10) + ' GB';
}

export function wordOf(type: string): string {
  if (type.startsWith('image/')) return 'picture';
  if (type === 'application/pdf') return 'PDF';
  return type === 'text/plain' ? 'text' : 'file';
}

// What a session reads under the message. where: a path, or the command that fetches it.
export const fileLine = (f: FileInfo, where: string): string =>
  '[file f' + String(f.id) + ' "' + f.name + '", ' + wordOf(f.type) + ', ' + sizeText(f.size) + ': ' + where + ']';

// Written aside and renamed, so a reader never sees half of it.
export function keepFile(dir: string, name: string, bytes: Buffer): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = join(dir, name);
  const aside = path + '.' + randomBytes(6).toString('hex') + '.tmp';
  writeFileSync(aside, bytes, { mode: 0o600, flag: 'wx' });
  chmodSync(aside, 0o600);
  renameSync(aside, path);
}

// Removes the files of a folder last written before `before`.
export function clearOld(dir: string, before: number, which: (name: string) => boolean): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names.filter(which)) {
    const path = join(dir, name);
    // Another command or session sweeps the same folder: a file that is gone already is no error.
    const found = statSync(path, { throwIfNoEntry: false });
    if (found !== undefined && found.mtimeMs < before) {
      rmSync(path, { force: true });
    }
  }
}

// The check before an upload, one for the CLI and the dashboard server: which line of a text file looks like a key.
export const keyInFile = (bytes: Buffer): string | null => (typeOf(bytes) === 'text/plain' ? keyIn(bytes.toString('utf8')) : null);

type Client = Pick<MurmurClient, 'request'>;

export async function uploadFile(client: Client, name: string, bytes: Buffer): Promise<FileInfo> {
  let offset = 0;
  for (;;) {
    const piece = bytes.subarray(offset, offset + FILE_PIECE);
    const msg: Omit<FilePutMessage, 'v' | 'id'> = { type: 'file-put', name, size: bytes.length, offset, data: piece.toString('base64') };
    const { got, file } = await client.request<FilePutResult>(msg);
    if (file !== undefined) {
      return file;
    }
    offset = got;
  }
}

export function filePiece(client: Client, fileId: number, offset: number): Promise<FileGetResult> {
  const msg: Omit<FileGetMessage, 'v' | 'id'> = { type: 'file-get', fileId, offset };
  return client.request<FileGetResult>(msg);
}

// The whole content, from the first piece on; refused when it is not the content the broker named.
export async function downloadFile(client: Client, first: FileGetResult): Promise<Buffer> {
  const pieces = [Buffer.from(first.data, 'base64')];
  let { end } = first;
  let offset = pieces[0]!.length;
  while (!end) {
    const next = await filePiece(client, first.file.id, offset);
    pieces.push(Buffer.from(next.data, 'base64'));
    offset += pieces.at(-1)!.length;
    end = next.end;
  }
  const bytes = Buffer.concat(pieces);
  if (shaOf(bytes) !== first.sha) {
    throw new MurmurError('internal', 'f' + String(first.file.id) + ' arrived damaged; fetch it again');
  }
  return bytes;
}
