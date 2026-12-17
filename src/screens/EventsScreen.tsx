"use client";

import type React from "react";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  View,
  Text,
  FlatList,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  ImageBackground,
  Platform,
  TextInput,
  RefreshControl,
  Dimensions,
  type LayoutChangeEvent,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useIsFocused } from "../utils/compatNavigation";
import { useCompatNavigation } from "../utils/compatNavigation";
import { useCachedEvents } from "../hooks/useDataCache";
import NotificationService from "../services/NotificationService";
import { useAuth } from "../contexts/AuthContext";
import type { Event } from "../models/Event";
import { SEOMetadata, SCREEN_SEO } from "../components/SEOMetadata";
import { useEventsScroll } from "../hooks/useScrollPersistence";
import { publicSiteUrl } from "../config/runtime";
import { ResponsiveSkeleton } from "../components/SkeletonLoader";
import LegalLinks from "../components/LegalLinks";
import CountrySelector from "../components/CountrySelector";
import { useCountry } from "../contexts/CountryContext";
import { eventDateKey, formatEventDateRange } from "../utils/eventDateTime";
import { composePartialFeaturedRow } from "../utils/featuredEventLayout";

// Responsive design hooks
import { useGridColumns, useLayoutDimensions, useTypography, useSpacing, useDeviceType, BREAKPOINTS } from "../utils/ResponsiveDesign";

const formatCompactEntryFee = (value: unknown): string => {
  const amount = Number(String(value ?? "").replace(/[^0-9.]/g, ""))
  if (!Number.isFinite(amount)) return "0"
  if (amount >= 1_000_000) {
    const compact = (amount / 1_000_000).toFixed(amount % 1_000_000 === 0 ? 0 : 1)
    return `${compact.replace(/\.0$/, "")}M`
  }
  if (amount >= 1_000) {
    const compact = (amount / 1_000).toFixed(amount % 1_000 === 0 ? 0 : 1)
    return `${compact.replace(/\.0$/, "")}K`
  }
  return Math.round(amount).toLocaleString()
};

// Static responsive function for StyleSheet - uses current dimensions
const responsiveSize = (mobile: number, tablet: number, desktop: number): number => {
  const { width } = Dimensions.get('window');
  if (width >= BREAKPOINTS.LARGE_TABLET) return desktop;
  if (width >= BREAKPOINTS.TABLET) return tablet;
  return mobile;
};

type EventsScreenProps = {
  initialSearchQuery?: string;
};

