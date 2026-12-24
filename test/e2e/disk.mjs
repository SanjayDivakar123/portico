// The browser keeps working when it cannot write to its folder, or when something inside it throws.
import assert from 'node:assert/strict'; import fs from 'node:fs';
import { launch, step, finish, sleep, until, tmpdir } from './lib.mjs'; import { site } from './site.mjs';
const profile = tmpdir('disk'), shop = await site(), a = await launch(profile);
try {
  await a.open(`${shop.url}/`); await sleep(900);
  await step('a folder that cannot be written: says so, keeps running, catches up', async () => { fs.chmodSync(profile, 0o500); await a.ui('addSpace', { name: 'Later', color: 'teal', own: false }); await until(async () => /could not be saved/.test(await a.text('shell')), 'notice'); await a.shot('unsaved'); await a.open(`${shop.url}/login`); fs.chmodSync(profile, 0o700); await a.ui('addSpace', { name: 'Later 2', color: 'teal', own: false }); await until(async () => !(await a.ui('state')).unsaved, 'recovered', 20_000); assert.match(fs.readFileSync(`${profile}/session.json`, 'utf8'), /Later 2/); });
  await step('an unexpected error does not freeze it, and its text is not written down', async () => { await a.app.evaluate(() => { setTimeout(() => { throw new Error('secret-in-message'); }, 0); }); await sleep(500); assert.ok((await a.ui('state')).tabs.length >= 2); const log = fs.readFileSync(`${profile}/errors.log`, 'utf8'); assert.ok(log.includes('Error') && !log.includes('secret-in-message')); });
} finally { fs.chmodSync(profile, 0o700); await a.close().catch(() => {}); shop.close(); fs.rmSync(profile, { recursive: true, force: true }); }
finish();
