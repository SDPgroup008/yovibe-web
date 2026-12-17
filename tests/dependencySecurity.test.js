const { collectFindings, evaluateFindings } = require('../scripts/audit-dependencies');

const advisory = { source: 123, url: 'https://example.com/advisory', range: '<2.0.0', severity: 'moderate' };
const node = 'node_modules/example';
const report = { vulnerabilities: { example: { via: [advisory], nodes: [node] } } };
const empty = { vulnerabilities: {} };
const packages = { [node]: { version: '1.0.0' } };

test('tracks exact versions, paths and production scope', () => {
  const [finding] = collectFindings(report, report, packages);
  expect(finding).toMatchObject({ name: 'example', source: 123, path: node, version: '1.0.0', scope: 'production' });
  expect(collectFindings(report, empty, packages)[0].scope).toBe('development');
  expect(() => collectFindings(report, empty, { [node]: { version: '2.0.0' } })).toThrow(/No matching/);
});

test('rejects new, expired and production high findings', () => {
  const [finding] = collectFindings(report, report, packages);
  const policy = { reviewBy: '2027-01-16', packages: { example: {
    reason: 'Reviewed', mitigation: 'Restricted input', advisories: [{ ...advisory, instances: [finding] }],
  } } };
  expect(evaluateFindings([finding], policy, new Date('2026-12-17'))).toEqual([]);
  expect(evaluateFindings([{ ...finding, version: '1.0.1' }], policy, new Date('2026-12-17'))[0]).toMatch(/Unreviewed/);
  expect(evaluateFindings([finding], policy, new Date('2027-01-17'))[0]).toMatch(/Expired/);
  expect(evaluateFindings([{ ...finding, severity: 'high' }], policy, new Date('2026-12-17'))[0]).toMatch(/Unacceptable high/);
});

test('fails closed on malformed reports and missing lock entries', () => {
  expect(() => collectFindings({}, empty, packages)).toThrow();
  expect(() => collectFindings(report, empty, {})).toThrow();
});
