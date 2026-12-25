import { createServer } from 'node:http';
import type { RequestListener, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultHost, isOwnConnection, leadsHere, leadsToUs, proof, validHost, whoHolds } from '../src/address.js';
import type { Lookup } from '../src/address.js';

const dnsState = vi.hoisted(() => ({ answer: (_name: string): Promise<Array<{ address: string }>> => Promise.resolve([]) }));
vi.mock('node:dns/promises', () => ({ lookup: (name: string) => dnsState.answer(name) }));
const osState = vi.hoisted(() => ({ interfaces: undefined as object | undefined }));
vi.mock('node:os', async (real) => {
  const os = await real<typeof import('node:os')>();
  return { ...os, networkInterfaces: () => osState.interfaces ?? os.networkInterfaces() };
});

const OWN = ['127.0.0.1', '::1', '192.168.1.5'];
const table =
  (t: Record<string, string[]>): Lookup =>
  (name) =>
    Promise.resolve(t[name] ?? []);
const servers: Server[] = [];

async function serve(handler: RequestListener, host = '127.0.0.1', port = 0): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(port, host, resolve);
  });
  return (server.address() as AddressInfo).port;
}

const answering =
  (token: string, at?: string): RequestListener =>
  (req, res) => {
    const n = new URL(req.url as string, 'http://localhost').searchParams.get('n') as string;
    const local = at ?? (req.socket.localAddress as string).replace('::ffff:', '');
    res.end(JSON.stringify({ murmur: '1', proof: proof(token, n, local, req.socket.localPort as number) }));
  };

afterEach(() => {
  osState.interfaces = undefined;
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

  it('answers us for a dashboard on every address', async () => {
    expect(await whoHolds(await serve(answering('token'), '::'), 'token')).toBe('us');
  });

  it('notices another program that holds the port on ::1 alone', async () => {
    const port = await serve((_req, res) => res.writeHead(404).end(), '::1');
    expect(await whoHolds(port, 'token')).toBe('other');
    await serve(answering('token'), '127.0.0.1', port);
    expect(await whoHolds(port, 'token')).toBe('other');
  });

  // What a relay gets when it passes the question on to the dashboard by another address.
  it('refuses an answer given for another address', async () => {
    expect(await whoHolds(await serve(answering('token', '192.168.1.5')), 'token')).toBe('other');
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

  it('the proof is for one address, port and question only', () => {
    const first = proof('t', 'ab', '127.0.0.1', 1);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(proof('t', 'ab', '127.0.0.1', 2)).not.toBe(first);
    expect(proof('t', 'cd', '127.0.0.1', 1)).not.toBe(first);
    expect(proof('t', 'ab', '::1', 1)).not.toBe(first);
  });

  it.each([
    ['the dashboard', ['::ffff:127.0.0.1'], 'token', true],
    ['the dashboard and an address nobody answers on', ['127.0.0.1', '::1'], 'token', true],
    ['another program', ['127.0.0.1'], 'another token', false],
    ['no address', [], 'token', false],
  ])('a name leading to %s proves itself: %s', async (_case, addresses, token, ok) => {
    const port = await serve(answering(token));
    expect(await leadsToUs('studio', port, 'token', () => Promise.resolve(addresses))).toBe(ok);
  });

  // As when another user holds one address beside the dashboard's listener.
  it('does not take a name of which one address leads to another program', async () => {
    const port = await serve(answering('token'));
    await serve((_req, res) => res.writeHead(404).end(), '::1', port);
    expect(await leadsToUs('studio', port, 'token', () => Promise.resolve(['127.0.0.1', '::1']))).toBe(false);
  });

  // A link-local address cannot be had on every test machine, so the question itself is replaced.
  const ZONED = ['fe80::1%lo0', 'fe80::1234%en0', 'fe80::5678%en0', 'fe80::5678%en1'];
  const asking = async (found: string[], own: string[] | undefined, silent: string[] = []) => {
    const asked: string[] = [];
    const ok = await leadsToUs('studio', 1, 'token', () => Promise.resolve(found), own, (host) => {
      asked.push(host);
      return Promise.resolve(silent.includes(host) ? 'other' : 'us');
    });
    return { asked, ok };
  };

  it.each([
    ['an own link-local address', ['fe80::1234'], ['fe80::1234%en0']],
    ['one on loopback', ['fe80::1'], ['fe80::1%lo0']],
    ['one that two interfaces have', ['fe80::5678'], ['fe80::5678%en0', 'fe80::5678%en1']],
    ['one that is not our own', ['fe80::9999'], ['fe80::9999']],
    ['one that only begins like our own', ['fe80::12'], ['fe80::12']],
    ['other addresses', ['::ffff:192.168.1.5', '::1'], ['192.168.1.5', '::1']],
  ])('asks %s as the computer can reach it', async (_case, found, hosts) => {
    expect((await asking(found, ZONED)).asked).toEqual(hosts);
  });

  it('counts a silent link-local address of another computer against the name', async () => {
    expect((await asking(['127.0.0.1', 'fe80::9999'], ZONED, ['fe80::9999'])).ok).toBe(false);
  });

  it('takes the zones from the interfaces of this computer', async () => {
    const v6 = (address: string, scopeid: number) => ({ address, scopeid, family: 'IPv6' });
    osState.interfaces = { en0: [v6('fe80::1234', 4), v6('2001:db8::1', 0), { address: '192.168.1.5', family: 'IPv4' }] };
    const found = ['fe80::1234', '2001:db8::1', '192.168.1.5'];
    expect((await asking(found, undefined)).asked).toEqual(['fe80::1234%en0', '2001:db8::1', '192.168.1.5']);
  });

  it('asks the system where a name leads when told nothing', async () => {
    dnsState.answer = () => Promise.resolve([{ address: '127.0.0.1' }]);
    expect(await leadsToUs('studio', await serve(answering('token')), 'token')).toBe(true);
  });
});
