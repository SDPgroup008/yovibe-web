const { priceScale } = require('../../shared/eventMoney');
// netlify/shared/ticketFulfillment.js
//
// Shared server-side helpers for the payment trust boundary (Phase 1):
//  - Payment verification directly against PesaPal / PawaPay
//  - Ticket QR signing (HMAC secret stays server-side only)
//  - R2 uploads (QR images, buyer security photos)
//  - Revenue split + gateway fee math using the checkout-snapshotted commission
//  - Basic ticket creation for stranded-fulfillment retry
//
// Used by: fulfill-purchase, pesapal-ipn, pawapay-deposit-callback,
// process-stuck-fulfillments, verify-pesapal-payment, verify-pawapay-payment.

const crypto = require('crypto');
const QRCode = require('qrcode');
const uuidv4 = crypto.randomUUID;
const { getAdminClient } = require('./supabaseAdmin');
const { requiredEnv, assertPesapalUrl, assertPawaPayUrl, getSiteUrl } = require('./runtimeConfig');
const { uploadObject, deleteObject, privateKeyFromReference } = require('./r2');
const { notifyEventOrganizersAndAdmins, NOTIFICATION_TYPES } = require('./personalNotifications');

const DEFAULT_APP_COMMISSION_RATE = 0.10;

// ─── QR signing ─────────────────────────────────────────────────────────────

function getQrSecret() {
  const secret = requiredEnv('QR_HMAC_SECRET');
  if (Buffer.byteLength(secret, 'utf8') < 32) throw new Error('QR_HMAC_SECRET must be at least 32 bytes');
  return secret;
}

function hmacSign(ticketId, issuedAt) {
  return crypto.createHmac('sha256', getQrSecret()).update(`${ticketId}:${issuedAt}`).digest('base64url');
}

function signQrPayload(ticketId) {
  const issuedAt = Date.now();
  const signature = hmacSign(ticketId, issuedAt);
  return {
    url: `${getSiteUrl()}/t/${ticketId}?s=${signature}&ts=${issuedAt}`,
    signature,
    issuedAt,
  };
}

// ─── Ticket refs ────────────────────────────────────────────────────────────

function deriveTicketRef(ticketId, isTableEntry) {
  const prefix = isTableEntry ? 'YVT' : 'YV';
  const clean = ticketId.replace(/-/g, '');
  if (clean.length >= 17) {
    const a = clean[5];
    const b = clean[9];
    const c = clean.substring(14, 17);
    return `${prefix}-${a}${b}-${c}`;
  }
  throw new Error(`Unexpected ticket ID format, cannot derive ticket_ref: ${ticketId}`);
}

// ─── Event helpers ──────────────────────────────────────────────────────────

