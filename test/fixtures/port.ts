import { randomInt } from 'node:crypto';
import { createServer } from 'node:net';

const free = (port: number, host?: string): Promise<boolean> =>
  new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host }, () => server.close(() => resolve(true)));
  });

// Below the ports that systems hand out by themselves (from 32768 on Linux, 49152 on macOS), so no other
// program is given it before the test uses it. A program may hold a port on 127.0.0.1 alone or on every
// address, and one does not show on the other (macOS), so both are asked.
export async function loopbackPort(): Promise<number> {
  for (;;) {
    const port = randomInt(20_000, 32_768);
    if ((await free(port)) && (await free(port, '127.0.0.1'))) return port;
  }
}
