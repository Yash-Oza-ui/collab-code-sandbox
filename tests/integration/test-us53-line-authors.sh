#!/usr/bin/env bash
# US-53 scoped integration gate; full T1-O must additionally run against live services.
set -euo pipefail
cd "$(dirname "$0")/../../client"
npm test -- --run src/lineAttribution.test.ts
npm run build
