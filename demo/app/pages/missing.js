/* An address that has no page: everything every page does, and nothing else. */
import { start } from '../frame.js';

start({ id: 'missing', refresh() {} });
