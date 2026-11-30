const { getAdminClient, json } = require('../shared/supabaseAdmin');
const { ticketQuote, invalid } = require('../shared/marketPayments');
const { loadPlatformPricing, priceTicketQuote } = require('../shared/platformPricing');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  try {
    const body = JSON.parse(event.body || '{}');
    const eventSlug = String(body.eventSlug || '').trim();
    const ticketType = String(body.ticketType || '').trim();
    const quantity = Number(body.quantity);
    if (!eventSlug || !ticketType || !Number.isSafeInteger(quantity) || quantity < 1) {
      throw invalid('A valid event, ticket type, and quantity are required', 400);
    }
    const admin = getAdminClient();
    const { data: eventRow, error } = await admin.from('events').select('*')
      .eq('slug', eventSlug).eq('is_deleted', false).maybeSingle();
    if (error) throw error;
    if (!eventRow || eventRow.event_status === 'cancelled') throw invalid('Event unavailable', 404);
    const settings = await loadPlatformPricing(admin, eventRow.slug);
    const quote = priceTicketQuote(ticketQuote(eventRow, ticketType, quantity), eventRow, quantity, settings);
    return json(200, {
      currency: eventRow.currency || 'UGX',
      countryCode: eventRow.country_code || 'UG',
      listedTicketAmount: quote.unitPrice,
      ticketAmount: quote.faceAmount,
      lateFee: Number(quote.faceAmount) - Number(quote.unitPrice) * (quantity / quote.tableSize),
      customerServiceFee: quote.customerServiceFee,
      totalCharge: quote.chargedAmount,
      serviceFeeEnabled: settings.serviceFeeEnabled,
      commissionPercent: quote.commissionPercent,
    });
  } catch (error) {
    return json(error.statusCode || 500, { error: error.message || 'Unable to quote checkout' });
  }
};