function parseStartTime(text) {
  if (!text) return null;
  const first = String(text).split('-')[0].trim();
  const match = first.match(/(\d{1,2}):(\d{2})\s*(AM|PM|am|pm)?/);
  if (!match) return null;
  let hour = parseInt(match[1], 10);
  const minute = parseInt(match[2], 10);
  const meridiem = (match[3] || '').toUpperCase();
  if (meridiem === 'PM' && hour < 12) hour += 12;
  if (meridiem === 'AM' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

function resolveEventStartTime(event) {
  const base = new Date(event.date || Date.now());
  const parsed = parseStartTime(event.time);
  if (parsed) base.setHours(parsed.hour, parsed.minute, 0, 0);
  return base;
}

// Load an event by slug (events.id maps to the public slug in the client model)
async function loadEvent(admin, eventId) {
  const { data, error } = await admin
    .from('events')
    .select('*')
    .eq('slug', eventId)
    .maybeSingle();
  if (!data && !error) {
    const fallback = await admin.from('events').select('*').eq('id', eventId).maybeSingle();
    return fallback.data || null;
  }
  return data || null;
}

// ─── Revenue / fees ─────────────────────────────────────────────────────────

function calculateRevenueSplit(total, scale = 1, commissionRate = DEFAULT_APP_COMMISSION_RATE) {
  const appCommission = Math.round(total * scale * commissionRate) / scale;
  return { appCommission, venueRevenue: Math.round((total - appCommission) * scale) / scale };
}

function calculateGatewayFee(method, total) {
  if (method === 'credit_card') return Math.round(total * 0.034 * 100) / 100;
  if (method === 'mobile_money') return Math.round(total * 0.03 * 100) / 100;
  return 0;
}

// ─── Payment verification (server-side, direct to the providers) ────────────

async function verifyPesapalPayment({ trackingId, orderId }) {
  const { getPesapalToken } = require('./pesapalAuth');
  const apiUrl = assertPesapalUrl(requiredEnv('PESAPAL_API_URL'));
  const id = trackingId || orderId;
  if (!id) return { status: 'invalid', reason: 'missing_payment_id' };

  const token = await getPesapalToken();
  const response = await fetch(
    `${apiUrl}/Transactions/GetTransactionStatus?orderTrackingId=${encodeURIComponent(id)}`,
    { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } }
  );
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`PesaPal verification error: ${response.status} — ${text.substring(0, 200)}`);
  }

  const data = await response.json();
  const statusCode = data.status_code != null ? Number(data.status_code) : -1;
  const STATUS_CODES = { 0: 'invalid', 1: 'completed', 2: 'failed', 3: 'reversed' };
  const rawStatus = STATUS_CODES[statusCode] || (data.payment_status_description || 'pending').toLowerCase();
  const status =
    rawStatus === 'completed'
      ? 'completed'
      : rawStatus === 'failed' || rawStatus === 'invalid' || rawStatus === 'reversed'
        ? 'failed'
        : 'pending';

  return {
    status,
    rawStatus,
    transactionId: data.confirmation_code || data.merchant_reference || id,
    confirmationCode: data.confirmation_code || undefined,
    amount: data.amount,
    currency: data.currency,
    merchantReference: data.merchant_reference,
  };
}

async function verifyPawaPayDeposit(depositId) {
  if (!depositId) return { status: 'invalid', reason: 'missing_deposit_id' };
  const apiKey = requiredEnv('PAWAPAY_API_KEY');
  const base = assertPawaPayUrl(requiredEnv('PAWAPAY_API_URL'));

  const response = await fetch(`${base}/deposits/${depositId}`, {
    headers: { Authorization: 'Bearer ' + apiKey },
  });
  if (response.status === 404) return { status: 'failed', rawStatus: 'NOT_FOUND' };
  if (!response.ok) throw new Error(`PawaPay verification error: ${response.status}`);

  const data = await response.json();
  if (data.status === 'NOT_FOUND') return { status: 'failed', rawStatus: 'NOT_FOUND' };
  const deposit = data.data || data || {};
  const rawStatus = deposit.status || 'PENDING';
  const status =
    rawStatus === 'COMPLETED'
      ? 'completed'
      : rawStatus === 'FAILED'
        ? 'failed'
        : 'pending';

  return {
    status,
    rawStatus,
    amount: deposit.amount,
    depositId: deposit.depositId,
    currency: deposit.currency,
    provider: deposit.payer?.accountDetails?.provider,
    providerTransactionId: deposit.providerTransactionId,
  };
}

// ─── Verify via the deployed Netlify verify functions ────────────────────────
// The UI polls /verify-pawapay-payment and /verify-pesapal-payment. Fulfillment
// MUST agree with what the buyer's screen saw, so these route through the SAME
// deployed functions instead of a parallel implementation that can drift.

function siteBase() { return getSiteUrl(); }

function internalFunctionHeaders(extra = {}) {
  return {
    'X-Fulfillment-Worker-Secret': requiredEnv('FULFILLMENT_WORKER_SECRET'),
    ...extra,
  };
}

async function verifyPawaPayDepositViaFunction(depositId) {
  if (!depositId) return { status: 'invalid', reason: 'missing_deposit_id' };
  const url = `${siteBase()}/.netlify/functions/verify-pawapay-payment?depositId=${encodeURIComponent(depositId)}`;
  const res = await fetch(url, { headers: internalFunctionHeaders() });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.warn(`[VerifyViaFunction] verify-pawapay-payment HTTP ${res.status}: ${text.slice(0, 200)}`);
    return { status: 'error', error: `verify function HTTP ${res.status}`, httpStatus: res.status };
  }
  const data = await res.json().catch(() => ({}));
  const status = ['completed', 'failed', 'pending'].includes(data.status) ? data.status : 'pending';
  return { status, ...data };
}

