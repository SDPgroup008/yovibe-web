/** @jest-environment node */
const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('patched deployment and test tools preserve their archive and matching APIs', () => {
  const result = execFileSync(process.execPath, ['scripts/verify-dependency-tooling.js'], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8', timeout: 60000,
  });
  expect(result).toContain('archive compatibility passed');
}, 65000);

test('the existing source alias resolves in the test runner', () => {
  expect(require.resolve('@/utils/cache')).toBe(require.resolve('../src/utils/cache'));
});
