import { html } from '/lib/preact.js';
const P = {
  back: 'M10 3.5 5.5 8l4.5 4.5', forward: 'M6 3.5 10.5 8 6 12.5', reload: 'M12.8 8a4.8 4.8 0 1 1-1.5-3.5M12.9 2.6v2.6h-2.6', x: 'M4.5 4.5l7 7M11.5 4.5l-7 7', plus: 'M8 3.5v9M3.5 8h9',
  sidebar: 'M2.5 4.5a1.5 1.5 0 0 1 1.5-1.5h8a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5zM6.2 3v10', search: 'M7.2 11.4a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4zM10.4 10.4 13.3 13.3',
  key: 'M9.9 9.2a3.2 3.2 0 1 0-3.1-2.4L3 10.6V13h2.4v-1.6H7v-1.5l.6-.6a3.2 3.2 0 0 0 2.3-.1zM10.7 5.4h.01', card: 'M2.5 5A1.5 1.5 0 0 1 4 3.5h8A1.5 1.5 0 0 1 13.5 5v6a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 11zM2.5 6.7h11M5 10h2',
  gear: 'M3 4.8h5M11.5 4.8H13M3 11.2h1.5M8 11.2h5M9.8 3.1a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4zM6.2 9.5a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z', tasks: 'M3 4.4l1 1 1.8-2M3 10.9l1 1 1.8-2M8.3 4.6H13M8.3 11.1H13',
  globe: 'M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM2.7 8h10.6M8 2.5c1.6 1.5 2.3 3.4 2.3 5.5S9.600 12 8 13.500C6.400 12 5.700 10.100 5.700 8S6.400 4 8 2.500z', split: 'M2.500 4.500A1.500 1.500 0 0 1 4 3h8a1.500 1.500 0 0 1 1.500 1.500v7A1.500 1.500 0 0 1 12 13H4a1.500 1.500 0 0 1-1.500-1.500zM8 3v10',
  sound: 'M3 6.500v3h2L8 12V4L5 6.500zM10.500 6a2.800 2.800 0 0 1 0 4', mute: 'M3 6.500v3h2L8 12V4L5 6.500zM10.500 6.500l3 3M13.500 6.500l-3 3', down: 'M8 3v7M5 7.300 8 10.300l3-3M3.500 13h9', check: 'M3.500 8.500 6.500 11.500 12.500 4.800', history: 'M8 5v3.200l2 1.200M8 13.500a5.500 5.500 0 1 0 0-11 5.500 5.500 0 0 0 0 11z',
  command: 'M4 5.500 6.500 8 4 10.500M8 11h4', agent: 'M3.500 3l3.700 9.500 1.500-4 4-1.500z', lock: 'M4.500 7.500h7v5.500h-7zM6 7.500V5.300a2 2 0 0 1 4 0v2.200', up: 'M4 10l4-4 4 4', dn: 'M4 6l4 4 4-4', send: 'M8 13V3.500M4 7.300 8 3.300l4 4', alert: 'M8 2.800 14 13H2zM8 6.800v2.900M8 11.300h.01', link: 'M6.700 9.300l2.600-2.600M7.300 4.800l1.200-1.200a2.700 2.700 0 0 1 3.900 3.900l-1.200 1.200M8.700 11.200l-1.200 1.200a2.700 2.700 0 0 1-3.900-3.900l1.200-1.200',
};
export const Icon = ({ n, s = 16 }) => html`<svg class="i" width=${s} height=${s} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=${P[n]} /></svg>`;
export const Fav = ({ t, s = 16 }) => (t.favicon ? html`<img class="fav" src=${t.favicon} width=${s} height=${s} alt="" />` : html`<span class="fav none"><${Icon} n="globe" s=${s} /></span>`);
export const host = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };
export const call = (name, ...a) => window.portico.call(name, ...a);
export const quiet = (name, ...a) => call(name, ...a).catch(() => {});
