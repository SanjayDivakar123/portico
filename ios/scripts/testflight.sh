#!/bin/bash
# Builds Portico for iPhone and sends it to TestFlight, for internal testers only. Never submits for review.
#
#   scripts/testflight.sh check     Release build without signing. Needs no account.
#   scripts/testflight.sh ipa       check + register the bundle id if missing + a signed .ipa in build/
#   scripts/testflight.sh upload    ipa + upload + add the build to an internal group
#
# ipa and upload read an App Store Connect API key (Admin role) from the environment:
#   ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH
# The archive is unsigned and Apple signs it during the export (cloud signing), so no certificate or keychain
# on this Mac is used or changed. Apple does not let an API key create the app record: see README.md.
set -euo pipefail
cd "$(dirname "$0")/.."
STEP="${1:-check}"; NUMBER="${BUILD_NUMBER:-$(date -u +%Y%m%d%H%M)}"; OUT="$PWD/build"; ID=io.github.sanjaydivakar123.portico.ios
case "$STEP" in check|ipa|upload) ;; *) echo "Use check, ipa or upload."; exit 2;; esac
if [ "$STEP" != check ]; then : "${ASC_KEY_ID:?}" "${ASC_ISSUER_ID:?}" "${ASC_KEY_PATH:?}"; ASC_KEY_PATH="${ASC_KEY_PATH/#\~/$HOME}"; export ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_PATH; fi

if [ "$STEP" = upload ]; then node scripts/asc.mjs app "$ID"; fi
if [ "$STEP" != check ]; then TEAM="$(node scripts/asc.mjs bundle "$ID")"; fi

rm -rf "$OUT"; mkdir -p "$OUT"
xcodegen generate --quiet
xcodebuild archive -project Portico.xcodeproj -scheme Portico -configuration Release -destination 'generic/platform=iOS' \
  -archivePath "$OUT/Portico.xcarchive" -derivedDataPath "${DERIVED:-.dd}" CURRENT_PROJECT_VERSION="$NUMBER" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= -quiet
echo "Archive made, build $NUMBER (unsigned)."
[ "$STEP" = check ] && exit 0

cat > "$OUT/export.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>export</string>
  <key>teamID</key><string>$TEAM</string>
  <key>signingStyle</key><string>automatic</string>
  <key>testFlightInternalTestingOnly</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
P
xcodebuild -exportArchive -archivePath "$OUT/Portico.xcarchive" -exportPath "$OUT/export" -exportOptionsPlist "$OUT/export.plist" \
  -allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID"
echo "Signed: build/export/Portico.ipa"
[ "$STEP" = ipa ] && exit 0

xcrun altool --upload-app -f "$OUT/export/Portico.ipa" -t ios --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID" --p8-file-path "$ASC_KEY_PATH"
node scripts/asc.mjs testflight "$ID" "$NUMBER"
