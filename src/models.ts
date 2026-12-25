// Asks the model the owner picked, through a tool that is logged in already or a server on their network.

export type Provider = 'claude' | 'codex' | 'hummin' | 'local';
export const PROVIDERS: readonly Provider[] = ['claude', 'codex', 'hummin', 'local'];

export interface Question {
  rules: string;
  // The JSON schema of the answer.
  schema: Record<string, unknown>;
  body: string;
}

export interface Answer {
  // As the model gave it: whoever asked checks it.
  answer: unknown;
  tokens: number;
  ms: number;
}

// The provider's own words, one line of at most 300 characters without anything that looks like a key.
export class ModelError extends Error {
  // What the failed call cost, as far as the provider said.
  constructor(message: string, readonly tokens: number) {
    super(message);
  }
}

export interface Models {
  // address: only for local, and there never null.
  list(provider: Provider, address: string | null): Promise<{ models: string[] } | { reason: string }>;
  // Throws a ModelError.
  ask(provider: Provider, model: string, question: Question, address: string | null): Promise<Answer>;
  // Ends what runs. Nothing starts after it.
  stop(): Promise<void>;
}

export function openModels(home: string): Models {
  const never = (): Promise<never> => Promise.reject(new ModelError('no provider under ' + home, 0));
  return { list: never, ask: never, stop: () => Promise.resolve() };
}
