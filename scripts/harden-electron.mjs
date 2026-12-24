// Signs a copy of the development Electron the way a release is signed, to run the end-to-end checks under the hardened runtime.
// Usage: node scripts/harden-electron.mjs <copy of Electron.app>, then PORTICO_ELECTRON=<copy>/Contents/MacOS/Electron test/e2e/all.sh
import { sign } from '@electron/osx-sign'; import path from 'node:path';
const app = path.resolve(process.argv[2]), { PORTICO_SIGN_IDENTITY: identity, PORTICO_SIGN_KEYCHAIN: keychain } = process.env;
await sign({ app, identity, keychain, identityValidation: false, platform: 'darwin', type: 'distribution', preAutoEntitlements: false, preEmbedProvisioningProfile: false, optionsForFile: (f) => ({ hardenedRuntime: true, entitlements: path.resolve(f === app ? 'build/entitlements.plist' : 'build/entitlements-helper.plist') }) });
