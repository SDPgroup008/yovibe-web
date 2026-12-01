const { getAdminClient } = require('../shared/supabaseAdmin');
const { limit } = require('../shared/vibeCommunity');
const { sendTransactionalEmail } = require('../shared/transactionalEmail');
const reply = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });
const escape = (value) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed' });
  try {
    const admin = getAdminClient();
    await limit(admin, event, 'vibe_venue_request', 5, 3600);
    const body = JSON.parse(event.body || '{}');
    const name = String(body.name || '').trim(), location = String(body.location || '').trim(), country = String(body.country || '').trim();
    if (name.length < 2 || name.length > 120 || location.length < 2 || location.length > 250 || country.length > 10) return reply(422, { error: 'Enter a valid venue name and location.' });
    const sent = await sendTransactionalEmail({ to: 'info@yovibe.net', subject: 'Vibe Pulse venue request', text: `Venue: ${name}\nLocation: ${location}\nCountry: ${country || 'Not specified'}`, html: `<p>Venue: ${escape(name)}</p><p>Location: ${escape(location)}</p><p>Country: ${escape(country || 'Not specified')}</p>` });
    if (!sent.ok) return reply(503, { error: 'Could not send your request. Please try again later.' });
    return reply(200, { success: true });
  } catch (error) { console.error('[VibeVenueRequest]', error.message); return reply(error.statusCode || 500, { error: error.statusCode === 429 ? error.message : 'Could not send your request. Please try again later.' }); }
};
