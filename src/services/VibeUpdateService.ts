import AsyncStorage from "@react-native-async-storage/async-storage"
import { createClient } from "@supabase/supabase-js"
import { supabase, supabaseUrl, supabaseAnonKey } from "../config/supabase"
import type { Venue } from "../models/Venue"
import type { VibeUpdate, VibeUpdateMediaType, VibeUpdateVenue } from "../models/VibeUpdate"

const SEEN_STORAGE_KEY = "yovibe_vibe_update_seen_v1"
const VIEW_TOKEN_STORAGE_KEY = "yovibe_vibe_update_view_tokens_v1"
const guestClient = createClient(supabaseUrl, supabaseAnonKey, { auth: { storage: AsyncStorage, storageKey: "yovibe_vibe_guest_session", persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } })
const FUNCTIONS_BASE_URL =
  process.env.EXPO_PUBLIC_FUNCTIONS_BASE_URL ||
  process.env.NEXT_PUBLIC_FUNCTIONS_BASE_URL ||
  process.env.EXPO_PUBLIC_SITE_URL ||
  process.env.NEXT_PUBLIC_SITE_URL || ""

const NORMALIZED_FUNCTIONS_BASE_URL = FUNCTIONS_BASE_URL.replace(/\/$/, "").replace(/\/\.netlify\/functions$/, "")
const functionUrl = (name: string) => `${NORMALIZED_FUNCTIONS_BASE_URL}/.netlify/functions/${name}`.replace(/^\/.netlify/, "/.netlify")

const toUpdate = (row: any): VibeUpdate => ({
  id: row.id,
  venueSlug: row.venue_slug,
  authorId: row.author_id,
  authorAuthId: row.author_auth_id,
  mediaType: row.media_type,
  mediaUrl: row.media_url,
  mediaKey: row.media_key,
  caption: row.caption || "",
  viewsCount: Number(row.view_count || 0),
  createdAt: new Date(row.created_at),
  expiresAt: new Date(row.expires_at),
})

async function accessToken(createGuest = true): Promise<string> {
  const { data } = await supabase.auth.getSession()
  if (data.session?.access_token) return data.session.access_token
  const existing = await guestClient.auth.getSession()
  if (existing.data.session?.access_token) return existing.data.session.access_token
  if (!createGuest) throw new Error("No guest session")
  const guest = await guestClient.auth.signInAnonymously()
  if (guest.error) {
    const code = guest.error.code || ""
    if (code === "anonymous_provider_disabled" || code === "signup_disabled") throw new Error("Guest publishing is not enabled for this app yet. Please sign in or contact support.")
    if (code === "captcha_failed") throw new Error("Guest verification failed. Please sign in or contact support.")
    if (guest.error.status === 429 || code.includes("rate_limit")) throw new Error("Too many guest sign-in attempts. Please wait and try again.")
    if (guest.error.name === "AuthRetryableFetchError" || guest.error.status === 0) {
      const status = guest.error.status
      if (typeof status === "number" && status >= 500 && status <= 599) throw new Error(`Guest sign-in is temporarily unavailable. Please try again later. (AUTH_SERVER_${status})`)
      throw new Error("Could not connect to guest sign-in. Check your connection and try again. (AUTH_FETCH_FAILED)")
    }
    // Error codes are safe diagnostic metadata; do not expose tokens or media.
    console.warn("[VibeGuestAuth] Anonymous sign-in failed", { code: code || "unknown", status: guest.error.status })
    const safeCode = /^[a-z0-9_]{1,64}$/i.test(code) ? code : "unknown"
    const safeStatus = Number.isInteger(guest.error.status) ? guest.error.status : "unknown"
    throw new Error(`Could not start a guest session. Please try again or sign in. (AUTH_${safeCode}, HTTP ${safeStatus})`)
  }
  if (!guest.data.session) throw new Error("Could not start a guest session. Please try again or sign in. (AUTH_NO_SESSION)")
  return guest.data.session.access_token
}

