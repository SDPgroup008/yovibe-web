const { _aggregateVisitorAnalytics } = require('../netlify/functions/analytics-admin');

test('counts each identified visitor in their latest country and retains unknowns', () => {
  const range = { start: new Date('2026-12-01T21:00:00Z'), end: new Date('2026-12-02T21:00:00Z') };
  const rows = [
    { id: '1', canonical_visitor_key: 'guest:a', start_time: '2026-12-02T01:00:00Z', country_code: 'UG' },
    { id: '2', canonical_visitor_key: 'guest:a', start_time: '2026-12-02T02:00:00Z', country_code: 'KE' },
    { id: '3', canonical_visitor_key: 'account:b', start_time: '2026-12-02T03:00:00Z', country_code: null },
    { id: '4', canonical_visitor_key: null, start_time: '2026-12-02T03:00:00Z', country_code: 'UG' },
  ];
  const firstSeen = new Map([['guest:a', '2026-12-02T01:00:00Z'], ['account:b', '2026-12-01T00:00:00Z']]);
  const result = _aggregateVisitorAnalytics('day', rows, firstSeen, range);
  expect(result.countries).toEqual(expect.arrayContaining([{ countryCode: 'KE', visitors: 1 }, { countryCode: null, visitors: 1 }]));
  expect(result.countries).toHaveLength(2);
  expect(result.totals.uniqueVisitors).toBe(2);
  expect(result.totals.unidentifiedSessions).toBe(1);
});
