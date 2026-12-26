#!/usr/bin/env bash
# The kit's whole check, as CI and the build box run it. DATABASE_URL, when set, also runs the
# integration tests against that Postgres.
set -euo pipefail
cd "$(dirname "$0")/.."
npm ci
npm run lint
npm test
npm run build
