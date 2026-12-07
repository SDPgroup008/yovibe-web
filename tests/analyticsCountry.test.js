const { _aggregateVisitorAnalytics } = require('../netlify/functions/analytics-admin');

test('counts each identified visitor in their latest country and retains unknowns', () => {
  const range = { start: new Date('2026-12-01T21:00:00Z'), end: new Date('2026-12-02T21:00:00Z') };
  const rows = [
    { id: '1', canonical_visitor_key: 'guest:a', start_time: '2026-12-02T01:00:00Z', country_code: 'UG', city: 'Kampala' },
    { id: '2', canonical_visitor_key: 'guest:a', start_time: '2026-12-02T02:00:00Z', country_code: 'KE', city: 'Nairobi' },
    { id: '3', canonical_visitor_key: 'account:b', start_time: '2026-12-02T03:00:00Z', country_code: null },
    { id: '4', canonical_visitor_key: null, start_time: '2026-12-02T03:00:00Z', country_code: 'UG' },
  ];
  const firstSeen = new Map([['guest:a', '2026-12-02T01:00:00Z'], ['account:b', '2026-12-01T00:00:00Z']]);
  const result = _aggregateVisitorAnalytics('day', rows, firstSeen, range);
  expect(result.countries).toEqual(expect.arrayContaining([{ countryCode: 'KE', visitors: 1, cities: [{ city: 'Nairobi', visitors: 1 }] }, { countryCode: null, visitors: 1, cities: [{ city: null, visitors: 1 }] }]));
  expect(result.countries).toHaveLength(2);
  expect(result.totals.uniqueVisitors).toBe(2);
  expect(result.totals.unidentifiedSessions).toBe(1);
});

test('city counts reconcile with the country including historical unknown cities', () => {
  const range = { start: new Date('2026-12-01T21:00:00Z'), end: new Date('2026-12-02T21:00:00Z') };
  const rows = ['Kampala', 'kampala', null].map((city, i) => ({ id: String(i), canonical_visitor_key: `guest:${i}`, start_time: '2026-12-02T02:00:00Z', country_code: 'UG', city }));
  const result = _aggregateVisitorAnalytics('day', rows, new Map(rows.map(row => [row.canonical_visitor_key, row.start_time])), range);
  expect(result.countries[0]).toEqual({ countryCode: 'UG', visitors: 3, cities: [{ city: 'Kampala', visitors: 2 }, { city: null, visitors: 1 }] });
});

test('aggregates more than 1000 unique visitors without losing city counts', () => {
  const range = { start: new Date('2026-12-01T21:00:00Z'), end: new Date('2026-12-02T21:00:00Z') };
  const rows = Array.from({ length: 1001 }, (_, i) => ({ id: String(i), canonical_visitor_key: `guest:${i}`, start_time: '2026-12-02T02:00:00Z', country_code: 'UG', city: i % 2 ? 'Jinja' : 'Kampala' }));
  const result = _aggregateVisitorAnalytics('day', rows, new Map(rows.map(row => [row.canonical_visitor_key, row.start_time])), range);
  expect(result.countries[0].visitors).toBe(1001);
  expect(result.countries[0].cities.reduce((sum, city) => sum + city.visitors, 0)).toBe(1001);
});