const EventsScreen: React.FC<EventsScreenProps> = ({ initialSearchQuery = "" }) => {
  const navigation = useCompatNavigation()
  const { country, ready, refreshCountries } = useCountry()
  const { data: cachedEvents, loading, refetch } = useCachedEvents(country, ready)
  const { onScroll, onContentSizeChange, restorePosition, scrollRef } = useEventsScroll()
  /* console.log('[EventsScreen] 🏗️ RENDER/MOUNT'); */
  // SEO Metadata for Events page
  const eventSeo = typeof window !== "undefined" && window.location.pathname === "/"
    ? SCREEN_SEO.home
    : SCREEN_SEO.events;
  const seoUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}`
      : `${publicSiteUrl()}/events`;

  // Get responsive values using hooks
  const gridColumns = useGridColumns();
  const layout = useLayoutDimensions();
  const typography = useTypography();
  const spacing = useSpacing();
  const deviceType = useDeviceType();
  const [eventListWidth, setEventListWidth] = useState(0);
  const eventCardHorizontalMargin = deviceType.isLargeScreen || deviceType.isTablet ? 4 : 12;
  const gridHorizontalPadding = deviceType.isLargeScreen ? 24 : 0;
  const gridAvailableWidth = layout.width - gridHorizontalPadding * 2;
  const handleEventListLayout = useCallback((event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    if (width > 0) setEventListWidth(previous => previous === width ? previous : width);
  }, []);

  // Memoize card dimensions to prevent recalculation on every render
  const { cardWidth, cardHeight } = useMemo(() => {
    // Include the visible card margins and the normal grid column gaps. This gives
    // the featured carousel and the catalogue precisely the same row geometry.
    const preferredWidth = (
      gridAvailableWidth
      - eventCardHorizontalMargin * 2 * gridColumns
      - spacing.md * (gridColumns - 1)
    ) / gridColumns;
    // Fill the measured desktop list width while accounting for card margins.
    const availableListWidth = eventListWidth - gridHorizontalPadding * 2;
    const fittingWidth = (availableListWidth - eventCardHorizontalMargin * 2 * gridColumns) / gridColumns;
    const width = deviceType.isLargeScreen && availableListWidth > 0
      ? Math.max(0, fittingWidth)
      : preferredWidth;
    const height = deviceType.isLargeScreen ? layout.imageHeight.small : layout.imageHeight.medium;
    return { cardWidth: width, cardHeight: height };
  }, [gridAvailableWidth, layout.imageHeight, spacing.md, gridColumns, eventCardHorizontalMargin, deviceType.isLargeScreen, eventListWidth, gridHorizontalPadding]);
  const featuredVisibleCards = deviceType.isLargeScreen ? 3 : deviceType.isTablet ? 2 : 1;
  const featuredCardFootprint = cardWidth + eventCardHorizontalMargin * 2;
  // Desktop and tablet card margins provide the same visible 8px gap.
  const featuredCarouselGap = deviceType.isLargeScreen || deviceType.isTablet ? 0 : spacing.md;
  const featuredSlideWidth = featuredCardFootprint + featuredCarouselGap;
  const featuredViewportWidth = featuredCardFootprint * featuredVisibleCards
    + featuredCarouselGap * (featuredVisibleCards - 1);

  const { user, setRedirectIntent } = useAuth();
  const isFocused = useIsFocused();
  const isPublicHomepage = Platform.OS === "web"
    && typeof window !== "undefined"
    && window.location.pathname === "/";


  const events = useMemo<Event[]>(() => {
    const allEvents = Array.isArray(cachedEvents) ? cachedEvents : [];
    return country === 'ALL' ? allEvents : allEvents.filter((event) => (event.countryCode || 'UG') === country);
  }, [cachedEvents, country]);

  // The useScrollPersistence hook automatically restores on mount.
  // We keep this effect for potential future use when useIsFocused
  // properly tracks focus state.
  useEffect(() => {
    /* console.log('[EventsScreen] 👁️ focus effect - isFocused=', isFocused); */
    if (isFocused) restorePosition();
  }, [isFocused]);

  const [filteredEvents, setFilteredEvents] = useState<Event[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [displayedEvents, setDisplayedEvents] = useState<Event[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const featuredCarouselRef = useRef<ScrollView | null>(null);
  const featuredIndexRef = useRef(0);
  const featuredDraggingRef = useRef(false);

  useEffect(() => {
    const normalized = initialSearchQuery.trim();
    if (!normalized) return;
    setSearchQuery(normalized);
    setShowSearch(true);
  }, [initialSearchQuery]);



  // Initial data load only - no reload on focus
  // Update filtered events when events data changes
  useEffect(() => {
    if (events) {
      setFilteredEvents(events);
      setDisplayedEvents(events.slice(0, 20)); // Show first 20 events initially
    }
  }, [events]);

  const featuredEvents = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return events
      .filter((event) => event.isFeatured && event.eventStatus !== "cancelled" && new Date(event.date).getTime() >= today.getTime())
      .sort((left, right) => new Date(left.date).getTime() - new Date(right.date).getTime())
      .slice(0, 6);
  }, [events]);
  const featuredRow = useMemo(
    () => composePartialFeaturedRow(
      featuredEvents,
      displayedEvents,
      featuredVisibleCards,
      deviceType.isLargeScreen || deviceType.isTablet,
    ),
    [featuredEvents, displayedEvents, featuredVisibleCards, deviceType.isLargeScreen, deviceType.isTablet],
  );
  const partialFeaturedCarouselWidth = featuredCardFootprint * featuredEvents.length
    + featuredCarouselGap * Math.max(0, featuredEvents.length - 1);
  const partialFeaturedRowWidth = featuredCardFootprint * (featuredEvents.length + featuredRow.fillerEvents.length)
    + featuredCarouselGap * Math.max(0, featuredEvents.length + featuredRow.fillerEvents.length - 1);
  const featuredMaxIndex = Math.max(0, featuredEvents.length - featuredVisibleCards);
  const canScrollFeatured = featuredMaxIndex > 0;

  // Keep the featured row moving slowly while preserving manual touch/drag.
  useEffect(() => {
    featuredIndexRef.current = 0;
    featuredCarouselRef.current?.scrollTo({ x: 0, animated: false });
    if (!canScrollFeatured) return;

    const timer = setInterval(() => {
      if (featuredDraggingRef.current) return;
      featuredIndexRef.current = featuredIndexRef.current >= featuredMaxIndex
        ? 0
        : featuredIndexRef.current + 1;
      featuredCarouselRef.current?.scrollTo({
        x: featuredIndexRef.current * featuredSlideWidth,
        animated: true,
      });
    }, 7000);

    return () => clearInterval(timer);
  }, [canScrollFeatured, featuredMaxIndex, featuredSlideWidth]);

  const handleFeaturedScrollEnd = useCallback((event: any) => {
    const offset = Number(event?.nativeEvent?.contentOffset?.x || 0);
    featuredIndexRef.current = Math.max(
      0,
      Math.min(featuredMaxIndex, Math.round(offset / featuredSlideWidth)),
    );
    featuredDraggingRef.current = false;
  }, [featuredMaxIndex, featuredSlideWidth]);

  // Update notification badge when screen is focused
  useEffect(() => {
    if (isFocused) {
      loadUnreadCount();
    }
  }, [isFocused]);

  // Listen for new notifications
  useEffect(() => {
    const unsubscribe = NotificationService.addNotificationListener(() => {
      // console.log("EventsScreen: New notification received, updating badge count");
      loadUnreadCount();
    });

    return unsubscribe;
  }, [user]);

  const loadUnreadCount = async () => {
    try {
      const count = await NotificationService.getUnreadCount(user?.uid);
      setUnreadCount(count);
    } catch (error) {
      // console.error("Error loading unread count:", error);
    }
  };

  useEffect(() => {
    if (searchQuery.trim() === "") {
      setFilteredEvents(events || [])
      return
    }

    const query = searchQuery.toLowerCase().trim()

    const filtered = (events || []).filter((event) => {
      // Safely handle possibly undefined/null fields
      const title = event.name?.toLowerCase() || ""
      const venue = event.venueName?.toLowerCase() || ""
      const description = event.description?.toLowerCase() || ""
      const location = event.location?.toLowerCase() || ""

      // Safely handle artists (most common crash source)
      const artistsMatch =
        Array.isArray(event.artists) &&
        event.artists.some((artist) => typeof artist === "string" && artist.toLowerCase().includes(query))

      return (
        title.includes(query) ||
        venue.includes(query) ||
        description.includes(query) ||
        location.includes(query) ||
        artistsMatch
      )
    })

    setFilteredEvents(filtered)
  }, [searchQuery, events])

  useEffect(() => {
    setDisplayedEvents(filteredEvents || []);
  }, [filteredEvents]);

  // Pull-to-refresh handler
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([refetch(), refreshCountries()]);
    setRefreshing(false);
  }, [refetch, refreshCountries]);

  const handleEventSelect = (eventId: string) => {
    navigation.navigate("EventDetail", { eventId });
  };



  /**
   * handleAddEvent
   *
   * Soft-auth behavior:
   * - If user is not authenticated: save redirect intent and open Login (Auth stack).
   * - If user is authenticated and NOT a club_owner: navigate to AddEvent.
   * - If user is authenticated and a club_owner: do nothing (button will be hidden).
   */
  const handleAddEvent = () => {
    // If no user, save redirect intent and navigate to the Auth -> Login screen
    if (!user) {
      try {
        setRedirectIntent({
          routeName: "AddEvent",
          params: {},
        });
      } catch (err) {
        console.warn("Failed to set redirect intent:", err);
      }

      // Navigate to the Auth stack's Login screen (use any cast to avoid type issues)
      ;(navigation as any).navigate("Auth", { screen: "Login" });
      return;
    }

    // If user exists but is a club_owner, do nothing (button should be hidden anyway)
    if (user.userType === "club_owner") {
      return;
    }

    // Authenticated and allowed (user or admin) -> open AddEvent
    ;(navigation as any).navigate("AddEvent");
  };

  const toggleSearch = () => {
    setShowSearch(!showSearch);
    if (showSearch) {
      setSearchQuery("");
    }
  };

  // Check if event is today or tomorrow
  const getDateLabel = (event: Event): { label: string; isSpecial: boolean } => {
    const todayKey = eventDateKey(new Date(), event.countryCode);
    const tomorrowKey = eventDateKey(new Date(Date.now() + 24 * 60 * 60 * 1000), event.countryCode);
    const eventKey = eventDateKey(event.date, event.countryCode);

    if (eventKey === todayKey) {
      return { label: "TODAY", isSpecial: true };
    } else if (eventKey === tomorrowKey) {
      return { label: "TOMORROW", isSpecial: true };
    }
    return { label: formatEventDateRange(event.date, event.endsAt, event.countryCode), isSpecial: false };
  };

  // Memoize renderEventItem to prevent recreation on every render
  const renderEventCard = useCallback((item: Event) => {
    const dateInfo = getDateLabel(item);
    
    return (
    <TouchableOpacity 
      style={[styles.eventCard, { width: cardWidth, marginHorizontal: eventCardHorizontalMargin }]}
      onPress={() => handleEventSelect(item.slug || item.id)}
      accessibilityLabel={`View event: ${item.name}`}
      accessibilityRole="button"
    >
      <ImageBackground 
        source={{ uri: item.posterImageUrl }} 
        style={[styles.eventImage, { height: cardHeight }]}
        loading="lazy"
        accessibilityLabel={`Event poster for ${item.name}`}
      >
        <View style={styles.eventOverlay}>
          <View style={styles.eventBottomOverlay} pointerEvents="none" />
          <View style={styles.eventHeader}>
            <View style={[styles.dateChip, dateInfo.isSpecial && styles.dateChipSpecial]}>
              <Text style={[styles.dateChipText, dateInfo.isSpecial && styles.dateChipTextSpecial]}>{dateInfo.label}</Text>
            </View>
            <View style={styles.feeChips}>
              {item.isFreeEntry ? (
                <View style={styles.feeChip}>
                  <Text style={styles.feeChipText}>Free</Text>
                </View>
              ) : Array.from({ length: Math.ceil(item.entryFees.length / 3) }, (_, rowIndex) => (
                <View key={`fee-row-${rowIndex}`} style={styles.feeChipRow}>
                  {item.entryFees.slice(rowIndex * 3, rowIndex * 3 + 3).map((fee) => (
                    <View key={`${fee.name}-${fee.amount}`} style={styles.feeChip}>
                      <Text style={styles.feeChipText} numberOfLines={1}>
                        {fee.name}: {formatCompactEntryFee(fee.amount)}
                      </Text>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </View>

          <View style={styles.eventBottomContent}>
            <Text style={styles.eventName} numberOfLines={1} ellipsizeMode="tail">{item.name}</Text>
            <View style={styles.eventLocationRow}>
              <Ionicons name="location" size={16} color="#FFFFFF" />
              <Text style={styles.eventLocation} numberOfLines={1} ellipsizeMode="tail">
                {item.location ? `${item.location} • ${item.venueName}` : item.venueName}
              </Text>
            </View>

            <View style={styles.eventFooter}>
              {item.artists.length > 0 && (
                <Text style={styles.artistsPreviewText} numberOfLines={1} ellipsizeMode="tail">
                  {item.artists.slice(0, 2).join(", ")}{item.artists.length > 2 ? ` +${item.artists.length - 2}` : ""}
                </Text>
              )}
            </View>
          </View>
        </View>
      </ImageBackground>
    </TouchableOpacity>
  );
  }, [cardWidth, cardHeight, eventCardHorizontalMargin]);

  const renderEventItem = useCallback(({ item }: { item: Event }) => renderEventCard(item), [renderEventCard]);

  const renderFeaturedCarousel = (width: number) => (
    <ScrollView
      ref={featuredCarouselRef}
      style={[styles.featuredCarousel, { width }]}
      horizontal
      scrollEnabled={canScrollFeatured}
      pagingEnabled={false}
      showsHorizontalScrollIndicator={false}
      snapToInterval={featuredSlideWidth}
      snapToAlignment="start"
      disableIntervalMomentum
      decelerationRate="fast"
      nestedScrollEnabled
      directionalLockEnabled
      alwaysBounceHorizontal
      scrollEventThrottle={16}
      onScrollBeginDrag={() => { featuredDraggingRef.current = true; }}
      onScrollEndDrag={handleFeaturedScrollEnd}
      onMomentumScrollEnd={handleFeaturedScrollEnd}
      contentContainerStyle={[styles.featuredCarouselContent, { columnGap: featuredCarouselGap }]}
    >
      {featuredEvents.map((event) => (
        <View key={event.id} style={{ width: featuredCardFootprint }}>
          {renderEventCard(event)}
        </View>
      ))}
    </ScrollView>
  );

  return (
    <View style={styles.container}>
      {/* SEO Metadata for Events page */}
      <SEOMetadata
        title={eventSeo.title}
        description={eventSeo.description}
        keywords={eventSeo.keywords}
        type={eventSeo.type}
        url={seoUrl}
      />
      <View style={styles.header}>
        <View style={styles.headerHeading}>
          <CountrySelector disabled={user?.userType !== "admin"} />
          <Text style={styles.headerTitle} accessibilityRole="header">Upcoming Events</Text>
        </View>
        <View style={styles.headerActions}>
          {deviceType.isLargeScreen && (!user || user.userType === "regular_user" || user.userType === "admin") && (
            <TouchableOpacity
              style={styles.desktopAddActionButton}
              onPress={handleAddEvent}
              accessibilityRole="button"
              accessibilityLabel="Add event"
            >
              <Text style={styles.desktopAddActionText}>+ Event</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity 
            style={styles.notificationButton} 
            onPress={() => navigation.navigate("Notification" as never)}
          >
            <Ionicons name="notifications" size={24} color="#FFFFFF" />
            {unreadCount > 0 && (
              <View style={styles.notificationBadge}>
                <Text style={styles.notificationBadgeText}>
                  {unreadCount > 99 ? "99+" : unreadCount}
                </Text>
              </View>
            )}
          </TouchableOpacity>
          <TouchableOpacity style={styles.searchButton} onPress={toggleSearch}>
            <Ionicons name="search" size={24} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      </View>

      {showSearch && (
        <View style={styles.searchContainer}>
          <TextInput
            style={styles.searchInput}
            placeholder="Search events, venues, or artists..."
            placeholderTextColor="#999"
            value={searchQuery}
            onChangeText={setSearchQuery}
            autoFocus
          />
        </View>
      )}

      {loading ? (
        <ResponsiveSkeleton variant="list" />
      ) : !filteredEvents || filteredEvents.length === 0 ? (
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>
            {searchQuery ? "No events found matching your search" : "No events found"}
          </Text>
          <Text style={styles.emptySubtext}>
            {searchQuery ? "Try a different search term" : "Check back later for upcoming events"}
          </Text>
        </View>
      ) : (
        <FlatList
          ref={scrollRef}
          onLayout={handleEventListLayout}
          data={featuredRow.remainingEvents}
          keyExtractor={(item) => item.id}
          renderItem={renderEventItem}
          numColumns={gridColumns}
          ListHeaderComponent={featuredEvents.length > 0 ? (
            featuredRow.isPartial ? (
              <View
                style={[styles.featuredPartialRow, { width: partialFeaturedRowWidth }]}
                accessibilityRole="summary"
                accessibilityLabel="YoVibe hot picks"
              >
                <View style={[styles.featuredSection, styles.featuredSectionPartial, {
                  width: partialFeaturedCarouselWidth,
                }]}>
                  {renderFeaturedCarousel(partialFeaturedCarouselWidth)}
                </View>
                {featuredRow.fillerEvents.map((event) => (
                  <View key={event.id} style={{ width: featuredCardFootprint }}>
                    {renderEventCard(event)}
                  </View>
                ))}
              </View>
            ) : (
              <View style={styles.featuredSection} accessibilityRole="summary" accessibilityLabel="YoVibe hot picks">
                {renderFeaturedCarousel(featuredViewportWidth)}
              </View>
            )
          ) : null}
          ListHeaderComponentStyle={styles.featuredHeader}
          getItemLayout={(_: any, index: number) => ({
            length: cardHeight + spacing.md * 2,
            offset: (cardHeight + spacing.md * 2) * Math.floor(index / gridColumns),
            index,
          })}
          ListEmptyComponent={featuredRow.isPartial ? null : <Text style={styles.emptyText}>No upcoming events found</Text>}
          ListFooterComponent={isPublicHomepage ? <LegalLinks /> : null}
          contentContainerStyle={[
            styles.eventsList,
            deviceType.isLargeScreen && styles.desktopEventsList,
            { 
              paddingLeft: gridHorizontalPadding,
              paddingRight: gridHorizontalPadding,
              paddingBottom: isPublicHomepage ? 2 : undefined,
              columnGap: gridColumns > 1 ? spacing.md : 0
            }
          ]}

          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              colors={["#2196F3"]}
              tintColor="#2196F3"
            />
          }
          initialNumToRender={6}
          maxToRenderPerBatch={6}
          windowSize={5}
          removeClippedSubviews={true}
          updateCellsBatchingPeriod={50}
          onContentSizeChange={onContentSizeChange}
          onScroll={onScroll}
        />
      )}

      {/* Floating Add Event Button
          Soft-auth rules:
          - Visible to unauthenticated users (so they can tap and be prompted to login)
          - Visible to authenticated users of type 'user' or 'admin'
          - Hidden for authenticated 'club_owner' users
      */}
      {!deviceType.isLargeScreen && (!user || user.userType === "regular_user" || user.userType === "admin") && (
        <TouchableOpacity style={styles.floatingAddButton} onPress={handleAddEvent}>
          <Ionicons name="add" size={24} color="#FFFFFF" />
        </TouchableOpacity>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0A0A0A",
  },
  // Screen reader only style for SEO - React Native compatible
  srOnly: {
    position: "absolute",
    width: 1,
    height: 1,
    padding: 0,
    margin: -1,
    overflow: "hidden",
    opacity: 0.001,
    zIndex: -1,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: responsiveSize(14, 18, 12),
    paddingTop: Platform.OS === "ios" ? responsiveSize(20, 25, 15) : responsiveSize(10, 15, 10),
    paddingBottom: responsiveSize(7, 9, 6),
    backgroundColor: "#1A1A2E",
  },
  headerTitle: {
    fontSize: responsiveSize(20, 24, 28),
    fontWeight: "800",
    color: "#FFFFFF",
    textShadowColor: "rgba(0, 212, 255, 0.3)",
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 4,
  },
  headerHeading: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
  searchButton: {
    padding: responsiveSize(8, 12, 7),
    backgroundColor: "rgba(0, 212, 255, 0.2)",
    borderRadius: responsiveSize(8, 12, 14),
    borderWidth: 1,
    borderColor: "rgba(0, 212, 255, 0.3)",
  },
  headerActions: {
    flexDirection: "row",
    gap: responsiveSize(6, 8, 5),
  },
  desktopAddActionButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: 40,
    borderRadius: 10,
    backgroundColor: "rgba(0, 212, 255, 0.2)",
    borderWidth: 1,
    borderColor: "rgba(0, 212, 255, 0.45)",
    // headerActions already contributes a 5px desktop gap; the remaining
    // 35px makes the total add-to-notification spacing equal the 40px
    // notification control width.
    marginRight: 35,
  },
  desktopAddActionText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
  },
  notificationButton: {
    padding: responsiveSize(8, 12, 7),
    backgroundColor: "rgba(0, 212, 255, 0.2)",
    borderRadius: responsiveSize(8, 12, 14),
    borderWidth: 1,
    borderColor: "rgba(0, 212, 255, 0.3)",
    position: "relative",
  },
  notificationBadge: {
    position: "absolute",
    top: responsiveSize(2, 3, 4),
    right: responsiveSize(2, 3, 4),
    backgroundColor: "#FF6B6B",
    borderRadius: responsiveSize(8, 10, 12),
    minWidth: responsiveSize(18, 20, 24),
    height: responsiveSize(18, 20, 24),
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: responsiveSize(4, 6, 8),
    borderWidth: 2,
    borderColor: "#0A0A0A",
  },
  notificationBadgeText: {
    color: "#FFFFFF",
    fontSize: responsiveSize(8, 9, 10),
    fontWeight: "bold",
  },
  searchContainer: {
    padding: responsiveSize(14, 18, 24),
    paddingTop: responsiveSize(8, 10, 12),
  },
  searchInput: {
    backgroundColor: "#1E1E1E",
    borderRadius: responsiveSize(8, 12, 14),
    padding: responsiveSize(12, 14, 16),
    color: "#FFFFFF",
    fontSize: responsiveSize(14, 15, 16),
    borderWidth: 1,
    borderColor: "#333",
  },
  eventCard: {
    marginBottom: responsiveSize(16, 20, 28),
    borderRadius: responsiveSize(14, 18, 24),
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.3,
    shadowRadius: responsiveSize(12, 14, 18),
    elevation: 10,
  },
  eventImage: {
    width: "100%",
    height: responsiveSize(220, 260, 320),
  },
  eventOverlay: {
    flex: 1,
    padding: responsiveSize(14, 18, 24),
    justifyContent: "space-between",
  },
  eventBottomOverlay: {
    position: "absolute",
    top: "60%",
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  eventHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  dateChip: {
    backgroundColor: "rgba(0, 212, 255, 0.9)",
    paddingHorizontal: responsiveSize(5, 7, 8),
    paddingVertical: responsiveSize(2, 3, 4),
    borderRadius: responsiveSize(9, 11, 13),
    marginTop: responsiveSize(-5, -6, -8),
  },
  dateChipText: {
    color: "#FFFFFF",
    fontSize: responsiveSize(8, 9, 10),
    fontWeight: "700",
  },
  // Special styles for TODAY/TOMORROW date chips
  dateChipSpecial: {
    backgroundColor: "rgba(0, 212, 255, 0.95)",
    shadowColor: "#00D4FF",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8,
    shadowRadius: 8,
    elevation: 6,
  },
  dateChipTextSpecial: {
    color: "#FFFFFF",
    fontWeight: "800",
    textShadowColor: "rgba(0, 0, 0, 0.5)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  feeChip: {
    backgroundColor: "rgba(255, 215, 0, 0.9)",
    paddingHorizontal: responsiveSize(5, 7, 8),
    paddingVertical: responsiveSize(2, 3, 4),
    borderRadius: responsiveSize(9, 11, 13),
  },
  feeChips: {
    flexDirection: "column",
    alignItems: "flex-end",
    gap: responsiveSize(2, 3, 4),
    maxWidth: "65%",
    marginTop: responsiveSize(-6, -7, -9),
    marginRight: responsiveSize(-4, -6, -8),
  },
  feeChipRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "flex-start",
    gap: responsiveSize(2, 3, 4),
  },
  feeChipText: {
    color: "#000000",
    fontSize: responsiveSize(8, 9, 10),
    fontWeight: "700",
  },
  eventBottomContent: {
    position: "absolute",
    top: "60%",
    right: 0,
    bottom: 0,
    left: 0,
    overflow: "hidden",
    paddingHorizontal: responsiveSize(10, 12, 16),
    paddingTop: 2,
    paddingBottom: responsiveSize(8, 10, 12),
    justifyContent: "flex-start",
  },
  eventName: {
    fontSize: responsiveSize(18, 22, 26),
    fontWeight: "800",
    color: "#FFFFFF",
    marginBottom: responsiveSize(3, 4, 6),
    textShadowColor: "rgba(0,0,0,0.8)",
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 4,
  },
  eventLocationRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: responsiveSize(4, 6, 8),
    minWidth: 0,
  },
  eventLocation: {
    flex: 1,
    minWidth: 0,
    fontSize: responsiveSize(13, 15, 16),
    color: "#FFFFFF",
    marginLeft: responsiveSize(4, 6, 8),
    opacity: 0.9,
  },
  eventFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    minWidth: 0,
  },
  artistsPreviewText: {
    flex: 1,
    minWidth: 0,
    textAlign: "left",
    color: "#FFFFFF",
    fontSize: responsiveSize(10, 11, 12),
    opacity: 0.8,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#0A0A0A",
  },
  loadingText: {
    color: "#FFFFFF",
    marginTop: responsiveSize(12, 14, 16),
    fontSize: responsiveSize(14, 15, 16),
  },
  emptyContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: responsiveSize(24, 32, 40),
  },
  emptyText: {
    color: "#FFFFFF",
    fontSize: responsiveSize(16, 18, 20),
    fontWeight: "700",
    textAlign: "center",
    marginBottom: responsiveSize(6, 8, 10),
  },
  emptySubtext: {
    color: "#999999",
    fontSize: responsiveSize(13, 15, 16),
    textAlign: "center",
    lineHeight: responsiveSize(20, 22, 26),
  },
  eventsList: {
    paddingBottom: responsiveSize(80, 100, 120),
    alignItems: 'center',
  },
  desktopEventsList: {
    alignItems: 'stretch',
  },
  featuredSection: {
    width: "100%",
    alignItems: "flex-start",
    paddingTop: responsiveSize(4, 6, 8),
    paddingBottom: responsiveSize(6, 8, 10),
  },
  featuredPartialRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    alignSelf: "flex-start",
  },
  featuredSectionPartial: {
    paddingTop: 0,
    paddingBottom: 0,
  },
  featuredHeader: {
    width: "100%",
    alignSelf: "stretch",
  },
  featuredCarousel: {
    alignSelf: "flex-start",
  },
  featuredCarouselContent: {
    flexDirection: "row",
    alignItems: "flex-start",
  },
  floatingAddButton: {
    position: "absolute",
    bottom: responsiveSize(20, 25, 30),
    right: responsiveSize(15, 20, 25),
    width: responsiveSize(48, 56, 64),
    height: responsiveSize(48, 56, 64),
    borderRadius: responsiveSize(24, 28, 32),
    backgroundColor: "#000000",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#00D4FF",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8,
    shadowRadius: responsiveSize(8, 12, 16),
    elevation: 12,
    transform: [{ translateY: -responsiveSize(48, 56, 64) }],
    borderWidth: 2,
    borderColor: "rgba(0, 212, 255, 0.6)",
  },
})

export default EventsScreen
