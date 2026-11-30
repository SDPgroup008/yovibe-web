const { requireUser, json } = require('../shared/supabaseAdmin');
const { normaliseSettings } = require('../shared/platformPricing');

function isAdmin(profile) { return String(profile?.user_type || '').toLowerCase() === 'admin'; }

async function getSettings(admin) {
  const { data, error } = await admin.from('platform_pricing_settings').select('*').eq('id', 'default').maybeSingle();
  if (error && error.code !== 'PGRST116') throw error;
  return normaliseSettings(data);
}

function validate(input) {
  const commissionPercent = Number(input.commissionPercent);
  if (!Number.isInteger(commissionPercent) || commissionPercent < 8 || commissionPercent > 15) {
    throw Object.assign(new Error('Commission must be a whole percentage from 8% to 15%'), { statusCode: 400 });
  }
  if (typeof input.serviceFeeEnabled !== 'boolean') {
    throw Object.assign(new Error('Service fee enabled must be true or false'), { statusCode: 400 });
  }
  const ugandaServiceFeeMode = input.ugandaServiceFeeMode === 'tiered' ? 'tiered' : input.ugandaServiceFeeMode === 'percentage' ? 'percentage' : null;
  if (!ugandaServiceFeeMode) throw Object.assign(new Error('Invalid Uganda service-fee mode'), { statusCode: 400 });
  return { commissionPercent, serviceFeeEnabled: input.serviceFeeEnabled, ugandaServiceFeeMode, serviceFeePercent: 4 };
}

exports.handler = async (event) => {
  if (!['GET', 'POST'].includes(event.httpMethod)) return json(405, { error: 'Method not allowed' });
  try {
    const { admin, authUser, profile } = await requireUser(event);
    if (!isAdmin(profile)) return json(403, { error: 'Admin access required' });
    if (event.httpMethod === 'GET') return json(200, await getSettings(admin));
    const next = validate(JSON.parse(event.body || '{}'));
    const previous = await getSettings(admin);
    const now = new Date().toISOString();
    const row = {
      id: 'default',
      commission_percent: next.commissionPercent,
      service_fee_enabled: next.serviceFeeEnabled,
      uganda_service_fee_mode: next.ugandaServiceFeeMode,
      service_fee_percent: next.serviceFeePercent,
      updated_by: authUser.id,
      updated_at: now,
    };
    const { error } = await admin.from('platform_pricing_settings').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    const audit = await admin.from('platform_pricing_settings_audit').insert({
      changed_by: authUser.id,
      previous_settings: previous,
      next_settings: next,
      changed_at: now,
    });
    if (audit.error) throw audit.error;
    return json(200, { success: true, ...next });
  } catch (error) {
    return json(error.statusCode || 500, { error: error.message || 'Unable to update pricing settings' });
  }
};

module.exports = { isAdmin, validate, getSettings, handler: exports.handler };
