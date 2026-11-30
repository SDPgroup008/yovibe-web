"use client"

import type React from "react"
import { useState, useEffect, useMemo } from "react"
import { View, Text, StyleSheet, FlatList, TouchableOpacity, Image, Alert, ActivityIndicator, TextInput } from "react-native"
import { Ionicons } from "@expo/vector-icons"
import SupabaseService from "../../services/SupabaseService"
import { useAuth } from "../../contexts/AuthContext"
import type { Venue } from "../../models/Venue"
import type { AdminVenuesScreenProps } from "../../navigation/types"
import { ResponsiveSkeleton } from "../../components/SkeletonLoader"

const AdminVenuesScreen: React.FC<AdminVenuesScreenProps> = ({ navigation }) => {
  const { user: currentUser } = useAuth()
  const [venues, setVenues] = useState<Venue[]>([])
  const [search, setSearch] = useState("")
  const filteredVenues = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    if (!query) return venues
    return venues.filter((venue) => [venue.name, venue.location, venue.slug || venue.id]
      .some((value) => String(value || "").toLocaleLowerCase().includes(query)))
  }, [venues, search])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (currentUser?.userType !== "admin") {
      Alert.alert("Access Denied", "You don't have permission to access this page")
      navigation.goBack()
      return
    }

    loadVenues()
    // Compat navigation is recreated on render; depending on it here causes
    // typing into search to reload the list and unmount the input.
  }, [currentUser?.userType])

  const loadVenues = async () => {
    try {
      setLoading(true)
      const venuesList = await SupabaseService.getVenues()
      setVenues(venuesList)
    } catch (error) {
      console.error("Error loading venues:", error)
      Alert.alert("Error", "Failed to load venues")
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteVenue = (venueId: string) => {
    // Use a simple confirm dialog instead of Alert.alert for web compatibility
    const confirmed = window.confirm("Are you sure you want to delete this venue? This action cannot be undone.")
    
    if (confirmed) {
      performDelete(venueId)
    }
  }

  const performDelete = async (venueId: string) => {
    try {
      setLoading(true)
      /* console.log("[AdminVenuesScreen] Deleting venue:", venueId) */
      
      const result = await SupabaseService.adminDeleteVenue(venueId)
      /* console.log("[AdminVenuesScreen] Venue and events deleted successfully") */

      setVenues((current) => current.filter((venue) => venue.id !== venueId))
      const deletedEvents = result.deletedEventCount || 0
      Alert.alert(
        "Success",
        `Venue deleted successfully${deletedEvents === 1 ? "; 1 associated event was also deleted" : deletedEvents > 1 ? `; ${deletedEvents} associated events were also deleted` : ""}`,
      )
      await loadVenues()
    } catch (error) {
      console.error("[AdminVenuesScreen] Error deleting venue:", error)
      Alert.alert("Error", "Failed to delete venue")
      setLoading(false)
    }
  }

  const handleViewVenue = (venueId: string) => {
    navigation.navigate("VenueDetail", { venueId })
  }

  const renderVenueItem = ({ item }: { item: Venue }) => (
    <View style={styles.venueCard}>
      <Image source={{ uri: item.backgroundImageUrl }} style={styles.venueImage} />
      <View style={styles.venueContent}>
        <Text style={styles.venueName}>{item.name}</Text>
        <Text style={styles.venueLocation}>{item.location}</Text>
        <Text style={styles.venueCategories}>{item.categories.join(", ")}</Text>

        <View style={styles.actionButtons}>
          <TouchableOpacity style={[styles.actionButton, styles.viewButton]} onPress={() => handleViewVenue(item.id)}>
            <Ionicons name="eye-outline" size={20} color="#FFFFFF" />
            <Text style={styles.actionButtonText}>View</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.actionButton, styles.deleteButton]}
            onPress={() => handleDeleteVenue(item.id)}
          >
            <Ionicons name="trash-outline" size={20} color="#FFFFFF" />
            <Text style={styles.actionButtonText}>Delete</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  )

  if (loading) {
    return <ResponsiveSkeleton variant="table" />
  }

  return (
    <View style={styles.container}>
      <Text style={styles.headerText}>Manage Venues</Text>
      <Text style={styles.subHeaderText}>Total Venues: {venues.length}</Text>

      <View style={styles.searchContainer}>
        <Ionicons name="search" size={20} color="#94A3B8" />
        <TextInput style={styles.searchInput} value={search} onChangeText={setSearch}
          placeholder="Search venue name, location or slug" placeholderTextColor="#94A3B8" accessibilityLabel="Search venues" />
        {!!search && <TouchableOpacity onPress={() => setSearch("")} accessibilityRole="button" accessibilityLabel="Clear search"><Ionicons name="close-circle" size={20} color="#94A3B8" /></TouchableOpacity>}
      </View>
      {!!search.trim() && <Text style={styles.resultCount}>{filteredVenues.length} matching {filteredVenues.length === 1 ? "venue" : "venues"}</Text>}

      <FlatList
        data={filteredVenues}
        keyExtractor={(item) => item.id}
        renderItem={renderVenueItem}
        contentContainerStyle={styles.listContainer}
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyText}>{search.trim() ? "No matching venues found" : "No venues found"}</Text>
          </View>
        }
      />
    </View>
  )
}

const styles = StyleSheet.create({
  searchContainer: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#13131a", borderWidth: 1, borderColor: "#334155", borderRadius: 10, paddingHorizontal: 12, marginBottom: 12 },
  searchInput: { flex: 1, color: "#fff", paddingVertical: 12, fontSize: 14 },
  resultCount: { color: "#94A3B8", fontSize: 13, marginBottom: 12 },
  container: {
    flex: 1,
    backgroundColor: "#121212",
    padding: 16,
  },
  headerText: {
    fontSize: 24,
    fontWeight: "bold",
    color: "#FFFFFF",
    marginBottom: 8,
  },
  subHeaderText: {
    fontSize: 16,
    color: "#BBBBBB",
    marginBottom: 16,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#121212",
  },
  loadingText: {
    color: "#FFFFFF",
    marginTop: 16,
  },
  listContainer: {
    paddingBottom: 16,
  },
  venueCard: {
    backgroundColor: "#1E1E1E",
    borderRadius: 8,
    overflow: "hidden",
    marginBottom: 16,
  },
  venueImage: {
    width: "100%",
    height: 120,
  },
  venueContent: {
    padding: 16,
  },
  venueName: {
    fontSize: 18,
    fontWeight: "bold",
    color: "#FFFFFF",
    marginBottom: 4,
  },
  venueLocation: {
    fontSize: 14,
    color: "#BBBBBB",
    marginBottom: 4,
  },
  venueCategories: {
    fontSize: 14,
    color: "#2196F3",
    marginBottom: 16,
  },
  actionButtons: {
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  actionButton: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 4,
    marginLeft: 8,
  },
  viewButton: {
    backgroundColor: "#2196F3",
  },
  deleteButton: {
    backgroundColor: "#FF3B30",
  },
  actionButtonText: {
    color: "#FFFFFF",
    marginLeft: 4,
    fontSize: 14,
  },
  emptyContainer: {
    padding: 24,
    alignItems: "center",
  },
  emptyText: {
    color: "#FFFFFF",
    fontSize: 16,
  },
})

export default AdminVenuesScreen
