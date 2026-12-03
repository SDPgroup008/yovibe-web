/**
 * Simple in-memory cache with TTL (Time To Live) support
 * Prevents redundant data fetching when navigating between screens
 */

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number; // Time to live in milliseconds
}

export interface CacheSnapshot<T> {
  data: T;
  isFresh: boolean;
}

class Cache {
  private cache = new Map<string, CacheEntry<any>>();
  private eventListeners = new Set<() => void>();

  onEventInvalidated(listener: () => void): () => void {
    this.eventListeners.add(listener);
    return () => { this.eventListeners.delete(listener); };
  }

  /**
   * Get data from cache if it exists and hasn't expired
   */
  get<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;

    const now = Date.now();
    if (now - entry.timestamp > entry.ttl) {
      return null;
    }

    return entry.data;
  }

  /** Returns cached data even after its TTL so screens can refresh in place. */
  peek<T>(key: string): CacheSnapshot<T> | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    return { data: entry.data as T, isFresh: Date.now() - entry.timestamp <= entry.ttl };
  }

  /**
   * Set data in cache with TTL
   */
  set<T>(key: string, data: T, ttl: number = 5 * 60 * 1000): void { // Default 5 minutes
    this.cache.set(key, {
      data,
      timestamp: Date.now(),
      ttl
    });
  }

  /**
   * Remove specific entry from cache
   */
  delete(key: string): void {
    this.cache.delete(key);
  }

  deleteMatching(prefix: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  invalidateEvent(eventId: string): void {
    this.delete(CACHE_KEYS.EVENT_DETAILS(eventId));
    // Callers may hold an event UUID while public routes use its slug. Event
    // details are small, so clear the detail group rather than risk stale data.
    this.deleteMatching("event_");
    this.delete(CACHE_KEYS.EVENTS);
    this.deleteMatching(`${CACHE_KEYS.EVENTS}:`);
    this.delete(CACHE_KEYS.VENUE_EVENT_SLUGS);
    this.deleteMatching(`${CACHE_KEYS.VENUE_EVENT_SLUGS}:`);
    this.eventListeners.forEach(listener => listener());
  }

  invalidateVenue(venueId: string): void {
    this.delete(CACHE_KEYS.VENUE_DETAILS(venueId));
    this.delete(CACHE_KEYS.VENUE_PAGE(venueId));
    this.deleteMatching("venue_");
    this.delete(CACHE_KEYS.VENUES);
    this.deleteMatching(`${CACHE_KEYS.VENUES}:`);
  }

  /**
   * Clear all cache entries
   */
  clear(): void {
    this.cache.clear();
  }

  /**
   * Get cache size
   */
  size(): number {
    return this.cache.size;
  }

  /**
   * Clean expired entries
   */
  clean(): void {
    const now = Date.now();
    for (const [key, entry] of this.cache.entries()) {
      if (now - entry.timestamp > entry.ttl) {
        this.cache.delete(key);
      }
    }
  }
}

// Global cache instance
export const dataCache = new Cache();

// Cache keys for different data types
export const CACHE_KEYS = {
  EVENTS: 'events',
  VENUE_EVENT_SLUGS: 'venue_event_slugs',
  VENUES: 'venues',
  EVENT_DETAILS: (id: string) => `event_${id}`,
  VENUE_DETAILS: (id: string) => `venue_${id}`,
  VENUE_PAGE: (id: string) => `venue_page_${id}`,
  USER_TICKETS: (userId: string) => `user_tickets_${userId}`,
  NOTIFICATIONS: (userId: string) => `notifications_${userId}`,
  VIBE_IMAGES: (venueId: string, date: string) => `vibe_images_${venueId}_${date}`,
} as const;
