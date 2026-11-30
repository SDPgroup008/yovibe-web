import React, { useEffect, useState } from "react"
import { ActivityIndicator, Switch, Text, TouchableOpacity, View } from "react-native"
import supabase from "../config/supabase"

type Settings = { commissionPercent: number; serviceFeeEnabled: boolean; ugandaServiceFeeMode: "percentage" | "tiered" }
const base = (process.env.EXPO_PUBLIC_FUNCTIONS_BASE_URL || process.env.NEXT_PUBLIC_FUNCTIONS_BASE_URL || process.env.EXPO_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_SITE_URL || "").replace(/\/$/, "")

export default function EventPricingSettings({ eventId }: { eventId: string }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [useGlobal, setUseGlobal] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  async function request(body?: object) {
    const { data } = await supabase.auth.getSession()
    const url = `${base}/.netlify/functions/admin-event-pricing${body ? "" : `?eventId=${encodeURIComponent(eventId)}`}`
    const response = await fetch(url, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token || ""}` }, ...(body ? { body: JSON.stringify({ eventId, ...body }) } : {}) })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.error || "Unable to load event pricing")
    setSettings(result.settings); setUseGlobal(result.useGlobal)
  }
  useEffect(() => { setBusy(true); setMessage(""); request().catch(e => setMessage(e.message)).finally(() => setBusy(false)) }, [eventId])
  async function save(global: boolean) {
    if (!settings) return
    setBusy(true); setMessage("")
    try { await request(global ? { useGlobal: true } : { ...settings, useGlobal: false }); setMessage("Saved. New checkouts use this pricing; existing sales remain unchanged.") }
    catch (e: any) { setMessage(e.message || "Unable to save pricing") }
    finally { setBusy(false) }
  }
  return <View style={{ backgroundColor: "#121A2B", borderRadius: 12, padding: 16, gap: 12 }}>
    <Text style={{ color: "white", fontWeight: "700", fontSize: 16 }}>Event platform pricing</Text>
    <Text style={{ color: "#94A3B8" }}>{useGlobal ? "Using global pricing" : "Using event-specific pricing"}. Changes apply to new checkouts.</Text>
    {settings && <>
      <Text style={{ color: "white" }}>Organiser commission: {settings.commissionPercent}%</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{[8,9,10,11,12,13,14,15].map(value => <TouchableOpacity key={value} disabled={busy} onPress={() => setSettings({ ...settings, commissionPercent: value })} style={{ padding: 8, borderRadius: 6, backgroundColor: settings.commissionPercent === value ? "#0F766E" : "#334155" }}><Text style={{ color: "white" }}>{value}%</Text></TouchableOpacity>)}</View>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}><Text style={{ color: "white" }}>Buyer service fee</Text><Switch disabled={busy} value={settings.serviceFeeEnabled} onValueChange={value => setSettings({ ...settings, serviceFeeEnabled: value })} /></View>
      {settings.serviceFeeEnabled && <View style={{ flexDirection: "row", gap: 8 }}>{(["percentage", "tiered"] as const).map(mode => <TouchableOpacity key={mode} disabled={busy} onPress={() => setSettings({ ...settings, ugandaServiceFeeMode: mode })} style={{ padding: 10, backgroundColor: settings.ugandaServiceFeeMode === mode ? "#0F766E" : "#334155", borderRadius: 6 }}><Text style={{ color: "white" }}>{mode === "tiered" ? "Uganda tiers" : "4%"}</Text></TouchableOpacity>)}</View>}
      <View style={{ flexDirection: "row", gap: 8 }}><TouchableOpacity disabled={busy} onPress={() => save(false)} style={{ backgroundColor: "#0F766E", padding: 12, borderRadius: 8 }}><Text style={{ color: "white", fontWeight: "700" }}>Save for event</Text></TouchableOpacity><TouchableOpacity disabled={busy} onPress={() => save(true)} style={{ backgroundColor: "#475569", padding: 12, borderRadius: 8 }}><Text style={{ color: "white" }}>Use global</Text></TouchableOpacity></View>
    </>}
    {busy && <ActivityIndicator color="#00D4FF" />}
    {!!message && <Text style={{ color: "#FBBF24" }}>{message}</Text>}
  </View>
}
