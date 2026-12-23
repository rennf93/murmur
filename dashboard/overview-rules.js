/* What "And N more" stands for. Imports nothing, so a test can hold it. */

/** The rows shown, how many are not, and whether any of those is a message for the owner. */
export function cut(all, unseen, most) {
  const rest = all.slice(most);
  const hidden = Math.max(0, unseen);
  return { shown: all.slice(0, most), more: rest.length + hidden, toOwner: hidden > 0 || rest.some((x) => !!x.ask) };
}
