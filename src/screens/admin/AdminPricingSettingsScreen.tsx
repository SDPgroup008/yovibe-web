import React, { useEffect, useState } from "react"
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View } from "react-native"
import { useAuth } from "../../contexts/AuthContext"
import { COLORS } from "../../utils/ResponsiveDesign"
import { PlatformPricingService, type PlatformPricingSettings } from "../../services/PlatformPricingService"

const initial: PlatformPricingSettings = {
  commissionPercent: 10,
  serviceFeeEnabled: false,
  ugandaServiceFeeMode: "percentage",
  serviceFeePercent: 4,
}

export default function AdminPricingSettingsScreen() {
  const { user } = useAuth()
  const [settings, setSettings] = useState(initial)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const load = async () => {
    try { setSettings(await PlatformPricingService.get()) }
    catch (error: any) { Alert.alert("Pricing settings", error?.message || "Unable to load settings") }
    finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [])

  if (user?.userType !== "admin") return <View style={styles.center}><Text style={styles.muted}>Administrator access is required.</Text></View>
  if (loading) return <View style={styles.center}><ActivityIndicator color={COLORS.primary} /></View>

  const save = async () => {
    try {
      setSaving(true)
      const next = await PlatformPricingService.save(settings)
      setSettings(next)
      Alert.alert("Saved", "New checkouts will use these pricing settings. Existing tickets and plans are unchanged.")
    } catch (error: any) {
      Alert.alert("Not saved", error?.message || "Unable to update pricing settings")
    } finally { setSaving(false) }
  }

  return <ScrollView contentContainerStyle={styles.page}>
    <Text style={styles.title}>Platform pricing</Text>
    <Text style={styles.subtitle}>These settings apply to new checkouts only. They never rewrite completed ticket, payout, or refund records.</Text>
    <View style={styles.card}>
      <Text style={styles.cardTitle}>Organiser commission</Text>
      <Text style={styles.copy}>The platform retains this percentage of the ticket face price. Buyer service fees are not included in organiser payouts.</Text>
      <View style={styles.choiceRow}>
        {[8, 9, 10, 11, 12, 13, 14, 15].map((value) => <TouchableOpacity key={value} onPress={() => setSettings({ ...settings, commissionPercent: value })} style={[styles.choice, settings.commissionPercent === value && styles.choiceActive]}><Text style={[styles.choiceText, settings.commissionPercent === value && styles.choiceTextActive]}>{value}%</Text></TouchableOpacity>)}
      </View>
    </View>
    <View style={styles.card}>
      <View style={styles.toggleRow}><View style={{ flex: 1 }}><Text style={styles.cardTitle}>Buyer service fee</Text><Text style={styles.copy}>Add a transparent checkout fee to each paid ticket or table. It is not refundable and is off by default.</Text></View><Switch value={settings.serviceFeeEnabled} onValueChange={(serviceFeeEnabled) => setSettings({ ...settings, serviceFeeEnabled })} trackColor={{ false: "#475569", true: COLORS.primary }} /></View>
      {settings.serviceFeeEnabled && <>
        <Text style={styles.rule}>All supported markets: 4% of each purchasable ticket unit, before late fees.</Text>
        <Text style={styles.rule}>Uganda: choose 4% or fixed tiers per purchasable ticket/table: UGX 500 at 5k–19,999; 1k at 20k–44,999; 2k at 45k–89,999; 3k at 90k–149,999; 5k from 150k.</Text>
        <View style={styles.modeRow}>
          <TouchableOpacity onPress={() => setSettings({ ...settings, ugandaServiceFeeMode: "percentage" })} style={[styles.mode, settings.ugandaServiceFeeMode === "percentage" && styles.modeActive]}><Text style={styles.modeText}>Uganda: 4%</Text></TouchableOpacity>
          <TouchableOpacity onPress={() => setSettings({ ...settings, ugandaServiceFeeMode: "tiered" })} style={[styles.mode, settings.ugandaServiceFeeMode === "tiered" && styles.modeActive]}><Text style={styles.modeText}>Uganda: tiers</Text></TouchableOpacity>
        </View>
      </>}
    </View>
    <TouchableOpacity disabled={saving} onPress={save} style={[styles.save, saving && { opacity: 0.6 }]}><Text style={styles.saveText}>{saving ? "Saving…" : "Save pricing settings"}</Text></TouchableOpacity>
  </ScrollView>
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 16, backgroundColor: "#0B1120", flexGrow: 1 }, center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#0B1120" }, title: { color: "#F8FAFC", fontSize: 24, fontWeight: "800" }, subtitle: { color: "#94A3B8", lineHeight: 20 }, card: { backgroundColor: "#121A2B", borderColor: "#22304A", borderWidth: 1, borderRadius: 14, padding: 16, gap: 12 }, cardTitle: { color: "#F8FAFC", fontSize: 17, fontWeight: "700" }, copy: { color: "#94A3B8", lineHeight: 19 }, muted: { color: "#94A3B8" }, choiceRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 }, choice: { minWidth: 50, paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: "#334155", borderRadius: 8, alignItems: "center" }, choiceActive: { borderColor: COLORS.primary, backgroundColor: "#083344" }, choiceText: { color: "#CBD5E1", fontWeight: "700" }, choiceTextActive: { color: COLORS.primary }, toggleRow: { flexDirection: "row", gap: 12, alignItems: "center" }, rule: { color: "#CBD5E1", lineHeight: 20 }, modeRow: { flexDirection: "row", gap: 10 }, mode: { flex: 1, padding: 12, borderWidth: 1, borderColor: "#334155", borderRadius: 8, alignItems: "center" }, modeActive: { borderColor: COLORS.primary, backgroundColor: "#083344" }, modeText: { color: "#F8FAFC", fontWeight: "700" }, save: { backgroundColor: COLORS.primary, padding: 15, alignItems: "center", borderRadius: 10 }, saveText: { color: "#02131A", fontWeight: "800" },
})
