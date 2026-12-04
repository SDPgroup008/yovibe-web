import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AccessibilityInfo, ActivityIndicator, Alert, Animated, Image, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from "react-native"
import { Ionicons } from "@expo/vector-icons"
import { useNavigation as useUrlNavigation } from "../utils/URLRouter"
import { useAuth } from "../contexts/AuthContext"
import { useCountry } from "../contexts/CountryContext"
import { useIphoneStandalone } from "../utils/useIphoneStandalone"
import SupabaseService from "../services/SupabaseService"
import VibeUpdateService from "../services/VibeUpdateService"
import { prepareVibeVideoClip, selectVibeMedia, type PreparedVibeMedia, type VibeMediaSource, type VibeVideoTrimCandidate } from "../services/VibeMediaPicker"
import type { Venue } from "../models/Venue"
import type { VibeUpdate, VibeUpdateVenue } from "../models/VibeUpdate"

type Placement = "mobile" | "desktop"
type ViewerPosition = { venueIndex: number; updateIndex: number } | null
type ComposerMediaState = "idle" | "picking" | "preparing" | "ready" | "error"
type PendingVibePublish = { venue: VibeUpdateVenue; mediaType: "image" | "video"; previewUrl: string; startSeconds?: number; endSeconds?: number; caption: string }
const IMAGE_DURATION_MS = 5000
const USE_NATIVE_DRIVER = Platform.OS !== "web"
const HINT_START = Date.now()
let hintDismissed = false
let venueCache: { expiresAt: number; promise: Promise<Venue[]> } | undefined
function getCachedVibeVenues(): Promise<Venue[]> {
  if (venueCache && venueCache.expiresAt > Date.now()) return venueCache.promise
  const promise = SupabaseService.getVibeVenues().catch((error) => {
    if (venueCache?.promise === promise) venueCache = undefined
    throw error
  })
  venueCache = { expiresAt: Date.now() + 5 * 60_000, promise }
  return promise
}

function vibeMediaDiagnosticsEnabled() {
  if (Platform.OS !== "web" || typeof window === "undefined") return false
  const host = window.location.hostname.toLowerCase()
  return host === "localhost" || host === "127.0.0.1" || host.includes("staging") || host.includes("stagging")
}

function usePulse(active: boolean) {
  const pulse = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (!active) { pulse.stopAnimation(); pulse.setValue(0); return }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 1150, useNativeDriver: false }),
      Animated.timing(pulse, { toValue: 0, duration: 1150, useNativeDriver: false }),
    ]))
    loop.start()
    return () => loop.stop()
  }, [active, pulse])
  return pulse
}

function PulseGlyph({ active, iconSize, direction = "down", upright = false, hintGlow = false }: { active: boolean; iconSize: number; direction?: "down" | "right"; upright?: boolean; hintGlow?: boolean }) {
  const pulse = usePulse(active)
  const color = active ? pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: ["#35D8FF", "#B15CFF", "#2EF2B1"] }) : hintGlow ? "#80EFFF" : "#697386"
  const lineLength = iconSize * 1.16
  const [leftRotation, rightRotation] = upright ? ["27deg", "-27deg"] : ["-27deg", "27deg"]
  return <View style={{ width: iconSize * 2, height: iconSize, alignItems: "center", justifyContent: "center", transform: [{ rotate: direction === "right" ? "90deg" : "0deg" }] }}>
    <Animated.View style={[styles.chevronLine, { width: lineLength, backgroundColor: color, shadowColor: active || hintGlow ? "#49CFFF" : "transparent", shadowOpacity: hintGlow ? 0.9 : 0.45, shadowRadius: hintGlow ? 8 : 2, left: iconSize * 0.03, transform: [{ rotate: leftRotation }] }]} />
    <Animated.View style={[styles.chevronLine, { width: lineLength, backgroundColor: color, shadowColor: active || hintGlow ? "#A463FF" : "transparent", shadowOpacity: hintGlow ? 0.9 : 0.45, shadowRadius: hintGlow ? 8 : 2, right: iconSize * 0.03, transform: [{ rotate: rightRotation }] }]} />
  </View>
}

function UpdateRing({ count, unseen }: { count: number; unseen: boolean }) {
  const safeCount = Math.min(Math.max(count, 1), 7)
  if (safeCount === 1) return <View style={[styles.singleRing, unseen && styles.unseenRing]} />
  const arcColor = unseen ? "#55E4FF" : "#64738B"
  return <View style={styles.ringFrame}>{Array.from({ length: safeCount }, (_, index) => <View key={index} style={[styles.ringArc, { borderTopColor: arcColor, borderLeftColor: arcColor, shadowColor: unseen ? "#A565FF" : "transparent", shadowOpacity: unseen ? 0.7 : 0, transform: [{ rotate: `${(360 / safeCount) * index + 12}deg` }] }]} />)}</View>
}

function formatClipTime(value: number) {
  const minutes = Math.floor(value / 60)
  const seconds = Math.floor(value % 60).toString().padStart(2, "0")
  return `${minutes}:${seconds}`
}

function VideoTrimEditor({ candidate, startSeconds, endSeconds, preparing, onProgress, error, onChange }: { candidate: VibeVideoTrimCandidate; startSeconds: number; endSeconds: number; preparing: boolean; onProgress: number | null; error: string | null; onChange: (startSeconds: number, endSeconds: number) => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [playhead, setPlayhead] = useState(0)
  const [thumbnails, setThumbnails] = useState<string[]>([])
  const [timelineWidth, setTimelineWidth] = useState(0)
  const activeDrag = useRef<{ kind: "start" | "end" | "window"; originX: number; startSeconds: number; endSeconds: number } | null>(null)
  const clipDuration = Math.max(0, endSeconds - startSeconds)

  useEffect(() => {
    let cancelled = false
    const createThumbnails = async () => {
      const source = document.createElement("video")
      source.muted = true
      source.preload = "auto"
      source.src = candidate.previewUrl
      const waitFor = (event: "loadeddata" | "seeked") => new Promise<void>((resolve, reject) => {
        source.addEventListener(event, () => resolve(), { once: true })
        source.addEventListener("error", () => reject(new Error("Unable to create preview frames.")), { once: true })
      })
      try {
        await waitFor("loadeddata")
        const frames: string[] = []
        // Five small frames are sufficient for accurate clip placement and
        // avoid spending unnecessary time decoding the trim-editor timeline.
        const count = 5
        for (let index = 0; index < count; index += 1) {
          source.currentTime = Math.min(candidate.durationSeconds - 0.05, (candidate.durationSeconds * index) / Math.max(count - 1, 1))
          await waitFor("seeked")
          const canvas = document.createElement("canvas")
          canvas.width = 112
          canvas.height = 63
          canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height)
          frames.push(canvas.toDataURL("image/jpeg", 0.62))
        }
        if (!cancelled) setThumbnails(frames)
      } catch {
        if (!cancelled) setThumbnails([])
      } finally {
        source.removeAttribute("src")
        source.load()
      }
    }
    if (Platform.OS === "web") void createThumbnails()
    return () => { cancelled = true }
  }, [candidate.durationSeconds, candidate.previewUrl])

  const seek = (seconds: number) => {
    const video = videoRef.current
    if (!video) return
    video.currentTime = seconds
    setPlayhead(seconds)
  }
  const updateFromPosition = (locationX: number, preferredHandle?: "start" | "end") => {
    if (!timelineWidth || preparing) return
    const active = activeDrag.current
    if (active?.kind === "window") {
      const duration = active.endSeconds - active.startSeconds
      const delta = ((locationX - active.originX) / timelineWidth) * candidate.durationSeconds
      const nextStart = Math.max(0, Math.min(candidate.durationSeconds - duration, active.startSeconds + delta))
      onChange(nextStart, nextStart + duration)
      seek(nextStart)
      return
    }
    const value = Math.max(0, Math.min(candidate.durationSeconds, (locationX / timelineWidth) * candidate.durationSeconds))
    const handle = preferredHandle || active?.kind || (Math.abs(value - startSeconds) <= Math.abs(value - endSeconds) ? "start" : "end")
    if (handle === "start") {
      const nextStart = Math.max(0, Math.min(value, endSeconds - 1))
      onChange(nextStart, endSeconds)
      seek(nextStart)
      return
    }
    const nextEnd = Math.min(candidate.durationSeconds, Math.max(value, startSeconds + 1))
    const nextStart = nextEnd - startSeconds > 60 ? nextEnd - 60 : startSeconds
    onChange(nextStart, nextEnd)
    seek(nextStart)
  }
  const onTimeUpdate = (event: any) => {
    const currentTime = event?.currentTarget?.currentTime || 0
    setPlayhead(currentTime)
    if (currentTime >= endSeconds) {
      seek(startSeconds)
      void videoRef.current?.play().catch(() => undefined)
    }
  }
  const selectedLeft = `${(startSeconds / candidate.durationSeconds) * 100}%`
  const selectedWidth = `${(clipDuration / candidate.durationSeconds) * 100}%`

  return <View style={styles.trimEditor}>
    <View style={styles.trimPreviewStage}>
      {Platform.OS === "web" && React.createElement("video", { ref: videoRef, src: candidate.previewUrl, muted: true, playsInline: true, controls: true, onLoadedMetadata: () => seek(startSeconds), onTimeUpdate, style: styles.trimPreviewVideo as any })}
      <View style={styles.trimTimelineShell}>
        <View style={styles.trimTimingRow}><Text style={styles.trimTime}>{formatClipTime(startSeconds)}</Text><Text style={styles.trimDuration}>{formatClipTime(clipDuration)} selected</Text><Text style={styles.trimTime}>{formatClipTime(endSeconds)}</Text></View>
        <View style={styles.trimFilmstrip} onLayout={(event) => setTimelineWidth(event.nativeEvent.layout.width)} onStartShouldSetResponder={() => !preparing} onResponderGrant={(event) => { const locationX = event.nativeEvent.locationX; const startX = (startSeconds / candidate.durationSeconds) * timelineWidth; const endX = (endSeconds / candidate.durationSeconds) * timelineWidth; const kind = locationX > startX + 14 && locationX < endX - 14 ? "window" : Math.abs(locationX - startX) <= Math.abs(locationX - endX) ? "start" : "end"; activeDrag.current = { kind, originX: locationX, startSeconds, endSeconds }; if (kind !== "window") updateFromPosition(locationX, kind) }} onResponderMove={(event) => updateFromPosition(event.nativeEvent.locationX)} onResponderRelease={() => { activeDrag.current = null }} onResponderTerminate={() => { activeDrag.current = null }}>
          {thumbnails.length ? thumbnails.map((uri, index) => <Image key={`${uri.slice(-10)}-${index}`} source={{ uri }} style={styles.trimThumbnail} resizeMode="cover" />) : <View style={styles.trimFilmstripFallback} />}
          <View pointerEvents="none" style={[styles.trimSelectedRange, { left: selectedLeft, width: selectedWidth } as any]}><View style={styles.trimHandleLeft} /><View style={styles.trimHandleRight} /></View>
          <View pointerEvents="none" style={[styles.trimPlayhead, { left: `${(Math.min(Math.max(playhead, startSeconds), endSeconds) / candidate.durationSeconds) * 100}%` } as any]} />
        </View>
      </View>
    </View>
    {preparing && <View style={styles.trimPreparing}><ActivityIndicator color="#63E9FF" /><Text style={styles.preparingText}>{onProgress === null ? "Preparing clip…" : `Preparing clip ${Math.round(onProgress * 100)}%`}</Text></View>}
    {error && <View style={styles.trimError}><Ionicons name="alert-circle-outline" color="#FFB4C3" size={17} /><Text style={styles.mediaErrorText}>{error}</Text></View>}
  </View>
}

