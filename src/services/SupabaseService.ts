import "react-native-get-random-values"
import { supabase, supabaseAnonKey, supabaseUrl } from "../config/supabase"
import { uploadToR2 } from "./R2Service"
import { Dimensions } from "react-native"
import type { User, UserType } from "../models/User"
import type { Venue, WeeklyProgramValue } from "../models/Venue"
import type { VenueGalleryItem } from "../models/VenueGalleryItem"
import type { Event, EventCreatorType } from "../models/Event"
import type { VibeImage } from "../models/VibeImage"
import type { VenueOwnershipRequest } from "../models/VenueOwnershipRequest"
import { v4 as uuidv4 } from "uuid"
import { dataCache } from "../utils/cache"

const FUNCTIONS_BASE_URL =
  process.env.EXPO_PUBLIC_FUNCTIONS_BASE_URL ||
  process.env.NEXT_PUBLIC_FUNCTIONS_BASE_URL ||
  process.env.EXPO_PUBLIC_SITE_URL ||
  process.env.NEXT_PUBLIC_SITE_URL ||
  ""

const resolveFunctionUrl = (functionName: string): string => {
  const base = FUNCTIONS_BASE_URL.replace(/\/$/, "")
  return base ? `${base}/.netlify/functions/${functionName}` : `/.netlify/functions/${functionName}`
}

type AdminDeleteResource = "user" | "venue" | "event"

type AdminSoftDeleteResult = {
  success: true
  resource: AdminDeleteResource
  id: string
  deletedEventCount?: number
}

type AdminEventFeatureResult = {
  success: true
  eventSlug: string
  isFeatured: boolean
}

export type AdminHardDeleteBlocker = {
  key: string
  label: string
  count: number
}

export type AdminHardDeletePreflight = {
  canHardDelete: boolean
  authAlreadyDeleted: boolean
  blockers: AdminHardDeleteBlocker[]
}

// Responsive breakpoints for image loading optimization
const { width: screenWidth } = Dimensions.get('window');
const isSmallDevice = screenWidth < 380;
const isTablet = screenWidth >= 768;
const isLargeScreen = screenWidth >= 1024;

// Generate slug from name
export const generateSlug = (name: string): string => {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
};

type PersistedEventCreatorType = "user" | "club_owner" | "admin"

const normalizeEventCreatorType = (creatorType?: EventCreatorType): PersistedEventCreatorType => {
  if (creatorType === "regular_user" || creatorType === "user") return "user"
  if (creatorType === "club_owner" || creatorType === "admin") return creatorType
  throw new Error("Only regular users, venue owners, and administrators can create events")
}

// Determine optimal image size based on device
const getOptimalImageSize = (): { width: number; quality: number } => {
  if (isSmallDevice) return { width: 400, quality: 75 };
  if (isTablet) return { width: 800, quality: 85 };
  return { width: 1200, quality: 90 };
};

async function loadPublicPages<T>(page: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  const size = 500;
  for (let start = 0; ; start += size) {
    const { data, error } = await page(start, start + size - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < size) return rows;
  }
}

class SupabaseService {
  private static instance: SupabaseService;

  private constructor() {
    // SupabaseService initialized
  }

  public static getInstance(): SupabaseService {
    if (!SupabaseService.instance) {
      SupabaseService.instance = new SupabaseService();
    }
    return SupabaseService.instance;
  }

  // ============ Auth Methods ============