async function verifyPesapalPaymentViaFunction({ trackingId, orderId }) {
  const params = new URLSearchParams();
  if (trackingId) params.set('orderTrackingId', trackingId);
  if (orderId) params.set('merchantReference', orderId);
  const url = `${siteBase()}/.netlify/functions/verify-pesapal-payment?${params.toString()}`;
  const res = await fetch(url, { headers: internalFunctionHeaders() });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.warn(`[VerifyViaFunction] verify-pesapal-payment HTTP ${res.status}: ${text.slice(0, 200)}`);
    return { status: 'error', error: `verify function HTTP ${res.status}`, httpStatus: res.status };
  }
  const data = await res.json().catch(() => ({}));
  const status = ['completed', 'failed', 'pending'].includes(data.status) ? data.status : 'pending';
  return { status, transactionId: data.transactionId, confirmationCode: data.confirmationCode, ...data };
}

/**
 * Confirm a payment for fulfillment. Tries the deployed verify function FIRST
 * (byte-identical to what the UI polled), then the direct provider API as a
 * tiebreaker. COMPLETED from EITHER path confirms; FAILED/INVALID from either
 * path fails fast; otherwise it retries a few times and reports pending.
 * Logs every attempt so a stuck integration is diagnosable from function logs.
 */
async function confirmPaymentVerified(method, verification, attempts = 2) {
  const outcomes = [];
  for (let i = 0; i < attempts; i++) {
    let via = null;
    let direct = null;
    let viaErr = null;
    let directErr = null;

    try {
      via = method === 'mobile_money'
        ? await verifyPawaPayDepositViaFunction(verification.depositId)
        : await verifyPesapalPaymentViaFunction({ trackingId: verification.trackingId, orderId: verification.orderId });
    } catch (e) { viaErr = e.message; }

    try {
      direct = method === 'mobile_money'
        ? await verifyPawaPayDeposit(verification.depositId)
        : await verifyPesapalPayment({ trackingId: verification.trackingId, orderId: verification.orderId });
    } catch (e) { directErr = e.message; }

    const viaCompleted = !!via && via.status === 'completed';
    const directCompleted = !!direct && direct.status === 'completed';
    const viaFailed = !!via && (via.status === 'failed' || via.status === 'invalid');
    const directFailed = !!direct && (direct.status === 'failed' || direct.status === 'invalid');

    if (viaCompleted) {
      /* console.log(`[FulfillPayment] CONFIRMED via deployed verify function (attempt ${i + 1})`); */
      return { confirmed: true, verificationResult: via, source: 'via-function' };
    }
    if (directCompleted) {
      /* console.log(`[FulfillPayment] CONFIRMED via direct provider call (attempt ${i + 1})`); */
      return { confirmed: true, verificationResult: direct, source: 'direct' };
    }

    // Fail ONLY when BOTH independent paths agree the payment failed. A single
    // path claiming FAILED while the other disagrees (or errors) is a
    // contradiction — treat it as pending so a charged buyer is never hard-
    // rejected, and let the retry/scheduled backstop resolve it.
    if (viaFailed && directFailed) {
      console.warn(`[FulfillPayment] BOTH paths report failed (via=${via.rawStatus || via.status}, direct=${direct.rawStatus || direct.status})`);
      return { confirmed: false, failed: true, verificationResult: direct, source: 'both' };
    }
    if (viaFailed || directFailed) {
      console.warn(`[FulfillPayment] Path disagreement — via=${via ? via.status : 'ERR'}, direct=${direct ? direct.status : 'ERR'}; treating as pending, NOT failed`);
    }

    outcomes.push(`via=${via ? via.status : `ERR(${viaErr || '?'})`}, direct=${direct ? direct.status : `ERR(${directErr || '?'})`}`);
    console.warn(`[FulfillPayment] Verify attempt ${i + 1}/${attempts}: ${outcomes[outcomes.length - 1]}`);

    if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  console.warn(`[FulfillPayment] NOT confirmed after ${attempts} attempts: ${outcomes.join(' | ')}`);
  return { confirmed: false, failed: false };
}

// ─── R2 uploads ─────────────────────────────────────────────────────────────

async function uploadToR2(key, body, contentType, kind = 'private') {
  return uploadObject(kind, { key, body, contentType });
}

async function generateQrPngDataUrl(signedUrl) {
  return QRCode.toDataURL(signedUrl, {
    width: 300,
    margin: 4,
    color: { dark: '#000000', light: '#FFFFFF' },
    errorCorrectionLevel: 'H',
  });
}

// Upload a base64/data-URL image to R2. Returns the public URL or null.
async function uploadImageDataUrl(dataUrl, pathPrefix, filenameBase) {
  if (!dataUrl) return null;
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i.exec(String(dataUrl));
  if (!match) return null;
  const sourceMime = match[1].toLowerCase();
  const mime = sourceMime === 'image/png' ? 'image/png' : sourceMime === 'image/webp' ? 'image/webp' : 'image/jpeg';
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length === 0 || bytes.length > 4 * 1024 * 1024) {
    throw new Error('Security photo must be between 1 byte and 4 MB');
  }
  const key = `${pathPrefix}/${filenameBase}.${ext}`;
  return uploadToR2(key, bytes, mime, 'private');
}

