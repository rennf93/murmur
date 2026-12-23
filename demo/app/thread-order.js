/* Which thread of a group stands where on its Threads tab. */

/** The threads of other groups carry `asked`; the group's own stand with what grew out of them, one level deep. */
export function arrange(waiting, rows, main) {
  const byId = new Map();
  for (const t of [...waiting, ...rows]) if (t.threadId !== main && !byId.has(t.threadId)) byId.set(t.threadId, t);
  const all = [...byId.values()];
  const own = new Map(all.filter((t) => t.asked === undefined).map((t) => [t.threadId, t]));
  const rootOf = (t) => {
    const seen = new Set([t]);
    let root = t;
    for (let up = own.get(t.parent); up; up = own.get(up.parent)) {
      if (seen.has(up)) return t; // two that name each other stand alone
      seen.add(up);
      root = up;
    }
    return root;
  };
  // A family takes the place of the first of its members: a waiting one, else the newest.
  const families = new Map();
  for (const t of own.values()) {
    const root = rootOf(t);
    if (!families.has(root)) families.set(root, []);
    if (t !== root) families.get(root).push(t);
  }
  return {
    own: [...families].flatMap(([root, kids]) => [{ t: root, sub: false }, ...kids.map((t) => ({ t, sub: true }))]),
    asked: all.filter((t) => t.asked !== undefined),
  };
}
