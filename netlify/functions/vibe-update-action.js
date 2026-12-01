const { HeadObjectCommand } = require('@aws-sdk/client-s3');
const { getR2Client, publicUrlForKey } = require('../shared/r2');
const { vibeIdentity, limit } = require('../shared/vibeCommunity');
const reply = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });
exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed' });
  try {
    const { admin, authUser, profile } = await vibeIdentity(event);
    const body = JSON.parse(event.body || '{}');
    await limit(admin, event, 'vibe_action_ip', 100, 3600);
    if (body.action === 'finalize') {
      const { data: intent, error } = await admin.from('vibe_upload_intents').select('*').eq('id', body.intentId).eq('auth_id', authUser.id).maybeSingle();
      if (error) throw error;
      if (!intent || intent.consumed_at || new Date(intent.expires_at) <= new Date()) return reply(404, { error: 'Upload expired or unavailable' });
      const { client, config } = getR2Client('public');
      const object = await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: intent.media_key }));
      if (Number(object.ContentLength) !== Number(intent.size_bytes) || object.ContentType !== intent.content_type) return reply(422, { error: 'Uploaded media does not match the selected file' });
      const { data, error: finalError } = await admin.rpc('finalize_vibe_upload', { p_intent: intent.id, p_auth: authUser.id, p_author: profile?.id || null, p_url: publicUrlForKey(intent.media_key), p_caption: String(body.caption || '').trim() });
      if (finalError) throw finalError;
      return reply(200, { update: Array.isArray(data) ? data[0] : data });
    }
    if (body.action === 'delete') {
      const { data: row, error } = await admin.from('vibe_updates').select('id,venue_slug,author_auth_id,author_id').eq('id', body.updateId).maybeSingle();
      if (error) throw error;
      if (!row) return reply(404, { error: 'Update not found' });
      const { data: venue, error: venueError } = await admin.from('venues').select('owner_id').eq('slug', row.venue_slug).maybeSingle();
      if (venueError) throw venueError;
      if (profile?.user_type !== 'admin' && row.author_auth_id !== authUser.id && row.author_id !== profile?.id && venue?.owner_id !== profile?.id) return reply(403, { error: 'Not permitted to delete this update' });
      const { error: deleteError } = await admin.from('vibe_updates').update({ deleted_at: new Date().toISOString(), deleted_by: profile?.id || null }).eq('id', row.id).is('deleted_at', null);
      if (deleteError) throw deleteError;
      return reply(200, { success: true });
    }
    return reply(400, { error: 'Unknown action' });
  } catch (error) {
    console.error('[VibeUpdateAction]', error.message);
    return reply(error.statusCode || 500, { error: error.message || 'Unable to process update' });
  }
};
