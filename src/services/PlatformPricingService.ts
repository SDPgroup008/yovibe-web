import supabase from "../config/supabase"

const BASE = (process.env.EXPO_PUBLIC_FUNCTIONS_BASE_URL || process.env.NEXT_PUBLIC_FUNCTIONS_BASE_URL || process.env.EXPO_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_SITE_URL || "").replace(/\/$/, "")
const endpoint = BASE ? `${BASE}/.netlify/functions/admin-pricing-settings` : "/.netlify/functions/admin-pricing-settings"

export type PlatformPricingSettings = {
  commissionPercent: number
  serviceFeeEnabled: boolean
  ugandaServiceFeeMode: "percentage" | "tiered"
  serviceFeePercent: 4
}

async function request(method: "GET" | "POST", body?: Partial<PlatformPricingSettings>): Promise<PlatformPricingSettings> {
  const { data } = await supabase.auth.getSession()
  const response = await fetch(endpoint, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(data.session?.access_token ? { Authorization: `Bearer ${data.session.access_token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload.error || "Unable to load pricing settings")
  return payload
}

export const PlatformPricingService = {
  get: () => request("GET"),
  save: (settings: PlatformPricingSettings) => request("POST", settings),
}
