import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

// Port 0 on all addresses can give a port that another program holds on 127.0.0.1 alone (macOS), and a
// request to 127.0.0.1 then reaches that program. Asked on 127.0.0.1, the system gives none of those.
export async function loopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
