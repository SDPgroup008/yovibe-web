const crypto = require('crypto');
const { getAdminClient, requireUser } = require('./supabaseAdmin');

async function vibeIdentity(event) {
  const token = String(event.headers?.authorization || event.headers?.Authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) throw Object.assign(new Error('A session is required'), { statusCode: 401 });
  const admin = getAdminClient();
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw Object.assign(new Error('Session expired'), { statusCode: 401 });
  if (!data.user.is_anonymous) return requireUser(event);
  return { admin, authUser: data.user, profile: null };
}
async function limit(admin, event, scope, max, seconds, identity) {
  const ip = String(event.headers?.['x-nf-client-connection-ip'] || 'unknown');
  const subject = crypto.createHash('sha256').update(`${scope}:${identity || ip}`).digest('hex');
  const { data, error } = await admin.rpc('vibe_check_rate', { p_scope: scope, p_subject: subject, p_limit: max, p_seconds: seconds });
  if (error) throw error;
  if (!data) throw Object.assign(new Error('Too many requests. Please try again later.'), { statusCode: 429 });
}
module.exports = { vibeIdentity, limit };
