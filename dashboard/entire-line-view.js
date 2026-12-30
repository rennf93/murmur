/* The quiet line in a commit's window and on a session's page. */
import { h } from './dom.js';
import { keptReviews, lineSays, reviewsFor } from './entire-line.js';
import { ago } from './format.js';
import { review } from './links.js';

/** The line for a commit's branch or a session; null when the kept list has neither. */
export function entireLine(of) {
  const kept = keptReviews();
  const says = lineSays(reviewsFor(kept?.rows ?? [], of));
  if (!says) return null;
  const { owner, repo, number } = says.review;
  const link = h('a', { class: 'lk', href: review(owner, repo, number), tip: 'As Entire said ' + ago(kept.at) }, says.text);
  return h('p', { class: 'en-kept muted' }, 'Entire: ', link,
    says.more ? ' ' + says.more : null);
}
