# Dependency advisory reviews

Run `npm run security:audit` after installing dependencies. It queries the npm advisory registry for both the complete lockfile and production dependencies. It reports every matched advisory and fails for new or changed findings, production high/critical findings, critical findings anywhere, and expired reviews.

There are currently no accepted advisory exceptions. `dependency-exceptions.json` has an empty package list, so any new advisory fails the audit gate. Use `npm run security:audit -- --inventory` to inspect findings if an upstream advisory is added. Any future exception must record exact advisory IDs, versions, paths, scope, justification and a review deadline.

Jest is upgraded to 30.5.2. The Expo 57 and React Native 0.86 presets use matching Jest 30 helpers through explicit version overrides. Coverage filtering uses test-exclude 8. Glob 14.0.9 and minimatch 11.0.13 replace vulnerable matching dependencies. Older safe minimatch 3 consumers retain their existing API. Expo resolves the existing source alias through tsconfig.json, and Jest has the equivalent moduleNameMapper. The redundant Babel alias plugin is removed.

Tar is upgraded to 8.1.9. Netlify edge bundling uses its supported promise/file API. node-pre-gyp 2.0.3 still expects the older Node stream and callback interfaces. The postinstall script copies a small adapter into that tool and redirects its three archive imports. All archive parsing and extraction checks remain in tar 8. The adapter waits for extraction before completing and propagates errors. The patch is idempotent, checks the installed tool version and expected imports, and skips production installs where the development tool is absent. Reassess and remove it when upstream supports tar 8. Installs using --ignore-scripts must run `node scripts/patch-native-package-tool.js` before using the tooling.

The compatibility test exercises matching, coverage filtering, pre-gyp native lookup and package creation, Node stream extraction, failure handling, and Netlify function packaging. CI is configured to run the checks on Node 24 on Windows and Linux. These overrides and adapters should be reviewed when updating Expo, React Native, Jest or Netlify tooling.

The supported Metro web bundle contained no `crypto-browserify` or `elliptic` modules in its source map. The unused legacy webpack fallback and direct polyfill dependency were removed. Server code continues to use Node's native crypto module.

The Jest setup uses Node's real web APIs for this web/server test suite. This avoids Expo 57's lazy native imports during Jest 30's inspection between modules, and keeps Response Buffer bodies readable in ticket-rendering tests. The Expo import registry is resolved during setup. Global cleanup retains the Jest 29 behavior so shared Node constructors are preserved across test environments. The Expo preset's mocks, tests and assertions remain enabled.
