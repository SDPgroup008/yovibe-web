const { requireUser, json } = require('../shared/supabaseAdmin');
const { validate } = require('./admin-pricing-settings');
const { loadPlatformPricing, normaliseSettings } = require('../shared/platformPricing');

exports.handler = async (event) => {
  if (!['GET', 'POST'].includes(event.httpMethod)) return json(405, { error: 'Method not allowed' });
  try {
    const { admin, authUser, profile } = await requireUser(event);
    if (String(profile?.user_type || '').toLowerCase() !== 'admin') return json(403, { error: 'Admin access required' });
    const body = event.httpMethod === 'POST' ? JSON.parse(event.body || '{}') : {};
    const slug = String(body.eventId || event.queryStringParameters?.eventId || '').trim();
    if (!slug) return json(400, { error: 'Event is required' });
    const { data: found, error: eventError } = await admin.from('events').select('slug').eq('slug', slug).maybeSingle();
    if (eventError) throw eventError;
    if (!found) return json(404, { error: 'Event not found' });
    if (event.httpMethod === 'POST') {
      const settings = body.useGlobal === true ? null : validate(body);
      const { error } = await admin.rpc('set_event_platform_pricing', { p_slug: slug, p_settings: settings, p_actor: authUser.id });
      if (error) throw error;
    }
    const { data, error } = await admin.from('event_platform_pricing').select('*').eq('event_slug', slug).maybeSingle();
    if (error) throw error;
    return json(200, { useGlobal: !data, settings: data ? normaliseSettings(data) : await loadPlatformPricing(admin) });
  } catch (error) {
    return json(error.statusCode || 500, { error: error.message || 'Unable to manage event pricing' });
  }
};