export const VibeUpdateService = {
  async requestVenue(name: string, location: string, country: string): Promise<void> {
    const response = await fetch(functionUrl("request-vibe-venue"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, location, country }) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || "Unable to send request")
  },
  async currentAuthId(): Promise<string | null> {
    const main = await supabase.auth.getSession()
    if (main.data.session?.user.id) return main.data.session.user.id
    return (await guestClient.auth.getSession()).data.session?.user.id || null
  },
  async getActiveUpdates(venues: Venue[]): Promise<VibeUpdateVenue[]> {
    const now = new Date().toISOString()
    const { data, error } = await supabase.from("vibe_updates").select("*")
      .is("deleted_at", null).gt("expires_at", now).order("created_at", { ascending: true })
    if (error) throw error
    const updatesByVenue = new Map<string, VibeUpdate[]>()
    for (const row of data || []) {
      const update = toUpdate(row)
      const list = updatesByVenue.get(update.venueSlug) || []
      list.push(update)
      updatesByVenue.set(update.venueSlug, list)
    }
    return venues
      .filter((venue) => updatesByVenue.has(venue.slug || venue.id))
      .map((venue) => ({
        venueSlug: venue.slug || venue.id,
        venueName: venue.name,
        posterUrl: venue.backgroundImageUrl,
        ownerId: venue.ownerId,
        updates: updatesByVenue.get(venue.slug || venue.id) || [],
      }))
      .sort((left, right) => right.updates[right.updates.length - 1].createdAt.getTime() - left.updates[left.updates.length - 1].createdAt.getTime())
  },

  async publish(input: { venueSlug: string; file: Blob; fileName: string; contentType: string; durationSeconds?: number; caption: string }): Promise<VibeUpdate> {
    const mediaType: VibeUpdateMediaType = input.contentType.startsWith("video/") ? "video" : "image"
    if (!["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm"].includes(input.contentType)) throw new Error("Choose a JPG, PNG, WebP, MP4, or WebM file")
    if (input.file.size > (mediaType === "video" ? 50 : 10) * 1024 * 1024) throw new Error(`${mediaType === "video" ? "Videos" : "Images"} exceed the allowed size`)
    if (mediaType === "video" && (!input.durationSeconds || input.durationSeconds > 60)) throw new Error("Videos must be 60 seconds or shorter")
    const token = await accessToken()
    const prepare = await fetch(functionUrl("create-vibe-update-upload"), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ venueSlug: input.venueSlug, fileName: input.fileName, contentType: input.contentType, size: input.file.size, durationSeconds: input.durationSeconds }),
    })
    const upload = await prepare.json()
    if (!prepare.ok) throw new Error(upload.error || "Unable to prepare Vibe Update upload")
    const put = await fetch(upload.uploadUrl, { method: "PUT", headers: { "Content-Type": input.contentType }, body: input.file })
    if (!put.ok) throw new Error("Media upload failed. Please try again.")
    const response = await fetch(functionUrl("vibe-update-action"), { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ action: "finalize", intentId: upload.intentId, caption: input.caption.trim() }) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || "Unable to publish update")
    return toUpdate(result.update)
  },

  async delete(updateId: string): Promise<void> {
    const token = await accessToken(false)
    const response = await fetch(functionUrl("vibe-update-action"), { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ action: "delete", updateId }) })
    if (!response.ok) throw new Error((await response.json()).error || "Could not delete update")
  },

  async getSeen(): Promise<Record<string, number>> {
    try { return JSON.parse((await AsyncStorage.getItem(SEEN_STORAGE_KEY)) || "{}") } catch { return {} }
  },

  async markSeen(updateId: string): Promise<void> {
    const seen = await this.getSeen()
    seen[updateId] = Date.now()
    await AsyncStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(seen))
  },

  async recordView(updateId: string): Promise<void> {
    try {
      const tokens = JSON.parse((await AsyncStorage.getItem(VIEW_TOKEN_STORAGE_KEY)) || "{}") as Record<string, string>
      const viewToken = tokens[updateId] || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
      if (!tokens[updateId]) {
        tokens[updateId] = viewToken
        await AsyncStorage.setItem(VIEW_TOKEN_STORAGE_KEY, JSON.stringify(tokens))
      }
      await supabase.rpc("record_vibe_update_view", { target_update_id: updateId, device_view_key: viewToken })
    } catch {
      // View counting is intentionally best-effort and must not disrupt viewing.
    }
  },

  async pruneSeen(activeUpdates: VibeUpdate[]): Promise<Record<string, number>> {
    const activeIds = new Set(activeUpdates.map((update) => update.id))
    const seen = await this.getSeen()
    const pruned = Object.fromEntries(Object.entries(seen).filter(([id]) => activeIds.has(id))) as Record<string, number>
    if (Object.keys(pruned).length !== Object.keys(seen).length) await AsyncStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(pruned))
    try {
      const tokens = JSON.parse((await AsyncStorage.getItem(VIEW_TOKEN_STORAGE_KEY)) || "{}") as Record<string, string>
      const activeTokens = Object.fromEntries(Object.entries(tokens).filter(([id]) => activeIds.has(id)))
      if (Object.keys(activeTokens).length !== Object.keys(tokens).length) await AsyncStorage.setItem(VIEW_TOKEN_STORAGE_KEY, JSON.stringify(activeTokens))
    } catch {
      // A malformed local cache must not block the live update rail.
    }
    return pruned
  },
}

export default VibeUpdateService
