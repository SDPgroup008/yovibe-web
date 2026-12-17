/** @jest-environment node */
const path = require('node:path');
const fingerprintPath = path.join(path.dirname(require.resolve('@expo/fingerprint')), 'utils', 'Path.js');
const { isIgnoredPath } = require(fingerprintPath);

test('Expo fingerprint ignores dependencies and preserves negated patterns', () => {
  expect(isIgnoredPath('node_modules/example/index.js', ['**/node_modules/**'])).toBe(true);
  expect(isIgnoredPath('src/index.ts', ['**/node_modules/**'])).toBe(false);
  expect(isIgnoredPath('.git/config', ['.git/**'])).toBe(true);
  expect(isIgnoredPath('src/file.tmp', ['**/*.tmp', '!src/keep.tmp'])).toBe(true);
  expect(isIgnoredPath('src/keep.tmp', ['**/*.tmp', '!src/keep.tmp'])).toBe(false);
});
