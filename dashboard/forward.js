/* What the address `/` does: on to the page that was asked for. */
import { forwardTo } from './links.js';
import { lsGet } from './prefs.js';

location.replace(forwardTo(location.hash, lsGet('murmur-page')));