  async signUp(email: string, password: string, userType: "regular_user" | "club_owner" | "admin"): Promise<void> {
    try {
      /* console.log("SupabaseService.signUp: Starting sign up for:", email); */

      // Create auth user
      const { data: authData, error: authError } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            user_type: userType,
          },
        },
      });

      if (authError) throw authError;

      if (!authData.user) {
        throw new Error("Failed to create user in authentication system");
      }

      const uid = authData.user.id;

      // Create or update user profile in public.users table
      const { error: profileError } = await supabase
        .from("users")
        .upsert(
          {
            uid,
            email,
            user_type: userType,
            created_at: new Date().toISOString(),
            last_login_at: new Date().toISOString(),
            is_deleted: false,
          },
          { onConflict: "uid" }
        );

      if (profileError) {
        console.error("SupabaseService.signUp: Error creating/updating profile:", profileError);
        throw profileError;
      }

      /* console.log("SupabaseService.signUp: Sign up successful. Profile created in public.users"); */
    } catch (error) {
      console.error("SupabaseService.signUp: Error:", error);
      throw error;
    }
  }

  async signIn(email: string, password: string): Promise<void> {
    /* console.log("SupabaseService.signIn: Starting sign in for", email); */
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) throw error;

      /* console.log("SupabaseService.signIn: Sign in successful, UID:", data.user.id); */

      // Ensure profile exists (handles edge case where profile was never created)
      await this.ensureUserProfile(data.user);
    } catch (error) {
      console.error("SupabaseService.signIn: Error signing in:", error);
      throw error;
    }
  }

  async signOut(): Promise<void> {
    try {
      await supabase.auth.signOut();
      /* console.log("SupabaseService: Signed out successfully"); */
    } catch (error) {
      console.error("SupabaseService: Error during sign out:", error);
    }
  }

  // ============ User Methods ============

  private mapUserRowToUser(data: any): User {
    return {
      id: data.id,
      uid: data.uid,
      email: data.email,
      userType: data.user_type,
      displayName: data.display_name,
      photoURL: data.photo_url,
      venueId: data.venue_slug,
      isFrozen: data.is_frozen,
      paymentDetails: data.payment_details || undefined,
      createdAt: new Date(data.created_at),
      lastLoginAt: new Date(data.last_login_at),
    };
  }

  async getUserProfileOrNull(userIdentifier: string): Promise<User | null> {
    /* console.log("SupabaseService.getUserProfile: Looking for user with identifier:", userIdentifier); */
    try {
      const { data: byUidData, error: byUidError } = await supabase
        .from("users")
        .select("*")
        .eq("uid", userIdentifier)
        .maybeSingle();

      if (byUidError) throw byUidError;
      if (byUidData) {
        /* console.log("SupabaseService.getUserProfile: User profile found by uid:", byUidData.email); */
        return this.mapUserRowToUser(byUidData);
      }

      const { data: byIdData, error: byIdError } = await supabase
        .from("users")
        .select("*")
        .eq("id", userIdentifier)
        .maybeSingle();

      if (byIdError) throw byIdError;
      if (!byIdData) return null;

      /* console.log("SupabaseService.getUserProfile: User profile found by id:", byIdData.email); */
      return this.mapUserRowToUser(byIdData);
    } catch (error) {
      console.error("SupabaseService.getUserProfile: Error:", error);
      throw error;
    }
  }

  async getUserProfile(uid: string): Promise<User> {
    const user = await this.getUserProfileOrNull(uid);
    if (!user) {
      throw new Error("User not found");
    }
    return user;
  }

  async getCurrentUser(): Promise<User | null> {
    try {
      const { data: { user: authUser } } = await supabase.auth.getUser();
      if (!authUser) return null;

      return await this.getUserProfile(authUser.id);
    } catch (error) {
      console.error("SupabaseService.getCurrentUser: Error:", error);
      throw error;
    }
  }

  /**
   * Ensures a user profile exists in public.users.
   * If the profile doesn't exist, it creates one automatically using auth user data + metadata.
   * This prevents the "endless loading" issue when a user signs up but the profile row is missing.
   */
  async ensureUserProfile(authUser: any): Promise<User> {
    const isGoogle = authUser.app_metadata?.provider === 'google';
    if (isGoogle) {
      // Do not fabricate a profile if the lookup itself fails.
      const existing = await this.getUserProfileOrNull(authUser.id);
      if (existing) return existing;
    } else {
      try {
        return await this.getUserProfile(authUser.id);
      } catch {
        // Preserve the existing signup recovery behavior for other providers.
      }
    }

    // Get user_type from metadata (set during signup in SignUpScreen)
    // If missing, default to 'regular_user' for Google OAuth sign-ins
    const userType = isGoogle ? 'regular_user' : (authUser.user_metadata?.user_type as UserType | undefined);

    if (!userType) {
      console.warn("SupabaseService.ensureUserProfile: No user_type in metadata - signing out user");
      await supabase.auth.signOut();
      throw new Error("User type not found. Please sign up again.");
    }

    const profileData = {
      uid: authUser.id,
      email: authUser.email || '',
      user_type: userType,
      display_name: authUser.user_metadata?.display_name || authUser.user_metadata?.name || authUser.email?.split('@')[0] || 'User',
      photo_url: authUser.user_metadata?.photo_url || authUser.user_metadata?.avatar_url || null,
      created_at: new Date().toISOString(),
      last_login_at: new Date().toISOString(),
      is_deleted: false,
    };

    try {
      const { error: insertError } = await supabase
        .from("users")
        .insert(profileData);

      if (insertError) {
        if (isGoogle) {
          const existing = await this.getUserProfileOrNull(authUser.id);
          if (existing) return existing;
          throw insertError;
        }
        console.error("SupabaseService.ensureUserProfile: Failed to insert profile:", insertError);
        return this.createBasicProfile(authUser, userType);
      }

      /* console.log("SupabaseService.ensureUserProfile: Profile created successfully for:", authUser.email); */

      // Fetch the newly created profile
      return await this.getUserProfile(authUser.id);
    } catch (error) {
      if (isGoogle) throw error;
      console.error("SupabaseService.ensureUserProfile: Unexpected error while creating profile:", error);
      return this.createBasicProfile(authUser, userType);
    }
  }

  private createBasicProfile(authUser: any, userType: string = 'regular_user'): User {
    return {
      id: authUser.id,
      uid: authUser.id,
      email: authUser.email || '',
      userType: userType as any,
      displayName: authUser.user_metadata?.display_name || authUser.email?.split('@')[0] || 'User',
      photoURL: authUser.user_metadata?.photo_url || null,
      venueId: undefined,
      isFrozen: false,
      createdAt: new Date(),
      lastLoginAt: new Date(),
    };
  }

  async updateUserProfile(userId: string, data: Partial<User>): Promise<void> {
    try {
      const updateData: any = { last_login_at: new Date().toISOString() };

      if (data.displayName) updateData.display_name = data.displayName;
      if (data.photoURL) updateData.photo_url = data.photoURL;

      const { error } = await supabase
        .from("users")
        .update(updateData)
        .eq("id", userId);

      if (error) throw error;

      /* console.log("SupabaseService: User profile updated"); */
    } catch (error) {
      console.error("SupabaseService: Error updating user profile:", error);
      throw error;
    }
  }

  // ============ Admin Methods - User Management ============

  async getAllUsers(): Promise<User[]> {
    try {
      const { data, error } = await supabase
        .from("users")
        .select("*")
        .eq("is_deleted", false)
        .limit(10000);

      if (error) throw error;

      const users: User[] = [];
      if (data) {
        data.forEach((doc) => {
          users.push({
            id: doc.id,
            uid: doc.uid,
            email: doc.email,
            userType: doc.user_type,
            displayName: doc.display_name,
            photoURL: doc.photo_url,
            venueId: doc.venue_slug,
            isFrozen: doc.is_frozen || false,
            createdAt: new Date(doc.created_at),
            lastLoginAt: new Date(doc.last_login_at),
          });
        });
      }

      return users;
    } catch (error) {
      console.error("SupabaseService: Error getting all users:", error);
      throw error;
    }
  }

  async freezeUser(userId: string, isFrozen: boolean): Promise<void> {
    try {
      const { error } = await supabase
        .from("users")
        .update({
          is_frozen: isFrozen,
          frozen_at: isFrozen ? new Date().toISOString() : null,
        })
        .eq("id", userId);

      if (error) throw error;

      /* console.log("SupabaseService: User frozen status updated"); */
    } catch (error) {
      console.error("SupabaseService: Error freezing/unfreezing user:", error);
      throw error;
    }
  }

  async deleteUser(userId: string): Promise<void> {
    try {
      const { error } = await supabase
        .from("users")
        .update({
          is_deleted: true,
          deleted_at: new Date().toISOString(),
          email: `deleted_${Date.now()}@yovibe.app`,
          display_name: "Deleted User",
        })
        .eq("id", userId);

      if (error) throw error;

      /* console.log("SupabaseService: User soft deleted successfully"); */
    } catch (error) {
      console.error("SupabaseService: Error deleting user:", error);
      throw error;
    }
  }

  async adminSoftDelete(resource: AdminDeleteResource, id: string): Promise<AdminSoftDeleteResult> {
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession()
    if (sessionError) throw sessionError
    if (!session?.access_token) throw new Error("Your session has expired. Please sign in again.")

    const response = await fetch(resolveFunctionUrl("admin-soft-delete"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ resource, id }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(payload?.error || "Unable to delete this item")
    }
    return payload as AdminSoftDeleteResult
  }

  async adminDeleteUser(userId: string): Promise<AdminSoftDeleteResult> {
    return this.adminSoftDelete("user", userId)
  }

  private async adminHardDeleteRequest<T>(body: Record<string, unknown>): Promise<T> {
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession()
    if (sessionError) throw sessionError
    if (!session?.access_token) throw new Error("Your session has expired. Please sign in again.")

    const response = await fetch(resolveFunctionUrl("admin-hard-delete-user"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(body),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      const error = new Error(payload?.error || "Unable to permanently delete this user") as Error & {
        blockers?: AdminHardDeleteBlocker[]
        cleanupPending?: boolean
      }
      error.blockers = payload?.blockers
      error.cleanupPending = payload?.cleanupPending === true
      throw error
    }
    return payload as T
  }

  async getAdminHardDeletePreflight(userId: string): Promise<AdminHardDeletePreflight> {
    return this.adminHardDeleteRequest<AdminHardDeletePreflight>({ action: "preflight", userId })
  }

  async adminHardDeleteUser(userId: string, confirmationPhrase: string): Promise<{ success: true; userId: string }> {
    return this.adminHardDeleteRequest<{ success: true; userId: string }>({
      action: "delete",
      userId,
      confirmationPhrase,
    })
  }

  // ============ Venue Methods ============

  async getVenues(country = 'ALL'): Promise<Venue[]> {
    try {
      const query = () => {
        let request = supabase.from("venues").select("*").eq("is_deleted", false);
        if (country !== 'ALL') request = request.eq('country_code', country);
        return request.order('name', { ascending: true }).order('slug');
      };
      const data = await loadPublicPages((start, end) => query().range(start, end));


      const venues: Venue[] = [];
      if (data) {
        data.forEach((doc) => {
          venues.push({
            id: doc.slug,
            slug: doc.slug,
            countryCode: doc.country_code || 'UG',
            name: doc.name,
            location: doc.location,
            description: doc.description,
            backgroundImageUrl: doc.background_image_url,
            tiktokUrl: doc.tiktok_url,
            facebookUrl: doc.facebook_url,
            instagramUrl: doc.instagram_url,
            xUrl: doc.x_url,
            youtubeUrl: doc.youtube_url,
            categories: doc.categories || [],
            vibeRating: doc.vibe_rating || 0,
            todayImages: doc.today_images || [],
            latitude: doc.latitude,
            longitude: doc.longitude,
            weeklyPrograms: doc.weekly_programs || {},
            ownerId: doc.owner_id,
            createdAt: new Date(doc.created_at),
            venueType: doc.venue_type || "nightlife",
          });
        });
      }

      return venues;
    } catch (error) {
      console.error("SupabaseService: Error getting venues:", error);
      return [];
    }
  }

  // Vibe Updates needs only these fields, not full venue records or programs.
  async getVibeVenues(): Promise<Venue[]> {
    const rows = await loadPublicPages((start, end) => supabase.from("venues")
      .select("slug,name,background_image_url,owner_id")
      .eq("is_deleted", false).order("name").order("slug").range(start, end));
    return rows.map((row: any) => ({
      id: row.slug, slug: row.slug, name: row.name,
      backgroundImageUrl: row.background_image_url || "", ownerId: row.owner_id,
    } as Venue));
  }

  async getVenuesPaginated(pageSize: number = 10, lastCreatedAt?: string): Promise<{ venues: Venue[], lastCreatedAt: string | null }> {
    try {
      let query = supabase
        .from("venues")
        .select("*")
        .eq("is_deleted", false)
        .order("created_at", { ascending: true })
        .limit(pageSize);

      if (lastCreatedAt) {
        query = query.gt("created_at", lastCreatedAt);
      }

      const { data, error } = await query;

      if (error) throw error;

      const venues: Venue[] = (data || []).map((doc) => ({
        // Venues use slug as the public identifier and table primary key.
        // Keep id aligned with slug so vibe lookups/ranking use the same key.
        id: doc.slug || doc.id,
        slug: doc.slug,
        countryCode: doc.country_code || 'UG',
        name: doc.name,
        location: doc.location,
        description: doc.description,
        backgroundImageUrl: doc.background_image_url,
        tiktokUrl: doc.tiktok_url,
        facebookUrl: doc.facebook_url,
        instagramUrl: doc.instagram_url,
        xUrl: doc.x_url,
        youtubeUrl: doc.youtube_url,
        categories: doc.categories || [],
        vibeRating: doc.vibe_rating || 0,
        todayImages: doc.today_images || [],
        latitude: doc.latitude,
        longitude: doc.longitude,
        weeklyPrograms: doc.weekly_programs || {},
        ownerId: doc.owner_id,
        createdAt: new Date(doc.created_at),
        venueType: doc.venue_type || "nightlife",
      }));

      const newLastCreatedAt = data && data.length > 0 ? data[data.length - 1].created_at : null;

      return { venues, lastCreatedAt: newLastCreatedAt };
    } catch (error) {
      console.error("SupabaseService: Error getting paginated venues:", error);
      return { venues: [], lastCreatedAt: null };
    }
  }

  async getVenueBySlug(slug: string): Promise<Venue | null> {
    try {
      const { data, error } = await supabase
        .from("venues")
        .select("*")
        .eq("slug", slug)
        .eq("is_deleted", false)
        .single();

      if (error) throw error;

      if (!data) return null;

      console.info("[Programs][Supabase] venue:read", {
        venueSlug: slug,
        weeklyPrograms: data.weekly_programs || {},
      });

      return {
        id: data.id,
        slug: data.slug,
        countryCode: data.country_code || "UG",
        name: data.name,
        location: data.location,
        description: data.description,
        backgroundImageUrl: data.background_image_url,
        tiktokUrl: data.tiktok_url,
        facebookUrl: data.facebook_url,
        instagramUrl: data.instagram_url,
        xUrl: data.x_url,
        youtubeUrl: data.youtube_url,
        categories: data.categories || [],
        vibeRating: data.vibe_rating || 0,
        todayImages: data.today_images || [],
        latitude: data.latitude,
        longitude: data.longitude,
        weeklyPrograms: data.weekly_programs || {},
        ownerId: data.owner_id,
        createdAt: new Date(data.created_at),
        venueType: data.venue_type || "nightlife",
      };
    } catch (error) {
      console.error("SupabaseService: Error getting venue by slug:", error);
      return null;
    }
  }

  async getVenueById(venueId: string): Promise<Venue | null> {
    if (!venueId || venueId === 'undefined' || venueId === 'null') {
      console.warn("SupabaseService: getVenueById called with undefined/empty value");
      return null;
    }
    try {
      const venueSlug = venueId; // value passed in is the venue's slug (venues table PK is "slug")
      const { data, error } = await supabase
        .from("venues")
        .select("*")
        .eq("slug", venueSlug)
        .eq("is_deleted", false)
        .single();

      if (error) throw error;

      if (!data) return null;

      console.info("[Programs][Supabase] venue:read", {
        venueSlug,
        weeklyPrograms: data.weekly_programs || {},
      });

      return {
        id: data.id,
        slug: data.slug,
        countryCode: data.country_code || "UG",
        name: data.name,
        location: data.location,
        description: data.description,
        backgroundImageUrl: data.background_image_url,
        tiktokUrl: data.tiktok_url,
        facebookUrl: data.facebook_url,
        instagramUrl: data.instagram_url,
        xUrl: data.x_url,
        youtubeUrl: data.youtube_url,
        categories: data.categories || [],
        vibeRating: data.vibe_rating || 0,
        todayImages: data.today_images || [],
        latitude: data.latitude,
        longitude: data.longitude,
        weeklyPrograms: data.weekly_programs || {},
        ownerId: data.owner_id,
        createdAt: new Date(data.created_at),
        venueType: data.venue_type || "nightlife",
      };
    } catch (error) {
      console.error("SupabaseService: Error getting venue by ID:", error);
      return null;
    }
  }

  async getVenuesByOwner(ownerId: string): Promise<Venue[]> {
    try {
      const { data, error } = await supabase
        .from("venues")
        .select("*")
        .eq("owner_id", ownerId)
        .eq("is_deleted", false)
        .limit(10000);

      if (error) throw error;

      const venues: Venue[] = [];
      if (data) {
        data.forEach((doc) => {
          venues.push({
            id: doc.slug,
            slug: doc.slug,
            countryCode: doc.country_code || "UG",
            name: doc.name,
            location: doc.location,
            description: doc.description,
            backgroundImageUrl: doc.background_image_url,
            tiktokUrl: doc.tiktok_url,
            facebookUrl: doc.facebook_url,
            instagramUrl: doc.instagram_url,
            xUrl: doc.x_url,
            youtubeUrl: doc.youtube_url,
            categories: doc.categories || [],
            vibeRating: doc.vibe_rating || 0,
            todayImages: doc.today_images || [],
            latitude: doc.latitude,
            longitude: doc.longitude,
            weeklyPrograms: doc.weekly_programs || {},
            ownerId: doc.owner_id,
            createdAt: new Date(doc.created_at),
            venueType: doc.venue_type || "nightlife",
          });
        });
      }

      return venues;
    } catch (error) {
      console.error("SupabaseService: Error getting venues by owner:", error);
      return [];
    }
  }

  async addVenue(venueData: Omit<Venue, "id" | "slug">): Promise<string> {
    try {
      const slug = generateSlug(venueData.name);
      const image = venueData.backgroundImageUrl;
      const backgroundImageUrl = image && !/^https?:\/\//i.test(image) ? await this.uploadVenueImage(image) : image;

      const { data, error } = await supabase
        .from("venues")
        .insert({
          slug,
          name: venueData.name,
          country_code: venueData.countryCode || "UG",
          location: venueData.location,
          description: venueData.description,
          background_image_url: backgroundImageUrl,
          tiktok_url: venueData.tiktokUrl || null,
          facebook_url: venueData.facebookUrl || null,
          instagram_url: venueData.instagramUrl || null,
          x_url: venueData.xUrl || null,
          youtube_url: venueData.youtubeUrl || null,
          categories: venueData.categories,
          vibe_rating: venueData.vibeRating,
          latitude: venueData.latitude,
          longitude: venueData.longitude,
          weekly_programs: venueData.weeklyPrograms,
          owner_id: venueData.ownerId,
          venue_type: venueData.venueType,
          created_at: new Date().toISOString(),
          is_deleted: false,
        })
        .select("slug")
        .single();

      if (error) throw error;

      dataCache.invalidateVenue(data.slug)
      return data.slug;
    } catch (error) {
      console.error("SupabaseService: Error adding venue:", error);
      throw error;
    }
  }

  async updateVenue(venueSlug: string, data: Partial<Venue>): Promise<void> {
    try {
      const updateData: any = {};

      if (data.name) updateData.name = data.name;
      if (data.countryCode) updateData.country_code = data.countryCode;
      if (data.location) updateData.location = data.location;
      if (data.description) updateData.description = data.description;
      if (data.backgroundImageUrl) updateData.background_image_url = /^https?:\/\//i.test(data.backgroundImageUrl) ? data.backgroundImageUrl : await this.uploadVenueImage(data.backgroundImageUrl);
      if (data.tiktokUrl !== undefined) updateData.tiktok_url = data.tiktokUrl || null;
      if (data.facebookUrl !== undefined) updateData.facebook_url = data.facebookUrl || null;
      if (data.instagramUrl !== undefined) updateData.instagram_url = data.instagramUrl || null;
      if (data.xUrl !== undefined) updateData.x_url = data.xUrl || null;
      if (data.youtubeUrl !== undefined) updateData.youtube_url = data.youtubeUrl || null;
      if (data.categories) updateData.categories = data.categories;
      if (data.vibeRating !== undefined) updateData.vibe_rating = data.vibeRating;
      if (data.latitude !== undefined) updateData.latitude = data.latitude;
      if (data.longitude !== undefined) updateData.longitude = data.longitude;
      if (data.weeklyPrograms) updateData.weekly_programs = data.weeklyPrograms;
      if (data.venueType) updateData.venue_type = data.venueType;

      const { data: updatedVenue, error } = await supabase
        .from("venues")
        .update(updateData)
        .eq("slug", venueSlug)
        .select("slug")
        .maybeSingle();

      if (error) throw error;
      if (!updatedVenue) {
        throw new Error("No venue was updated. Check the venue slug and authenticated owner permissions.");
      }
      dataCache.invalidateVenue(venueSlug)
    } catch (error) {
      console.error("SupabaseService: Error updating venue:", error);
      throw error;
    }
  }

  async deleteVenue(venueId: string): Promise<void> {
    try {
      const { error } = await supabase
        .from("venues")
        .update({
          is_deleted: true,
          deleted_at: new Date().toISOString(),
        })
        .eq("slug", venueId);

      if (error) throw error;

      dataCache.invalidateVenue(venueId)
      /* console.log("SupabaseService: Venue soft deleted successfully"); */
    } catch (error) {
      console.error("SupabaseService: Error deleting venue:", error);
      throw error;
    }
  }

  async adminDeleteVenue(venueId: string): Promise<AdminSoftDeleteResult> {
    const result = await this.adminSoftDelete("venue", venueId)
    dataCache.invalidateVenue(venueId)
    return result
  }

  async updateVenuePrograms(venueId: string, programs: Record<string, WeeklyProgramValue>): Promise<void> {
    try {
      console.info("[Programs][Supabase] venue:update:start", { venueId, programs });
      const { data, error } = await supabase
        .from("venues")
        .update({ weekly_programs: programs })
        .eq("slug", venueId)
        .select("slug, weekly_programs")
        .maybeSingle();

      if (error) throw error;

      console.info("[Programs][Supabase] venue:update:success", {
        venueId,
        updated: Boolean(data),
        weeklyPrograms: data?.weekly_programs || {},
      });

      if (!data) {
        throw new Error("No venue was updated. Check the venue slug and authenticated owner permissions.");
      }

      dataCache.invalidateVenue(venueId)
      /* console.log("SupabaseService: Venue programs updated"); */
    } catch (error) {
      console.error("[Programs][Supabase] venue:update:error", { venueId, programs, error });
      throw error;
    }
  }

  async getVenueGallery(venueSlug: string): Promise<VenueGalleryItem[]> {
    try {
      const { data, error } = await supabase
        .from("venue_gallery")
        .select("id, venue_slug, image_url, title, description, display_order, created_by, created_at")
        .eq("venue_slug", venueSlug)
        .order("display_order", { ascending: true })
        .order("created_at", { ascending: false })

      if (error) throw error
      return (data || []).map((row: any) => ({
        id: row.id,
        venueSlug: row.venue_slug,
        imageUrl: row.image_url,
        title: row.title,
        description: row.description || undefined,
        displayOrder: Number(row.display_order || 0),
        createdBy: row.created_by,
        createdAt: new Date(row.created_at),
      }))
    } catch (error) {
      console.error("SupabaseService: Error getting venue gallery:", error)
      throw error
    }
  }

  async addVenueGalleryItem(item: Omit<VenueGalleryItem, "id" | "createdAt">): Promise<string> {
    try {
      const { data, error } = await supabase
        .from("venue_gallery")
        .insert({
          venue_slug: item.venueSlug,
          image_url: item.imageUrl,
          title: item.title,
          description: item.description || null,
          display_order: item.displayOrder || 0,
          created_by: item.createdBy,
        })
        .select("id")
        .single()

      if (error) throw error
      dataCache.invalidateVenue(item.venueSlug)
      return data.id
    } catch (error) {
      console.error("SupabaseService: Error adding venue gallery item:", error)
      throw error
    }
  }

  async restoreVenue(venueId: string): Promise<void> {
    try {
      const { error } = await supabase
        .from("venues")
        .update({ is_deleted: false, deleted_at: null })
        .eq("slug", venueId);

      if (error) throw error;

      dataCache.invalidateVenue(venueId)
      /* console.log("SupabaseService: Venue restored successfully"); */
    } catch (error) {
      console.error("SupabaseService: Error restoring venue:", error);
      throw error;
    }
  }

  async getDeletedVenues(): Promise<Venue[]> {
    try {
      const { data, error } = await supabase
        .from("venues")
        .select("*")
        .eq("is_deleted", true)
        .limit(10000);

      if (error) throw error;

      return (data || []).map((doc) => ({
        id: doc.slug,
        slug: doc.slug,
        name: doc.name,
        location: doc.location,
        description: doc.description,
        backgroundImageUrl: doc.background_image_url,
        tiktokUrl: doc.tiktok_url,
        facebookUrl: doc.facebook_url,
        instagramUrl: doc.instagram_url,
        xUrl: doc.x_url,
        youtubeUrl: doc.youtube_url,
        categories: doc.categories || [],
        vibeRating: doc.vibe_rating || 0,
        todayImages: doc.today_images || [],
        latitude: doc.latitude,
        longitude: doc.longitude,
        weeklyPrograms: doc.weekly_programs || {},
        ownerId: doc.owner_id,
        createdAt: new Date(doc.created_at),
        venueType: doc.venue_type || "nightlife",
      }));
    } catch (error) {
      console.error("SupabaseService: Error getting deleted venues:", error);
      return [];
    }
  }

  async getUpcomingEventCountries(): Promise<string[]> {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const query = () => supabase.from('events').select('country_code,slug')
      .eq('is_deleted', false)
      .or(`date.gte.${today.toISOString()},ends_at.gte.${today.toISOString()}`)
      .order('slug');
    const rows = await loadPublicPages((start, end) => query().range(start, end));
    return [...new Set(rows.map(row => row.country_code || 'UG'))];
  }

  async getEvents(country = 'ALL'): Promise<Event[]> {
    try {
      // Get today's date at midnight to compare with event dates
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const query = () => {
        let request = supabase
          .from("events")
          .select("*")
          .eq("is_deleted", false)
          .or(`date.gte.${today.toISOString()},ends_at.gte.${today.toISOString()}`);
        if (country !== 'ALL') request = request.eq('country_code', country);
        return request.order('date', { ascending: true }).order('slug');
      };
      const data = await loadPublicPages((start, end) => query().range(start, end));


      const events: Event[] = [];
      if (data) {
        data.forEach((doc) => {
          events.push({
            id: doc.slug,
            slug: doc.slug,
            countryCode: doc.country_code || 'UG',
            currency: doc.currency || 'UGX',
            name: doc.name,
            description: doc.description,
            date: new Date(doc.date),
            endsAt: doc.ends_at ? new Date(doc.ends_at) : undefined,
            time: doc.time || "00:00",
            location: doc.location,
            venueName: doc.venue_name,
            venueSlug: doc.venue_slug,
            artists: doc.artists || [],
            posterImageUrl: doc.poster_image_url,
            isFeatured: doc.is_featured || false,
            isFreeEntry: doc.is_free_entry || false,
            entryFees: doc.entry_fees || [],
            ticketContacts: doc.ticket_contacts || [],
            paymentMethods: doc.payment_methods || { mobileMoney: [], bankAccounts: [] },
            attendees: doc.attendees || [],
            createdBy: doc.created_by,
            createdByType: doc.created_by_type,
            createdAt: new Date(doc.created_at),
            eventStatus: doc.event_status || "scheduled",
            postponedTo: doc.postponed_to ? new Date(doc.postponed_to) : undefined,
            lateFeePercent: doc.late_fee_percent ?? 0,
          });
        });
      }

      return events;
    } catch (error) {
      console.error("SupabaseService: Error getting events:", error);
      return [];
    }
  }

  async getUpcomingEventVenueSlugs(country = 'ALL'): Promise<string[]> {
    try {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const query = () => {
        let request = supabase
          .from("events")
          .select("venue_slug, event_status")
          .eq("is_deleted", false)
          .or(`date.gte.${today.toISOString()},ends_at.gte.${today.toISOString()}`);
        if (country !== 'ALL') request = request.eq('country_code', country);
        return request.order('slug');
      };
      const data = await loadPublicPages((start, end) => query().range(start, end));


      return [...new Set((data || [])
        .filter((event) => event.venue_slug && event.event_status !== "cancelled")
        .map((event) => String(event.venue_slug)))];
    } catch (error) {
      console.error("SupabaseService: Error getting event venue index:", error);
      return [];
    }
  }

  async getEventById(eventSlug: string): Promise<Event | null> {
    try {
      if (!eventSlug || eventSlug === 'undefined' || eventSlug === 'null') {
        console.warn("SupabaseService.getEventById: Invalid eventSlug provided:", eventSlug);
        return null;
      }

      // Fetch event by slug (events table uses slug as primary identifier)
      let { data, error } = await supabase
        .from("events")
        .select("*, created_by_auth, ticket_design")
        .eq("slug", eventSlug)
        .eq("is_deleted", false)
        .single();

      if (error && error.code !== 'PGRST116') throw error;
      // Tickets created through the API may contain the event UUID rather
      // than the public slug. Retry by id so My Tickets can load the poster
      // and fee-level ticket design in either storage format.
      if (!data) {
        const fallback = await supabase
          .from("events")
          .select("*, created_by_auth, ticket_design")
          .eq("id", eventSlug)
          .eq("is_deleted", false)
          .single();
        if (fallback.error && fallback.error.code !== 'PGRST116') throw fallback.error;
        data = fallback.data;
      }
      if (!data) return null;

      return {
        id: data.slug,
        slug: data.slug,
        currency: data.currency || "UGX",
        countryCode: data.country_code || "UG",
        name: data.name,
        description: data.description,
        date: new Date(data.date),
        endsAt: data.ends_at ? new Date(data.ends_at) : undefined,
        time: data.time || "00:00",
        location: data.location,
        venueName: data.venue_name,
        venueSlug: data.venue_slug,
        artists: data.artists || [],
        posterImageUrl: data.poster_image_url,
        isFeatured: data.is_featured || false,
        isFreeEntry: data.is_free_entry || false,
        entryFees: data.entry_fees || [],
        ticketContacts: data.ticket_contacts || [],
        paymentMethods: data.payment_methods || { mobileMoney: [], bankAccounts: [] },
        attendees: data.attendees || [],
        createdBy: data.created_by,
        createdByAuth: data.created_by_auth,
        createdByType: data.created_by_type,
        createdAt: new Date(data.created_at),
        ticket_design: data.ticket_design,
        eventStatus: data.event_status || "scheduled",
        postponedTo: data.postponed_to ? new Date(data.postponed_to) : undefined,
        lateFeePercent: data.late_fee_percent ?? 0,
      };
    } catch (error) {
      console.error("SupabaseService: Error getting event by slug:", error);
      return null;
    }
  }

  async getEventsByVenue(venueSlug: string): Promise<Event[]> {
    try {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const { data, error } = await supabase
        .from("events")
        .select("*, created_by_auth, ticket_design")
        .eq("venue_slug", venueSlug)
        .eq("is_deleted", false)
        .or(`date.gte.${today.toISOString()},ends_at.gte.${today.toISOString()}`)
        .order("date", { ascending: true })
        .limit(10000);

      if (error) throw error;

      const events: Event[] = [];
      if (data) {
        data.forEach((doc) => {
          events.push({
            id: doc.slug,
            slug: doc.slug,
            countryCode: doc.country_code || "UG",
            currency: doc.currency || "UGX",
            name: doc.name,
            description: doc.description,
            date: new Date(doc.date),
            endsAt: doc.ends_at ? new Date(doc.ends_at) : undefined,
            time: doc.time || "00:00",
            location: doc.location,
            venueName: doc.venue_name,
            venueSlug: doc.venue_slug,
            artists: doc.artists || [],
            posterImageUrl: doc.poster_image_url,
            isFeatured: doc.is_featured || false,
            isFreeEntry: doc.is_free_entry || false,
            entryFees: doc.entry_fees || [],
            ticketContacts: doc.ticket_contacts || [],
            paymentMethods: doc.payment_methods || { mobileMoney: [], bankAccounts: [] },
            attendees: doc.attendees || [],
            createdBy: doc.created_by,
            createdByAuth: doc.created_by_auth,
            createdByType: doc.created_by_type,
            createdAt: new Date(doc.created_at),
            ticket_design: doc.ticket_design,
          });
        });
      }

      return events;
    } catch (error) {
      console.error("SupabaseService: Error getting events by venue:", error);
      return [];
    }
  }

async addEvent(eventData: Omit<Event, "id" | "slug">): Promise<string> {
    try {
      if (/data:image\//i.test(JSON.stringify(eventData))) throw new Error("Upload event images before saving")
      /* console.log(`[addEvent] 📝 Creating event: ${eventData.name}`); */
      /* console.log(`[addEvent] ticket_design value:`, JSON.stringify(eventData.ticket_design)); */
      /* console.log(`[addEvent] customTicketDesign would be:`, eventData.ticket_design?.enabled); */
      if (!(eventData.date instanceof Date) || isNaN(eventData.date.getTime())) {
        throw new Error("Invalid event date provided")
      }
      const createdByType = normalizeEventCreatorType(eventData.createdByType)

      const baseSlug = generateSlug(eventData.name)
      const MAX_SLUG_ATTEMPTS = 6

      const { data: { user: sessionUser }, error: sessionError } = await supabase.auth.getUser()
      if (sessionError || !sessionUser) {
        console.error("SupabaseService.addEvent: no valid session", sessionError)
        throw new Error("Session expired. Please sign in again.")
      }

      for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
        const slug =
          attempt === 0
          ? baseSlug
          : `${baseSlug}-${Date.now().toString(36)}-${attempt}`

        /* console.log("[SupabaseService.addEvent] generating event as auth uid:", sessionUser.id) */

        const { data, error } = await supabase
          .from("events")
          .insert({
            slug,
            name: eventData.name,
            country_code: eventData.countryCode || "UG",
            currency: eventData.currency || "UGX",
            venue_slug: eventData.venueSlug,
            venue_name: eventData.venueName,
            description: eventData.description,
            date: eventData.date.toISOString(),
            time: eventData.time,
            poster_image_url: eventData.posterImageUrl,
            artists: eventData.artists,
            is_featured: eventData.isFeatured,
            location: eventData.location || "",
            price_indicator: eventData.priceIndicator || 0,
            is_free_entry: eventData.isFreeEntry,
            entry_fees: eventData.entryFees || [],
            ticket_contacts: eventData.ticketContacts || [],
            attendees: eventData.attendees || [],
            created_by: eventData.createdBy,
            created_by_auth: sessionUser.id,
            created_by_type: createdByType,
            payment_methods: eventData.paymentMethods || { mobileMoney: [], bankAccounts: [] },
            created_at: new Date().toISOString(),
            is_deleted: false,
            ticket_design: eventData.ticket_design,
          })
          .select("slug")
          .single()

        if (!error) {
          /* console.log(`[addEvent] ✅ Event created successfully with slug: ${data.slug}`); */
          dataCache.invalidateEvent(data.slug)
          if (eventData.venueSlug) dataCache.invalidateVenue(eventData.venueSlug)
          return data.slug
        }

        const isDuplicateKey =
          error.code === "23505" ||
          (typeof error.message === "string" && error.message.toLowerCase().includes("duplicate key"))

        if (!isDuplicateKey) {
          throw error
        }

        if (attempt === MAX_SLUG_ATTEMPTS - 1) {
          throw error
        }
      }

      throw new Error("Failed to create event due to repeated slug conflicts")
    } catch (error) {
      const databaseError = error as { code?: string; message?: string; details?: string; hint?: string }
      // PostgREST errors otherwise appear as an unhelpful "Object" in web logs.
      // Keep the diagnostic bounded: it contains no event payload or user data.
      console.error("SupabaseService: Error adding event", {
        code: databaseError?.code || null,
        message: databaseError?.message || "Unknown error",
        details: databaseError?.details || null,
        hint: databaseError?.hint || null,
      })
      throw error
    }
  }

  async deleteEvent(eventSlug: string): Promise<void> {
    try {
      const { error } = await supabase
        .from("events")
        .update({
          is_deleted: true,
          deleted_at: new Date().toISOString(),
        })
        .eq("slug", eventSlug);

      if (error) throw error;

      dataCache.invalidateEvent(eventSlug)
      /* console.log("SupabaseService: Event soft deleted successfully"); */
    } catch (error) {
      console.error("SupabaseService: Error deleting event:", error);
      throw error;
    }
  }

  async adminDeleteEvent(eventSlug: string): Promise<AdminSoftDeleteResult> {
    const result = await this.adminSoftDelete("event", eventSlug)
    dataCache.invalidateEvent(eventSlug)
    return result
  }

  async adminSetEventFeatured(eventSlug: string, isFeatured: boolean): Promise<AdminEventFeatureResult> {
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession()
    if (sessionError) throw sessionError
    if (!session?.access_token) throw new Error("Your session has expired. Please sign in again.")

    const response = await fetch(resolveFunctionUrl("admin-event-feature"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ eventSlug, isFeatured }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(payload?.error || "Unable to update event feature status")
    }

    dataCache.invalidateEvent(payload.eventSlug || eventSlug)
    return payload as AdminEventFeatureResult
  }

  async updateEvent(eventSlug: string, data: Partial<Event>): Promise<void> {
    if (/data:image\//i.test(JSON.stringify(data))) throw new Error("Upload event images before saving")
    /* console.log("[SupabaseService.updateEvent] 🚀 Called") */
    /* console.log("[SupabaseService.updateEvent]   eventSlug:", eventSlug) */
    /* console.log("[SupabaseService.updateEvent]   data keys:", Object.keys(data)) */
    /* console.log("[SupabaseService.updateEvent]   data.eventStatus:", data.eventStatus) */
    /* console.log("[SupabaseService.updateEvent]   data.lateFeePercent:", data.lateFeePercent) */
    /* console.log("[SupabaseService.updateEvent]   data.postponedTo:", data.postponedTo) */
    try {
      const updateData: any = {};
      if (data.name) updateData.name = data.name;
      if (data.description) updateData.description = data.description;
      if (data.date) updateData.date = data.date;
      if (data.endsAt !== undefined) updateData.ends_at = data.endsAt ? data.endsAt.toISOString() : null;
      if (data.time) updateData.time = data.time;
      if (data.artists) updateData.artists = data.artists;
      if (data.posterImageUrl) updateData.poster_image_url = data.posterImageUrl;
      if (data.isFeatured !== undefined) updateData.is_featured = data.isFeatured;
      if (data.isFreeEntry !== undefined) updateData.is_free_entry = data.isFreeEntry;
      if (data.entryFees) updateData.entry_fees = data.entryFees;
      if (data.ticketContacts) updateData.ticket_contacts = data.ticketContacts;
      if (data.paymentMethods) updateData.payment_methods = data.paymentMethods;
      if (data.attendees) updateData.attendees = data.attendees;
      if (data.location !== undefined) updateData.location = data.location;
      if (data.eventStatus) updateData.event_status = data.eventStatus;
      if (data.postponedTo) updateData.postponed_to = data.postponedTo.toISOString();
      if (data.lateFeePercent !== undefined) updateData.late_fee_percent = data.lateFeePercent;

      /* console.log("[SupabaseService.updateEvent]   updateData payload:", JSON.stringify(updateData)) */

      let { error } = await supabase
        .from("events")
        .update(updateData)
        .eq("slug", eventSlug);
      /* console.log("[SupabaseService.updateEvent]   Slug update result — error:", error?.message || "none") */

      if (error) throw error;

      // Check if any rows were affected by re-fetching the slug
      const { data: checkSlug } = await supabase.from("events").select("slug, event_status, late_fee_percent").eq("slug", eventSlug).maybeSingle();
      if (checkSlug) {
        /* console.log("[SupabaseService.updateEvent] ✅ Slug lookup found row — event_status:", checkSlug.event_status, "late_fee_percent:", checkSlug.late_fee_percent) */
      } else {
        /* console.log("[SupabaseService.updateEvent] ⚠️ Slug lookup returned NO ROWS — slug may not exist in DB") */
        /* console.log("[SupabaseService.updateEvent] ⚠️ Falling back to id lookup...") */
        if (eventSlug && eventSlug.length > 20) {
          const { error: idError, data: idCheck } = await supabase
            .from("events")
            .update(updateData)
            .eq("id", eventSlug)
            .select("id, event_status, late_fee_percent")
            .maybeSingle();
          if (idError) {
            /* console.log("[SupabaseService.updateEvent] ❌ ID fallback also failed:", idError.message) */
            throw idError
          }
          /* console.log("[SupabaseService.updateEvent] ✅ ID fallback succeeded — event_status:", idCheck?.event_status, "late_fee_percent:", idCheck?.late_fee_percent) */
        } else {
          /* console.log("[SupabaseService.updateEvent] ❌ eventSlug is too short for UUID, likely not a valid id") */
        }
      }
      dataCache.invalidateEvent(eventSlug)
    } catch (error) {
      console.error("[SupabaseService.updateEvent] ❌ ERROR:", error);
      throw error;
    }
  }

  async getUserOwnershipRequest(venueSlug: string, userId: string): Promise<VenueOwnershipRequest | null> {
    try {
      const { data, error } = await supabase
        .from("venue_ownership_requests")
        .select("*")
        .eq("venue_id", venueSlug)
        .eq("user_id", userId)
        .maybeSingle();

      if (error && error.code !== 'PGRST116') throw error;
      if (!data) return null;

      return {
        id: data.id,
        venueId: data.venue_slug,
        venueName: data.venue_name,
        userId: data.user_id,
        userName: data.user_name,
        userEmail: data.user_email,
        userPhone: data.user_phone,
        reason: data.reason,
        experience: data.experience,
        status: data.status,
        requestedAt: new Date(data.requested_at),
        reviewedAt: data.reviewed_at ? new Date(data.reviewed_at) : undefined,
        reviewedBy: data.reviewed_by,
        reviewNote: data.review_note,
      };
    } catch (error) {
      console.error("SupabaseService: Error getting user ownership request:", error);
      return null;
    }
  }

  async deletePastEvents(): Promise<void> {
    try {
      const now = new Date();

      const { data: events, error } = await supabase
        .from("events")
        .select("slug, name, date, ends_at, is_deleted")
        .eq("is_deleted", false);

      if (error) throw error;
      if (!events || events.length === 0) return;

      let deletedCount = 0;
      const failedUpdates: string[] = [];

      for (const event of events) {
        if (!event.date) continue;

        const eventDate = new Date(event.ends_at || event.date);

        // Expiry date = next day at 05:00 AM (matching Firebase logic)
        const expiryDate = new Date(eventDate);
        expiryDate.setDate(expiryDate.getDate() + 1);
        expiryDate.setHours(5, 0, 0, 0);

        if (expiryDate <= now) {
          const { error: updateError } = await supabase
            .from("events")
            .update({
              is_deleted: true,
              deleted_at: now.toISOString(),
            })
            .eq("slug", event.slug);

          if (updateError) {
            console.error(`SupabaseService.deletePastEvents: Failed to soft-delete event "${event.name}" (${event.slug}):`, updateError);
            failedUpdates.push(event.slug);
          } else {
            deletedCount++;
            /* console.log(`SupabaseService: Soft-deleted past event: "${event.name}" (slug: ${event.slug})`); */
          }
        }
      }

      if (deletedCount > 0) {
        /* console.log(`SupabaseService: Successfully soft-deleted ${deletedCount} past events in the database.`); */
      }
      if (failedUpdates.length > 0) {
        console.warn(`SupabaseService: Failed to soft-delete ${failedUpdates.length} events (possible RLS issue).`);
      }
    } catch (error) {
      console.error("SupabaseService: Error in deletePastEvents:", error);
    }
  }

  // ============ Vibe Ratings & Images ============

  async getLatestVibeRating(venueId: string): Promise<number | null> {
    try {
      const { data, error } = await supabase
        .from("vibe_ratings")
        .select("rating")
        .eq("venue_slug", venueId)
        .order("created_at", { ascending: false })
        .limit(1)
        // A venue may not have any ratings yet; zero rows is a normal result.
        .maybeSingle();

      if (error) return null;

      return data?.rating || null;
    } catch (error) {
      console.error("SupabaseService: Error getting vibe rating:", error);
      return null;
    }
  }

  async getVibeImagesByVenueAndDate(venueId: string, date: Date): Promise<VibeImage[]> {
    try {
      const startOfDay = new Date(date);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(date);
      endOfDay.setHours(23, 59, 59, 999);

      const { data, error } = await supabase
        .from("vibe_images")
        .select("*")
        .eq("venue_slug", venueId)
        .gte("uploaded_at", startOfDay.toISOString())
        .lte("uploaded_at", endOfDay.toISOString())
        .limit(100);

      if (error) throw error;

      const vibeImages: VibeImage[] = [];
      if (data) {
        data.forEach((doc) => {
          vibeImages.push({
            id: doc.id,
            venueId: doc.venue_slug,
            imageUrl: doc.image_url,
            // A missing rating means no measured vibe, not a random score.
            // Deterministic zero keeps venue ranking and cards trustworthy.
            vibeRating: doc.vibe_rating ?? 0,
            uploadedAt: new Date(doc.uploaded_at),
            uploadedBy: doc.uploaded_by,
          });
        });
      }

      return vibeImages;
    } catch (error) {
      console.error("SupabaseService: Error getting vibe images:", error);
      return [];
    }
  }

  // ============ Ownership Requests ============

  async submitOwnershipRequest(
    requestData: Omit<VenueOwnershipRequest, "id" | "status" | "requestedAt">
  ): Promise<string> {
    try {
      const { data, error } = await supabase
        .from("venue_ownership_requests")
        .insert({
          venue_slug: requestData.venueId,
          venue_name: requestData.venueName,
          user_id: requestData.userId,
          user_name: requestData.userName,
          user_email: requestData.userEmail,
          user_phone: requestData.userPhone,
          reason: requestData.reason,
          experience: requestData.experience,
          status: "pending",
          requested_at: new Date().toISOString(),
        })
        .select("id")
        .single();

      if (error) throw error;

      return data.id;
    } catch (error) {
      console.error("SupabaseService: Error submitting ownership request:", error);
      throw error;
    }
  }

  async getOwnershipRequests(): Promise<VenueOwnershipRequest[]> {
    try {
      const { data, error } = await supabase
        .from("venue_ownership_requests")
        .select("*")
        .order("requested_at", { ascending: false })
        .limit(10000);

      if (error) throw error;

      const requests: VenueOwnershipRequest[] = [];
      if (data) {
        data.forEach((doc) => {
          requests.push({
            id: doc.id,
            venueId: doc.venue_slug,
            venueName: doc.venue_name,
            userId: doc.user_id,
            userName: doc.user_name,
            userEmail: doc.user_email,
            userPhone: doc.user_phone,
            reason: doc.reason,
            experience: doc.experience,
            status: doc.status,
            requestedAt: new Date(doc.requested_at),
            reviewedAt: doc.reviewed_at ? new Date(doc.reviewed_at) : undefined,
            reviewedBy: doc.reviewed_by,
            reviewNote: doc.review_note,
          });
        });
      }

      return requests;
    } catch (error) {
      console.error("SupabaseService: Error getting ownership requests:", error);
      return [];
    }
  }

  async getPendingOwnershipRequests(): Promise<VenueOwnershipRequest[]> {
    try {
      const { data, error } = await supabase
        .from("venue_ownership_requests")
        .select("*")
        .eq("status", "pending")
        .order("requested_at", { ascending: false })
        .limit(10000);

      if (error) throw error;

      const requests: VenueOwnershipRequest[] = [];
      if (data) {
        data.forEach((doc) => {
          requests.push({
            id: doc.id,
            venueId: doc.venue_slug,
            venueName: doc.venue_name,
            userId: doc.user_id,
            userName: doc.user_name,
            userEmail: doc.user_email,
            userPhone: doc.user_phone,
            reason: doc.reason,
            experience: doc.experience,
            status: doc.status,
            requestedAt: new Date(doc.requested_at),
            reviewedAt: doc.reviewed_at ? new Date(doc.reviewed_at) : undefined,
            reviewedBy: doc.reviewed_by,
            reviewNote: doc.review_note,
          });
        });
      }

      return requests;
    } catch (error) {
      console.error("SupabaseService: Error getting pending ownership requests:", error);
      return [];
    }
  }

  async approveOwnershipRequest(
    requestId: string,
    adminId: string,
    reviewNote?: string
  ): Promise<void> {
    try {
      // Get the request
      const { data: requestData, error: requestError } = await supabase
        .from("venue_ownership_requests")
        .select("*")
        .eq("id", requestId)
        .single();

      if (requestError) throw requestError;

      const userId = requestData.user_id;
      const venueId = requestData.venue_slug;

      // Update user to club_owner
      await supabase
        .from("users")
        .update({
          user_type: "club_owner",
          venue_slug: venueId,
        })
        .eq("id", userId);

      // Update venue owner
      await supabase
        .from("venues")
        .update({
          owner_id: userId,
        })
        .eq("slug", venueId);

      // Update request status
      await supabase
        .from("venue_ownership_requests")
        .update({
          status: "approved",
          reviewed_at: new Date().toISOString(),
          reviewed_by: adminId,
          review_note: reviewNote || "",
        })
        .eq("id", requestId);

      /* console.log("SupabaseService: Ownership request approved"); */
    } catch (error) {
      console.error("SupabaseService: Error approving ownership request:", error);
      throw error;
    }
  }

  async rejectOwnershipRequest(
    requestId: string,
    adminId: string,
    reviewNote?: string
  ): Promise<void> {
    try {
      const { error } = await supabase
        .from("venue_ownership_requests")
        .update({
          status: "rejected",
          reviewed_at: new Date().toISOString(),
          reviewed_by: adminId,
          review_note: reviewNote || "",
        })
        .eq("id", requestId);

      if (error) throw error;

      /* console.log("SupabaseService: Ownership request rejected"); */
    } catch (error) {
      console.error("SupabaseService: Error rejecting ownership request:", error);
      throw error;
    }
  }

  // ============ Image Upload Methods (via R2) ============

  async uploadVenueImage(imageUri: string): Promise<string> {
    try {
      if (!imageUri) throw new Error("No image provided for venue upload");

      const filename = `venue-${Date.now()}-${Math.random().toString(36).substr(2, 9)}.jpg`;

      const result = await uploadToR2({
        path: "venues",
        filename,
        contentType: "image/jpeg",
        body: imageUri,
      });

      return result.url;
    } catch (error) {
      console.error("SupabaseService: Error uploading venue image:", error);
      throw error;
    }
  }

  async uploadEventImage(imageUri: string | Blob): Promise<string> {
    try {
      if (!imageUri) throw new Error("No image provided for event upload");

      const filename = `event-${Date.now()}-${Math.random().toString(36).substr(2, 9)}.jpg`;

      const result = await uploadToR2({
        path: "events",
        filename,
        contentType: "image/jpeg",
        body: imageUri,
      });

      return result.url;
    } catch (error) {
      console.error("SupabaseService: Error uploading event image:", error);
      throw error;
    }
  }

  async uploadVibeImage(imageUri: string, venueId: string = ""): Promise<string> {
    try {
      if (!imageUri) throw new Error("No image provided for vibe upload");

      const prefix = venueId ? `vibe-${venueId}` : "vibe";
      const filename = `${prefix}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}.jpg`;

      const result = await uploadToR2({
        path: "vibes",
        filename,
        contentType: "image/jpeg",
        body: imageUri,
      });

      return result.url;
    } catch (error) {
      console.error("SupabaseService: Error uploading vibe image:", error);
      throw error;
    }
  }

  async uploadProgramPoster(imageUri: string, venueSlug: string): Promise<string> {
    if (!imageUri) throw new Error("No poster provided")
    const filename = `program-${venueSlug}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.jpg`
    const result = await uploadToR2({ path: "program-posters", filename, contentType: "image/jpeg", body: imageUri })
    return result.url
  }

  async uploadVenueGalleryImage(imageUri: string, venueSlug: string): Promise<string> {
    if (!imageUri) throw new Error("No gallery image provided")
    const filename = `gallery-${venueSlug}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.jpg`
    const result = await uploadToR2({ path: "venue-gallery", filename, contentType: "image/jpeg", body: imageUri })
    return result.url
  }

  // ============ Additional Missing Methods ============

  async deleteExpiredCustomVenues(): Promise<void> {
    try {
      const now = new Date();

      const { data: venues, error } = await supabase
        .from("venues")
        .select("slug, name, created_at")
        .eq("is_deleted", false);

      if (error) throw error;
      if (!venues || venues.length === 0) return;

      const deletePromises: Promise<any>[] = [];

      for (const venue of venues) {
        // Custom venues are considered expired if older than 30 days (matching old Firebase logic)
        const createdAt = new Date(venue.created_at);
        const daysOld = Math.floor((now.getTime() - createdAt.getTime()) / (1000 * 60 * 60 * 24));

        if (daysOld > 30) {
          deletePromises.push(
            (async () => {
              await supabase
                .from("venues")
                .update({
                  is_deleted: true,
                  deleted_at: now.toISOString(),
                })
                .eq("slug", venue.slug);
            })()
          );
        }
      }

      if (deletePromises.length > 0) {
        await Promise.all(deletePromises);
        /* console.log(`SupabaseService: Soft-deleted ${deletePromises.length} expired custom venues`); */
      }
    } catch (error) {
      console.error("SupabaseService: Error deleting expired custom venues:", error);
    }
  }

  async getVibeImagesByVenueAndWeek(venueId: string): Promise<Record<string, VibeImage[]>> {
    try {
      const endDate = new Date();
      const startDate = new Date(endDate);
      startDate.setDate(startDate.getDate() - 7);

      const { data, error } = await supabase
        .from("vibe_images")
        .select("*")
        .eq("venue_slug", venueId)
        .gte("uploaded_at", startDate.toISOString())
        .lte("uploaded_at", endDate.toISOString())
        .order("uploaded_at", { ascending: false })
        .limit(100);

      if (error) throw error;

      const grouped: Record<string, VibeImage[]> = {};

      (data || []).forEach((doc) => {
        const date = new Date(doc.uploaded_at);
        if (Number.isNaN(date.getTime())) return;
        // Use a sortable, unambiguous local calendar date. The UI can render
        // this as Today/Yesterday or a localized date without parsing a
        // non-standard "YYYY-W##" string.
        const dateKey = [
          date.getFullYear(),
          String(date.getMonth() + 1).padStart(2, "0"),
          String(date.getDate()).padStart(2, "0"),
        ].join("-");

        if (!grouped[dateKey]) grouped[dateKey] = [];

        grouped[dateKey].push({
          id: doc.id,
          venueId: doc.venue_slug,
          imageUrl: doc.image_url,
          vibeRating: doc.vibe_rating || 0,
          uploadedAt: new Date(doc.uploaded_at),
          uploadedBy: doc.uploaded_by,
        });
      });

      return grouped;
    } catch (error) {
      console.error("SupabaseService: Error getting vibe images by week:", error);
      return {};
    }
  }

  async addVibeImage(vibeImageData: Omit<VibeImage, "id">): Promise<string> {
    try {
      const { data, error } = await supabase
        .from("vibe_images")
        .insert({
          venue_slug: vibeImageData.venueId,
          image_url: vibeImageData.imageUrl,
          vibe_rating: vibeImageData.vibeRating || 0,
          uploaded_by: vibeImageData.uploadedBy,
          uploaded_at: new Date().toISOString(),
        })
        .select("id")
        .single();

      if (error) throw error;

      // Keep the venue's denormalized rating synchronized for consumers that
      // load venue rows without fetching today's vibe image list.
      try {
        await this.updateVenue(vibeImageData.venueId, { vibeRating: vibeImageData.vibeRating });
      } catch (syncError) {
        // The image remains the canonical record; a policy/cache issue here
        // must not turn a successful vibe upload into a failed submission.
        console.warn("SupabaseService: Unable to sync venue vibe rating:", syncError);
      }

      dataCache.invalidateVenue(vibeImageData.venueId)
      return data.id;
    } catch (error) {
      console.error("SupabaseService: Error adding vibe image:", error);
      throw error;
    }
  }

  async saveEmailRecord(record: any): Promise<string> {
    try {
      const { data, error } = await supabase
        .from("email_records")
        .insert({
          ...record,
          sent_at: new Date().toISOString(),
        })
        .select("id")
        .single();

      if (error) throw error;
      return data.id;
    } catch (error) {
      console.error("SupabaseService: Error saving email record:", error);
      throw error;
    }
  }

  // ============ Ticket Methods ============

  async saveTicket(ticket: any): Promise<string> {
    void ticket
    throw new Error("Browser ticket creation has been removed. Use fulfill-purchase.")
  }

  async getTicketById(ticketId: string): Promise<any | null> {
    void ticketId
    throw new Error("Direct ticket lookup has been removed. Use the applicable server ticket flow.")
  }

  async getTicketByQRCode(qrCode: string): Promise<any | null> {
    void qrCode
    throw new Error("Browser QR lookup has been removed. Use scan-ticket.")
  }

  async updateTicket(ticketId: string, data: any): Promise<void> {
    void ticketId
    void data
    throw new Error("Browser ticket updates have been removed. Use the applicable server ticket flow.")
  }

  async getTicketsByEvent(eventId: string): Promise<any[]> {
    void eventId
    throw new Error("Direct event ticket reads have been removed. Use organiser-ticket-data.")
  }

  async getTicketsByUser(userId: string): Promise<any[]> {
    try {
      // First get all events for venue name lookup
      const { data: allEvents } = await supabase
        .from("events")
        .select("slug, venue_name")
        .limit(10000);

      const eventVenueMap: Record<string, string> = {}
      if (allEvents) {
        allEvents.forEach((evt: any) => {
          const key = evt.slug
          eventVenueMap[key] = evt.venue_name || "Venue TBA"
        })
      }

      const { data: { session } } = await supabase.auth.getSession()
      const recipientEmail = String(session?.user?.email || "").trim().toLowerCase()
      let ticketQuery = supabase
        .from("tickets")
        .select("*")
        .limit(10000)
      // Guest recipients can claim without creating an account. If they later
      // sign in with the delivery email, their already-issued guest ticket is
      // visible in My Tickets alongside ordinary buyer-id tickets.
      ticketQuery = recipientEmail
        ? ticketQuery.or(`buyer_id.eq.${userId},buyer_email.eq.${recipientEmail},delivery_email.eq.${recipientEmail}`)
        : ticketQuery.eq("buyer_id", userId)
      const { data, error } = await ticketQuery;

      if (error) throw error;

      // Map snake_case DB rows to camelCase Ticket objects
      const mapRow = (row: any): any => {
        if (!row) return row;
        // Determine event key for venue lookup
        const eventKey = row.event_slug || row.event_id || row.eventId
        return {
          id: row.id,
          eventId: row.event_slug || row.event_id || row.eventId,
          eventName: row.event_name || row.eventName,
          venueName: eventVenueMap[eventKey] || "Venue TBA",
          buyerId: row.buyer_id || row.buyerId,
          buyerName: row.buyer_name || row.buyerName,
          buyerEmail: row.buyer_email || row.buyerEmail,
          buyerPhone: row.buyer_phone || row.buyerPhone,
          quantity: row.quantity,
          currency: row.currency || 'UGX',
          countryCode: row.country_code || 'UG',
          totalAmount: row.total_amount ?? row.totalAmount ?? 0,
          basePrice: row.base_price ?? row.basePrice ?? 0,
          lateFee: row.late_fee ?? row.lateFee ?? 0,
          venueRevenue: row.venue_revenue ?? row.venueRevenue ?? 0,
          appCommission: row.app_commission ?? row.appCommission ?? 0,
          purchaseDate: row.purchase_date || row.purchaseDate ? new Date(row.purchase_date || row.purchaseDate) : new Date(),
          eventStartTime: row.event_start_time || row.eventStartTime ? new Date(row.event_start_time || row.eventStartTime) : new Date(),
          purchaseDeadline: row.purchase_deadline || row.purchaseDeadline ? new Date(row.purchase_deadline || row.purchaseDeadline) : new Date(),
          qrCode: row.qr_code || row.qrCode,
          ticketRef: row.ticket_ref || row.ticketRef || row.ticket_id || row.id,
          qrCodeDataUrl: row.qr_code_data_url || row.qrCodeDataUrl,
          qrSignature: row.qr_signature || row.qrSignature,
          buyerPhotoUrl: row.buyer_photo_url || row.buyerPhotoUrl,
          status: row.status || "pending",
          validationHistory: row.validation_history || row.validationHistory || [],
          entryFeeType: row.entry_fee_type || row.entryFeeType,
          isLatePurchase: row.is_late_purchase ?? row.isLatePurchase ?? false,
          isScanned: row.is_scanned ?? row.isScanned ?? false,
          expiresAt: row.expires_at || row.expiresAt ? new Date(row.expires_at || row.expiresAt) : new Date(),
          payoutEligible: row.payout_eligible ?? row.payoutEligible ?? false,
          payoutStatus: row.payout_status || row.payoutStatus || "pending",
          payoutDate: row.payout_date || row.payoutDate ? new Date(row.payout_date || row.payoutDate) : undefined,
          scannedAt: row.scanned_at || row.scannedAt ? new Date(row.scanned_at || row.scannedAt) : undefined,
          paymentId: row.payment_id || row.paymentId,
          paymentStatus: row.payment_status || row.paymentStatus || "pending",
          paymentReference: row.payment_reference || row.paymentReference,
          paymentMethod: row.payment_method || row.paymentMethod,
          paymentProvider: row.payment_provider || row.paymentProvider,
          paymentNumber: row.payment_number || row.paymentNumber,
          paymentName: row.payment_name || row.paymentName,
          pesapalTransactionId: row.pesapal_transaction_id || row.pesapalTransactionId,
          pesapalConfirmationCode: row.pesapal_confirmation_code || row.pesapalConfirmationCode,
          pawapayDepositId: row.pawapay_deposit_id || row.pawapayDepositId,
          seatNumber: row.seat_number ?? row.seatNumber ?? undefined,
          tableNumber: row.table_number ?? row.tableNumber ?? undefined,
          tableGroupId: row.table_group_id || row.tableGroupId,
          tableTotalAmount: row.table_total_amount ?? row.tableTotalAmount ?? 0,
          purchase_date: row.purchase_date,
          created_at: row.created_at,
          allocationId: row.allocation_id || row.allocationId,
          sponsorshipOrderId: row.sponsorship_order_id || row.sponsorshipOrderId,
          fundingType: row.funding_type || row.fundingType || "paid",
          distributionMethod: row.distribution_method || row.distributionMethod,
          originalFaceValue: row.original_face_value ?? row.originalFaceValue,
          beneficiaryAmountPaid: row.beneficiary_amount_paid ?? row.beneficiaryAmountPaid,
          issuanceReason: row.issuance_reason || row.issuanceReason,
          issuedBy: row.issued_by || row.issuedBy,
          issuedAt: row.issued_at ? new Date(row.issued_at) : undefined,
        };
      };

      const tickets = (data || []).map(mapRow);
      if (session?.access_token) {
        await Promise.all(tickets.map(async (ticket: any) => {
          if (typeof ticket.qrCodeDataUrl !== 'string' || !ticket.qrCodeDataUrl.startsWith('r2-private://')) return;
          try {
            const response = await fetch('/.netlify/functions/ticket-private-asset', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
              body: JSON.stringify({ ticketId: ticket.id, asset: 'qr' }),
            });
            const payload = await response.json();
            if (response.ok && payload.url) ticket.qrCodeDataUrl = payload.url;
            else console.warn('[TicketView] qr:authorization-failed', { status: response.status, hasUrl: !!payload.url });
          } catch (error) {
            console.warn('[TicketView] qr:authorization-error', { errorName: error instanceof Error ? error.name : 'unknown' });
          }
        }));
      }

      const getTime = (ticket: any): number => {
        const candidate =
          ticket.purchase_date ??
          ticket.created_at ??
          ticket.purchaseDate;

        const parsed = candidate ? new Date(candidate).getTime() : 0;
        return Number.isFinite(parsed) ? parsed : 0;
      };

      return tickets.sort((a, b) => getTime(b) - getTime(a));
    } catch (error) {
      console.error("SupabaseService: Error getting tickets by user:", error);
      return [];
    }
  }

  async saveTicketValidation(validation: any): Promise<string> {
    try {
      const { data, error } = await supabase
        .from("ticket_validations")
        .insert({
          ...validation,
          validated_at: new Date().toISOString(),
        })
        .select("id")
        .single();

      if (error) throw error;
      return data.id;
    } catch (error) {
      console.error("SupabaseService: Error saving ticket validation:", error);
      throw error;
    }
  }

  async getTicketValidationsByEvent(eventId: string): Promise<any[]> {
    try {
      const { data, error } = await supabase
        .from("ticket_validations")
        .select("*")
        .eq("event_slug", eventId)
        .order("validated_at", { ascending: false });

      if (error) throw error;
      return data || [];
    } catch (error) {
      console.error("SupabaseService: Error getting ticket validations:", error);
      return [];
    }
  }

  // ============ Payouts & Wallets ============

  async getOrganizerWallet(organizerId: string): Promise<any | null> {
    try {
      const { data, error } = await supabase
        .from("organizer_wallets")
        .select("*")
        .eq("organizer_id", organizerId)
        .single();

      if (error && error.code !== "PGRST116") throw error;
      return data || null;
    } catch (error) {
      console.error("SupabaseService: Error getting organizer wallet:", error);
      return null;
    }
  }

  async createOrUpdateOrganizerWallet(organizerId: string, walletData: any): Promise<void> {
    try {
      const { error } = await supabase
        .from("organizer_wallets")
        .upsert(
          {
            organizer_id: organizerId,
            ...walletData,
            last_updated: new Date().toISOString(),
          },
          { onConflict: "organizer_id" }
        );

      if (error) throw error;
    } catch (error) {
      console.error("SupabaseService: Error creating/updating organizer wallet:", error);
      throw error;
    }
  }

  async savePayout(payout: any): Promise<string> {
    try {
      const { data, error } = await supabase
        .from("payouts")
        .insert({
          ...payout,
          request_date: new Date().toISOString(),
        })
        .select("id")
        .single();

      if (error) throw error;
      return data.id;
    } catch (error) {
      console.error("SupabaseService: Error saving payout:", error);
      throw error;
    }
  }

  async getPayoutById(payoutId: string): Promise<any | null> {
    try {
      const { data, error } = await supabase
        .from("payouts")
        .select("*")
        .eq("id", payoutId)
        .single();

      if (error) return null;
      return data;
    } catch (error) {
      console.error("SupabaseService: Error getting payout by ID:", error);
      return null;
    }
  }

  // Fire-and-forget helper: emails a payout receipt (PDF) to the initiator with
  // the company CC'd. Never throws — failures are logged and non-blocking.
  async sendPayoutReceipt(payoutId: string, email: string): Promise<void> {
    if (!payoutId) return;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) return;
      await fetch(`/.netlify/functions/send-payout-receipt`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${session.access_token}` },
        body: JSON.stringify({ payoutId }),
      });
    } catch (error) {
      console.error("SupabaseService: sendPayoutReceipt error:", error);
    }
  }

  async getPayoutsByOrganizer(organizerId: string): Promise<any[]> {
    try {
      const { data, error } = await supabase
        .from("payouts")
        .select("*")
        .eq("organizer_id", organizerId)
        .order("request_date", { ascending: false });

      if (error) throw error;
      return data || [];
    } catch (error) {
      console.error("SupabaseService: Error getting payouts by organizer:", error);
      return [];
    }
  }

  async updatePayout(payoutId: string, data: any): Promise<void> {
    try {
      const { error } = await supabase
        .from("payouts")
        .update(data)
        .eq("id", payoutId);

      if (error) throw error;
    } catch (error) {
      console.error("SupabaseService: Error updating payout:", error);
      throw error;
    }
  }

  async getPayoutsByStatus(status: string, limit = 50, offset = 0): Promise<any[]> {
    try {
      const { data, error } = await supabase
        .from("payouts")
        .select("*")
        .eq("status", status)
        .order("request_date", { ascending: false })
        .range(offset, offset + limit - 1);

      if (error) throw error;
      return data || [];
    } catch (error) {
      console.error("SupabaseService: Error getting payouts by status:", error);
      return [];
    }
  }

  async approvePayout(payoutId: string, adminId: string, approvedAmount?: number): Promise<void> {
    try {
      const update: any = {
        status: "approved",
        admin_id: adminId,
        updated_at: new Date().toISOString(),
      };
      if (approvedAmount !== undefined) update.approved_amount = approvedAmount;
      const { error } = await supabase.from("payouts").update(update).eq("id", payoutId);
      if (error) throw error;
    } catch (error) {
      console.error("SupabaseService: Error approving payout:", error);
      throw error;
    }
  }

  async rejectPayout(payoutId: string, adminId: string, reason: string): Promise<void> {
    try {
      const { error } = await supabase
        .from("payouts")
        .update({
          status: "rejected",
          admin_id: adminId,
          admin_note: reason,
          updated_at: new Date().toISOString(),
        })
        .eq("id", payoutId);
      if (error) throw error;
    } catch (error) {
      console.error("SupabaseService: Error rejecting payout:", error);
      throw error;
    }
  }

  async completePayout(payoutId: string, adminId: string, transactionReference: string, notes?: string): Promise<void> {
    try {
      const { error } = await supabase
        .from("payouts")
        .update({
          status: "completed",
          admin_id: adminId,
          transaction_reference: transactionReference,
          admin_note: notes || null,
          processed_date: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", payoutId);
      if (error) throw error;
    } catch (error) {
      console.error("SupabaseService: Error completing payout:", error);
      throw error;
    }
  }

  async getOccupiedSeats(eventSlug: string, feeTypeName: string): Promise<number[]> {
    try {
      const response = await fetch(resolveFunctionUrl("ticket-availability"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventSlug, feeType: feeTypeName }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || "Unable to load seat availability")
      return Array.isArray(data.occupiedSeats) ? data.occupiedSeats : []
    } catch (error) {
      console.error("SupabaseService: Error getting occupied seats:", error)
      return []
    }
  }

  async getSoldTicketCount(eventSlug: string, feeTypeName: string): Promise<number> {
    try {
      const response = await fetch(resolveFunctionUrl("ticket-availability"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventSlug, feeType: feeTypeName }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || "Unable to load ticket availability")
      return Number.isInteger(data.soldCount) && data.soldCount >= 0 ? data.soldCount : 0
    } catch (error) {
      console.error("SupabaseService: Error getting sold ticket count:", error)
      return 0
    }
  }

  async getSoldTicketCounts(eventSlug: string, feeTypeNames: string[]): Promise<Record<string, number>> {
    const feeTypes = [...new Set(feeTypeNames.filter((name) => typeof name === "string" && name.trim()))]
    if (feeTypes.length === 0) return {}
    const response = await fetch(resolveFunctionUrl("ticket-availability"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventSlug, feeTypes }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data.soldCounts || typeof data.soldCounts !== "object") {
      throw new Error(data.error || "Unable to load ticket availability")
    }
    return Object.fromEntries(feeTypes.map((name) => {
      const value = data.soldCounts[name]
      return [name, Number.isInteger(value) && value >= 0 ? value : 0]
    }))
  }

  async getEligibleTicketsForPayout(organizerId: string): Promise<any[]> {
    void organizerId
    throw new Error("Browser payout ticket reads have been removed. Use the payout service.")
  }

  async getEligibleTicketsForEvent(eventId: string): Promise<any[]> {
    void eventId
    throw new Error("Browser payout ticket reads have been removed. Use the payout service.")
  }

  async getOccupiedTables(eventSlug: string, feeTypeName: string): Promise<number[]> {
    try {
      const response = await fetch(resolveFunctionUrl("ticket-availability"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventSlug, feeType: feeTypeName }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || "Unable to load table availability")
      return Array.isArray(data.occupiedTables) ? data.occupiedTables : []
    } catch (error) {
      console.error("SupabaseService: Error getting occupied tables:", error);
      return [];
    }
  }

  async getHeldSeats(eventSlug: string, feeType: string, excludeSessionId?: string): Promise<number[]> {
    try {
      const { data, error } = await supabase
        .rpc("get_held_seats", {
          p_event_slug: eventSlug,
          p_fee_type: feeType,
          p_exclude_session_id: excludeSessionId || null,
        });
      if (error) throw error;
      return (data || []).map((r: any) => r.seat_number);
    } catch (error) {
      console.error("SupabaseService: Error getting held seats:", error);
      return [];
    }
  }

  async getHeldTables(eventSlug: string, feeType: string, excludeSessionId?: string): Promise<number[]> {
    try {
      const { data, error } = await supabase.rpc("get_held_tables", {
        p_event_slug: eventSlug,
        p_fee_type: feeType,
        p_exclude_session_id: excludeSessionId || null,
      })
      if (error) throw error
      return (data || []).map((r: any) => r.table_number)
    } catch (error) {
      console.error("SupabaseService: Error getting held tables:", error)
      return []
    }
  }

  async acquireInventoryHold(
    eventSlug: string,
    feeType: string,
    resourceType: "seat" | "table",
    resourceNumber: number,
    sessionId: string,
    ttlMinutes = 5,
  ): Promise<string | null> {
    try {
      const { data, error } = await supabase.rpc("acquire_inventory_hold", {
        p_event_slug: eventSlug,
        p_fee_type: feeType,
        p_resource_type: resourceType,
        p_resource_number: resourceNumber,
        p_session_id: sessionId,
        p_ttl_minutes: ttlMinutes,
      })
      if (error) throw error
      return data || null
    } catch (error) {
      console.error("SupabaseService: Error acquiring inventory hold:", error)
      return null
    }
  }

  async releaseInventoryHold(holdId: string, sessionId: string): Promise<void> {
    try {
      const { error } = await supabase.rpc("release_inventory_hold", {
        p_hold_id: holdId,
        p_session_id: sessionId,
      })
      if (error) throw error
    } catch (error) {
      console.error("SupabaseService: Error releasing inventory hold:", error)
    }
  }

  async releaseInventoryHolds(sessionId: string, eventSlug?: string): Promise<void> {
    try {
      const { error } = await supabase.rpc("release_inventory_holds", {
        p_session_id: sessionId,
        p_event_slug: eventSlug || null,
      })
      if (error) throw error
    } catch (error) {
      console.error("SupabaseService: Error releasing inventory holds:", error)
    }
  }

  releaseInventoryHoldsOnExit(sessionId: string, eventSlug?: string): void {
    if (typeof window === "undefined" || typeof fetch !== "function") return

    void fetch(`${supabaseUrl}/rest/v1/rpc/release_inventory_holds`, {
      method: "POST",
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_session_id: sessionId,
        p_event_slug: eventSlug || null,
      }),
      keepalive: true,
    }).catch(() => undefined)
  }

  async acquireSeatHold(
    eventSlug: string, feeType: string, seatNumber: number, sessionId: string, ttlMinutes = 5
  ): Promise<boolean> {
    try {
      const { data, error } = await supabase
        .rpc("acquire_seat_hold", {
          p_event_slug: eventSlug,
          p_fee_type: feeType,
          p_seat_number: seatNumber,
          p_session_id: sessionId,
          p_ttl_minutes: ttlMinutes,
        });
      if (error) throw error;
      return data === true;
    } catch (error) {
      console.error("SupabaseService: Error acquiring seat hold:", error);
      return false;
    }
  }

  async releaseSeatHolds(sessionId: string, eventSlug?: string): Promise<void> {
    try {
      const { error } = await supabase
        .rpc("release_seat_holds", {
          p_session_id: sessionId,
          p_event_slug: eventSlug || null,
        });
      if (error) throw error;
    } catch (error) {
      console.error("SupabaseService: Error releasing seat holds:", error);
    }
  }
}

export default SupabaseService.getInstance();
