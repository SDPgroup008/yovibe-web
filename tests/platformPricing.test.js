const { calculateCustomerServiceFee, priceTicketQuote } = require('../netlify/shared/platformPricing');
const { installmentAmounts } = require('../shared/eventMoney');

const settings = { commissionPercent: 10, serviceFeeEnabled: true, ugandaServiceFeeMode: 'tiered', serviceFeePercent: 4 };

test('Uganda tiered service fee is per purchasable unit and excludes late fees', () => {
  expect(calculateCustomerServiceFee({ countryCode: 'UG', currency: 'UGX', listedUnitPrice: 4000, quantity: 2, settings })).toBe('320');
  expect(calculateCustomerServiceFee({ countryCode: 'UG', currency: 'UGX', listedUnitPrice: 20000, quantity: 2, settings })).toBe('2000');
  expect(calculateCustomerServiceFee({ countryCode: 'UG', currency: 'UGX', listedUnitPrice: 50000, quantity: 6, tableSize: 3, settings })).toBe('4000');
});

test('other markets receive the four percent fee and commission applies only to face value', () => {
  const quote = priceTicketQuote({ amount: '100.00', unitPrice: '100.00', tableSize: 1 }, { country_code: 'KE', currency: 'KES' }, 2, settings);
  expect(quote.customerServiceFee).toBe('8');
  expect(quote.amount).toBe('108.00');
  expect(quote.appCommission).toBe('10');
});

test('customer service fee is apportioned across installments without changing the 8% plan fee', () => {
  const rows = installmentAmounts(100000, 2, 'UG', 'UGX', 4000);
  expect(rows).toEqual([
    { amount: 50000, serviceFee: 4000, customerServiceFee: 2000, totalDue: 56000 },
    { amount: 50000, serviceFee: 4000, customerServiceFee: 2000, totalDue: 56000 },
  ]);
});
