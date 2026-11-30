const { loadPlatformPricing } = require('../netlify/shared/platformPricing');

function client(override, global) {
  return { from: name => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: name === 'event_platform_pricing' ? override : global, error: null }) }) }) }) };
}

test('event pricing overrides global pricing', async () => {
  const result = await loadPlatformPricing(client({ commission_percent: 8, service_fee_enabled: true, uganda_service_fee_mode: 'tiered' }, { commission_percent: 10 }), 'event');
  expect(result).toMatchObject({ commissionPercent: 8, serviceFeeEnabled: true, ugandaServiceFeeMode: 'tiered' });
});

test('events without an override use global pricing', async () => {
  const result = await loadPlatformPricing(client(null, { commission_percent: 12, service_fee_enabled: false }), 'event');
  expect(result).toMatchObject({ commissionPercent: 12, serviceFeeEnabled: false });
});
