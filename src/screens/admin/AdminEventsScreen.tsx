"use client"

import type React from "react"
import { useState, useEffect, useMemo } from "react"
import { View, Text, StyleSheet, FlatList, TouchableOpacity, Image, Alert, ActivityIndicator, Modal, TextInput } from "react-native"
import { Ionicons } from "@expo/vector-icons"
import SupabaseService from "../../services/SupabaseService"
import { supabase } from "../../config/supabase"
import { useAuth } from "../../contexts/AuthContext"
import type { Event } from "../../models/Event"
import type { AdminEventsScreenProps } from "../../navigation/types"
import { ResponsiveSkeleton } from "../../components/SkeletonLoader"

const AdminEventsScreen: React.FC<AdminEventsScreenProps> = ({ navigation }) => {
  const { user: currentUser } = useAuth()
  const [events, setEvents] = useState<Event[]>([])
  const [search, setSearch] = useState("")
  const filteredEvents = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    if (!query) return events
    return events.filter((event) => [event.name, event.venueName, event.slug]
      .some((value) => String(value || "").toLocaleLowerCase().includes(query)))
  }, [events, search])
  const [loading, setLoading] = useState(true)
  const [statusModalVisible, setStatusModalVisible] = useState(false)
  const [selectedEvent, setSelectedEvent] = useState<Event | null>(null)
  const [actionStatus, setActionStatus] = useState<"cancelled" | "postponed" | null>(null)
  const [postponedDate, setPostponedDate] = useState("")
  const [statusUpdating, setStatusUpdating] = useState(false)
  const [reportDownloading, setReportDownloading] = useState<string | null>(null)
  const [featureUpdatingEventId, setFeatureUpdatingEventId] = useState<string | null>(null)

  useEffect(() => {
    if (currentUser?.userType !== "admin") {
      Alert.alert("Access Denied", "You don't have permission to access this page")
      navigation.goBack()
      return
    }
    loadEvents()
    // Compat navigation is recreated on render; depending on it here causes
    // typing into search to reload the list and unmount the input.
  }, [currentUser?.userType])

  const loadEvents = async () => {
    try {
      setLoading(true)
      const eventsList = await SupabaseService.getEvents()
      setEvents(eventsList)
    } catch (error) {
      console.error("Error loading events:", error)
      Alert.alert("Error", "Failed to load events")
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteEvent = (eventId: string) => {
    const confirmed = window.confirm("Are you sure you want to delete this event? This action cannot be undone.")
    if (confirmed) performDelete(eventId)
  }

  const performDelete = async (eventId: string) => {
    try {
      setLoading(true)
      await SupabaseService.adminDeleteEvent(eventId)
      setEvents((current) => current.filter((item) => item.id !== eventId && item.slug !== eventId))
      Alert.alert("Success", "Event deleted successfully")
      await loadEvents()
    } catch (error) {
      console.error("Error deleting event:", error)
      Alert.alert("Error", "Failed to delete event")
      setLoading(false)
    }
  }

  const handleToggleFeature = async (event: Event) => {
    const eventId = event.slug || event.id
    if (featureUpdatingEventId === eventId) return

    try {
      setFeatureUpdatingEventId(eventId)
      const updated = await SupabaseService.adminSetEventFeatured(eventId, !event.isFeatured)
      setEvents((current) => current.map((item) => (
        item.id === updated.eventSlug || item.slug === updated.eventSlug
          ? { ...item, isFeatured: updated.isFeatured }
          : item
      )))
      Alert.alert("Success", `Event ${updated.isFeatured ? "featured" : "unfeatured"} successfully`)
    } catch (error) {
      console.error("Error updating event:", error)
      Alert.alert("Error", error instanceof Error ? error.message : "Failed to update event")
    } finally {
      setFeatureUpdatingEventId(null)
    }
  }

  const openStatusModal = (event: Event, action: "cancelled" | "postponed") => {
    setSelectedEvent(event)
    setActionStatus(action)
    setPostponedDate("")
    setStatusModalVisible(true)
  }

  const confirmStatusChange = async () => {
    if (!selectedEvent || !actionStatus) return
    if (actionStatus === "postponed" && !postponedDate.trim()) {
      Alert.alert("Date Required", "Please enter a new date for the postponed event")
      return
    }
    setStatusUpdating(true)
    try {
      await SupabaseService.updateEvent(selectedEvent.slug || selectedEvent.id, {
        eventStatus: actionStatus,
        ...(actionStatus === "postponed" && postponedDate.trim()
          ? { postponedTo: new Date(postponedDate) }
          : {}),
      } as any)
      setStatusModalVisible(false)
      Alert.alert("Success", `Event ${actionStatus === "cancelled" ? "cancelled" : "postponed"} successfully`)
      loadEvents()
    } catch (error) {
      console.error("Error updating event status:", error)
      Alert.alert("Error", "Failed to update event status")
    } finally {
      setStatusUpdating(false)
    }
  }

  const handleViewEvent = (eventId: string) => {
    navigation.navigate("EventDetail", { eventId })
  }

  // ── Sales report export (Phase 3, 3.3) — professional PDF ────────────
  const downloadPdf = (pdfBase64: string, filename: string) => {
    const bytes = Uint8Array.from(atob(pdfBase64), (c) => c.charCodeAt(0))
    const blob = new Blob([bytes], { type: "application/pdf" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const handleDownloadReport = async (eventId: string) => {
    try {
      setReportDownloading(eventId)
      const { data: { session } } = await supabase.auth.getSession()
      const token = session?.access_token
      if (!token) { Alert.alert("Session Expired", "Please sign in again."); return }

      const response = await fetch("/.netlify/functions/sales-report", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
        body: JSON.stringify({ eventId }),
      })
      const data = await response.json()
      if (!response.ok || !data.success) {
        Alert.alert("Report Failed", data.error || "Failed to generate report")
        return
      }

      const s = data.summary
      const summaryText = `Tickets: ${s.soldCount}\nGross: UGX ${s.gross.toLocaleString()}\nPlatform commission: UGX ${s.commission.toLocaleString()}\nNet to venue: UGX ${s.venueRevenue.toLocaleString()}\nRefunds: ${s.completedRefunds} (UGX ${s.refundAmount.toLocaleString()})\nPayouts: UGX ${s.payoutsTotal.toLocaleString()}\nClawbacks: UGX ${s.clawbacks.toLocaleString()}`

      if (typeof document !== "undefined" && data.pdfBase64) {
        downloadPdf(data.pdfBase64, `${eventId}-sales-report.pdf`)
        Alert.alert("Report Downloaded", `PDF report exported for ${s.eventName}.\n\n${summaryText}`)
      } else if (typeof document !== "undefined" && data.csv) {
        // Fallback: CSV if the PDF was unavailable
        const blob = new Blob([data.csv], { type: "text/csv;charset=utf-8;" })
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = `${eventId}-sales-report.csv`
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        Alert.alert("Report Downloaded", `CSV exported (PDF unavailable).\n\n${summaryText}`)
      } else {
        Alert.alert("Sales Report", summaryText)
      }
    } catch (error) {
      console.error("Report error:", error)
      Alert.alert("Error", "Failed to download report")
    } finally {
      setReportDownloading(null)
    }
  }

  const getStatusBadge = (event: Event) => {
    const status = event.eventStatus || "scheduled"
    const config: Record<string, { label: string; color: string; bg: string }> = {
      scheduled: { label: "Scheduled", color: "#4CAF50", bg: "rgba(76,175,80,0.15)" },
      cancelled: { label: "Cancelled", color: "#FF6B6B", bg: "rgba(255,107,107,0.15)" },
      postponed: { label: "Postponed", color: "#F59E0B", bg: "rgba(245,158,11,0.15)" },
    }
    return config[status] || config.scheduled
  }

  const renderEventItem = ({ item }: { item: Event }) => {
    const badge = getStatusBadge(item)
    return (
      <View style={styles.eventCard}>
        <Image source={{ uri: item.posterImageUrl }} style={styles.eventImage} loading="lazy" />
        <View style={styles.eventContent}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <Text style={styles.eventName}>{item.name}</Text>
            <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
              <Text style={[styles.statusBadgeText, { color: badge.color }]}>{badge.label}</Text>
            </View>
          </View>
          <Text style={styles.eventVenue}>{item.venueName}</Text>
          <Text style={styles.eventDate}>{item.date.toDateString()}</Text>
          <View style={styles.actionButtons}>
            <TouchableOpacity style={[styles.actionButton, styles.viewButton]} onPress={() => handleViewEvent(item.id)}>
              <Ionicons name="eye-outline" size={18} color="#FFFFFF" />
              <Text style={styles.actionButtonText}>View</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.actionButton, styles.cancelButton]} onPress={() => openStatusModal(item, "cancelled")}>
              <Ionicons name="close-circle-outline" size={18} color="#FFFFFF" />
              <Text style={styles.actionButtonText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.actionButton, styles.postponeButton]} onPress={() => openStatusModal(item, "postponed")}>
              <Ionicons name="calendar-outline" size={18} color="#FFFFFF" />
              <Text style={styles.actionButtonText}>Postpone</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.actionButton, styles.reportButton]} onPress={() => handleDownloadReport(item.id)} disabled={reportDownloading === item.id}>
              {reportDownloading === item.id ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Ionicons name="download-outline" size={18} color="#FFFFFF" />
              )}
              <Text style={styles.actionButtonText}>Report</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.actionButton, item.isFeatured ? styles.unfeaturedButton : styles.featuredButton]}
              onPress={() => handleToggleFeature(item)}
              disabled={featureUpdatingEventId === (item.slug || item.id)}
              accessibilityState={{ disabled: featureUpdatingEventId === (item.slug || item.id) }}
            >
              {featureUpdatingEventId === (item.slug || item.id) ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Ionicons name={item.isFeatured ? "star-outline" : "star"} size={18} color="#FFFFFF" />
              )}
              <Text style={styles.actionButtonText}>{item.isFeatured ? "Unfeature" : "Feature"}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.actionButton, styles.deleteButton]} onPress={() => handleDeleteEvent(item.id)}>
              <Ionicons name="trash-outline" size={18} color="#FFFFFF" />
              <Text style={styles.actionButtonText}>Delete</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    )
  }

  if (loading) {
    return <ResponsiveSkeleton variant="table" />
  }

  return (
    <View style={styles.container}>
      <Text style={styles.headerText}>Manage Events</Text>
      <Text style={styles.subHeaderText}>Total Events: {events.length}</Text>
      <View style={styles.searchContainer}>
        <Ionicons name="search" size={20} color="#94A3B8" />
        <TextInput
          style={styles.searchInput}
          value={search}
          onChangeText={setSearch}
          placeholder="Search event name, venue or slug"
          placeholderTextColor="#94A3B8"
          accessibilityLabel="Search events"
        />
        {!!search && <TouchableOpacity onPress={() => setSearch("")} accessibilityRole="button" accessibilityLabel="Clear search"><Ionicons name="close-circle" size={20} color="#94A3B8" /></TouchableOpacity>}
      </View>
      {!!search.trim() && <Text style={styles.resultCount}>{filteredEvents.length} matching {filteredEvents.length === 1 ? "event" : "events"}</Text>}
      <FlatList
        data={filteredEvents}
        keyExtractor={(item) => item.id}
        renderItem={renderEventItem}
        contentContainerStyle={styles.listContainer}
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyText}>{search.trim() ? "No matching events found" : "No events found"}</Text>
          </View>
        }
      />
      <Modal visible={statusModalVisible} transparent animationType="fade" onRequestClose={() => setStatusModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>
              {actionStatus === "cancelled" ? "Cancel Event" : "Postpone Event"}
            </Text>
            <Text style={styles.modalSub}>
              {actionStatus === "cancelled"
                ? "This will mark the event as cancelled. All ticket purchasers will be eligible for refunds."
                : "Set a new date for this event. Existing tickets remain valid."}
            </Text>
            <Text style={styles.modalEventName}>{selectedEvent?.name}</Text>
            {actionStatus === "postponed" && (
              <TextInput
                style={styles.dateInput}
                value={postponedDate}
                onChangeText={setPostponedDate}
                placeholder="New date (YYYY-MM-DD)"
                placeholderTextColor="#888"
              />
            )}
            <View style={styles.modalRow}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setStatusModalVisible(false)}>
                <Text style={styles.modalCancelBtnText}>Go Back</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalConfirmBtn} onPress={confirmStatusChange} disabled={statusUpdating}>
                {statusUpdating ? (
                  <ActivityIndicator size="small" color="#FFF" />
                ) : (
                  <Text style={styles.modalConfirmBtnText}>
                    {actionStatus === "cancelled" ? "Confirm Cancellation" : "Confirm Postponement"}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0a0a0f", padding: 16 },
  headerText: { fontSize: 24, fontWeight: "800", color: "#FFFFFF", marginBottom: 4, letterSpacing: -0.5 },
  subHeaderText: { fontSize: 14, color: "#888", marginBottom: 16 },
  searchContainer: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#13131a", borderWidth: 1, borderColor: "#334155", borderRadius: 10, paddingHorizontal: 12, marginBottom: 12 },
  searchInput: { flex: 1, color: "#fff", paddingVertical: 12, fontSize: 14 },
  resultCount: { color: "#94A3B8", fontSize: 13, marginBottom: 12 },
  loadingContainer: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#0a0a0f" },
  loadingText: { color: "#FFFFFF", marginTop: 16 },
  listContainer: { paddingBottom: 16 },
  eventCard: { backgroundColor: "#13131a", borderRadius: 14, overflow: "hidden", marginBottom: 16, borderWidth: 1, borderColor: "rgba(255,255,255,0.06)" },
  eventImage: { width: "100%", height: 140 },
  eventContent: { padding: 16 },
  eventName: { fontSize: 18, fontWeight: "700", color: "#FFFFFF", flex: 1 },
  statusBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  statusBadgeText: { fontSize: 11, fontWeight: "700" },
  eventVenue: { fontSize: 14, color: "#2196F3", marginBottom: 2 },
  eventDate: { fontSize: 13, color: "#888", marginBottom: 14 },
  actionButtons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  actionButton: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, gap: 4 },
  actionButtonText: { color: "#FFFFFF", fontSize: 12, fontWeight: "600" },
  viewButton: { backgroundColor: "#2196F3" },
  cancelButton: { backgroundColor: "#DC2626" },
  postponeButton: { backgroundColor: "#F59E0B" },
  reportButton: { backgroundColor: "#8B5CF6" },
  featuredButton: { backgroundColor: "#FFD700" },
  unfeaturedButton: { backgroundColor: "#333" },
  deleteButton: { backgroundColor: "rgba(255,59,48,0.2)" },
  emptyContainer: { padding: 24, alignItems: "center" },
  emptyText: { color: "#888", fontSize: 16 },
  modalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.7)", justifyContent: "center", alignItems: "center", padding: 24 },
  modalBox: { backgroundColor: "#1a1a2e", borderRadius: 20, padding: 24, width: "100%", maxWidth: 420, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" },
  modalTitle: { fontSize: 20, fontWeight: "800", color: "#FFF", marginBottom: 8 },
  modalSub: { fontSize: 13, color: "#888", lineHeight: 20, marginBottom: 16 },
  modalEventName: { fontSize: 16, fontWeight: "600", color: "#F59E0B", marginBottom: 16 },
  dateInput: { backgroundColor: "#0a0a0f", color: "#FFF", padding: 14, borderRadius: 10, fontSize: 14, marginBottom: 20, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" },
  modalRow: { flexDirection: "row", gap: 12 },
  modalCancelBtn: { flex: 1, padding: 14, borderRadius: 10, backgroundColor: "#222", alignItems: "center" },
  modalCancelBtnText: { color: "#888", fontWeight: "600", fontSize: 14 },
  modalConfirmBtn: { flex: 1, padding: 14, borderRadius: 10, backgroundColor: "#2196F3", alignItems: "center" },
  modalConfirmBtnText: { color: "#FFF", fontWeight: "700", fontSize: 14 },
})

export default AdminEventsScreen
