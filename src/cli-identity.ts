import { userInfo } from 'node:os';
import { thisMachineRef } from './machine.js';
import { HANDLE_RE, RESERVED_NAMES } from './protocol.js';
import type { RegisterMessage } from './protocol.js';
import { currentHost } from './proc.js';

// The register messages a shell command sends. Each says which machine its
// pids belong to (src/machine.ts), because the broker may run on another.

// userInfo throws for a user id with no account entry, as in some containers.
function loginName(): string {
  try {
    return userInfo().username;
  } catch {
    return '';
  }
}

// What a new home calls its owner: the computer's login name, made into a handle.
export function newOwnerHandle(): string {
  const name = loginName().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  return HANDLE_RE.test(name) && !RESERVED_NAMES.includes(name) ? name : 'owner';
}

export function identityMessage(asHandle: string | null, speaker: 'session' | 'owner'): Omit<RegisterMessage, 'v' | 'id'> {
  if (asHandle !== null) {
    return { type: 'register', handle: asHandle, clientKind: 'cli' };
  }
  if (speaker === 'owner') {
    return {
      type: 'register',
      owner: true,
      clientKind: 'cli',
      ancestors: currentHost()?.ancestors ?? [],
      ...thisMachineRef(),
    };
  }
  return { type: 'register', clientKind: 'cli', ancestors: currentHost()?.ancestors ?? [], ...thisMachineRef() };
}

// The register that names the session of a host process, on this machine.
export function nameMessage(handle: string, host: { hostPid: number; hostStart: string }): Omit<RegisterMessage, 'v' | 'id'> {
  return { type: 'register', clientKind: 'cli', handle, host: { hostPid: host.hostPid, hostStart: host.hostStart, ...thisMachineRef() } };
}

