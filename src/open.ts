import { spawn } from 'node:child_process';

// Opens a URL in the default browser without a shell: the URL is one argv entry.
// A missing opener (a server without xdg-open) only means no browser appears.
export function openUrl(url: string, platform: NodeJS.Platform = process.platform, run: typeof spawn = spawn): void {
  const [cmd, args]: [string, string[]] =
    platform === 'darwin' ? ['open', [url]] : platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  const child = run(cmd, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}
