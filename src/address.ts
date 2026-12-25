import { createHmac, randomBytes } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { request } from 'node:http';
import { hostname, networkInterfaces } from 'node:os';
import type { NetworkInterfaceInfo } from 'node:os';

// Whose connection it is, which name the computer goes by, and who holds a port.

export type Lookup = (name: string) => Promise<string[]>;

const LIMIT_MS = 1000;
const ANSWER_LIMIT = 4096;

export const unmapped = (address: string): string => address.replace(/^::ffff:/, '');
const isLoopback = (address: string): boolean => address === '::1' || /^127\.\d+\.\d+\.\d+$/.test(address);

// Loopback, or one of this computer's own addresses talking to itself. Both
// are needed: a computer name leading to 127.0.x.x is answered from 127.0.0.1.
export function isOwnConnection(remote: string | undefined, local: string | undefined): boolean {
  if (remote === undefined || local === undefined) {
    return false;
  }
  return isLoopback(unmapped(remote)) || unmapped(remote) === unmapped(local);
}

const systemLookup: Lookup = (name) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve([]);
    }, LIMIT_MS);
    void dnsLookup(name, { all: true })
      .then(
        (found) => found.map((f) => f.address),
        () => [],
      )
      .then((addresses) => {
        clearTimeout(timer);
        resolve(addresses);
      });
  });

// Every listed interface has a list; the type only says it may not.
const ownAddresses = (): string[] => (Object.values(networkInterfaces()) as NetworkInterfaceInfo[][]).flat().map((i) => i.address);

// This computer's addresses that lead nowhere without their zone (link-local IPv6), written with it.
const zonedAddresses = (): string[] =>
  Object.entries(networkInterfaces() as Record<string, NetworkInterfaceInfo[]>).flatMap(([zone, list]) =>
    list.filter((i) => i.family === 'IPv6' && i.scopeid !== 0).map((i) => `${i.address}%${zone}`),
  );

export async function leadsHere(name: string, lookup: Lookup = systemLookup, own: string[] = ownAddresses()): Promise<'network' | 'loopback' | null> {
  const found = (await lookup(name)).map(unmapped);
  if (found.some((a) => !isLoopback(a) && own.includes(a))) {
    return 'network';
  }
  return found.some(isLoopback) ? 'loopback' : null;
}

export function validHost(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 253 && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(v);
}

// Other devices can only use a name that leads to a network address, so that
// kind goes first.
export async function defaultHost(name: string = hostname(), lookup?: Lookup, own?: string[]): Promise<string> {
  const plain = name.toLowerCase();
  const names = (plain.includes('.') ? [plain] : [plain, plain + '.local']).filter(validHost);
  const found = await Promise.all(names.map((n) => leadsHere(n, lookup, own)));
  return names[found.indexOf('network')] ?? names[found.indexOf('loopback')] ?? 'localhost';
}

// Only a program that can read this home's bus token can answer a nonce, and
// the answer holds for the address and port the question arrived on, so a
// program on 127.0.0.1 cannot pass it on to the dashboard by another address.
export function proof(token: string, nonce: string, address: string, port: number): string {
  return createHmac('sha256', token).update('murmur-dashboard:' + nonce + ':' + address + ':' + String(port)).digest('hex');
}

type Holder = 'nobody' | 'us' | 'other';

// Refused, unreachable, or a system without IPv6.
const NOBODY = ['ECONNREFUSED', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH', 'EHOSTUNREACH', 'EINVAL'];

// Both loopback addresses: a browser may take either for a name.
export async function whoHolds(port: number, token: string): Promise<Holder> {
  const found = await Promise.all(['127.0.0.1', '::1'].map((host) => ask(host, port, token)));
  return found.includes('other') ? 'other' : found.includes('us') ? 'us' : 'nobody';
}

// Whether a browser sent to the name reaches this dashboard: every address it
// leads to is asked, one must prove itself and none may be another program.
// A lookup gives a link-local address without its zone: one of our own is asked on each interface that has it.
export async function leadsToUs(
  name: string,
  port: number,
  token: string,
  lookup: Lookup = systemLookup,
  own: string[] = zonedAddresses(),
  asker: typeof ask = ask,
): Promise<boolean> {
  const hosts = (await lookup(name)).map(unmapped).flatMap((a) => {
    const zoned = own.filter((z) => z.startsWith(a + '%'));
    return zoned.length ? zoned : [a];
  });
  const answers = await Promise.all(hosts.map((host) => asker(host, port, token)));
  return answers.includes('us') && !answers.includes('other');
}

function ask(host: string, port: number, token: string): Promise<Holder> {
  const nonce = randomBytes(16).toString('hex');
  return new Promise((resolve) => {
    const finish = (who: Holder): void => {
      clearTimeout(timer);
      req.destroy();
      resolve(who);
    };
    const req = request({ host, port, path: '/api/who?n=' + nonce }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        text += chunk;
        if (text.length > ANSWER_LIMIT) {
          finish('other');
        }
      });
      res.on('end', () => {
        let answer: unknown = null;
        try {
          answer = JSON.parse(text);
        } catch {
          // Not ours.
        }
        finish((answer as { proof?: unknown } | null)?.proof === proof(token, nonce, host, port) ? 'us' : 'other');
      });
    });
    const timer = setTimeout(() => {
      finish('other');
    }, LIMIT_MS);
    req.on('error', (e: NodeJS.ErrnoException) => {
      finish(NOBODY.includes(e.code as string) ? 'nobody' : 'other');
    });
    req.end();
  });
}