// ─── Ticket-sale notification ───────────────────────────────────────────────

async function insertTicketNotification(admin, event, ticketOrTickets) {
  try {
    const eventRow = event || {};
    const tickets = Array.isArray(ticketOrTickets) ? ticketOrTickets : [ticketOrTickets];
    const validTickets = tickets.filter(Boolean);
    if (!validTickets.length) return;
    const eventName = eventRow.name || 'your event';
    const typeCounts = new Map();
    validTickets.forEach((ticket) => {
      const type = String(ticket.entry_fee_type || ticket.ticket_type || 'Standard').trim() || 'Standard';
      typeCounts.set(type, (typeCounts.get(type) || 0) + 1);
    });
    const ticketSummary = [...typeCounts.entries()]
      .map(([type, count]) => `${count} ${type}`)
      .join(', ');
    const ticketIds = validTickets.map((ticket) => ticket.id).filter(Boolean);
    const paymentId = validTickets.find((ticket) => ticket.payment_id)?.payment_id;
    const notificationKey = `ticket_purchase:${paymentId || ticketIds.slice().sort().join(',')}`;
    await notifyEventOrganizersAndAdmins({
      supabase: admin,
      eventRow,
      payload: {
        title: '🎫 New Ticket Purchased',
        body: `${ticketSummary} ticket${validTickets.length === 1 ? '' : 's'} purchased for ${eventName}.`,
        type: NOTIFICATION_TYPES.TICKET,
        deepLink: eventRow.slug ? `/events/${eventRow.slug}` : '/profile/admin/dashboard',
        data: {
          kind: 'ticket_purchase',
          notificationKey,
          eventId: eventRow.slug || eventRow.id || '',
          eventSlug: eventRow.slug || '',
          eventName,
          ticketId: ticketIds[0] || '',
          ticketIds,
          ticketCount: validTickets.length,
          ticketType: typeCounts.size === 1 ? [...typeCounts.keys()][0] : '',
          ticketTypes: Object.fromEntries(typeCounts),
        },
      },
    });
  } catch (e) {
    console.warn('[TicketFulfillment] Ticket-sale notification skipped:', e.message);
  }
}

// ─── Email delivery (reuses send-ticket-email, the canonical sender) ────────

function siteBaseUrl() {
  return getSiteUrl();
}

async function triggerFulfillmentWorker(fulfillmentId) {
  if (!fulfillmentId) return false;
  const secret = requiredEnv('FULFILLMENT_WORKER_SECRET');
  try {
    const response = await fetch(`${siteBaseUrl()}/.netlify/functions/process-ticket-fulfillment-background`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Fulfillment-Worker-Secret': secret,
      },
      body: JSON.stringify({ fulfillmentId }),
    });
    return response.ok || response.status === 202;
  } catch (error) {
    console.warn(`[TicketFulfillment] Worker trigger failed for ${fulfillmentId}:`, error.message);
    return false;
  }
}

