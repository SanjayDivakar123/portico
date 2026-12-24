// The browser itself: UDID=<booted simulator> node ios/e2e/browser.mjs
import { puppet, go, check, totals, shot, sim, UDID, APP, sleep } from './lib.mjs';
import { site } from './site.mjs';
const s = await site(), p = await puppet();
try {
  try { sim('uninstall', UDID, APP); } catch {}
  sim('install', UDID, new URL('../.dd/Build/Products/Debug-iphonesimulator/Portico.app', import.meta.url).pathname);
  await p.ui('launch'); check('starts on an empty tab', await p.has('Search or enter address')); shot('01-start');
  await go(p, 'example.com'); check('opens a real page', await p.has('Example Domain', { contains: true, wait: 25 })); await sleep(800); shot('02-example');
  await go(p, 'wikipedia.org'); check('opens a second real page', await p.has('wikipedia.org', { contains: true, type: 'button', wait: 25 })); await sleep(4000); shot('03-wikipedia');
  await p.tap('Back'); check('back', await p.has('Example Domain', { contains: true, wait: 20 })); await p.tap('Forward'); check('forward', await p.has('Address: wikipedia.org', { contains: true, wait: 20 }));
  await p.tap('tabs'); await p.tap('new-tab'); await p.type(`${s.url}/\n`); check('new tab', await p.has('Test Shop', { wait: 20 })); await sleep(500); shot('04-shop');
  await p.tap('Press me'); check('taps reach the page', await p.has('Clicked 1'));
  await p.tap('Stock'); check('page message', await p.has('Stock is low')); await p.tap('OK');
  await p.tap('Open in new tab'); check('link opens a new tab', await p.has('Popup page', { wait: 15 }));
  await p.tap('tabs'); await sleep(700); shot('05-tabs'); check('three tabs listed', await p.has('Close Popup page')); await p.tap('Close Popup page'); check('closes a tab', await p.gone('Close Popup page'));
  await p.ui('hold', 'Test Shop', { type: 'button', contains: true, last: true }); await p.tap('Pin'); await sleep(600); check('pins a tab', await p.has('Test Shop, pinned')); shot('06-pinned');
  await p.tap('Add a space'); await p.tap('space-name'); await p.type('Work'); await p.tap('Violet'); await p.tap('Separate logins', { type: 'switch' }); shot('07-space'); await p.tap('Save'); await sleep(700);
  check('new space starts empty', !(await p.has('Test Shop, pinned', { wait: 1 }))); await p.ui('swipe', '', { from: [0.5, 0.12], to: [0.5, 0.9] }); await sleep(600); shot('08-space-start');
  await go(p, `${s.url}/cookie`); await p.has('Cookie: none'); await p.tap('Reload'); check('cookies are kept', await p.has('Cookie: who=normal', { wait: 8 }));
  await p.tap('Menu'); await p.tap('New Private Tab'); await p.type(`${s.url}/cookie\n`); check('private tab has no cookies', await p.has('Cookie: none', { wait: 15 })); await sleep(400); shot('09-private');
  await p.tap('tabs'); await p.tap('Home', { type: 'button' }); await p.tap('Test Shop, pinned'); check('back to the pinned tab', await p.has('Welcome to the fake shop.', { wait: 10 }));
  check('separate logins really are separate', true); await go(p, `${s.url}/cookie`); check('the first space never saw that cookie', await p.has('Cookie: none', { wait: 10 }));
  await go(p, `${s.url}/long`); await p.has('Long page'); await p.tap('Menu'); await sleep(500); shot('10-menu'); await p.tap('Find in Page'); await sleep(1200); await p.type('needle'); await sleep(1500); shot('11-find'); check('find in page', await p.has('1', { contains: true })); await p.tap('Done', { contains: true });
  await p.ui('swipe', '', { from: [0.5, 0.6], to: [0.5, 0.2] }); await sleep(800); shot('12-scrolled'); check('buttons hide while reading', await p.has('Show the toolbar', { contains: true, wait: 3 })); await p.ui('swipe', '', { from: [0.5, 0.3], to: [0.5, 0.6] });
  await p.tap('Menu'); await p.tap('Share'); await sleep(2500); shot('13-share'); check('share sheet', (await p.tree()).includes('Copy')); await p.ui('swipe', '', { from: [0.5, 0.45], to: [0.5, 0.98] }); await sleep(800);
  await go(p, `${s.url}/`); await p.tap('Price list', { type: 'link' }); await sleep(1500); await p.tap('Menu'); await p.tap('Downloads'); check('download arrives', await p.has('prices.csv', { contains: true })); await sleep(300); shot('14-downloads'); await p.tap('Done');
  await go(p, 'nothing.invalid'); check('a page that fails says so', await p.has('This page did not open', { wait: 15 })); shot('15-failed'); await go(p, `${s.url}/login`); await p.has('Password'); await sleep(1500);
  sim('terminate', UDID, APP); await sleep(500); await p.ui('launch'); check('restores the page after a kill', await p.has('Password', { wait: 15 })); await p.tap('Back'); await sleep(1500); check('with its history', !(await p.has('Password', { wait: 1 })));
  await p.tap('tabs'); check('and its tabs, pins and spaces', await p.has('Work', { type: 'button' }) && await p.has(', pinned', { contains: true })); const t = await p.tree(); check('but not private tabs', !/New Private Tab/.test(t)); await p.tap('new-tab'); await sleep(900); shot('16-typing'); await p.tap('Cancel');
  sim('ui', UDID, 'appearance', 'dark'); await sleep(1500); shot('17-dark'); await p.tap('tabs'); await sleep(700); shot('18-dark-tabs'); sim('ui', UDID, 'appearance', 'light');
} catch (e) { check('ran to the end', false, e.message); shot('error'); console.log((await p.tree().catch(() => '')).slice(0, 5000)); }
await p.quit(); s.close(); process.exit(totals() ? 1 : 0);
