const { getAdminClient } = require('../shared/supabaseAdmin');
const { deleteObject } = require('../shared/r2');
const { isScheduledWorkerEnabled, disabledResponse } = require('../shared/stagingScheduledWorkerGate');

// The scheduler calls this daily. Media remains recoverable for 24 hours after
// expiry/soft deletion, then both the public object and database row are purged.
exports.handler = async () => {
  if (!isScheduledWorkerEnabled()) {
    return disabledResponse('purge-expired-vibe-updates');
  }

  try {
    const admin = getAdminClient();
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: updates, error } = await admin.from('vibe_updates').select('id,media_key')
      .or(`expires_at.lt.${cutoff},deleted_at.lt.${cutoff}`).limit(200);
    if (error) throw error;
    let deleted = 0;
    for (const update of updates || []) {
      try {
        await deleteObject('public', update.media_key);
        const { error: deleteError } = await admin.from('vibe_updates').delete().eq('id', update.id);
        if (deleteError) throw deleteError;
        deleted += 1;
      } catch (itemError) {
        console.error('[VibeUpdatePurge] Failed:', update.id, itemError.message);
      }
    }
    // Unfinished direct uploads must not accumulate indefinitely. The grace
    // period exceeds the intent lifetime so a live upload cannot be purged.
    const { data: abandoned, error: intentError } = await admin.from('vibe_upload_intents').select('id,media_key').is('consumed_at', null).lt('expires_at', cutoff).limit(200);
    if (intentError) throw intentError;
    for (const intent of abandoned || []) {
      try {
        await deleteObject('public', intent.media_key);
        await admin.from('vibe_upload_intents').delete().eq('id', intent.id).is('consumed_at', null);
      } catch (itemError) { console.error('[VibeUpdatePurge] Abandoned upload cleanup failed:', itemError.message); }
    }
    const { error: consumedError } = await admin.from('vibe_upload_intents').delete().not('consumed_at', 'is', null).lt('expires_at', cutoff);
    if (consumedError) throw consumedError;
    return { statusCode: 200, body: JSON.stringify({ deleted }) };
  } catch (error) {
    console.error('[VibeUpdatePurge] Error:', error.message);
    return { statusCode: 500, body: JSON.stringify({ error: error.message || 'Purge failed' }) };
  }
};