async function sendTicketEmail(emailPayload) {
  const response = await fetch(`${siteBaseUrl()}/.netlify/functions/send-ticket-email`, {
    method: 'POST',
    headers: internalFunctionHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(emailPayload),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`send-ticket-email failed: ${response.status} ${text.substring(0, 200)}`);
  }
  return response.json();
}

function buildTicketEmailPayload(event, ticket, payerEmail) {
  const design = Array.isArray(event.entry_fees)
    ? event.entry_fees.find((f) => f && f.name === ticket.entry_fee_type)
    : null;
  const deliveryEmail = ticket.delivery_email || payerEmail || ticket.buyer_email;
  const eventStart = new Date(ticket.event_start_time);

  return {
    buyerEmail: deliveryEmail,
    buyerName: ticket.buyer_name,
    eventName: event.name,
    ticketType: ticket.entry_fee_type,
    venue: event.venue_name || '',
    date: eventStart.toISOString().split('T')[0],
    time: event.time || '',
    ticketRef: ticket.ticket_ref,
    qrCodeDataUrl: ticket.qr_code_data_url,
    seatNumber: ticket.table_number != null ? undefined : (ticket.seat_number ?? undefined),
    tableNumber: ticket.table_number ?? undefined,
    tableGroupId: ticket.table_group_id,
    photoUploadLink: !ticket.buyer_photo_url && ticket.photo_upload_token
      ? `${siteBaseUrl()}/add-photo?ticket=${ticket.id}&token=${ticket.photo_upload_token}`
      : undefined,
    ticketDesign: design ? design.ticketDesign : undefined,
    posterUrl: event.poster_image_url,
  };
}

async function enqueueTicketEmailJobs(admin, event, tickets, payerEmail, fulfillmentId) {
  if (!Array.isArray(tickets) || tickets.length === 0) return;

  const jobs = tickets.map((ticket) => ({
    ticket_id: ticket.id,
    fulfillment_id: fulfillmentId || null,
    idempotency_key: `ticket-confirmation:${ticket.id}`,
    recipient_email: ticket.delivery_email || payerEmail || ticket.buyer_email || '',
    payload: buildTicketEmailPayload(event, ticket, payerEmail),
    status: 'pending',
    next_retry_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }));

  const { error } = await admin
    .from('ticket_email_jobs')
    .upsert(jobs, { onConflict: 'idempotency_key', ignoreDuplicates: true });
  if (error) throw error;
}

