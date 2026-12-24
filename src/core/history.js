// What the History page shows and deletes. Pure functions over the browser's list: one entry per address, { url, title, n, t }, t = latest visit.
const HOUR = 3600_000, pad = (n) => String(n).padStart(2, '0');
const readable = (u) => { if (!u.includes('%')) return u; try { return decodeURI(u); } catch { return u; } };

/** The local calendar day, as text that sorts. Built from the calendar, not from 24 hours, so clock changes do not matter. */
export const dayKey = (t) => { if (!(t > 0)) return ''; const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export function dayLabel(key, now = Date.now(), locale = undefined) {
  if (!key) return 'Earlier'; const n = new Date(now); if (key >= dayKey(now)) return 'Today'; // a clock that was ahead for a while
  if (key === dayKey(new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1, 12).getTime())) return 'Yesterday';
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12).toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric', ...(y === n.getFullYear() ? {} : { year: 'numeric' }) });
}

/** Every word has to be in the title or the address. */
export function find(items, q = '') {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean); if (!words.length) return items;
  return items.filter((h) => { const s = `${h.title ?? ''}\n${h.url}\n${readable(h.url)}`.toLowerCase(); return words.every((w) => s.includes(w)); });
}

/** The first `limit` hits by day, newest first. `count` is how many there are in that day altogether. */
export function page(items, { q = '', limit = 200, now = Date.now(), locale } = {}) {
  const hits = find(items, q).slice().sort((a, b) => (b.t ?? 0) - (a.t ?? 0)), today = dayKey(now), days = new Map(); let left = limit;
  for (const h of hits) {
    let k = dayKey(h.t); if (k > today) k = today;
    let d = days.get(k); if (!d) { if (left <= 0) break; days.set(k, d = { day: k, label: dayLabel(k, now, locale), count: 0, rows: [] }); }
    d.count++; if (left-- > 0) d.rows.push({ url: h.url, title: h.title ?? '', t: h.t ?? 0 });
  }
  return { total: hits.length, more: hits.length > limit, days: [...days.values()] };
}

/** Turns a request to delete into a test for one entry. Anything unclear deletes nothing. */
export function chosen({ urls, day, range } = {}, now = Date.now()) {
  if (Array.isArray(urls)) { const s = new Set(urls); return (h) => s.has(h.url); }
  const today = dayKey(now), of = (h) => { const k = dayKey(h.t); return k > today ? today : k; };
  if (typeof day === 'string') return (h) => of(h) === day;
  if (range === 'hour') return (h) => (h.t ?? 0) >= now - HOUR; if (range === 'today') return (h) => of(h) === today; if (range === 'all') return () => true;
  return () => false;
}
