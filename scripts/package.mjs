// Builds dist/Portico.app. By default it is ad-hoc signed: it opens on this Mac, others will warn.
// For a release set PORTICO_SIGN_IDENTITY (and PORTICO_SIGN_KEYCHAIN if it is not in the default one). To notarize as well,
// set ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID (an App Store Connect API key).
import { packager } from '@electron/packager'; import { flipFuses, FuseVersion, FuseV1Options as F } from '@electron/fuses';
import { sign } from '@electron/osx-sign'; import { BUNDLE_ID } from '../src/core/release.js';
import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..'); process.chdir(root);
const [out] = await packager({ dir: root, name: 'Portico', platform: 'darwin', arch: process.arch, out: 'dist/tmp', overwrite: true, asar: true, prune: true, quiet: true,
  appBundleId: BUNDLE_ID, appCategoryType: 'public.app-category.productivity', icon: 'build/icon.icns', extraResource: ['connector'],
  ignore: [/^\/(test|dist|docs|scripts|build|connector)($|\/)/, /^\/\.git/, /^\/(README|CHANGELOG)/],
  protocols: [{ name: 'Web address', schemes: ['http', 'https'] }],
  usageDescription: { Camera: 'A website you allowed wants to use the camera.', Microphone: 'A website you allowed wants to use the microphone.' },
  extendInfo: { NSLocalNetworkUsageDescription: 'Opens pages on your network and lets agents you pair connect from other computers.', NSLocationUsageDescription: 'A website you allowed wants to know your location.' } });
const app = path.join(out, 'Portico.app'), dest = 'dist/Portico.app';
await flipFuses(app, { version: FuseVersion.V1, resetAdHocDarwinSignature: true, [F.RunAsNode]: false, [F.EnableNodeOptionsEnvironmentVariable]: false, [F.EnableNodeCliInspectArguments]: false,
  [F.EnableEmbeddedAsarIntegrityValidation]: true, [F.OnlyLoadAppFromAsar]: true, [F.GrantFileProtocolExtraPrivileges]: false });
fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(app, dest); fs.rmSync('dist/tmp', { recursive: true, force: true });
const { PORTICO_SIGN_IDENTITY: identity, PORTICO_SIGN_KEYCHAIN: keychain, ASC_KEY_PATH, ASC_KEY_ID, ASC_ISSUER_ID } = process.env, run = (c, ...a) => execFileSync(c, a, { stdio: 'inherit' });
if (identity) {
  const main = path.resolve('build/entitlements.plist'), helper = path.resolve('build/entitlements-helper.plist');
  await sign({ app: path.resolve(dest), identity, keychain, identityValidation: false, platform: 'darwin', type: 'distribution', preAutoEntitlements: false, provisioningProfile: undefined, preEmbedProvisioningProfile: false,
    optionsForFile: (f) => ({ hardenedRuntime: true, entitlements: f === path.resolve(dest) ? main : helper }) });
  if (ASC_KEY_ID) {
    const zip = 'dist/notarize.zip'; run('ditto', '-c', '-k', '--keepParent', dest, zip);
    run('xcrun', 'notarytool', 'submit', zip, '--key', ASC_KEY_PATH.replace(/^~/, process.env.HOME), '--key-id', ASC_KEY_ID, '--issuer', ASC_ISSUER_ID, '--wait'); fs.rmSync(zip); run('xcrun', 'stapler', 'staple', dest); run('spctl', '-a', '-vv', '--type', 'execute', dest);
  }
} else run('codesign', '--force', '--deep', '--sign', '-', dest);
run('codesign', '--verify', '--deep', '--strict', dest);
console.log(path.resolve(dest));
