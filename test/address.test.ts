import { createServer } from 'node:http';
import type { RequestListener, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultHost, isOwnConnection, leadsHere, proof, validHost, whoHolds } from '../src/address.js';
import type { Lookup } from '../src/address.js';

const dnsState = vi.hoisted(() => ({ answer: (_name: string): Promise<Array<{ address: string }>> => Promise.resolve([]) }));
vi.mock('node:dns/promises', () => ({ lookup: (name: string) => dnsState.answer(name) }));

const OWN = ['127.0.0.1', '::1', '192.168.1.5'];
const table =
  (t: Record<string, string[]>): Lookup =>
  (name) =>
    Promise.resolve(t[name] ?? []);
const servers: Server[] = [];

async function serve(handler: RequestListener): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return (server.address() as AddressInfo).port;
}

const answering =
  (token: string): RequestListener =>
  (req, res) => {
    const n = new URL(req.url as string, 'http://localhost').searchParams.get('n') as string;
    res.end(JSON.stringify({ murmur: '1', proof: proof(token, n, req.socket.localPort as number) }));
  };

afterEach(() => {
  vi.useRealTimers();
  for (const s of servers.splice(0)) {
    s.close();
    s.closeAllConnections();
  }
});

describe('own connections', () => {
  it.each([
    ['127.0.0.1', '127.0.0.1', true],
    ['127.0.0.1', '127.0.0.2', true],
    ['::ffff:127.0.0.1', '::ffff:127.0.1.1', true],
    ['::1', '::1', true],
    ['::ffff:192.168.1.5', '::ffff:192.168.1.5', true],
    ['192.168.1.9', '192.168.1.5', false],
    ['::ffff:192.168.1.9', '::ffff:127.0.0.1', false],
    ['fe80::1', 'fe80::2', false],
    [undefined, undefined, false],
  ])('a connection from %s to %s is own: %s', (remote, local, own) => {
    expect(isOwnConnection(remote, local)).toBe(own);
  });
});

describe('the computer name', () => {
  it.each([
    ['a full name on the network', 'studio.lan', { 'studio.lan': ['192.168.1.5'] }, 'studio.lan'],
    ['a plain name that only leads to loopback, and .local', 'studio', { studio: ['127.0.0.2'], 'studio.local': ['192.168.1.5'] }, 'studio.local'],
    ['only loopback', 'studio', { studio: ['127.0.1.1'] }, 'studio'],
    ['capitals', 'Studio.lan', { 'studio.lan': ['192.168.1.5'] }, 'studio.lan'],
    ['another computer has the name', 'studio.lan', { 'studio.lan': ['192.168.1.77'] }, 'localhost'],
    ['nothing', 'studio', {}, 'localhost'],
    ['a name no address can hold', 'my_studio', { my_studio: ['192.168.1.5'] }, 'localhost'],
  ])('default name with %s', async (_case, name, names, host) => {
    expect(await defaultHost(name, table(names as Record<string, string[]>), OWN)).toBe(host);
  });

  it('asks the system about this computer when told nothing', async () => {
    dnsState.answer = () => Promise.resolve([{ address: '127.0.0.1' }]);
    const name = hostname().toLowerCase();
    expect(await defaultHost()).toBe(validHost(name) ? name : 'localhost');
    expect(await leadsHere('studio')).toBe('loopback');
  });

  it.each([
    ['fails', () => Promise.reject(new Error('ENOTFOUND'))],
    ['never answers', () => new Promise<never>(() => {})],
  ])('leads nowhere when the lookup %s', async (_case, answer) => {
    vi.useFakeTimers();
    dnsState.answer = answer;
    const found = leadsHere('studio');
    await vi.advanceTimersByTimeAsync(1000);
    expect(await found).toBeNull();
  });

  it.each([
    ['studio.lan', true],
    ['192.168.1.5', true],
    ['Studio', true],
    ['', false],
    ['-a', false],
    ['a.', false],
    ['a b', false],
    ['a/b', false],
    ['a:1', false],
    ['a'.repeat(253), true],
    ['a'.repeat(254), false],
    [5, false],
  ])('host %j is valid: %s', (host, ok) => {
    expect(validHost(host)).toBe(ok);
  });
});

describe('who holds a port', () => {
  it.each([
    ['us', answering('token')],
    ['other', answering('another token')],
    ['other', ((_req, res) => res.writeHead(401).end('{"error":{}}')) as RequestListener],
    ['other', ((_req, res) => res.end('not json')) as RequestListener],
    ['other', ((_req, res) => res.end('null')) as RequestListener],
    ['other', ((_req, res) => res.end('x'.repeat(10_000))) as RequestListener],
    ['other', ((_req, res) => res.destroy()) as RequestListener],
  ])('answers %s (%#)', async (who, handler) => {
    expect(await whoHolds(await serve(handler), 'token')).toBe(who);
  });

  it('answers nobody for a free port', async () => {
    const port = await serve(() => {});
    servers.splice(0)[0]?.close();
    expect(await whoHolds(port, 'token')).toBe('nobody');
  });

  it('gives a silent program one second', async () => {
    let asked: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const port = await serve(() => asked());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const who = whoHolds(port, 'token');
    await reached;
    await vi.advanceTimersByTimeAsync(1000);
    expect(await who).toBe('other');
  });

  it('the proof is for one port and one question only', () => {
    expect(proof('t', 'ab', 1)).toMatch(/^[0-9a-f]{64}$/);
    expect(proof('t', 'ab', 1)).not.toBe(proof('t', 'ab', 2));
    expect(proof('t', 'ab', 1)).not.toBe(proof('t', 'cd', 1));
  });
});
