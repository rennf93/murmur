import { readdirSync, readFileSync } from 'node:fs';
import { parseAst } from 'vite';
import { describe, expect, it } from 'vitest';

// The page's code: who draws again, and who changes the data.
const DIR = new URL('../dashboard/', import.meta.url);

interface Node { type: string; start: number; end: number; [field: string]: unknown }

function nodes(node: Node): Node[] {
  const kids = Object.values(node).flat().filter((v): v is Node => typeof (v as Node | null)?.type === 'string');
  return [node, ...kids.flatMap(nodes)];
}

/** What a node changes: an assignment's target, or what a mutating call is made on. */
function written(node: Node): Node | undefined {
  const { type, operator, left, argument, callee } = node as Node & { operator?: string; left?: Node; argument?: Node; callee?: Node & { object?: Node & { name?: string }; property?: { name?: string } } };
  if (type === 'AssignmentExpression') {
    return left;
  }
  if (type === 'UpdateExpression' || operator === 'delete') {
    return argument;
  }
  if (type !== 'CallExpression' || !callee?.object) {
    return undefined;
  }
  if (callee.object.name === 'Object' && callee.property?.name === 'assign') {
    return (node as Node & { arguments: Node[] }).arguments[0];
  }
  return /^(set|add|delete|clear|push|pop|shift|unshift|splice|sort|reverse|fill)$/.test(callee.property?.name ?? '') ? callee.object : undefined;
}

/** Whether it is state, or a property of it. A call on the way makes a copy, and ends the search. */
function ofState(node: Node | undefined): boolean {
  let at = node as (Node & { name?: string; object?: Node }) | undefined;
  while (at?.type === 'MemberExpression') {
    at = at.object;
  }
  return at?.type === 'Identifier' && at.name === 'state';
}

/** The data and what changes it. */
const WRITERS = ['state.js', 'store.js'];

const files = (readdirSync(DIR, { recursive: true }) as string[]).filter((f) => f.endsWith('.js')).sort();
const code = new Map(files.map((file) => {
  const text = readFileSync(new URL(file, DIR), 'utf8');
  const line = (at: number): number => text.slice(0, at).split('\n').length;
  const writes = nodes(parseAst(text) as unknown as Node)
    .filter((n) => ofState(written(n)))
    .map((n) => 'line ' + String(line(n.start)));
  return [file, { writes }] as const;
}));

describe('dashboard redraws', () => {
  it('reach whoever draws the part, in the order they registered, and nobody is fine', async () => {
    const { onRedraw, redraw } = await import(new URL('state.js', DIR).href) as {
      onRedraw: (part: string, fn: (value: string) => void) => void;
      redraw: (part: string, value: string) => void;
    };
    const seen: string[] = [];
    redraw('nobody', 'a');
    onRedraw('foot', (value) => seen.push('first ' + value));
    onRedraw('foot', (value) => seen.push('second ' + value));
    redraw('foot', 'b');
    expect(seen).toEqual(['first b', 'second b']);
  });
});

describe('dashboard modules', () => {
  it.each(files.filter((f) => !WRITERS.includes(f)))('%s changes no shared data itself: store.js does', (file) => {
    expect(code.get(file)?.writes).toEqual([]);
  });
});
