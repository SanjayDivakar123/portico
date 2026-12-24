// What the person does alone: saving a login after signing in, filling it, large text, and pairing over a real network address.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
import { puppet, go, check, totals, shot, sim, UDID, APP, sleep } from './lib.mjs';
import { site } from './site.mjs';
const s = await site(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portico-ios-e2e-')), env = { ...process.env, PORTICO_AGENT_DIR: path.join(dir, 'agent') };
const bio = () => { for (const k of ['pearl', 'fingerTouch']) sim('spawn', UDID, 'notifyutil', '-p', `com.apple.BiometricKit_Sim.${k}.match`); };
sim('spawn', UDID, 'notifyutil', '-s', 'com.apple.BiometricKit.enrollmentChanged', '1'); sim('spawn', UDID, 'notifyutil', '-p', 'com.apple.BiometricKit.enrollmentChanged');
const p = await puppet(), menu = async (what) => { await p.tap('Menu'); await sleep(800); await p.tap(what, { type: 'button' }); await sleep(700); };
const signIn = async (pass) => { await go(p, `${s.url}/login`); await sleep(1500); await p.tap('Email', { type: 'field' }); await p.type('ann@example.com'); await p.tap('Password', { type: 'secure' }); await p.type(`${pass}\n`); };
const sent = () => s.seen.filter((x) => x.url === '/welcome').at(-1)?.body ?? '';
try {
  try { sim('uninstall', UDID, APP); } catch {}
  sim('install', UDID, new URL('../.dd/Build/Products/Debug-iphonesimulator/Portico.app', import.meta.url).pathname);
  await p.ui('launch'); await sleep(1500);
  await signIn('first-pass-1'); check('offers to save after signing in', await p.has('Save this password?', { wait: 8 })); await sleep(500); shot('50-offer');
  await p.tap('Save'); await sleep(1500); bio(); if (await p.has('Set Up Vault', { wait: 2 })) { await p.tap('Set Up Vault'); await sleep(1500); bio(); }
  check('and the offer goes away', await p.gone('Save this password?', { wait: 8 }));
  await go(p, `${s.url}/login`); await sleep(1500); await menu('Fill a Password'); await sleep(1200); shot('51-pick'); await p.tap('ann@example.com', { contains: true, type: 'button' }); await sleep(1200); shot('52-filled');
  await p.tap('Sign in', { type: 'button' }); await sleep(1500); check('fills it for the person', /pass=first-pass-1/.test(sent()), sent()); check('no offer for what the vault filled', !(await p.has('this password?', { contains: true, wait: 2 })) && !(await p.has('Update the saved password?', { wait: 1 })));
  await signIn('second-pass-2'); check('offers to update a changed one', await p.has('Update the saved password?', { wait: 8 })); await p.tap('Not Now');
  await go(p, `${s.url}/steps`); await sleep(1500); await p.tap('Email', { type: 'field' }); await p.type('bob@example.com'); await p.tap('Next', { type: 'button' }); await sleep(600); await p.tap('Password', { type: 'secure' }); await p.type('third-pass-3'); await p.tap('Continue', { type: 'button' });
  check('two steps without a form: offers, with the name from step one', await p.has('Save this password?', { wait: 8 }) && await p.has('bob@example.com', { contains: true, wait: 2 })); await p.tap('More choices'); await sleep(500); await p.tap('Never for This Site'); await sleep(800);
  await signIn('fourth-pass-4'); check('Never means never', !(await p.has('this password?', { contains: true, wait: 4 })));

  // A real address of this computer instead of the simulator's own one.
  const net = Object.values(os.networkInterfaces()).flat().filter((x) => x.family === 'IPv4' && !x.internal), ts = net.find((x) => /^100\./.test(x.address)) ?? net.find((x) => /^(10|192\.168)\./.test(x.address));
  await menu('Agents'); await p.ui('flip', 'connect', { type: 'switch' }); await sleep(1000); await p.tap('address-picker', { contains: true }); await sleep(700); await p.tap(ts.address, { contains: true, type: 'button', last: true }); await sleep(2000);
  await p.tap('pair'); await p.tap('agent-name'); await p.type('Claude\n'); const cmd = (await p.label('pair-command')).label; check('the pairing link has the network address', cmd.includes(`${ts.address}:7831`));
  const r = spawnSync('sh', ['-c', cmd], { cwd: dir, env, encoding: 'utf8' }); check('pairs over a network address', r.status === 0, r.stderr.replaceAll(ts.address, '<address>'));
  const other = await fetch('https://127.0.0.1:7831/', { signal: AbortSignal.timeout(3000) }).then(() => 'answered', (e) => e.cause?.code ?? e.name); check('and listens on no other address', other === 'ECONNREFUSED', other);
  await p.tap('Set What It Can Use'); await sleep(700); for (const size of ['accessibility-large']) { sim('ui', UDID, 'content_size', size); await sleep(1500); shot('53-large-agent'); }
  await p.ui('at', '', { x: 0.08, y: 0.105 }); await sleep(600); await p.ui('terminate'); await p.ui('launch'); await sleep(2500); shot('54-large-page'); await p.tap('tabs'); await sleep(800); shot('55-large-tabs'); await p.tap('new-tab'); await sleep(800); shot('56-large-typing'); await p.tap('Cancel'); await sleep(800); shot('57-large-start');
  const a = await p.ui('audit', ''); console.log('     audit, start page:', a.issues.join('\n       '));
} catch (e) { check('ran to the end', false, e.message); shot('error'); console.log((await p.tree().catch(() => '')).slice(0, 5000)); }
try { sim('ui', UDID, 'content_size', 'large'); } catch {}
await p.quit(); s.close(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(totals() ? 1 : 0);
