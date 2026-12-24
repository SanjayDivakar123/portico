// The few App Store Connect calls testflight.sh needs. Reads the API key from the environment and prints no part of it.
import fs from 'node:fs'; import crypto from 'node:crypto';
const { ASC_KEY_ID: kid, ASC_ISSUER_ID: iss, ASC_KEY_PATH: file } = process.env, [step, id, number] = process.argv.slice(2);
const stop = (m) => { console.error(m); process.exit(1); };
const token = () => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const t = `${part({ alg: 'ES256', kid, typ: 'JWT' })}.${part({ iss, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;
  return `${t}.${crypto.sign('sha256', Buffer.from(t), { key: fs.readFileSync(file), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
};
async function api(method, path, data) {
  const r = await fetch(`https://api.appstoreconnect.apple.com/v1${path}`, { method, headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' }, body: data && JSON.stringify({ data }) });
  const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) stop(`App Store Connect refused ${method} ${path.split('?')[0]}: ${r.status} ${j.errors?.[0]?.detail ?? ''}`);
  return j.data;
}
const app = async () => (await api('GET', `/apps?filter[bundleId]=${id}`)).find((a) => a.attributes.bundleId === id)
  ?? stop('There is no app record in App Store Connect yet, and Apple does not allow making one with an API key. See "TestFlight" in README.md.');

if (step === 'app') await app();
else if (step === 'bundle') { // prints the team id
  let b = (await api('GET', `/bundleIds?filter[identifier]=${id}`)).find((x) => x.attributes.identifier === id);
  if (!b) { b = await api('POST', '/bundleIds', { type: 'bundleIds', attributes: { identifier: id, name: 'Portico iOS', platform: 'IOS' } }); console.error(`Registered ${id}.`); }
  console.log(b.attributes.seedId);
} else if (step === 'testflight') {
  const a = await app(); let build;
  for (let i = 0; i < 60; i++) {
    build = (await api('GET', `/builds?filter[app]=${a.id}&filter[version]=${number}&limit=1`))[0]; const s = build?.attributes.processingState;
    if (s === 'VALID') break; if (s === 'FAILED' || s === 'INVALID') stop(`Apple could not process build ${number}: ${s}.`);
    await new Promise((f) => setTimeout(f, 30000)); build = null;
  }
  if (!build) stop('Apple is still processing the build. Look in TestFlight later.');
  const g = (await api('GET', `/apps/${a.id}/betaGroups?limit=50`)).find((x) => x.attributes.isInternalGroup)
    ?? await api('POST', '/betaGroups', { type: 'betaGroups', attributes: { name: 'Internal', isInternalGroup: true }, relationships: { app: { data: { type: 'apps', id: a.id } } } });
  if (!g.attributes.hasAccessToAllBuilds) await api('POST', `/betaGroups/${g.id}/relationships/builds`, [{ type: 'builds', id: build.id }]);
  console.log(`Build ${number} is in the internal group "${g.attributes.name}". Add yourself to it under TestFlight if you are not in it.`);
} else stop('Unknown step.');