function MediaSurface({ update, muted, videoRef, onEnded }: { update: VibeUpdate; muted: boolean; videoRef: React.RefObject<HTMLVideoElement | null>; onEnded: () => void }) {
  if (update.mediaType === "video" && Platform.OS === "web") return React.createElement("video", { ref: videoRef, src: update.mediaUrl, autoPlay: true, preload: "auto", muted, playsInline: true, onEnded, style: styles.video as any })
  return <Image source={{ uri: update.mediaUrl }} style={styles.viewerMedia} resizeMode="contain" />
}

function PendingMediaSurface({ pending }: { pending: PendingVibePublish }) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  if (pending.mediaType === "image") return <Image source={{ uri: pending.previewUrl }} style={styles.viewerMedia} resizeMode="contain" />
  const restartSelectedClip = () => {
    const video = videoRef.current
    if (!video) return
    if (pending.startSeconds !== undefined) video.currentTime = pending.startSeconds
    void video.play().catch(() => undefined)
  }
  return Platform.OS === "web" ? React.createElement("video", {
    ref: videoRef,
    src: pending.previewUrl,
    autoPlay: true,
    muted: true,
    playsInline: true,
    onLoadedMetadata: restartSelectedClip,
    onTimeUpdate: (event: any) => {
      if (pending.endSeconds !== undefined && event.currentTarget.currentTime >= pending.endSeconds) restartSelectedClip()
    },
    style: styles.video as any,
  }) : null
}

