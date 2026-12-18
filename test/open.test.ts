import { describe, expect, it, vi } from 'vitest';
import { openUrl } from '../src/open.js';

describe('openUrl', () => {
  it.each([
    ['darwin', 'open', ['http://127.0.0.1:1/#t']],
    ['linux', 'xdg-open', ['http://127.0.0.1:1/#t']],
    ['win32', 'rundll32', ['url.dll,FileProtocolHandler', 'http://127.0.0.1:1/#t']],
  ] as const)('on %s runs %s detached, with the URL as one argument and errors swallowed', (platform, cmd, args) => {
    const child = { on: vi.fn(), unref: vi.fn() };
    const run = vi.fn(() => child);
    openUrl('http://127.0.0.1:1/#t', platform, run as never);
    expect(run).toHaveBeenCalledWith(cmd, args, { detached: true, stdio: 'ignore' });
    expect(child.unref).toHaveBeenCalled();
    const [event, handler] = child.on.mock.calls[0] as unknown as [string, () => void];
    expect(event).toBe('error');
    expect(() => handler()).not.toThrow();
  });
});
