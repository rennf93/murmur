// The memories of Entire Brain: on this computer through its command, online through Entire's service.

import { FACT, fieldsOf, listOf, said, timeOf } from './entire-api.js';
import type { Fields } from './entire-api.js';

// Longer than any memory seen; the service takes 16 KB for a new text.
const TEXT_MAX = 16 * 1024;

export interface Memory {
  id: string;
  // owner/name.
  repo: string;
  text: string;
  // gotcha, invariant, decision and others: Entire adds to them.
  kind: string;
  at: number | null;
  status: 'active' | 'superseded' | 'retracted';
  // The memory that took its place.
  next: string | null;
  // Somebody looked at it and kept it.
  kept: boolean;
  here: boolean;
  online: boolean;
  commit: string | null;
  session: string | null;
}

export const statusOf = (v: unknown): Memory['status'] => (v === 'superseded' || v === 'retracted' ? v : 'active');

// A memory as the service gives it; nothing without an id that is one.
export function onlineMemory(item: Fields, repo: string): Memory[] {
  if (typeof item.factId !== 'string' || !FACT.test(item.factId)) return [];
  const from = listOf(item.provenance).map(({ commit, sessionId }) => ({ commit: said(commit), session: said(sessionId) }));
  return [{
    id: item.factId, repo, text: said(item.text, TEXT_MAX), kind: said(item.kind), at: timeOf(item.recordCreatedAt) ?? timeOf(item.createdAt),
    status: statusOf(item.status), next: said(item.supersededBy) || null, kept: item.accepted === true, here: false, online: true,
    commit: from.find((f) => f.commit !== '')?.commit ?? null, session: from.find((f) => f.session !== '')?.session ?? null,
  }];
}

export const onlineMemories = (answer: unknown, repo: string): Memory[] => listOf(fieldsOf(answer).items).flatMap((item) => onlineMemory(item, repo));
