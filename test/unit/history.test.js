import test from 'node:test'; import assert from 'node:assert/strict';
import { dayKey, dayLabel, find, page, chosen } from '../../src/core/history.js';
const NOW = new Date(2026, 11, 24, 9, 30).getTime(), at = (d, h, m = 0, mo = 11, y = 2026) => new Date(y, mo, d, h, m).getTime();
const item = (url, title, t) => ({ url, title, n: 1, t });
const list = () => [item('https://a.example/', 'Alpha', at(24, 9)), item('https://b.example/shoes', 'Beta shop', at(24, 0, 0)), item('https://c.example/', 'Gamma', at(23, 23, 59)), item('https://d.example/%C3%A9t%C3%A9', '', at(20, 12)), item('https://e.example/', 'Epsilon', at(31, 12, 0, 11, 2025)), { url: 'https://f.example/', title: 'No date', n: 1 }];

test('days: today, yesterday, dates, another year, and entries without a date', () => {
  const p = page(list(), { now: NOW, locale: 'en-US' });
  assert.deepEqual(p.days.map((d) => [d.label, d.count]), [['Today', 2], ['Yesterday', 1], ['Sunday, December 20', 1], ['Wednesday, December 31, 2025', 1], ['Earlier', 1]]);
  assert.equal(p.total, 6); assert.equal(p.more, false); assert.deepEqual(p.days[0].rows[0], { url: 'https://a.example/', title: 'Alpha', t: at(24, 9) });
});
test('newest first whatever the order in the file, and a clock that was ahead counts as today', () => {
  const p = page([...list().reverse(), item('https://z.example/', 'Later', at(28, 8))], { now: NOW }); assert.deepEqual(p.days[0].rows.map((r) => r.title), ['Later', 'Alpha', 'Beta shop']); assert.equal(p.days.filter((d) => d.label === 'Today').length, 1);
  assert.equal(chosen({ range: 'today' }, NOW)({ url: 'x', t: at(28, 8) }), true);
});
test('yesterday is right at New Year and across clock changes', () => {
  const ny = new Date(2027, 0, 1, 0, 5).getTime(); assert.equal(dayLabel('2026-12-31', ny), 'Yesterday');
  for (const [mo, d] of [[2, 8], [2, 9], [2, 29], [2, 30], [9, 25], [9, 26], [10, 1], [10, 2]]) assert.equal(dayLabel(dayKey(at(d - 1, 0, 30, mo) || 0), at(d, 23, 30, mo)), 'Yesterday');
});
test('search: every word, title or address, any case, readable addresses', () => {
  assert.deepEqual(find(list(), 'SHOP beta').map((h) => h.title), ['Beta shop']); assert.equal(find(list(), 'shoes b.example').length, 1); assert.equal(find(list(), 'été').length, 1); assert.equal(find(list(), 'beta gamma').length, 0); assert.equal(find(list(), '  ').length, 6); assert.equal(find([item('https://x.example/%E0%A4%A', 'bad', 1)], 'bad').length, 1);
});
test('a limit cuts the rows, not the counts', () => {
  const p = page(list(), { now: NOW, limit: 1 }); assert.equal(p.more, true); assert.equal(p.total, 6); assert.deepEqual(p.days.map((d) => [d.rows.length, d.count]), [[1, 2]]);
});
test('what gets deleted: pages, a day, an hour, today, everything; nothing when unclear', () => {
  const left = (w) => list().filter((h) => !chosen(w, NOW)(h)).length;
  assert.equal(left({ urls: ['https://a.example/', 'https://nope.example/'] }), 5); assert.equal(left({ day: '2026-12-24' }), 4); assert.equal(left({ day: '' }), 5); assert.equal(left({ range: 'hour' }), 5); assert.equal(left({ range: 'today' }), 4); assert.equal(left({ range: 'all' }), 0);
  for (const w of [undefined, {}, { range: 'week' }, { day: 3 }, { urls: 'https://a.example/' }]) assert.equal(left(w), 6);
});
test('12,000 entries: a page of results and a search are quick', () => {
  const many = Array.from({ length: 12_000 }, (_, i) => item(`https://site${i % 300}.example/page/${i}?q=%20x`, `Page number ${i}`, NOW - i * 400_000)); page(many, { now: NOW });
  const t = performance.now(); assert.equal(page(many, { now: NOW }).total, 12_000); assert.equal(page(many, { q: 'number 11999', now: NOW }).total, 1); assert.ok(performance.now() - t < 400);
});
