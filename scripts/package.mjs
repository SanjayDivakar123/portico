// Builds dist/Portico.app. Ad-hoc signed: opens on this Mac, but other Macs will warn (not notarized).
import { packager } from '@electron/packager'; import { flipFuses, FuseVersion, FuseV1Options as F } from '@electron/fuses';
import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..'); process.chdir(root);
const [out] = await packager({ dir: root, name: 'Portico', platform: 'darwin', arch: process.arch, out: 'dist/tmp', overwrite: true, asar: true, prune: true, quiet: true,
  appBundleId: 'app.portico.placeholder', appCategoryType: 'public.app-category.productivity', icon: 'build/icon.icns', extraResource: ['connector'],
  ignore: [/^\/(test|dist|docs|scripts|build|connector)($|\/)/, /^\/\.git/, /^\/(README|CHANGELOG)/],
  protocols: [{ name: 'Web address', schemes: ['http', 'https'] }],
  usageDescription: { Camera: 'A website you allowed wants to use the camera.', Microphone: 'A website you allowed wants to use the microphone.' },
  extendInfo: { NSLocalNetworkUsageDescription: 'Opens pages on your network and lets agents you pair connect from other computers.', NSLocationUsageDescription: 'A website you allowed wants to know your location.' } });
const app = path.join(out, 'Portico.app'), dest = 'dist/Portico.app';
await flipFuses(app, { version: FuseVersion.V1, resetAdHocDarwinSignature: true, [F.RunAsNode]: false, [F.EnableNodeOptionsEnvironmentVariable]: false, [F.EnableNodeCliInspectArguments]: false,
  [F.EnableEmbeddedAsarIntegrityValidation]: true, [F.OnlyLoadAppFromAsar]: true, [F.GrantFileProtocolExtraPrivileges]: false });
fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(app, dest); fs.rmSync('dist/tmp', { recursive: true, force: true });
execFileSync('codesign', ['--force', '--deep', '--sign', '-', dest], { stdio: 'inherit' });
execFileSync('codesign', ['--verify', '--deep', '--strict', dest], { stdio: 'inherit' });
console.log(path.resolve(dest));