export default function VibeUpdateHub({ placement, iconSize, barHeight }: { placement: Placement; iconSize: number; barHeight: number }) {
  const { user } = useAuth()
  const { country } = useCountry()
  const iphoneStandalone = useIphoneStandalone()
  const navigation = useUrlNavigation()
  const { width, height } = useWindowDimensions()
  const [visualViewportHeight, setVisualViewportHeight] = useState(() => typeof window !== "undefined" ? window.visualViewport?.height || window.innerHeight : height)
  const [panelMounted, setPanelMounted] = useState(false)
  const panelMotion = useRef(new Animated.Value(0)).current
  const [hintVisible, setHintVisible] = useState(false)
  const hintOpacity = useRef(new Animated.Value(0)).current
  const hintDismissedRef = useRef(false)
  const [loading, setLoading] = useState(true)
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueSearch, setVenueSearch] = useState("")
  const [authorAuthId, setAuthorAuthId] = useState<string | null>(null)
  const [requestVenueOpen, setRequestVenueOpen] = useState(false)
  const [requestName, setRequestName] = useState("")
  const [requestLocation, setRequestLocation] = useState("")
  const [requestSending, setRequestSending] = useState(false)
  const [cards, setCards] = useState<VibeUpdateVenue[]>([])
  const [seen, setSeen] = useState<Record<string, number>>({})
  const [viewer, setViewer] = useState<ViewerPosition>(null)
  const [paused, setPaused] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const deleteInFlight = useRef(false)
  const [muted, setMuted] = useState(false)
  const [soundBlocked, setSoundBlocked] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [composerVenue, setComposerVenue] = useState<VibeUpdateVenue | null>(null)
  const [caption, setCaption] = useState("")
  const [file, setFile] = useState<Blob | null>(null)
  const [fileName, setFileName] = useState("")
  const [contentType, setContentType] = useState("")
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewAspectRatio, setPreviewAspectRatio] = useState<number | null>(null)
  const [duration, setDuration] = useState<number | undefined>()
  const [publishing, setPublishing] = useState(false)
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false)
  const [sourceVenue, setSourceVenue] = useState<VibeUpdateVenue | null>(null)
  const plusPressVenueRef = useRef<string | null>(null)
  const [preparingMedia, setPreparingMedia] = useState(false)
  const [trimProgress, setTrimProgress] = useState<number | null>(null)
  const [composerMediaState, setComposerMediaState] = useState<ComposerMediaState>("idle")
  const [mediaError, setMediaError] = useState<string | null>(null)
  const [trimCandidate, setTrimCandidate] = useState<VibeVideoTrimCandidate | null>(null)
  const [trimStartSeconds, setTrimStartSeconds] = useState(0)
  const [trimEndSeconds, setTrimEndSeconds] = useState(0)
  const [pendingPublish, setPendingPublish] = useState<PendingVibePublish | null>(null)
  const composerScrollRef = useRef<ScrollView | null>(null)
  const captionInputRef = useRef<TextInput | null>(null)
  const composerScrollOffset = useRef(0)

  useEffect(() => {
    let active = true
    let reduceMotionEnabled = false
    let hideTimer: ReturnType<typeof setTimeout> | undefined
    const elapsed = Date.now() - HINT_START
    if (hintDismissed || elapsed >= 15_000) return
    const showTimer = setTimeout(() => {
      if (!active || hintDismissed || hintDismissedRef.current) return
      setHintVisible(true)
      const reduced = Platform.OS === "web" && typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      reduceMotionEnabled = Boolean(reduced)
      if (reduced) hintOpacity.setValue(1)
      else void AccessibilityInfo.isReduceMotionEnabled().catch(() => false).then((reduceMotion) => {
        if (!active || hintDismissed || hintDismissedRef.current) return
        reduceMotionEnabled = reduceMotion
        Animated.timing(hintOpacity, { toValue: 1, duration: reduceMotion ? 0 : 200, useNativeDriver: USE_NATIVE_DRIVER }).start()
      })
      hideTimer = setTimeout(() => {
        hintDismissed = true
        Animated.timing(hintOpacity, { toValue: 0, duration: reduceMotionEnabled ? 0 : 200, useNativeDriver: USE_NATIVE_DRIVER }).start(({ finished }) => { if (finished && active) setHintVisible(false) })
      }, Math.max(0, 15_000 - (Date.now() - HINT_START)))
    }, Math.max(0, 5_000 - elapsed))
    return () => { active = false; clearTimeout(showTimer); if (hideTimer) clearTimeout(hideTimer); hintOpacity.stopAnimation() }
  }, [hintOpacity])

  useEffect(() => {
    if (Platform.OS !== "web" || placement === "desktop" || typeof window === "undefined") return
    const viewport = window.visualViewport
    const updateHeight = () => setVisualViewportHeight(viewport?.height || window.innerHeight)
    updateHeight()
    viewport?.addEventListener("resize", updateHeight)
    window.addEventListener("resize", updateHeight)
    return () => {
      viewport?.removeEventListener("resize", updateHeight)
      window.removeEventListener("resize", updateHeight)
    }
  }, [placement])

  const isAdmin = user?.userType === "admin"
  const ownVenue = useCallback((venue: VibeUpdateVenue) => Boolean(user && venue.ownerId === user.id), [user])
  const viewableCards = useMemo(() => cards.filter((card) => card.updates.length > 0), [cards])
  const unseenVenueCount = useMemo(() => viewableCards.filter((card) => card.updates.some((update) => !seen[update.id])).length, [seen, viewableCards])
  const canPublish = true
  const matchingVenues = useMemo(() => {
    const query = venueSearch.trim().toLocaleLowerCase()
    return venues.filter((venue) => (country === "ALL" || (venue.countryCode || "UG") === country) && (!query || `${venue.name} ${venue.location || ""}`.toLocaleLowerCase().includes(query)))
  }, [venues, country, venueSearch])
  // The compact iPhone home-screen navbar can otherwise leave less room than
  // the header, poster ring and venue label need. Keep the panel anchored to
  // the navbar while growing upward to fit the complete card.
  const panelHeight = Math.max(barHeight * 2 + 3, 110)
  const panelWidth = width
  // Keep the viewer controls below the iPhone status-bar / Dynamic Island
  // safe area without changing their position in browsers or on desktop.
  const standaloneProgressTop = iphoneStandalone ? { top: "max(env(safe-area-inset-top, 0px), 16px)" as any } : null
  const standaloneHeaderTop = iphoneStandalone ? { top: "calc(max(env(safe-area-inset-top, 0px), 16px) + 18px)" as any } : null
  const standaloneSoundTop = iphoneStandalone ? { top: "calc(max(env(safe-area-inset-top, 0px), 16px) + 94px)" as any } : null
  const desktopPanelWidth = 213
  const desktopComposerWidth = Math.min(width - 64, 620)
  const desktopSourcePickerWidth = Math.min(width - 64, 460)
  const composerHeight = placement === "desktop" ? Math.min(height * 0.82, 760) : Math.max(320, Math.min(height * 0.9, visualViewportHeight - 16))
  // Reserve the header, venue label, caption, counter, button, and the 20px
  // bottom breathing room. This makes the selected-media area use all of the
  // remaining safe space without letting Publish Pulse fall below the sheet.
  const selectedMediaMaxHeight = Math.max(0, composerHeight - 300)

  const openPanel = useCallback(() => {
    if (panelMounted) return
    hintDismissed = true
    hintDismissedRef.current = true
    hintOpacity.stopAnimation()
    hintOpacity.setValue(0)
    setHintVisible(false)
    setPanelMounted(true)
    requestAnimationFrame(() => Animated.spring(panelMotion, { toValue: 1, useNativeDriver: USE_NATIVE_DRIVER, tension: 80, friction: 12 }).start())
  }, [panelMounted, panelMotion, hintOpacity])
  const closePanel = useCallback(() => {
    Animated.timing(panelMotion, { toValue: 0, duration: 220, useNativeDriver: USE_NATIVE_DRIVER }).start(({ finished }) => { if (finished) setPanelMounted(false) })
  }, [panelMotion])
  const clearSelectedMedia = useCallback(() => {
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    if (trimCandidate) URL.revokeObjectURL(trimCandidate.previewUrl)
    setFile(null); setFileName(""); setContentType(""); setPreviewUrl(null); setPreviewAspectRatio(null); setDuration(undefined); setTrimProgress(null); setMediaError(null); setTrimCandidate(null); setTrimStartSeconds(0); setTrimEndSeconds(0); setComposerMediaState("idle")
  }, [previewUrl, trimCandidate])

  const openVenue = (card: VibeUpdateVenue) => {
    const venueIndex = viewableCards.findIndex((item) => item.venueSlug === card.venueSlug)
    if (venueIndex < 0) return
    const firstUnseen = card.updates.findIndex((update) => !seen[update.id])
    setMuted(false)
    setSoundBlocked(false)
    setViewer({ venueIndex, updateIndex: firstUnseen >= 0 ? firstUnseen : 0 })
  }
  const load = useCallback(async () => {
    try {
      setLoading(true)
      const allVenues = await getCachedVibeVenues()
      const active = await VibeUpdateService.getActiveUpdates(allVenues)
      const activeSlugs = new Set(active.map((card) => card.venueSlug))
      const ownedEmpty = canPublish && user && !isAdmin ? allVenues.filter((venue) => venue.ownerId === user.id && !activeSlugs.has(venue.slug || venue.id)).map((venue) => ({ venueSlug: venue.slug || venue.id, venueName: venue.name, posterUrl: venue.backgroundImageUrl, ownerId: venue.ownerId, updates: [] })) : []
      const allCards = [...active, ...ownedEmpty]
      setVenues(allVenues); setCards(allCards); setSeen(await VibeUpdateService.pruneSeen(allCards.flatMap((card) => card.updates)))
    } catch (error) { console.error("Unable to load Vibe Updates:", error) } finally { setLoading(false) }
  }, [canPublish, isAdmin, user])
  useEffect(() => { void load(); const timer = setInterval(() => { if (typeof document === "undefined" || document.visibilityState === "visible") void load() }, 60_000); return () => clearInterval(timer) }, [load])
  useEffect(() => { void VibeUpdateService.currentAuthId().then(setAuthorAuthId) }, [user])
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }, [previewUrl])
  useEffect(() => () => { if (trimCandidate) URL.revokeObjectURL(trimCandidate.previewUrl) }, [trimCandidate])

  const current = useMemo(() => {
    if (!viewer) return null
    const venue = viewableCards[viewer.venueIndex]
    const update = venue?.updates[viewer.updateIndex]
    return venue && update ? { venue, update } : null
  }, [viewer, viewableCards])
  const markCurrentSeen = useCallback(async () => {
    if (!current || seen[current.update.id]) return
    await VibeUpdateService.markSeen(current.update.id)
    setSeen((previous) => ({ ...previous, [current.update.id]: Date.now() }))
    void VibeUpdateService.recordView(current.update.id)
  }, [current, seen])
  useEffect(() => { if (current) void markCurrentSeen() }, [current, markCurrentSeen])
  const next = useCallback(() => setViewer((position) => {
    if (!position || deleteTarget) return position
    const venue = viewableCards[position.venueIndex]
    if (position.updateIndex + 1 < venue.updates.length) return { ...position, updateIndex: position.updateIndex + 1 }
    if (position.venueIndex + 1 < viewableCards.length) return { venueIndex: position.venueIndex + 1, updateIndex: 0 }
    return null
  }), [viewableCards, deleteTarget])
  const previous = useCallback(() => setViewer((position) => {
    if (!position) return position
    if (position.updateIndex > 0) return { ...position, updateIndex: position.updateIndex - 1 }
    if (position.venueIndex > 0) { const venue = viewableCards[position.venueIndex - 1]; return { venueIndex: position.venueIndex - 1, updateIndex: venue.updates.length - 1 } }
    return position
  }), [viewableCards])
  useEffect(() => { if (!current || paused || current.update.mediaType !== "image") return; const timer = setTimeout(next, IMAGE_DURATION_MS); return () => clearTimeout(timer) }, [current, next, paused])
  useEffect(() => {
    const video = videoRef.current
    if (!current || current.update.mediaType !== "video" || !video) return
    if (paused) { video.pause(); return }
    let cancelled = false
    void video.play().catch((error) => {
      if (cancelled || error?.name !== "NotAllowedError") return
      // iOS and other browsers can block autoplay with audio. Keep playback
      // moving silently and expose the existing sound control for a user tap.
      video.muted = true
      setMuted(true)
      setSoundBlocked(true)
      void video.play().catch(() => undefined)
    })
    return () => { cancelled = true }
  }, [current, paused])
  useEffect(() => {
    if (!viewer) return
    const venue = viewableCards[viewer.venueIndex]
    const nextUpdate = venue?.updates[viewer.updateIndex + 1] || viewableCards[viewer.venueIndex + 1]?.updates[0]
    if (!nextUpdate) return
    if (nextUpdate.mediaType === "image") { void Image.prefetch(nextUpdate.mediaUrl).catch(() => undefined); return }
    if (Platform.OS !== "web" || typeof document === "undefined") return
    const video = document.createElement("video")
    video.preload = "metadata"
    video.src = nextUpdate.mediaUrl
    video.load()
    return () => { video.removeAttribute("src"); video.load() }
  }, [viewer, viewableCards])

  const applyPreparedMedia = (media: PreparedVibeMedia) => {
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    setFile(media.file); setFileName(media.fileName); setContentType(media.contentType); setPreviewUrl(media.previewUrl); setPreviewAspectRatio(media.width / media.height); setDuration(media.durationSeconds)
    setComposerMediaState("ready")
  }

  const chooseMedia = async (source: VibeMediaSource) => {
    if (source === "gallery" && !isAdmin) return
    const targetVenue = sourceVenue || composerVenue || { venueSlug: "", venueName: "Select a venue", ownerId: "", updates: [] }
    setComposerVenue(targetVenue)
    setSourcePickerOpen(false)
    setSourceVenue(null)
    setMediaError(null)
    setComposerMediaState("preparing")
    try {
      setPreparingMedia(true); setTrimProgress(null)
      const selected = await selectVibeMedia(source, setTrimProgress)
      if (!selected) { setComposerMediaState(file ? "ready" : "idle"); return }
      if (selected.kind === "trim") {
        if (previewUrl) URL.revokeObjectURL(previewUrl)
        setFile(null); setFileName(""); setContentType(""); setPreviewUrl(null); setPreviewAspectRatio(null); setDuration(undefined)
        setTrimCandidate(selected.candidate)
        setTrimStartSeconds(0); setTrimEndSeconds(Math.min(60, selected.candidate.durationSeconds))
        setComposerMediaState("idle")
        return
      }
      applyPreparedMedia(selected.media)
    } catch (error: any) {
      const stage = error?.vibeMediaStage || "composer-boundary"
      if (vibeMediaDiagnosticsEnabled()) {
        console.error("[VibeMediaComposer]", {
          stage,
          errorName: error?.name || "Error",
          errorMessage: error?.message || "Unknown media preparation error",
          source,
        })
      }
      setMediaError(error?.userMessage || (vibeMediaDiagnosticsEnabled()
        ? `We could not prepare this media (diagnostic step: ${stage}). Try another file or send this step to support.`
        : "We could not prepare this media. Choose another photo or video."))
      setComposerMediaState("error")
    } finally { setPreparingMedia(false); setTrimProgress(null) }
  }
  const publish = async () => {
    if (!composerVenue?.venueSlug || (!file && !trimCandidate)) return
    const targetVenue = composerVenue
    const pending: PendingVibePublish = trimCandidate
      ? { venue: targetVenue, mediaType: "video", previewUrl: trimCandidate.previewUrl, startSeconds: trimStartSeconds, endSeconds: trimEndSeconds, caption }
      : { venue: targetVenue, mediaType: contentType.startsWith("video/") ? "video" : "image", previewUrl: previewUrl || "", caption }
    let clipPrepared = false
    try {
      setPublishing(true)
      setMediaError(null)
      // Publishing happens in the full update viewer so the creator can move
      // on immediately instead of waiting on an FFmpeg percentage indicator.
      setComposerVenue(null)
      setPendingPublish(pending)
      let media = file ? { file, fileName, contentType, durationSeconds: duration } : null
      if (trimCandidate) {
        const prepared = await prepareVibeVideoClip(trimCandidate, trimStartSeconds, trimEndSeconds - trimStartSeconds)
        clipPrepared = true
        media = { file: prepared.file, fileName: prepared.fileName, contentType: prepared.contentType, durationSeconds: prepared.durationSeconds }
      }
      if (!media) return
      const published = await VibeUpdateService.publish({ venueSlug: targetVenue.venueSlug, file: media.file, fileName: media.fileName, contentType: media.contentType, durationSeconds: media.durationSeconds, caption })
      setAuthorAuthId(await VibeUpdateService.currentAuthId())
      const nextCards = cards.some((card) => card.venueSlug === targetVenue.venueSlug) ? cards.map((card) => card.venueSlug === targetVenue.venueSlug ? { ...card, updates: [...card.updates, published] } : card) : [...cards, { ...targetVenue, updates: [published] }]
      setCards(nextCards)
      const nextViewableCards = nextCards.filter((card) => card.updates.length > 0)
      const venueIndex = nextViewableCards.findIndex((card) => card.venueSlug === targetVenue.venueSlug)
      clearSelectedMedia(); setCaption(""); setPendingPublish(null)
      if (venueIndex >= 0) setViewer({ venueIndex, updateIndex: nextViewableCards[venueIndex].updates.length - 1 })
      void load()
    } catch (error: any) {
      const stage = error?.vibeMediaStage || "publish"
      if (trimCandidate && !clipPrepared && vibeMediaDiagnosticsEnabled()) console.error("[VibeMediaComposer]", { stage, errorName: error?.name || "Error", errorMessage: error?.message || "Unknown clip preparation error", source: trimCandidate.source })
      setPendingPublish(null)
      setComposerVenue(targetVenue)
      if (trimCandidate && !clipPrepared) setMediaError(error?.userMessage || "We could not prepare this clip. Adjust the selection or choose another video.")
      else setMediaError(error?.message || "Could not publish this update. Please try again.")
      setComposerMediaState("error")
    } finally { setPublishing(false); setPreparingMedia(false); setTrimProgress(null) }
  }

  const openCurrentVenueDetails = () => {
    if (!current) return
    setViewer(null)
    navigation.navigateToVenue(current.venue.venueSlug)
  }
  const openCurrentVenueDirections = () => {
    if (!current) return
    const venue = venues.find((item) => (item.slug || item.id) === current.venue.venueSlug)
    if (!venue) return
    const destination = venue.name && venue.location
      ? `${venue.name} ${venue.location}`
      : venue.name || (venue.latitude && venue.longitude ? `${venue.latitude},${venue.longitude}` : venue.location)
    if (!destination) return
    void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`)
  }
  const closeComposer = () => {
    if (file || trimCandidate) {
      const venue = composerVenue
      clearSelectedMedia()
      if (venue) {
        setSourceVenue(venue)
        setSourcePickerOpen(true)
      }
      return
    }
    clearSelectedMedia(); setComposerVenue(null); setSourceVenue(null); setSourcePickerOpen(false); setCaption("")
  }
  const openMediaOptions = (venue: VibeUpdateVenue) => {
    plusPressVenueRef.current = venue.venueSlug
    setComposerVenue(venue)
    setSourceVenue(venue)
    setMediaError(null)
    setComposerMediaState("picking")
    setSourcePickerOpen(true)
    setTimeout(() => { plusPressVenueRef.current = null }, 0)
  }
  const closeSourcePicker = () => { setSourcePickerOpen(false); setSourceVenue(null); setComposerMediaState(file ? "ready" : "idle") }
  const revealCaptionInput = () => {
    if (placement === "desktop") return
    const scrollView = composerScrollRef.current
    const input = captionInputRef.current
    if (!scrollView || !input) return
    requestAnimationFrame(() => {
      const scrollViewport = (scrollView as any).getNativeScrollRef?.() || scrollView
      scrollViewport.measureInWindow((_scrollX: number, scrollY: number, _scrollWidth: number, scrollHeight: number) => {
        input.measureInWindow((_inputX, inputY, _inputWidth, inputHeight) => {
          const viewportBottom = Platform.OS === "web" && typeof window !== "undefined"
            ? (window.visualViewport?.offsetTop || 0) + (window.visualViewport?.height || window.innerHeight)
            : scrollY + scrollHeight
          const visibleBottom = Math.min(scrollY + scrollHeight, viewportBottom) - 16
          const inputBottom = inputY + inputHeight
          if (inputBottom > visibleBottom) {
            const currentOffset = composerScrollOffset.current
            scrollView.scrollTo({ y: currentOffset + inputBottom - visibleBottom, animated: true })
          } else if (inputY < scrollY + 8) {
            const currentOffset = composerScrollOffset.current
            scrollView.scrollTo({ y: Math.max(0, currentOffset - (scrollY + 8 - inputY)), animated: true })
          }
        })
      })
    })
  }
  const handleVenuePress = (card: VibeUpdateVenue) => {
    if (plusPressVenueRef.current === card.venueSlug) return
    if (card.updates.length) openVenue(card)
    else if (canPublish && ownVenue(card)) openMediaOptions(card)
  }
  const openVenueSelection = () => { setVenueSearch(""); setRequestVenueOpen(false); setComposerVenue({ venueSlug: "", venueName: "Select a venue", ownerId: "", updates: [] }); setSourceVenue(null); setMediaError(null); setComposerMediaState("idle"); setSourcePickerOpen(false) }
  const deleteCurrent = () => {
    if (!current || (!isAdmin && !(authorAuthId && current.update.authorAuthId === authorAuthId) && (!user || current.update.authorId !== user.id) && !ownVenue(current.venue))) return
    setPaused(true)
    setDeleteError(null)
    setDeleteTarget(current.update.id)
  }
  const cancelDelete = () => { if (!deleting) { setDeleteTarget(null); setDeleteError(null); setPaused(false) } }
  const confirmDelete = async () => {
    if (!deleteTarget || deleteInFlight.current) return
    deleteInFlight.current = true
    setDeleting(true)
    setDeleteError(null)
    try {
      await VibeUpdateService.delete(deleteTarget)
      setDeleteTarget(null)
      setViewer(null)
      setPaused(false)
      await load()
    } catch (error: any) {
      setDeleteError(error?.message || "Could not delete this update. Please try again.")
    } finally { deleteInFlight.current = false; setDeleting(false) }
  }

  const rootStyle = placement === "mobile" ? { position: "absolute" as const, zIndex: 999, left: "50%" as const, top: -iconSize - 1, width: iconSize * 2, height: iconSize, transform: [{ translateX: -iconSize }] } : { position: "absolute" as const, zIndex: 999, left: "100%" as const, top: 24, marginLeft: -iconSize / 2, width: iconSize * 2, height: iconSize }
  const panelPosition = placement === "mobile" ? { width: panelWidth, height: panelHeight, left: (iconSize * 2 - panelWidth) / 2, bottom: 0 } : { position: "fixed" as any, width: desktopPanelWidth, left: 80, top: 64, bottom: 0 }
  const panelTransform = placement === "mobile" ? [{ translateY: panelMotion.interpolate({ inputRange: [0, 1], outputRange: [panelHeight + 1, 0] }) }] : [{ translateX: panelMotion.interpolate({ inputRange: [0, 1], outputRange: [-desktopPanelWidth - 1, 0] }) }]
  const triggerOpacity = panelMotion.interpolate({ inputRange: [0, 0.22, 1], outputRange: [1, 0, 0] })
  const titleOpacity = panelMotion.interpolate({ inputRange: [0, 0.45, 1], outputRange: [0, 0, 1] })
  const titleVTransform = placement === "mobile" ? [{ translateY: panelMotion.interpolate({ inputRange: [0, 1], outputRange: [panelHeight - 42, 0] }) }, { rotate: panelMotion.interpolate({ inputRange: [0, 1], outputRange: ["180deg", "0deg"] }) }] : [{ translateX: panelMotion.interpolate({ inputRange: [0, 1], outputRange: [-desktopPanelWidth / 2, 0] }) }, { rotate: panelMotion.interpolate({ inputRange: [0, 1], outputRange: ["90deg", "0deg"] }) }]

  return <>
    {panelMounted && <Pressable
      accessibilityLabel="Close Vibe Pulse"
      accessibilityRole="button"
      onPress={closePanel}
      style={[styles.panelBackdrop, { position: "fixed" as any }]}
    />}
    <View pointerEvents="box-none" style={rootStyle}>
      {panelMounted && <Animated.View style={[styles.panel, panelPosition, { transform: panelTransform }]}>
        <View style={styles.panelHeader}><View style={styles.panelTitleRow}><Animated.View style={{ opacity: titleOpacity, transform: titleVTransform }}><TouchableOpacity onPress={closePanel} accessibilityLabel="Close Vibe Pulse" style={styles.titleV}><PulseGlyph active={unseenVenueCount > 0} iconSize={13} upright /></TouchableOpacity></Animated.View><Animated.Text style={[styles.panelTitle, { opacity: titleOpacity }]}>ibe Pulse</Animated.Text></View></View>
        {loading ? <ActivityIndicator color="#53E4FF" style={{ flex: 1 }} /> : <ScrollView style={{ flex: 1 }} horizontal={placement === "mobile"} showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={placement === "desktop"} contentContainerStyle={placement === "desktop" ? styles.desktopVenueRail : [styles.venueRail, styles.mobileVenueRailSpacing]}>
          <TouchableOpacity style={[styles.venueCard, placement === "desktop" && styles.desktopVenueCard]} onPress={openVenueSelection}><View style={[styles.posterFrame, styles.adminAdd]}><Ionicons name="add" size={30} color="#5AE7FF" /></View><Text style={[styles.venueName, placement === "desktop" && styles.desktopVenueName]}>Add update</Text></TouchableOpacity>
          {cards.map((card) => <TouchableOpacity key={card.venueSlug} style={[styles.venueCard, placement === "desktop" && styles.desktopVenueCard]} onPress={() => handleVenuePress(card)}><View style={styles.posterFrame}><UpdateRing count={card.updates.length} unseen={card.updates.some((update) => !seen[update.id])} />{card.posterUrl ? <Image source={{ uri: card.posterUrl }} style={styles.venuePoster} /> : <View style={[styles.venuePoster, styles.posterFallback]}><Ionicons name="business" color="#B7C8FF" size={22} /></View>}{(isAdmin || ownVenue(card)) && <TouchableOpacity style={styles.addBadge} onPressIn={() => { plusPressVenueRef.current = card.venueSlug }} onPress={(event) => { event.stopPropagation?.(); openMediaOptions(card) }} accessibilityLabel={`Add Vibe Update for ${card.venueName}`}><Ionicons name="add" size={14} color="#07111F" /></TouchableOpacity>}</View><Text style={[styles.venueName, placement === "desktop" && styles.desktopVenueName]} numberOfLines={1}>{card.venueName}</Text></TouchableOpacity>)}
          {!cards.length && <View style={styles.emptyRail}><Ionicons name="pulse-outline" size={21} color="#6B7C98" /><Text style={styles.emptyRailText}>No live venue updates yet</Text></View>}
        </ScrollView>}
      </Animated.View>}
      <Animated.View pointerEvents={panelMounted ? "none" : "auto"} style={{ opacity: triggerOpacity }}><TouchableOpacity style={styles.trigger} onPress={openPanel} accessibilityLabel="Open Vibe Pulse"><PulseGlyph active={unseenVenueCount > 0} hintGlow={hintVisible && !panelMounted && !viewer && !composerVenue && !pendingPublish} iconSize={iconSize} direction={placement === "desktop" ? "right" : "down"} /></TouchableOpacity></Animated.View>
      {hintVisible && !panelMounted && !viewer && !composerVenue && !pendingPublish && <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.discoveryHint, placement === "mobile" ? { left: Math.max(8 - width / 2 + iconSize, iconSize - 148), bottom: iconSize + 15 } : { left: iconSize * 2 + 6, top: -5 }, { opacity: hintOpacity }]}>
        <Text style={styles.discoveryHintText}>Share your vibe</Text>
        <View style={[styles.discoveryHintPointer, placement === "desktop" ? styles.discoveryHintPointerLeft : styles.discoveryHintPointerDown]} />
      </Animated.View>}
    </View>

    <Modal visible={Boolean(viewer && current)} animationType="fade" transparent={false} onRequestClose={() => { if (deleteTarget) cancelDelete(); else setViewer(null) }}>
      {current && <View style={styles.viewer}>
        <Pressable style={styles.mediaPress} onPressIn={() => setPaused(true)} onPressOut={() => setPaused(false)}><MediaSurface update={current.update} muted={muted} videoRef={videoRef} onEnded={next} /></Pressable>
        <View style={styles.viewerShade} pointerEvents="none" />
        <View style={styles.viewerZones}><Pressable style={styles.zone} onPress={previous} onPressIn={() => setPaused(true)} onPressOut={() => setPaused(false)} /><Pressable style={styles.zone} onPress={next} onPressIn={() => setPaused(true)} onPressOut={() => setPaused(false)} /></View>
        <View style={[styles.progressRow, standaloneProgressTop]}>{current.venue.updates.map((update, index) => <View key={update.id} style={[styles.progressSegment, index < (viewer?.updateIndex || 0) && styles.progressDone, index === (viewer?.updateIndex || 0) && styles.progressActive]} />)}</View>
        <View style={[styles.viewerHeader, standaloneHeaderTop]}><View style={styles.viewerIdentity}>{current.venue.posterUrl && <Image source={{ uri: current.venue.posterUrl }} style={styles.viewerAvatar} />}<View><Text style={styles.viewerVenue}>{current.venue.venueName}</Text><Text style={styles.viewerMeta}>{current.update.createdAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</Text></View></View><View style={styles.viewerActions}>{current.update.mediaType === "video" && <TouchableOpacity accessibilityLabel={muted ? "Turn on sound" : "Mute sound"} onPress={() => { const nextMuted = !muted; if (videoRef.current) { videoRef.current.muted = nextMuted; if (!paused) void videoRef.current.play().catch(() => undefined) } setMuted(nextMuted); setSoundBlocked(false) }}><Ionicons name={muted ? "volume-mute-outline" : "volume-high-outline"} size={21} color="#FFF" /></TouchableOpacity>}{(isAdmin || (authorAuthId && current.update.authorAuthId === authorAuthId) || (user && current.update.authorId === user.id) || ownVenue(current.venue)) && <TouchableOpacity onPress={deleteCurrent}><Ionicons name="trash-outline" size={21} color="#FFF" /></TouchableOpacity>}<TouchableOpacity onPress={() => setViewer(null)}><Ionicons name="close" size={26} color="#FFF" /></TouchableOpacity></View></View>
        {soundBlocked && current.update.mediaType === "video" && <TouchableOpacity onPress={() => { if (videoRef.current) { videoRef.current.muted = false; void videoRef.current.play().catch(() => undefined) } setMuted(false); setSoundBlocked(false) }} style={[styles.soundHint, standaloneSoundTop]}><Text style={styles.soundHintText}>Tap to turn on sound</Text></TouchableOpacity>}
        <View style={styles.viewerFooter}>
          {current.update.caption ? <View style={styles.captionShell}><Text style={styles.caption}>{current.update.caption}</Text></View> : null}
          <View style={styles.viewerVenueActions}>
            <TouchableOpacity style={styles.viewerVenueAction} onPress={openCurrentVenueDetails}><Ionicons name="information-circle-outline" size={16} color="#DDF9FF" /><Text style={styles.viewerVenueActionText}>Details</Text></TouchableOpacity>
            <TouchableOpacity style={styles.viewerVenueAction} onPress={openCurrentVenueDirections}><Ionicons name="navigate-outline" size={16} color="#63E9FF" /><Text style={styles.viewerVenueActionText}>Directions</Text></TouchableOpacity>
            {(isAdmin || (authorAuthId && current.update.authorAuthId === authorAuthId) || (user && current.update.authorId === user.id)) && <View style={styles.viewerViews}><Ionicons name="eye-outline" size={15} color="#A8B7D3" /><Text style={styles.viewerViewsText}>{current.update.viewsCount.toLocaleString()} {current.update.viewsCount === 1 ? "view" : "views"}</Text></View>}
          </View>
        </View>
        {deleteTarget && <View style={styles.deleteOverlay} accessibilityViewIsModal>
          <View style={styles.deleteDialog}>
            <Text style={styles.deleteTitle}>Delete Vibe Update?</Text>
            <Text style={styles.deleteDescription}>This will remove the update from the Vibe Pulse feed.</Text>
            {deleteError && <Text accessibilityRole="alert" style={styles.deleteError}>{deleteError}</Text>}
            <View style={styles.deleteActions}>
              <TouchableOpacity accessibilityRole="button" disabled={deleting} style={styles.deleteCancel} onPress={cancelDelete}><Text style={styles.deleteCancelText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Confirm delete Vibe Update" disabled={deleting} style={[styles.deleteConfirm, deleting && { opacity: 0.6 }]} onPress={confirmDelete}>{deleting ? <ActivityIndicator color="#FFF" /> : <Text style={styles.deleteConfirmText}>Delete</Text>}</TouchableOpacity>
            </View>
          </View>
        </View>}
      </View>}
    </Modal>

    <Modal visible={Boolean(pendingPublish)} animationType="fade" transparent={false} onRequestClose={() => setPendingPublish(null)}>
      {pendingPublish && <View style={styles.viewer}><View style={styles.mediaPress}><PendingMediaSurface pending={pendingPublish} /></View><View style={styles.viewerShade} pointerEvents="none" /><View style={[styles.viewerHeader, standaloneHeaderTop]}><View style={styles.viewerIdentity}>{pendingPublish.venue.posterUrl && <Image source={{ uri: pendingPublish.venue.posterUrl }} style={styles.viewerAvatar} />}<Text style={styles.viewerVenue}>{pendingPublish.venue.venueName}</Text></View><TouchableOpacity onPress={() => setPendingPublish(null)}><Ionicons name="close" size={26} color="#FFF" /></TouchableOpacity></View><View style={styles.pendingFooter}>{pendingPublish.caption ? <View style={styles.captionShell}><Text style={styles.caption}>{pendingPublish.caption}</Text></View> : null}<Text style={styles.addingLabel}>ADDING…</Text></View></View>}
    </Modal>

    <Modal visible={Boolean(composerVenue) && !sourcePickerOpen} animationType="slide" transparent onRequestClose={closeComposer}>
      <View style={[styles.composerOverlay, placement === "desktop" && styles.desktopModalOverlay]}>
        <KeyboardAvoidingView enabled={placement !== "desktop"} behavior={Platform.OS === "ios" ? "padding" : Platform.OS === "android" ? "height" : undefined} style={[styles.keyboardComposer, placement === "desktop" ? styles.desktopKeyboardComposer : styles.mobileKeyboardComposer]}>
        <View style={[styles.composer, placement !== "desktop" && { height: composerHeight, maxHeight: composerHeight }, placement === "desktop" && { width: desktopComposerWidth }, placement === "desktop" && styles.desktopComposer]}>
          <View style={styles.composerHeader}>
            <Text style={styles.composerTitle}>{composerVenue?.venueSlug ? "CREATE VIBE UPDATE" : "SELECT A VENUE"}</Text>
            <TouchableOpacity onPress={closeComposer}><Ionicons name="close" color="#E7EEFF" size={24} /></TouchableOpacity>
          </View>
          <ScrollView ref={composerScrollRef} style={styles.composerScroll} contentContainerStyle={styles.composerBody} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" onScroll={(event) => { composerScrollOffset.current = event.nativeEvent.contentOffset.y }} scrollEventThrottle={16}>
            {composerVenue?.venueSlug ? <Text style={styles.composerVenue}>{composerVenue.venueName}</Text> : <View style={styles.venueSelectSection}>
              <TextInput value={venueSearch} onChangeText={setVenueSearch} placeholder="Search venues or locations" placeholderTextColor="#8294B4" accessibilityLabel="Search venues" style={styles.venueSearch} />
              {matchingVenues.map((venue) => <TouchableOpacity key={venue.slug || venue.id} style={styles.pickerItem} onPress={() => openMediaOptions({ venueSlug: venue.slug || venue.id, venueName: venue.name, posterUrl: venue.backgroundImageUrl, ownerId: venue.ownerId, updates: cards.find((card) => card.venueSlug === (venue.slug || venue.id))?.updates || [] })}><Text style={styles.pickerText}>{venue.name}</Text><Ionicons name="chevron-forward" color="#75E9FF" size={18} /></TouchableOpacity>)}
              {!matchingVenues.length && <View style={styles.venueEmpty}>
                <Text style={styles.emptyRailText}>No matching venues in the selected country.</Text>
                {(isAdmin || user?.userType === "club_owner") && <TouchableOpacity accessibilityRole="button" style={styles.venueAddLink} onPress={() => { setComposerVenue(null); setSourcePickerOpen(false); closePanel(); navigation.navigate("/profile/add-venue") }}><Ionicons name="add-circle-outline" size={18} color="#65E7FF" /><Text style={styles.venueAddLinkText}>Add venue</Text></TouchableOpacity>}
                {!(isAdmin || user?.userType === "club_owner") && <TouchableOpacity style={styles.venueAddLink} onPress={() => { setRequestName(venueSearch); setRequestVenueOpen(true) }}><Ionicons name="location-outline" size={18} color="#65E7FF" /><Text style={styles.venueAddLinkText}>Request venue</Text></TouchableOpacity>}
                {requestVenueOpen && <View style={{ width: "100%", gap: 10 }}>
                  <TextInput value={requestName} onChangeText={setRequestName} maxLength={120} placeholder="Venue name" placeholderTextColor="#8294B4" style={styles.venueSearch} />
                  <TextInput value={requestLocation} onChangeText={setRequestLocation} maxLength={250} placeholder="Venue location or address" placeholderTextColor="#8294B4" style={styles.venueSearch} />
                  <TouchableOpacity disabled={requestSending} style={styles.publishButton} onPress={async () => {
                    if (requestName.trim().length < 2 || requestLocation.trim().length < 2) { Alert.alert("Missing details", "Enter a venue name and location."); return }
                    setRequestSending(true)
                    try { await VibeUpdateService.requestVenue(requestName, requestLocation, country === "ALL" ? "" : country); setRequestVenueOpen(false); setRequestName(""); setRequestLocation(""); Alert.alert("Request sent", "Your venue request has been sent to the YoVibe team.") }
                    catch (error: any) { Alert.alert("Could not send request", error?.message || "Please try again.") }
                    finally { setRequestSending(false) }
                  }}>{requestSending ? <ActivityIndicator color="#06101B" /> : <Text style={styles.publishText}>SEND REQUEST</Text>}</TouchableOpacity>
                </View>}
              </View>}
            </View>}
            {composerVenue?.venueSlug ? <>{trimCandidate ? <VideoTrimEditor candidate={trimCandidate} startSeconds={trimStartSeconds} endSeconds={trimEndSeconds} preparing={preparingMedia} onProgress={trimProgress} error={mediaError} onChange={(startSeconds, endSeconds) => { setTrimStartSeconds(startSeconds); setTrimEndSeconds(endSeconds); setMediaError(null) }} /> : previewUrl ? <View style={[styles.mediaPicker, styles.selectedMediaPicker, previewAspectRatio !== null ? { aspectRatio: previewAspectRatio, maxHeight: selectedMediaMaxHeight } : null]}>
              {contentType.startsWith("video/") ? React.createElement("video", { src: previewUrl, muted: true, controls: true, playsInline: true, preload: "metadata", style: styles.previewVideo as any }) : <Image source={{ uri: previewUrl }} style={styles.previewImage} resizeMode="contain" />}
              {composerMediaState === "preparing" && <View style={styles.preparingOverlay}><ActivityIndicator color="#63E9FF" /><Text style={styles.preparingText}>{trimProgress === null ? "Preparing media…" : `Trimming video ${Math.round(trimProgress * 100)}%`}</Text></View>}
            </View> : <TouchableOpacity style={styles.mediaPicker} onPress={() => { setSourceVenue(composerVenue); setMediaError(null); setComposerMediaState("picking"); setSourcePickerOpen(true) }} disabled={preparingMedia}>
              <Ionicons name="camera-outline" size={34} color="#62E6FF" /><Text style={styles.mediaPickerText}>Add photo or video</Text><Text style={styles.mediaPickerHint}>{isAdmin ? "Camera or gallery" : "Camera"} · Videos are trimmed to 60 sec / 50 MB</Text>
              {composerMediaState === "preparing" && <View style={styles.preparingOverlay}><ActivityIndicator color="#63E9FF" /><Text style={styles.preparingText}>{trimProgress === null ? "Preparing media…" : `Trimming video ${Math.round(trimProgress * 100)}%`}</Text></View>}
            </TouchableOpacity>}
            {mediaError && !trimCandidate && <View style={styles.mediaError}><Ionicons name="alert-circle-outline" color="#FFB4C3" size={18} /><View style={styles.mediaErrorCopy}><Text style={styles.mediaErrorText}>{mediaError}</Text><TouchableOpacity onPress={() => { setSourceVenue(composerVenue); setMediaError(null); setComposerMediaState("picking"); setSourcePickerOpen(true) }}><Text style={styles.mediaRetry}>TRY ANOTHER FILE</Text></TouchableOpacity></View></View>}
            <TextInput ref={captionInputRef} value={caption} onChangeText={setCaption} onFocus={() => { if (placement !== "desktop") setTimeout(revealCaptionInput, Platform.OS === "web" ? 180 : 320) }} maxLength={220} multiline placeholder="Add Caption..." placeholderTextColor="#7B859B" style={styles.captionInput} />
            <Text style={styles.characterCount}>{caption.length}/220</Text>
            <TouchableOpacity disabled={(!file && !trimCandidate) || !composerVenue?.venueSlug || publishing || preparingMedia} style={[styles.publishButton, ((!file && !trimCandidate) || !composerVenue?.venueSlug || publishing || preparingMedia) && styles.publishDisabled]} onPress={publish}>{publishing ? <ActivityIndicator color="#06101B" /> : <><Ionicons name="flash" size={18} color="#06101B" /><Text style={styles.publishText}>PUBLISH PULSE</Text></>}</TouchableOpacity>
            </> : null}
          </ScrollView>
        </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>

    <Modal visible={sourcePickerOpen} transparent animationType="fade" onRequestClose={closeSourcePicker}><Pressable style={[styles.sourceOverlay, placement === "desktop" && styles.desktopModalOverlay]} onPress={closeSourcePicker}><Pressable style={[styles.sourceSheet, placement === "desktop" && { width: desktopSourcePickerWidth }, placement === "desktop" && styles.desktopSourceSheet]} onPress={(event) => event.stopPropagation()}><Text style={styles.sourceTitle}>ADD TO VIBE PULSE</Text><TouchableOpacity style={styles.sourceOption} onPress={(event) => { event.stopPropagation(); void chooseMedia("camera-photo") }}><Ionicons name="camera-outline" color="#65E7FF" size={22} /><Text style={styles.sourceOptionText}>Take photo</Text></TouchableOpacity><TouchableOpacity style={styles.sourceOption} onPress={(event) => { event.stopPropagation(); void chooseMedia("camera-video") }}><Ionicons name="videocam-outline" color="#B984FF" size={22} /><Text style={styles.sourceOptionText}>Record video</Text></TouchableOpacity>{isAdmin && <TouchableOpacity style={styles.sourceOption} onPress={(event) => { event.stopPropagation(); void chooseMedia("gallery") }}><Ionicons name="images-outline" color="#72F1B8" size={22} /><Text style={styles.sourceOptionText}>Choose from gallery</Text></TouchableOpacity>}</Pressable></Pressable></Modal>
  </>
}

const styles = StyleSheet.create({
  discoveryHint: { position: "absolute", width: 140, minHeight: 34, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, backgroundColor: "#10283B", borderWidth: 1, borderColor: "rgba(101,231,255,0.7)", alignItems: "center", justifyContent: "center", zIndex: 1001, shadowColor: "#49CFFF", shadowOpacity: 0.2, shadowRadius: 6, elevation: 5 },
  discoveryHintText: { color: "#E4F9FF", fontWeight: "800", fontSize: 12 },
  discoveryHintPointer: { position: "absolute", backgroundColor: "rgba(101,231,255,0.8)" },
  discoveryHintPointerDown: { width: 2, height: 21, bottom: -19, right: -2, transform: [{ rotate: "-35deg" }] },
  discoveryHintPointerLeft: { width: 18, height: 2, left: -18, top: 16 },
  deleteOverlay: { ...StyleSheet.absoluteFill, zIndex: 20, backgroundColor: "rgba(0,0,0,0.76)", alignItems: "center", justifyContent: "center", padding: 24 },
  deleteDialog: { width: "100%", maxWidth: 400, borderRadius: 18, padding: 20, backgroundColor: "#101D31", borderWidth: 1, borderColor: "#34506B", gap: 12 },
  deleteTitle: { color: "#F4F8FF", fontSize: 18, fontWeight: "800" },
  deleteDescription: { color: "#B9C8DD", fontSize: 14, lineHeight: 21 },
  deleteError: { color: "#FFB4C3", fontSize: 13, lineHeight: 19 },
  deleteActions: { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 4 },
  deleteCancel: { paddingHorizontal: 18, minHeight: 44, justifyContent: "center", borderRadius: 10, borderWidth: 1, borderColor: "#476078" },
  deleteCancelText: { color: "#DCEAF8", fontWeight: "700" },
  deleteConfirm: { paddingHorizontal: 18, minWidth: 84, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: "#C93250" },
  deleteConfirmText: { color: "#FFF", fontWeight: "800" },
  soundHint: { position: "absolute", top: 110, alignSelf: "center", paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, backgroundColor: "rgba(0,0,0,0.7)" },
  soundHintText: { color: "#FFF", fontSize: 12, fontWeight: "700" },
  mobileVenueRailSpacing: { paddingVertical: 1 },
  venueSearch: { minHeight: 48, paddingHorizontal: 14, color: "#E7F4FF", backgroundColor: "#11213A", borderWidth: 1, borderColor: "rgba(98,230,255,0.45)", borderRadius: 12 },
  venueEmpty: { padding: 16, gap: 10, alignItems: "center", backgroundColor: "#11213A", borderRadius: 12 },
  venueAddLink: { flexDirection: "row", gap: 7, alignItems: "center", padding: 8 },
  venueAddLinkText: { color: "#65E7FF", fontWeight: "700" },
  panelBackdrop: { top: 0, right: 0, bottom: 0, left: 0, zIndex: 998, backgroundColor: "transparent" },
  trigger: { width: "100%", height: "100%", alignItems: "center", justifyContent: "center" }, chevronLine: { height: 3, position: "absolute", borderRadius: 1.5, shadowOpacity: 0.45, shadowRadius: 2, elevation: 3 },
  panel: { position: "absolute", backgroundColor: "rgba(10, 18, 36, 0.97)", borderWidth: 1, borderColor: "rgba(89, 224, 255, 0.55)", borderRadius: 0, shadowColor: "#4BD8FF", shadowOpacity: 0.25, shadowRadius: 20, elevation: 20, overflow: "hidden" }, panelHeader: { height: 30, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", borderBottomWidth: 1, borderBottomColor: "rgba(167, 103, 255, 0.22)" }, panelTitleRow: { flexDirection: "row", alignItems: "center", justifyContent: "center" }, titleV: { width: 28, height: 18, alignItems: "center", justifyContent: "center", marginRight: 3 }, panelTitle: { color: "#E8F8FF", fontSize: 13, letterSpacing: 1.5, fontWeight: "900", textTransform: "uppercase" },
  venueRail: { alignItems: "center", paddingHorizontal: 14, gap: 14, flexGrow: 1 }, desktopVenueRail: { padding: 16, gap: 12 }, venueCard: { width: 66, alignItems: "center" }, desktopVenueCard: { width: "100%", minHeight: 62, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 8, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: "rgba(153, 186, 232, 0.16)" }, posterFrame: { width: 54, height: 54, alignItems: "center", justifyContent: "center", position: "relative" }, venuePoster: { width: 44, height: 44, borderRadius: 22, backgroundColor: "#21304A" }, posterFallback: { alignItems: "center", justifyContent: "center" }, venueName: { color: "#D9E6FF", fontSize: 9, marginTop: 5, width: 68, textAlign: "center" }, desktopVenueName: { flex: 1, width: undefined, marginTop: 0, textAlign: "left", fontSize: 12, fontWeight: "700" }, emptyRail: { flex: 1, minWidth: 185, alignItems: "center", justifyContent: "center", gap: 5 }, emptyRailText: { color: "#8C9AB2", fontSize: 11 }, singleRing: { position: "absolute", width: 54, height: 54, borderRadius: 27, borderWidth: 1.5, borderColor: "#60708D" }, ringFrame: { position: "absolute", width: 54, height: 54 }, ringArc: { position: "absolute", width: 54, height: 54, borderRadius: 27, borderWidth: 2, borderColor: "#64738B", borderRightColor: "transparent", borderBottomColor: "transparent" }, unseenRing: { borderColor: "#55E4FF", shadowColor: "#A565FF", shadowOpacity: 0.7, shadowRadius: 5 }, addBadge: { position: "absolute", right: 1, bottom: 0, width: 19, height: 19, borderRadius: 10, backgroundColor: "#69EDFF", borderWidth: 2, borderColor: "#0D1629", alignItems: "center", justifyContent: "center" }, adminAdd: { borderWidth: 1.5, borderStyle: "dashed", borderColor: "#4DD8FF", borderRadius: 27, backgroundColor: "rgba(39, 65, 113, 0.34)" },
  viewer: { flex: 1, backgroundColor: "#050A12" }, mediaPress: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", backgroundColor: "#03070D" }, viewerMedia: { width: "100%", height: "100%", backgroundColor: "#03070D" }, video: { width: "100%", height: "100%", objectFit: "contain", backgroundColor: "#03070D" }, viewerShade: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.1)" }, progressRow: { position: "absolute", top: 16, left: 13, right: 13, flexDirection: "row", gap: 4 }, progressSegment: { flex: 1, height: 3, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.38)" }, progressDone: { backgroundColor: "#D5FAFF" }, progressActive: { backgroundColor: "#61E8FF" }, viewerHeader: { position: "absolute", top: 34, left: 15, right: 15, flexDirection: "row", justifyContent: "space-between", alignItems: "center", zIndex: 3 }, viewerIdentity: { flexDirection: "row", alignItems: "center", gap: 9 }, viewerAvatar: { width: 34, height: 34, borderRadius: 17 }, viewerVenue: { color: "#FFF", fontWeight: "800", fontSize: 14 }, viewerMeta: { color: "rgba(255,255,255,0.72)", fontSize: 10, marginTop: 2 }, viewerActions: { flexDirection: "row", gap: 16, alignItems: "center" }, viewerFooter: { position: "absolute", left: 16, right: 16, bottom: 20, gap: 9, zIndex: 3 }, captionShell: { paddingHorizontal: 8, paddingBottom: 4 }, caption: { color: "#F4F8FF", fontSize: 14, textAlign: "center", lineHeight: 20 }, viewerVenueActions: { minHeight: 42, flexDirection: "row", alignItems: "center", gap: 7, paddingTop: 9, paddingHorizontal: 8, borderTopWidth: 1, borderTopColor: "rgba(218, 239, 255, 0.45)" }, viewerVenueAction: { height: 30, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, paddingHorizontal: 9 }, viewerVenueActionText: { color: "#DDF9FF", fontSize: 11, fontWeight: "800" }, viewerViews: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 4 }, viewerViewsText: { color: "#B9C8E2", fontSize: 10, fontWeight: "700" }, viewerZones: { ...StyleSheet.absoluteFill, flexDirection: "row" }, zone: { flex: 1 }, pendingFooter: { position: "absolute", left: 16, right: 16, bottom: 24, alignItems: "center", gap: 10 }, addingLabel: { color: "#6DEBFF", fontSize: 10, fontWeight: "900", letterSpacing: 1.4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10, backgroundColor: "rgba(3, 12, 25, 0.82)" },
  composerOverlay: { flex: 1, backgroundColor: "rgba(0, 0, 0, 0.63)", justifyContent: "flex-end" }, desktopModalOverlay: { alignItems: "center", justifyContent: "center" }, keyboardComposer: { width: "100%", alignItems: "center" }, mobileKeyboardComposer: { flex: 1, justifyContent: "flex-end" }, desktopKeyboardComposer: { flexShrink: 1 }, composer: { height: "90%", minHeight: 480, maxHeight: "90%", width: "100%", backgroundColor: "#0B1425", borderTopLeftRadius: 28, borderTopRightRadius: 28, borderWidth: 1, borderColor: "rgba(96,224,255,0.45)", padding: 20, paddingBottom: 20 }, desktopComposer: { height: "82%", maxHeight: 760, borderRadius: 22 }, composerHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12, flexShrink: 0 }, composerScroll: { flex: 1, minHeight: 0 }, composerBody: { flexGrow: 1, paddingBottom: 0 }, composerTitle: { color: "#E6F8FF", letterSpacing: 1.5, fontWeight: "900", fontSize: 14 }, composerVenue: { color: "#64E8FF", fontWeight: "800", marginBottom: 10 }, venueSelectSection: { gap: 8, marginBottom: 14 }, mediaPicker: { width: "100%", minHeight: 190, borderRadius: 18, borderWidth: 1, borderColor: "rgba(98,230,255,0.48)", backgroundColor: "#03070D", alignItems: "center", justifyContent: "center", overflow: "hidden" }, selectedMediaPicker: { minHeight: 0 }, mediaPickerText: { color: "#D8F8FF", fontSize: 14, fontWeight: "700", marginTop: 8 }, mediaPickerHint: { color: "#8294B4", fontSize: 10, marginTop: 5, textAlign: "center", paddingHorizontal: 15 }, previewImage: { width: "100%", height: "100%", backgroundColor: "#03070D" }, previewVideo: { width: "100%", height: "100%", objectFit: "contain", backgroundColor: "#03070D" }, preparingOverlay: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(4, 12, 25, 0.78)", alignItems: "center", justifyContent: "center", gap: 9 }, preparingText: { color: "#DDF9FF", fontSize: 12, fontWeight: "700" }, mediaError: { marginTop: 10, flexDirection: "row", gap: 9, padding: 11, backgroundColor: "rgba(125, 30, 58, 0.32)", borderWidth: 1, borderColor: "rgba(255, 132, 161, 0.48)", borderRadius: 12 }, mediaErrorCopy: { flex: 1, gap: 7 }, mediaErrorText: { color: "#FFD7E1", fontSize: 12, lineHeight: 17 }, mediaRetry: { color: "#89F0FF", fontSize: 11, fontWeight: "900", letterSpacing: 0.8 }, captionInput: { color: "#F5F8FF", minHeight: 65, marginTop: 14, borderRadius: 13, padding: 12, backgroundColor: "#101E35", borderWidth: 1, borderColor: "rgba(143,161,199,0.28)", textAlignVertical: "top" }, characterCount: { color: "#7E8BA2", fontSize: 10, textAlign: "right", marginTop: 5 }, publishButton: { height: 48, borderRadius: 14, marginTop: 14, backgroundColor: "#64E8FF", flexDirection: "row", gap: 8, justifyContent: "center", alignItems: "center" }, publishDisabled: { opacity: 0.45 }, publishText: { color: "#07111F", fontWeight: "900", fontSize: 12, letterSpacing: 1 }, pickerItem: { minHeight: 52, borderRadius: 12, paddingHorizontal: 14, backgroundColor: "#11213A", flexDirection: "row", justifyContent: "space-between", alignItems: "center" }, pickerText: { color: "#E7F4FF", fontWeight: "700" },
  trimEditor: { gap: 13, paddingBottom: 8 }, trimHeading: { color: "#DDF9FF", fontWeight: "900", fontSize: 13, letterSpacing: 1.2, textAlign: "center" }, trimSubheading: { color: "#8FA4C6", fontSize: 11, textAlign: "center", marginTop: -8 }, trimPreviewStage: { width: "100%", height: 250, backgroundColor: "#03070D", borderRadius: 14, overflow: "hidden", alignSelf: "center" }, trimPreviewVideo: { width: "100%", height: "100%", objectFit: "contain", backgroundColor: "#03070D" }, trimTimingRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" }, trimTime: { color: "#D9E8FF", fontSize: 11, fontVariant: ["tabular-nums"] }, trimDuration: { color: "#67E7FF", fontWeight: "800", fontSize: 11 }, trimFilmstrip: { height: 72, borderRadius: 10, overflow: "hidden", flexDirection: "row", backgroundColor: "#14233B", position: "relative" }, trimThumbnail: { flex: 1, height: "100%" }, trimFilmstripFallback: { flex: 1, backgroundColor: "#1B3150" }, trimSelectedRange: { position: "absolute", top: 0, bottom: 0, borderWidth: 2, borderColor: "#69E9FF", backgroundColor: "rgba(76, 212, 255, 0.12)" }, trimPlayhead: { position: "absolute", top: 0, bottom: 0, width: 2, backgroundColor: "#FFFFFF" }, trimControl: { gap: 4 }, trimLabel: { color: "#BFD1EF", fontSize: 10, fontWeight: "800", letterSpacing: 0.7 }, trimRange: { width: "100%", height: 24 }, trimPreparing: { alignItems: "center", gap: 7, paddingVertical: 8 }, trimError: { flexDirection: "row", gap: 8, alignItems: "center", padding: 10, backgroundColor: "rgba(125, 30, 58, 0.32)", borderWidth: 1, borderColor: "rgba(255, 132, 161, 0.48)", borderRadius: 10 }, trimActions: { flexDirection: "row", gap: 10, marginTop: 4 }, trimCancelButton: { flex: 1, height: 46, borderWidth: 1, borderColor: "rgba(150, 179, 222, 0.5)", alignItems: "center", justifyContent: "center", borderRadius: 12 }, trimCancelText: { color: "#D6E4FA", fontSize: 11, fontWeight: "900", letterSpacing: 0.6 }, trimUseButton: { flex: 1, height: 46, backgroundColor: "#64E8FF", alignItems: "center", justifyContent: "center", borderRadius: 12 }, trimUseText: { color: "#06101B", fontSize: 11, fontWeight: "900", letterSpacing: 0.8 },
  trimTimelineShell: { position: "absolute", left: 10, right: 10, bottom: 10, padding: 8, gap: 5, backgroundColor: "rgba(4, 10, 21, 0.78)", borderWidth: 1, borderColor: "rgba(121, 228, 255, 0.55)", borderRadius: 10 }, trimHandleLeft: { position: "absolute", width: 7, top: -3, bottom: -3, left: -4, backgroundColor: "#DFFBFF", borderRadius: 4 }, trimHandleRight: { position: "absolute", width: 7, top: -3, bottom: -3, right: -4, backgroundColor: "#DFFBFF", borderRadius: 4 },
  sourceOverlay: { flex: 1, backgroundColor: "rgba(0, 0, 0, 0.58)", justifyContent: "flex-end" }, sourceSheet: { backgroundColor: "#0D182B", borderTopWidth: 1, borderColor: "rgba(98,230,255,0.5)", padding: 20, gap: 8 }, desktopSourceSheet: { borderWidth: 1, borderRadius: 18 }, sourceTitle: { color: "#B9F6FF", fontSize: 11, fontWeight: "900", letterSpacing: 1.4, marginBottom: 6 }, sourceOption: { height: 54, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 12, backgroundColor: "#12233E" }, sourceOptionText: { color: "#EFFAFF", fontWeight: "700", fontSize: 14 },
})
