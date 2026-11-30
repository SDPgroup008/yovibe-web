const { priceScale } = require('../../shared/eventMoney');
const { decimal } = require('./marketPayments');
const { toMinorUnits, fromMinorUnits } = require('./money');

const DEFAULT_SETTINGS = Object.freeze({
  commissionPercent: 10,
  serviceFeeEnabled: false,
  ugandaServiceFeeMode: 'percentage',
  serviceFeePercent: 4,
});

function normaliseSettings(row) {
  const commissionPercent = Number(row?.commission_percent ?? row?.commissionPercent);
  const serviceFeePercent = Number(row?.service_fee_percent ?? row?.serviceFeePercent);
  const ugandaServiceFeeMode = String(row?.uganda_service_fee_mode ?? row?.ugandaServiceFeeMode ?? '').toLowerCase();
  return {
    commissionPercent: Number.isInteger(commissionPercent) && commissionPercent >= 8 && commissionPercent <= 15
      ? commissionPercent : DEFAULT_SETTINGS.commissionPercent,
    serviceFeeEnabled: (row?.service_fee_enabled ?? row?.serviceFeeEnabled) === true,
    ugandaServiceFeeMode: ugandaServiceFeeMode === 'tiered' ? 'tiered' : 'percentage',
    serviceFeePercent: Number.isFinite(serviceFeePercent) && serviceFeePercent === 4
      ? serviceFeePercent : DEFAULT_SETTINGS.serviceFeePercent,
  };
}

async function loadPlatformPricing(admin, eventSlug) {
  if (eventSlug) {
    const { data, error } = await admin.from('event_platform_pricing').select('*').eq('event_slug', eventSlug).maybeSingle();
    if (error) throw error;
    if (data) return normaliseSettings(data);
  }
  const { data, error } = await admin.from('platform_pricing_settings')
    .select('commission_percent,service_fee_enabled,uganda_service_fee_mode,service_fee_percent')
    .eq('id', 'default').maybeSingle();
  if (error && error.code !== 'PGRST116') throw error;
  return normaliseSettings(data);
}

function unitsForPurchase(quantity, tableSize) {
  const qty = Number(quantity);
  const size = Number(tableSize || 1);
  if (!Number.isSafeInteger(qty) || qty < 1 || !Number.isSafeInteger(size) || size < 1 || qty % size !== 0) {
    throw Object.assign(new Error('Invalid purchase quantity'), { statusCode: 422 });
  }
  return qty / size;
}

function ugandaTieredUnits(priceUnits) {
  if (priceUnits < 5000n) return null;
  if (priceUnits < 20000n) return 500n;
  if (priceUnits < 45000n) return 1000n;
  if (priceUnits < 90000n) return 2000n;
  if (priceUnits < 150000n) return 3000n;
  return 5000n;
}

function roundPercent(units, percent) {
  return (units * BigInt(Math.round(percent * 100)) + 5000n) / 10000n;
}

function calculateCustomerServiceFee({ countryCode, currency, listedUnitPrice, quantity, tableSize, settings }) {
  const active = normaliseSettings(settings);
  const scale = priceScale(countryCode || 'UG', currency || 'UGX');
  const units = toMinorUnits(decimal(listedUnitPrice), scale === 1 ? 0 : 2);
  const purchaseUnits = unitsForPurchase(quantity, tableSize);
  if (units <= 0n || !active.serviceFeeEnabled) return 0;

  let feePerUnit;
  if (String(countryCode || 'UG').toUpperCase() === 'UG' && active.ugandaServiceFeeMode === 'tiered') {
    feePerUnit = ugandaTieredUnits(units);
    if (feePerUnit == null) feePerUnit = roundPercent(units, active.serviceFeePercent);
  } else {
    feePerUnit = roundPercent(units, active.serviceFeePercent);
  }
  return fromMinorUnits(feePerUnit * BigInt(purchaseUnits), scale === 1 ? 0 : 2);
}

function calculateCommission(faceAmount, commissionPercent, scale = 1) {
  const faceUnits = toMinorUnits(decimal(faceAmount), scale === 1 ? 0 : 2);
  const commissionUnits = roundPercent(faceUnits, commissionPercent);
  return fromMinorUnits(commissionUnits, scale === 1 ? 0 : 2);
}

function addAmounts(...values) {
  // Two decimal places cover all current pawaPay routes; zero-decimal markets
  // remain exact because their source values contain no fractional units.
  return fromMinorUnits(values.reduce((sum, value) => sum + toMinorUnits(decimal(value), 2), 0n), 2);
}

function priceTicketQuote(ticketQuote, event, quantity, settings) {
  const marketScale = priceScale(event.country_code || 'UG', event.currency || 'UGX');
  const serviceFee = calculateCustomerServiceFee({
    countryCode: event.country_code,
    currency: event.currency,
    listedUnitPrice: ticketQuote.unitPrice,
    quantity,
    tableSize: ticketQuote.tableSize,
    settings,
  });
  const faceAmount = Number(ticketQuote.amount);
  const chargeAmount = addAmounts(faceAmount, serviceFee);
  const commissionRate = normaliseSettings(settings).commissionPercent;
  return {
    ...ticketQuote,
    // amount is the provider charge; faceAmount remains the organiser-facing
    // ticket value and is the only amount used for organiser payout.
    amount: chargeAmount,
    faceAmount,
    customerServiceFee: serviceFee,
    chargedAmount: chargeAmount,
    commissionPercent: commissionRate,
    commissionRate: commissionRate / 100,
    appCommission: calculateCommission(faceAmount, commissionRate, marketScale),
  };
}

module.exports = {
  DEFAULT_SETTINGS,
  normaliseSettings,
  loadPlatformPricing,
  unitsForPurchase,
  calculateCustomerServiceFee,
  calculateCommission,
  addAmounts,
  priceTicketQuote,
};
