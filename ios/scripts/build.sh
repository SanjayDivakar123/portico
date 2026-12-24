#!/bin/bash
# Builds for the simulator into .dd (delete it when you are done).
cd "$(dirname "$0")/.." && xcodegen generate -q
nice xcodebuild "${1:-build}" -project Portico.xcodeproj -scheme Portico -destination 'generic/platform=iOS Simulator' -derivedDataPath .dd ARCHS=arm64 ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO -quiet
