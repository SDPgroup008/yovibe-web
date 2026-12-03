const { eligibleWalletCountries } = require('../src/config/countries');

test('only wallet countries with events are offered, once each', () => {
  expect(eligibleWalletCountries(['UG', 'UG', 'KE', 'BF', 'TZ'])).toEqual(['KE', 'UG']);
  expect(eligibleWalletCountries([])).toEqual([]);
  expect(eligibleWalletCountries(['CI', 'CD'])).toEqual(['CI', 'CD']);
});