// ─── Ticket creation (server-side, full fidelity) ───────────────────────────
//
// Mirrors the client's createSingleTicket path: pricing split, QR sign + image,
// R2 uploads, and a snake_case insert into the `tickets` table.
async function createTicketServerSide(admin, {
  event,               // raw DB row (snake_case) + slug/id helpers
  attendeeName,
  payerEmail,
  buyerId,
  deliveryEmail,
  totalAmount,         // per-ticket total (totalAmount / quantity)
  unitPrice,           // Phase 2.2: verified notified price for the selected fee
  lateFeePercent,      // Phase 2.2: from event.late_fee_percent (with unitPrice)
  isTableEntry,
  tableSize,
  tableGroupId,
  tableTotalAmount,
  seatNumber,
  tableNumber,
  buyerPhone,
  sharedPaymentId,
  cardPaymentName,
  photoUrl,            // already-uploaded R2 URL (null when none)
  payment,             // { method, provider?, number?, name?, cardName?, bankName?, accountNumber?, accountName? }
  pesapalTransactionId,
  pesapalConfirmationCode,
  salePayoutEligible = false,
  customerServiceFee = 0,
  commissionRate = DEFAULT_APP_COMMISSION_RATE,
}) {
  const eventSlug = event.slug || event.id;
  // Match the client model exactly: the app treats the public slug as the
  // event's canonical id (SupabaseService maps id: data.slug), and existing
  // tickets store the slug in BOTH event_id and event_slug.
  const eventIdForTicket = eventSlug;
  const startTime = resolveEventStartTime(event);
  const scale = priceScale(event.country_code || 'UG', event.currency || 'UGX');
  const total = Number(totalAmount);
  const subtotal = unitPrice == null ? total : Number(unitPrice);
  const lateFee = Math.max(0, Math.round((total - subtotal) * scale) / scale);
  const isLatePurchase = lateFee > 0;
  const { appCommission, venueRevenue } = calculateRevenueSplit(total, scale, commissionRate);
  const chargedAmount = Math.round((total + Number(customerServiceFee || 0)) * scale) / scale;
  const gatewayFee = payment.gatewayFeeShare ?? calculateGatewayFee(payment.method, chargedAmount);
  const purchaseDeadline = new Date(startTime.getTime() - 24 * 60 * 60 * 1000);

  const id = uuidv4();
  const ticketRef = deriveTicketRef(id, isTableEntry);
  const signed = signQrPayload(id);
  const qrPng = await generateQrPngDataUrl(signed.url);
  const qrUrl = await uploadToR2(
    `qr-codes/${id}.png`,
    Buffer.from(qrPng.split(',')[1] || '', 'base64'),
    'image/png',
    'private'
  );

  const photoUploadToken = uuidv4();
  const expiresAt = new Date(startTime.getTime() + 24 * 60 * 60 * 1000);
  const paymentId = sharedPaymentId || `pi_${Date.now()}`;
  const paymentName =
    payment.method === 'credit_card'
      ? (cardPaymentName || payment.name || '')
      : payment.method === 'mobile_money'
        ? (payment.name || '')
        : '';

  const row = {
    id,
    event_id: eventIdForTicket,
    event_slug: eventSlug,
    event_name: event.name,
    venue_name: event.venue_name || '',
    buyer_id: buyerId || null,
    buyer_name: attendeeName,
    buyer_email: payerEmail || '',
    delivery_email: deliveryEmail || payerEmail || '',
    ticket_ref: ticketRef,
    buyer_phone: buyerPhone || null,
    quantity: 1,
    total_amount: total,
    table_total_amount: isTableEntry ? tableTotalAmount : null,
    table_size: isTableEntry ? tableSize : null,
    seat_number: tableNumber != null ? null : (seatNumber ?? null),
    table_number: tableNumber ?? null,
    table_group_id: tableGroupId || null,
    base_price: subtotal,
    late_fee: lateFee,
    venue_revenue: venueRevenue,
    app_commission: appCommission,
    customer_service_fee: Number(customerServiceFee || 0),
    customer_total_paid: chargedAmount,
    commission_percent: Math.round(Number(commissionRate || DEFAULT_APP_COMMISSION_RATE) * 100),
    purchase_date: new Date().toISOString(),
    purchase_deadline: purchaseDeadline.toISOString(),
    event_start_time: startTime.toISOString(),
    qr_code: id,
    qr_code_data_url: qrUrl,
    buyer_photo_url: photoUrl,
    photo_upload_token: photoUploadToken,
    photo_upload_token_expires_at: expiresAt.toISOString(),
    status: 'active',
    validation_history: [],
    entry_fee_type: payment.ticketType || (event.entry_fees && event.entry_fees.length ? event.entry_fees[0].name : 'Standard'),
    is_late_purchase: isLatePurchase,
    is_scanned: false,
    expires_at: expiresAt.toISOString(),
    // Sale-time eligibility is a verified-payment snapshot. It must be
    // supplied by fulfill-purchase, never by a browser payload.
    payout_eligible: salePayoutEligible === true,
    payout_status: 'pending',
    payment_id: paymentId,
    payment_status: 'completed',
    payment_reference: `ref_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`,
    pesapal_transaction_id: payment.method !== 'mobile_money' ? (pesapalTransactionId || `txn_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`) : null,
    pesapal_confirmation_code: payment.method !== 'mobile_money' ? (pesapalConfirmationCode || null) : null,
    pawapay_deposit_id: payment.method === 'mobile_money' ? sharedPaymentId : null,
    gateway_fee: gatewayFee,
    payment_method: payment.method,
    payment_provider: payment.provider || null,
    payment_number: payment.number || null,
    payment_name: paymentName,
    qr_signature: signed.signature,
    reentry_pass: null,
    refunded_amount: 0,
    refund_status: 'none',
  };

  // Phase 2.1: NO insert here — the caller persists the whole batch atomically
  // via persistTicketRows() → create_tickets_batch (capacity + table/seat
  // conflict checks under an event-level advisory lock).
  return row;
}

