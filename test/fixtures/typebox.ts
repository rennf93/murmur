// typebox is hummin's dependency, not ours: the adapter only needs schema builders that accept anything.
export const Type = new Proxy({} as Record<string, (...args: unknown[]) => unknown>, { get: () => () => ({}) });