// ─── Atomic batch persistence (Phase 2.1) ────────────────────────────────────

/**
 * Persist a batch of ticket rows atomically through the inventory RPC.
 * Throws errors prefixed with SOLD_OUT / TABLE_TAKEN / SEAT_TAKEN / DUPLICATE
 * so callers can map them to buyer-facing messages.
 */
async function persistTicketRows(admin, rows, inventoryHoldIds, inventorySessionId, installmentPlanId) {
  if (!rows || rows.length === 0) return [];
  const args = {
    p_event_slug: rows[0].event_slug,
    p_rows: rows,
  };
  if (inventoryHoldIds || inventorySessionId || installmentPlanId) {
    args.p_hold_ids = inventoryHoldIds || null;
    args.p_session_id = inventorySessionId || null;
    args.p_installment_plan_id = installmentPlanId || null;
  }
  const { data, error } = await admin.rpc('create_tickets_batch', args);
  if (error) {
    const msg = String(error.message || '');
    let code = 'INVENTORY_ERROR';
    if (msg.includes('SOLD_OUT')) code = 'SOLD_OUT';
    else if (msg.includes('TABLE_TAKEN')) code = 'TABLE_TAKEN';
    else if (msg.includes('SEAT_TAKEN')) code = 'SEAT_TAKEN';
    else if (msg.includes('HOLD_TAKEN')) code = 'HOLD_TAKEN';
    else if (msg.includes('duplicate key') || msg.includes('23505')) code = 'DUPLICATE';
    throw new Error(`${code}: ${msg}`);
  }
  return Array.isArray(data) ? data : (rows.map((r) => r.id));
}

/**
 * Best-effort removal of QR images / buyer photos uploaded for a batch that
 * failed to persist (avoids orphaned R2 objects).
 */
async function cleanupTicketAssets(rows) {
  try {
    if (!rows || rows.length === 0) return;
    const keys = [];
    for (const r of rows) {
      if (r && r.id) keys.push(`qr-codes/${r.id}.png`);
      const photoKey = privateKeyFromReference(r && r.buyer_photo_url);
      if (photoKey && photoKey.startsWith('buyer-photos/')) keys.push(photoKey);
    }
    await Promise.allSettled(keys.map((key) => deleteObject('private', key)));
  } catch (e) {
    console.warn('[TicketFulfillment] asset cleanup failed:', e.message);
  }
}

// ─── Reversal / failure reconciliation (P1.5) ───────────────────────────────

async function markTicketsByPayment(admin, { paymentId, depositId, status, refundStatus }) {
  let query = admin.from('tickets').update({
    status,
    refund_status: refundStatus || null,
  });
  if (depositId) {
    query = query.eq('pawapay_deposit_id', depositId);
  } else if (paymentId) {
    query = query.eq('payment_id', paymentId);
  } else {
    return { updated: 0 };
  }
  const { data, error } = await query.select('id');
  if (error) {
    console.warn('[TicketFulfillment] markTicketsByPayment error:', error.message);
    return { updated: 0, error };
  }
  return { updated: (data || []).length };
}

module.exports = {
  signQrPayload,
  deriveTicketRef,
  resolveEventStartTime,
  loadEvent,
  calculateRevenueSplit,
  calculateGatewayFee,
  verifyPesapalPayment,
  verifyPawaPayDeposit,
  verifyPawaPayDepositViaFunction,
  verifyPesapalPaymentViaFunction,
  confirmPaymentVerified,
  uploadToR2,
  uploadImageDataUrl,
  generateQrPngDataUrl,
  insertTicketNotification,
  sendTicketEmail,
  triggerFulfillmentWorker,
  buildTicketEmailPayload,
  enqueueTicketEmailJobs,
  siteBaseUrl,
  createTicketServerSide,
  persistTicketRows,
  cleanupTicketAssets,
  markTicketsByPayment,
};
