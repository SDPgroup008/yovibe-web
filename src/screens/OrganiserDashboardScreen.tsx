import { walletPhone } from "../../shared/eventMoney"
import { estimateFee } from "../../netlify/shared/mobileMoneyFees"
import { useMobileMoneyOptions } from "../hooks/useMobileMoneyOptions"
"use client"

import EventPricingSettings from "../components/EventPricingSettings"

import type React from "react"
import { useState, useEffect, useCallback } from "react"
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  Alert,
  Modal,
  TextInput,
  ActivityIndicator,
  StyleSheet,
  Dimensions,
  Platform,
  Image,
  Animated,
  PanResponder,
} from "react-native"
import { Ionicons } from "@expo/vector-icons"
import { useCompatNavigation } from "../utils/compatNavigation"
import { useRouter } from "../utils/URLRouter"
import { ValidationDialog } from "../components/ValidationDialog"
import { ResponsiveSkeleton } from "../components/SkeletonLoader"

import type { NativeStackScreenProps } from "@react-navigation/native-stack"
import { supabase } from "../config/supabase"
import SupabaseService from "../services/SupabaseService"
import TicketService from "../services/TicketService"
import PesaPalService from "../services/PesaPalService"
import PawaPayService from "../services/PawaPayService"
import StaffTokenService from "../services/StaffTokenService"
import RefundService from "../services/RefundService"
import EventPromotionShareService from "../services/EventPromotionShareService"
import { useAuth } from "../contexts/AuthContext"
import { useDeviceType, COLORS } from "../utils/ResponsiveDesign"
import { publicSiteUrl } from "../config/runtime"
import type { Event } from "../models/Event"
import type {
  VenuesStackParamList,
  EventsStackParamList,
  MapStackParamList,
  CalendarStackParamList,
  ProfileStackParamList
} from "../navigation/types"

const { width: screenWidth } = Dimensions.get('window')
const isSmallDevice = screenWidth < 380
const isTablet = screenWidth >= 768
const isLargeScreen = screenWidth >= 1024
const SLIDER_WIDTH = screenWidth - 96

const toInternationalPhone = (localNumber: string): string => {
  const cleaned = localNumber.replace(/\D/g, "")
  if (cleaned.startsWith("+256")) return cleaned
  if (cleaned.startsWith("256")) return "+256" + cleaned.slice(3)
  if (cleaned.startsWith("0")) return "+256" + cleaned.slice(1)
  return cleaned.length >= 9 ? "+256" + cleaned : cleaned
}

// =============================================================================
// Payout Fee Calculator
// =============================================================================
// Test cases:
// MTN_MOMO_UGA: 499->fee=5, 500->fee=305, 60000->fee=3300, 60001->fee=3600, 500000->fee=5600, 500001->fee=6000, 1000000->fee=11200
// AIRTEL_OAPI_UGA: 499->fee=5, 500->fee=305, 60000->fee=3300, 500000->fee=5600, 500001->fee=6000
const calculatePayoutFee = (amount: number, provider: string): number => {
  const percentFee = Math.round(amount * 0.01)
  
  if (amount < 500) {
    return percentFee
  } else if (amount <= 60000) {
    return 300 + percentFee
  } else if (amount <= 500000) {
    return 600 + percentFee
  } else if (amount <= 1000000) {
    return 1000 + percentFee
  } else {
    return 1200 + percentFee
  }
}

// =============================================================================
// Payout Slider Component – futuristic dot-on-line selector
// =============================================================================
const PayoutSlider: React.FC<{
  label: string
  max: number
  price: number
  value: number
  onChange: (v: number) => void
  currency: string
  unitLabel?: string
}> = ({ label, max, price, value, onChange, currency, unitLabel = "ticket" }) => {
  const [trackWidth, setTrackWidth] = useState(SLIDER_WIDTH)
  const total = value * price

  const dotPos = max > 0 ? (value / max) * trackWidth : 0

  const panResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderMove: (_, gesture) => {
      const rawX = Math.max(0, Math.min(trackWidth, gesture.moveX - 16))
      const stepped = Math.round((rawX / trackWidth) * max)
      onChange(Math.max(0, Math.min(max, stepped)))
    },
  })

  return (
    <View style={payoutSliderStyles.container}>
      <View style={payoutSliderStyles.header}>
        <Text style={payoutSliderStyles.label}>{label}</Text>
        <View style={payoutSliderStyles.badge}>
          <Text style={payoutSliderStyles.badgeText}>{value} / {max}</Text>
        </View>
      </View>
      <View
        style={payoutSliderStyles.trackOuter}
        onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
        {...panResponder.panHandlers}
      >
        {/* Fill track */}
        <View style={[payoutSliderStyles.trackFill, { width: dotPos }]} />
        {/* Steps */}
        {max > 1 && Array.from({ length: max + 1 }).map((_, i) => (
          <View
            key={i}
            style={[
              payoutSliderStyles.step,
              i <= value && payoutSliderStyles.stepActive,
            ]}
          />
        ))}
        {/* Thumb dot */}
        <View
          style={[
            payoutSliderStyles.thumb,
            { left: dotPos - 14 },
          ]}
        >
          <View style={payoutSliderStyles.thumbInner} />
        </View>
      </View>
      <View style={payoutSliderStyles.footer}>
        <Text style={payoutSliderStyles.countText}>{value} {unitLabel}{value !== 1 ? "s" : ""}</Text>
        <Text style={payoutSliderStyles.amountText}>{currency} {total.toLocaleString()}</Text>
      </View>
    </View>
  )
}

const payoutSliderStyles = StyleSheet.create({
  container: { marginBottom: 20 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 10 },
  label: { color: "#FFF", fontSize: 15, fontWeight: "600" },
  badge: { backgroundColor: "rgba(0, 212, 255, 0.15)", paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12 },
  badgeText: { color: "#00D4FF", fontSize: 12, fontWeight: "600" },
  trackOuter: {
    height: 40, justifyContent: "center", position: "relative",
    backgroundColor: "rgba(255,255,255,0.08)", borderRadius: 20,
    marginHorizontal: 14,
  },
  trackFill: {
    position: "absolute", left: 0, top: 0, bottom: 0,
    backgroundColor: "rgba(0, 212, 255, 0.3)",
    borderRadius: 20,
  },
  step: {
    position: "absolute", width: 6, height: 6, borderRadius: 3,
    backgroundColor: "rgba(255,255,255,0.15)", marginLeft: -3,
  },
  stepActive: { backgroundColor: "#00D4FF" },
  thumb: {
    position: "absolute", width: 28, height: 28, borderRadius: 14,
    backgroundColor: "rgba(0, 212, 255, 0.2)",
    justifyContent: "center", alignItems: "center",
    top: 6,
  },
  thumbInner: {
    width: 16, height: 16, borderRadius: 8,
    backgroundColor: "#00D4FF",
    shadowColor: "#00D4FF", shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8, shadowRadius: 8, elevation: 6,
  },
  footer: { flexDirection: "row", justifyContent: "space-between", marginTop: 6 },
  countText: { color: "#AAA", fontSize: 12 },
  amountText: { color: "#4CAF50", fontSize: 13, fontWeight: "700" },
})

// =============================================================================
// Helper to assign step positions
// =============================================================================
const assignSteps = (steps: React.ReactElement[], max: number, value: number, trackWidth: number) => {
  return Array.from({ length: max + 1 }).map((_, i) => {
    const left = max > 0 ? (i / max) * trackWidth : 0
    return (
      <View
        key={i}
        style={[
          payoutSliderStyles.step,
          { left: left - 3 },
          i <= value && payoutSliderStyles.stepActive,
        ]}
      />
    )
  })
}

// =============================================================================
// Main Dashboard Screen
// =============================================================================
type OrganiserDashboardScreenProps = NativeStackScreenProps<
  | VenuesStackParamList
  | EventsStackParamList
  | MapStackParamList
  | CalendarStackParamList
  | ProfileStackParamList,
  "OrganiserDashboard"
>

const OrganiserDashboardScreen: React.FC = () => {
  const { isLargeScreen, isTablet } = useDeviceType()
  const navigation = useCompatNavigation()
  const { currentPath, navigate: navigatePath } = useRouter()
  const pathParts = currentPath.split('/').filter(Boolean)
  const eventId = pathParts[2]
  const { user } = useAuth()

  const [event, setEvent] = useState<Event | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeDashboardTab, setActiveDashboardTab] = useState<'organizer' | 'admin'>('organizer')
  const [reportDownloading, setReportDownloading] = useState(false)
  const [allowLatePurchases, setAllowLatePurchases] = useState(true)
  const [ticketSalesEarly, setTicketSalesEarly] = useState(0)
  const [ticketSalesLate, setTicketSalesLate] = useState(0)
  const [scanLogs, setScanLogs] = useState<Array<{ time: string; name: string; ticketRef: string; feeType: string; seatNumber: string; tableNumber: string; status: string; reason: string }>>([])
  const [payoutHistory, setPayoutHistory] = useState<Array<{ date: string; amount: string; status: string }>>([])
  const currency = event?.currency || "UGX"
  const payoutRoutes = useMobileMoneyOptions(event?.countryCode, currency, "PAYOUT")
  const [walletBalance, setWalletBalance] = useState("UGX 0")
  const [eligiblePayoutTotal, setEligiblePayoutTotal] = useState(0)
  const [showWithdrawModal, setShowWithdrawModal] = useState(false)
  const [withdrawLoading, setWithdrawLoading] = useState(false)
  
  // Payout slider state
  const [payoutTicketTypes, setPayoutTicketTypes] = useState<Record<string, { total: number; price: number; eligibleIds: string[]; isTable?: boolean; tableSize?: number }>>({})
  const [payoutSelections, setPayoutSelections] = useState<Record<string, number>>({})
  const [payoutPhone, setPayoutPhone] = useState("")
  const [payoutPhoneConfirm, setPayoutPhoneConfirm] = useState("")
  const [otpCode, setOtpCode] = useState("")
  const [otpSent, setOtpSent] = useState(false)
  const [otpLoading, setOtpLoading] = useState(false)
  const [otpError, setOtpError] = useState("")
  const [resendCooldown, setResendCooldown] = useState(0)
  const [preferredProvider, setPayoutProvider] = useState("MTN_MOMO_UGA")
  const payoutRoute = payoutRoutes.options.find(option => option.provider === preferredProvider) || payoutRoutes.options[0]
  const payoutProvider = payoutRoute?.provider || ""
  const recipientPhone = (value: string) => walletPhone(value, payoutRoute?.prefix) || ""
  const [payoutTab, setPayoutTab] = useState<"mobile_money" | "card">("mobile_money")
  const [bankName, setBankName] = useState("")
  const [bankAccountNumber, setBankAccountNumber] = useState("")
  const [bankAccountName, setBankAccountName] = useState("")
  const [payoutFieldErrors, setPayoutFieldErrors] = useState<Record<string, string>>({})
  // Maps an eligible ticket id to its completed payment method for payout tabs.
  const [paymentMethodsByTicketId, setPaymentMethodsByTicketId] = useState<Record<string, string>>({})

  const [ticketSalesByType, setTicketSalesByType] = useState<Record<string, { early: { count: number; revenue: number }; late: { count: number; revenue: number }; scanned: { count: number; revenue: number } }>>({})
  const [organizerPaymentDetails, setOrganizerPaymentDetails] = useState<{
    mobileMoney?: { provider: string; phoneNumber: string; accountName: string }
    bankAccount?: { bankName: string; accountNumber: string; accountName: string }
  }>({})
  const [isEditingPayment, setIsEditingPayment] = useState(false)
  const [editForm, setEditForm] = useState({
    mobileProvider: "mtn" as string,
    mobileNumber: "",
    mobileName: "",
    bankName: "",
    bankNumber: "",
    bankNameAccount: "",
  })
  const [paymentFormErrors, setPaymentFormErrors] = useState<Record<string, string>>({})
  const [paymentValidationVisible, setPaymentValidationVisible] = useState(false)
  const [paymentValidationErrors, setPaymentValidationErrors] = useState<string[]>([])
  const [scanning, setScanning] = useState(false)
  const [validating, setValidating] = useState(false)
  const [scannerInput, setScannerInput] = useState("")
  const [showScannerModal, setShowScannerModal] = useState(false)
  const [showPhotoVerification, setShowPhotoVerification] = useState(false)
  const [pendingTicketDocId, setPendingTicketDocId] = useState<string | null>(null)
  const [pendingQrText, setPendingQrText] = useState("")
  const [buyerPhotoUrl, setBuyerPhotoUrl] = useState<string>("")
  const [buyerName, setBuyerName] = useState<string>("")
  const [eventPromotionQr, setEventPromotionQr] = useState("")
  const [generatingEventPromotionQr, setGeneratingEventPromotionQr] = useState(false)
  const [downloadingEventPromotion, setDownloadingEventPromotion] = useState<"png" | "pdf" | null>(null)
  const [eventPromotionLinkCopied, setEventPromotionLinkCopied] = useState(false)

  // Admin dashboard state
  const [adminTotalAppCommission, setAdminTotalAppCommission] = useState(0)
  const [adminTotalGatewayFees, setAdminTotalGatewayFees] = useState(0)
  const [eventRefunds, setEventRefunds] = useState<any[]>([])
  const [refundsLoading, setRefundsLoading] = useState(false)
  const [adminPhone, setAdminPhone] = useState("")
  const [adminPhoneConfirm, setAdminPhoneConfirm] = useState("")
  const [showAdminWithdrawModal, setShowAdminWithdrawModal] = useState(false)
  const [adminWithdrawLoading, setAdminWithdrawLoading] = useState(false)
  const [adminOTPSent, setAdminOTPSent] = useState(false)
  const [adminOTPCode, setAdminOTPCode] = useState("")
  const [adminOTPLoading, setAdminOTPLoading] = useState(false)
  const [adminOTPError, setAdminOTPError] = useState("")

  const [showEventStatusModal, setShowEventStatusModal] = useState(false)
  const [pendingEventAction, setPendingEventAction] = useState<"cancelled" | "postponed" | null>(null)
  const [pendingEventDate, setPendingEventDate] = useState("")
  const [eventStatusUpdating, setEventStatusUpdating] = useState(false)

  const [eventCreatorPaymentDetails, setEventCreatorPaymentDetails] = useState<any>(null)
  const [eventStatusExpanded, setEventStatusExpanded] = useState(false)
  const [lateFeeExpanded, setLateFeeExpanded] = useState(false)
  const [salePayoutEnabled, setSalePayoutEnabled] = useState(false)
  const [payoutEligibilityLoading, setPayoutEligibilityLoading] = useState(false)
  const [payoutEligibilityUpdating, setPayoutEligibilityUpdating] = useState(false)
  const [payoutEligibilityError, setPayoutEligibilityError] = useState("")
  const [payoutEligibilityNotice, setPayoutEligibilityNotice] = useState("")
  const [showPayoutEligibilityConfirm, setShowPayoutEligibilityConfirm] = useState(false)
  const [pendingSalePayoutEnabled, setPendingSalePayoutEnabled] = useState<boolean | null>(null)

  const confirmEventStatusChange = async () => {
    if (!event || !pendingEventAction) {
      /* console.log("[EventStatus] ❌ Aborted: no event or no pending action") */
      return
    }
    /* console.log("[EventStatus] 🚀 Starting event status change...") */
    /* console.log("[EventStatus]   Event ID (slug):", event.id) */
    /* console.log("[EventStatus]   Event slug:", event.slug) */
    /* console.log("[EventStatus]   Current status:", event.eventStatus) */
    /* console.log("[EventStatus]   Target action:", pendingEventAction) */
    /* console.log("[EventStatus]   User ID:", user?.uid) */
    /* console.log("[EventStatus]   User type:", user?.userType) */
    if (pendingEventAction === "postponed" && !pendingEventDate.trim()) {
      /* console.log("[EventStatus] ❌ Aborted: postponed but no date provided") */
      Alert.alert("Date Required", "Enter a new date for the postponed event"); return
    }
    setEventStatusUpdating(true)
    try {
      if (pendingEventAction === "cancelled") {
        /* console.log("[EventStatus] ➡️ Calling SupabaseService.updateEvent with eventStatus='cancelled'") */
        await SupabaseService.updateEvent(event.id, { eventStatus: "cancelled" } as any)
      } else {
        const newDate = new Date(pendingEventDate)
        /* console.log("[EventStatus] ➡️ Calling SupabaseService.updateEvent with eventStatus='postponed', postponedTo=", newDate.toISOString()) */
        await SupabaseService.updateEvent(event.id, { eventStatus: "postponed", postponedTo: newDate } as any)
      }
      /* console.log("[EventStatus] ✅ SupabaseService.updateEvent completed without error") */
      setShowEventStatusModal(false)
      Alert.alert("Success", `Event ${pendingEventAction === "cancelled" ? "cancelled" : "postponed"} successfully`)
      setEvent(prev => prev ? { ...prev, eventStatus: pendingEventAction, postponedTo: pendingEventAction === "postponed" ? new Date(pendingEventDate) : prev.postponedTo } as any : prev)
      /* console.log("[EventStatus] ✅ Local state updated:", pendingEventAction) */
    } catch (error: any) {
      /* console.log("[EventStatus] ❌ CAUGHT ERROR:", error.message) */
      /* console.log("[EventStatus] ❌ Error stack:", error.stack) */
      Alert.alert("Error", error.message || "Failed to update event status")
    } finally {
      setEventStatusUpdating(false)
      /* console.log("[EventStatus] ✅ Done (setEventStatusUpdating=false)") */
    }
  }

  type StaffToken = { id: string; token: string; label?: string; expires_at: string; created_at: string }
  const [activeTokens, setActiveTokens] = useState<StaffToken[]>([])
  const [newTokenLabel, setNewTokenLabel] = useState("")
  const [showTokenModal, setShowTokenModal] = useState(false)
  const [tokenLoading, setTokenLoading] = useState(false)

  // Re-entry state
  const [reentryQuery, setReentryQuery] = useState("")
  const [reentrySearching, setReentrySearching] = useState(false)
  const [reentryTicket, setReentryTicket] = useState<{ id: string; buyerName: string; entryFeeType: string; status: string; reentryPass: any } | null>(null)
  const [reentryGranting, setReentryGranting] = useState(false)
  const [reentryMessage, setReentryMessage] = useState<{ text: string; ok: boolean } | null>(null)

  const formatTimeRemaining = (expiresAt: string) => {
    const diff = new Date(expiresAt).getTime() - Date.now()
    if (diff <= 0) return "Expired"
    const hours = Math.floor(diff / (1000 * 60 * 60))
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60))
    return `${hours}h ${minutes}m`
  }

  const copyToClipboard = async (text: string) => {
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard) throw new Error("Clipboard is unavailable")
      await navigator.clipboard.writeText(text)
      Alert.alert("Copied", "Link copied to clipboard")
      return true
    } catch {
      Alert.alert("Error", "Failed to copy")
      return false
    }
  }

  const getEventPromotionUrl = () => {
    if (!event) throw new Error("Event details are still loading")
    return EventPromotionShareService.getEventUrl(event)
  }

  const handleGenerateEventPromotionQr = async () => {
    try {
      setGeneratingEventPromotionQr(true)
      const qrCode = await EventPromotionShareService.generateQrCode(getEventPromotionUrl())
      setEventPromotionQr(qrCode)
      Alert.alert("QR Code Ready", "Your event promotion QR code is ready to share.")
    } catch (error: any) {
      Alert.alert("Unable to Generate QR Code", error?.message || "Please try again.")
    } finally {
      setGeneratingEventPromotionQr(false)
    }
  }

  const handleDownloadEventPromotion = async (format: "png" | "pdf") => {
    if (!eventPromotionQr || !event) return
    try {
      setDownloadingEventPromotion(format)
      const eventUrl = getEventPromotionUrl()
      if (format === "png") EventPromotionShareService.downloadPng(eventPromotionQr, event)
      else await EventPromotionShareService.downloadPdf(eventPromotionQr, event, eventUrl)
      Alert.alert("Download Started", `Your event QR ${format.toUpperCase()} is downloading.`)
    } catch (error: any) {
      Alert.alert("Download Failed", error?.message || "Please try again.")
    } finally {
      setDownloadingEventPromotion(null)
    }
  }

  const handleCopyEventPromotionLink = async () => {
    try {
      const copied = await copyToClipboard(getEventPromotionUrl())
      if (!copied) return
      setEventPromotionLinkCopied(true)
      setTimeout(() => setEventPromotionLinkCopied(false), 3000)
    } catch {
      // copyToClipboard already presents the failure message.
    }
  }

  const handleGenerateToken = async () => {
    if (!event?.slug) return
    const activeCount = activeTokens.filter(t => new Date(t.expires_at) > new Date()).length
    if (activeCount >= 15) {
      Alert.alert("Limit Reached", "Maximum of 15 active staff links per event")
      return
    }
    setTokenLoading(true)
    try {
      const result = await StaffTokenService.generateToken(event.slug, newTokenLabel || undefined)
      if (result) {
        const tokens = await StaffTokenService.getActiveTokensForEvent(event.slug)
        const newToken = tokens.find(t => t.id === result.tokenId)
        if (newToken) {
          const link = `${publicSiteUrl()}/scan/${newToken.token}`
          await copyToClipboard(link)
          setActiveTokens([newToken, ...activeTokens])
        }
        setShowTokenModal(false)
        setNewTokenLabel("")
      }
    } catch {
      Alert.alert("Error", "Failed to generate token")
    } finally {
      setTokenLoading(false)
    }
  }

  const handleRevokeToken = async (tokenId: string) => {
    await StaffTokenService.revokeToken(tokenId)
    setActiveTokens(activeTokens.filter(t => t.id !== tokenId))
  }

  const handleFetchTokens = async () => {
    if (!event?.slug) return
    const tokens = await StaffTokenService.getActiveTokensForEvent(event.slug)
    setActiveTokens(tokens)
  }

  useEffect(() => { handleFetchTokens() }, [event?.slug])

  type TicketSalesByType = {
    [entryFeeName: string]: {
      early: { count: number; revenue: number }
      late: { count: number; revenue: number }
      scanned: { count: number; revenue: number }
    }
  }

  const rowToTicket = (row: any): any => {
    if (!row) return row
    return {
      id: row.id,
      eventId: row.event_id || row.eventId,
      eventName: row.event_name || row.eventName,
      entryFeeType: row.entry_fee_type || row.entryFeeType || "Standard",
      totalAmount: row.total_amount ?? row.totalAmount ?? 0,
      venueRevenue: row.venue_revenue ?? row.venueRevenue ?? 0,
      appCommission: row.app_commission ?? row.appCommission ?? 0,
      gatewayFee: row.gateway_fee ?? row.gatewayFee ?? 0,
      isLatePurchase: row.is_late_purchase ?? row.isLatePurchase ?? false,
      isScanned: row.is_scanned ?? row.isScanned ?? false,
      status: row.status || "pending",
      payoutEligible: row.payout_eligible ?? row.payoutEligible ?? false,
      payoutStatus: row.payout_status || row.payoutStatus || "pending",
      paymentStatus: row.payment_status || row.paymentStatus || "",
      refundStatus: row.refund_status || row.refundStatus || "none",
      purchaseDate: row.purchase_date || row.purchaseDate,
      paymentMethod: row.payment_method || row.paymentMethod,
      created_at: row.created_at,
    }
  }

  // Build a lookup from entry fee name to fee details
  const getEntryFeeInfo = useCallback((typeName: string): { isTable?: boolean; tableSize?: number } | undefined => {
    return event?.entryFees?.find(fee => fee.name === typeName)
  }, [event])

  const processTicketData = useCallback((tickets: any[]) => {
    let earlyCount = 0, lateCount = 0, totalRevenue = 0, eligibleTotal = 0
    let totalAppCommission = 0, totalGatewayFees = 0
    const salesByType: TicketSalesByType = {}
    const payoutTypes: Record<string, { total: number; price: number; eligibleIds: string[]; isTable?: boolean; tableSize?: number }> = {}

    if (event?.entryFees) {
      event.entryFees.forEach((fee: { name: string; amount: string; isTable?: boolean; tableSize?: number }) => {
        salesByType[fee.name] = { early: { count: 0, revenue: 0 }, late: { count: 0, revenue: 0 }, scanned: { count: 0, revenue: 0 } }
        payoutTypes[fee.name] = { total: 0, price: parseInt(fee.amount?.replace(/[^0-9]/g, "") || "0"), eligibleIds: [], isTable: fee.isTable || false, tableSize: fee.tableSize || 1 }
      })
    }

    tickets.forEach((ticket) => {
      const t = rowToTicket(ticket)
      const ticketType = t.entryFeeType || "Standard"
      const amount = t.totalAmount || 0
      const isLate = t.isLatePurchase
      const isScanned = t.isScanned || t.status === "used"
      const refundState = t.refundStatus ?? t.refund_status ?? "none"
      const isEligible = t.payoutEligible === true && t.payoutStatus === "pending" && t.paymentStatus === "completed" && refundState === "none" && (t.status === "active" || t.status === "used")
      const tPaymentMethod = t.paymentMethod || "mobile_money"

      if (isLate) lateCount++; else earlyCount++
      totalRevenue += amount
      if (isEligible) eligibleTotal += t.venueRevenue || 0
      totalAppCommission += t.appCommission || 0
      totalGatewayFees += t.gatewayFee || 0

      if (!salesByType[ticketType]) salesByType[ticketType] = { early: { count: 0, revenue: 0 }, late: { count: 0, revenue: 0 }, scanned: { count: 0, revenue: 0 } }
      if (isLate) { salesByType[ticketType].late.count++; salesByType[ticketType].late.revenue += amount }
      else { salesByType[ticketType].early.count++; salesByType[ticketType].early.revenue += amount }
      if (isScanned) {
        if (!salesByType[ticketType].scanned) salesByType[ticketType].scanned = { count: 0, revenue: 0 }
        salesByType[ticketType].scanned.count++
        salesByType[ticketType].scanned.revenue += amount
      }

      // Eligible rows may be active (sale-time eligibility) or used
      // (the default scan-gated policy).
      if (isEligible) {
        if (!payoutTypes[ticketType]) {
          payoutTypes[ticketType] = { total: 0, price: t.venueRevenue || 0, eligibleIds: [], isTable: false, tableSize: 1 }
        }
        // Override the initial price from entryFees (full amount) with actual venueRevenue (price - app fees)
        payoutTypes[ticketType].price = t.venueRevenue || 0
        payoutTypes[ticketType].total++
        payoutTypes[ticketType].eligibleIds.push(t.id)
      }
    })

    // Build payment method map
    const pmMap: Record<string, string> = {}
    tickets.forEach((ticket) => {
      const t = rowToTicket(ticket)
      pmMap[t.id] = t.paymentMethod || "mobile_money"
    })
    setPaymentMethodsByTicketId(pmMap)

    setTicketSalesEarly(earlyCount)
    setTicketSalesLate(lateCount)
    setWalletBalance(`${currency} ${totalRevenue.toLocaleString()}`)
    setEligiblePayoutTotal(eligibleTotal)
    setTicketSalesByType(salesByType)
    setPayoutTicketTypes(payoutTypes)
    setAdminTotalAppCommission(totalAppCommission)
    setAdminTotalGatewayFees(totalGatewayFees)
  }, [event])

  const fetchTicketData = useCallback(async () => {
    if (!eventId) return
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const response = await fetch("/.netlify/functions/organiser-ticket-data", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
        body: JSON.stringify({ action: "tickets", eventId }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || "Unable to load ticket data")
      const rows = payload.tickets || []
      rows.sort((a: any, b: any) => { const da = a.purchase_date || a.created_at || ""; const db = b.purchase_date || b.created_at || ""; return db.localeCompare(da) })
      processTicketData(rows)
    } catch (error) { console.error("OrganiserDashboardScreen: Error fetching tickets:", error) }
  }, [eventId, processTicketData])

  const fetchPayoutEligibility = useCallback(async () => {
    if (!eventId || !user) return
    setPayoutEligibilityLoading(true)
    setPayoutEligibilityError("")
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error("Session expired. Please sign in again.")
      const response = await fetch(`/.netlify/functions/event-payout-eligibility?eventId=${encodeURIComponent(eventId)}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || "Unable to load payout eligibility")
      setSalePayoutEnabled(payload.salePayoutEnabled === true)
    } catch (error) {
      console.error("OrganiserDashboardScreen: Error loading payout eligibility:", error)
      setPayoutEligibilityError(error instanceof Error ? error.message : "Unable to load payout eligibility")
      setSalePayoutEnabled(false)
    } finally {
      setPayoutEligibilityLoading(false)
    }
  }, [eventId, user])

  const updateSalePayoutEligibility = async (nextEnabled: boolean) => {
    if (!eventId) {
      const message = "Event details are still loading. Please try again."
      setPayoutEligibilityError(message)
      setPayoutEligibilityNotice("")
      Alert.alert("Unable to Update", message)
      return
    }
    if (user?.userType !== "admin") {
      const message = "Administrator access is required to change payout eligibility."
      setPayoutEligibilityError(message)
      setPayoutEligibilityNotice("")
      Alert.alert("Unable to Update", message)
      return
    }
    setPayoutEligibilityUpdating(true)
    setPayoutEligibilityError("")
    setPayoutEligibilityNotice("")
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error("Session expired. Please sign in again.")
      const response = await fetch("/.netlify/functions/event-payout-eligibility", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ eventId, salePayoutEnabled: nextEnabled }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || "Unable to update payout eligibility")
      setSalePayoutEnabled(payload.salePayoutEnabled === true)
      setPayoutEligibilityNotice(
        nextEnabled
          ? "Sale-time eligibility is enabled. Future verified sales can be paid out before scanning."
          : "Scan-gated eligibility is enabled. Future tickets require a successful scan before payout.",
      )
      Alert.alert(
        nextEnabled ? "Sale-Time Eligibility Enabled" : "Sale-Time Eligibility Disabled",
        nextEnabled
          ? "Future successfully paid tickets for this event can be selected for payout before scanning. No payout is sent automatically."
          : "Future ticket sales return to scan-based payout eligibility. Tickets already eligible remain unchanged.",
      )
      await fetchTicketData()
    } catch (error: any) {
      const message = error?.message || "Please try again."
      setPayoutEligibilityError(message)
      setPayoutEligibilityNotice("")
      Alert.alert("Unable to Update", message)
    } finally {
      setPayoutEligibilityUpdating(false)
    }
  }

  const confirmSalePayoutEligibilityChange = () => {
    if (!eventId || user?.userType !== "admin") {
      void updateSalePayoutEligibility(!salePayoutEnabled)
      return
    }
    const nextEnabled = !salePayoutEnabled
    setPendingSalePayoutEnabled(nextEnabled)
    setShowPayoutEligibilityConfirm(true)
  }

  const fetchScanLogs = useCallback(async () => {
    if (!eventId) return
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const response = await fetch("/.netlify/functions/organiser-ticket-data", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
        body: JSON.stringify({ action: "scan-logs", eventId }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || "Unable to load scan logs")
      setScanLogs(payload.logs || [])
    } catch (error) { console.error("OrganiserDashboardScreen: Error fetching scan logs:", error) }
  }, [eventId])

  useEffect(() => {
    const load = async () => {
      try { const ed = await SupabaseService.getEventById(eventId); setEvent(ed) } catch {}
      setLoading(false)
    }
    load()
  }, [eventId])
  useEffect(() => { fetchScanLogs() }, [fetchScanLogs])
  useEffect(() => { void fetchPayoutEligibility() }, [fetchPayoutEligibility])
  useEffect(() => { if (!eventId) return; fetchTicketData()
    const vc = supabase.channel(`validations-${eventId}`).on('postgres_changes', { event: '*', schema: 'public', table: 'ticket_validations', filter: `event_slug=eq.${eventId}` }, () => fetchScanLogs()).subscribe()
    return () => { supabase.removeChannel(vc) }
  }, [eventId, fetchTicketData, fetchScanLogs])

  // Load payout history from Supabase - scoped to current event
  useEffect(() => {
    if (!user || !eventId) return
    const loadPayouts = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession()
        const ticketResponse = await fetch("/.netlify/functions/organiser-ticket-data", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
          body: JSON.stringify({ action: "tickets", eventId }),
        })
        const ticketPayload = await ticketResponse.json().catch(() => ({}))
        if (!ticketResponse.ok) throw new Error(ticketPayload.error || "Unable to load event payout data")
        const eventTicketIds = new Set((ticketPayload.tickets || []).map((ticket: any) => ticket.id))
        const payouts = await SupabaseService.getPayoutsByOrganizer(user.id)
        if (payouts && payouts.length > 0) {
          const filtered = payouts.filter((p: any) => (p.ticket_ids || []).some((id: string) => eventTicketIds.has(id)))
          setPayoutHistory(filtered.map((p: any) => ({
            date: new Date(p.request_date || p.processed_date).toLocaleDateString(),
            amount: `${currency} ${(p.amount || 0).toLocaleString()}`,
            status: p.status === "Completed" ? "Completed" : "Pending",
          })))
        }
      } catch {}
    }
    loadPayouts()
  }, [user, eventId])

  // Initialize default selections when payout types change
  useEffect(() => {
    const initial: Record<string, number> = {}
    Object.keys(payoutTicketTypes).forEach(k => { initial[k] = 0 })
    setPayoutSelections(initial)
  }, [payoutTicketTypes])

  // Load user's phone for payout
  useEffect(() => {
    if (!user) return
    SupabaseService.getUserProfileOrNull(user.uid).then(ud => {
      if (ud?.paymentDetails?.mobileMoney?.phoneNumber) {
        setPayoutPhone(ud.paymentDetails.mobileMoney.phoneNumber)
        setPayoutProvider(ud.paymentDetails.mobileMoney.provider === "airtel" || ud.paymentDetails.mobileMoney.provider === "airtel_tigo" ? "AIRTEL_OAPI_UGA" : "MTN_MOMO_UGA")
      }
    }).catch(() => {})
  }, [user])

  // Fetch refund requests for this event
  useEffect(() => {
    if (!eventId) return
    setRefundsLoading(true)
    ;(async () => {
      try {
        const { data } = await supabase.from('refund_requests').select('*').eq('event_id', eventId).order('created_at', { ascending: false }).limit(50)
        setEventRefunds(data || [])
      } catch {} finally { setRefundsLoading(false) }
    })()
  }, [eventId])

  // Admin withdraw via PawaPay
  const adminNetRevenue = Math.max(0, adminTotalAppCommission - adminTotalGatewayFees)
  const adminWithdrawFee = calculatePayoutFee(adminNetRevenue, payoutProvider)
  const adminNetAfterFee = Math.max(0, adminNetRevenue - adminWithdrawFee)

  // Phase 3 (3.3): per-event PDF sales report (admin tab).
  const handleDownloadEventReport = async () => {
    const eventId = event?.slug || event?.id
    if (!eventId) return
    try {
      setReportDownloading(true)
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

      if (typeof document !== "undefined" && data.pdfBase64) {
        const bytes = Uint8Array.from(atob(data.pdfBase64), (c) => c.charCodeAt(0))
        const blob = new Blob([bytes], { type: "application/pdf" })
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = `${eventId}-sales-report.pdf`
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
      }
      const s = data.summary
      Alert.alert("Report Downloaded", `PDF report exported for ${s.eventName}.\n\nTickets: ${s.soldCount}\nGross: ${currency} ${s.gross.toLocaleString()}\nPlatform commission: ${currency} ${s.commission.toLocaleString()}\nNet to venue: ${currency} ${s.venueRevenue.toLocaleString()}\nRefunds: ${s.completedRefunds} (${currency} ${s.refundAmount.toLocaleString()})\nPayouts: ${currency} ${s.payoutsTotal.toLocaleString()}\nClawbacks: ${currency} ${s.clawbacks.toLocaleString()}`)
    } catch (error) {
      console.error("Report error:", error)
      Alert.alert("Error", "Failed to download report")
    } finally {
      setReportDownloading(false)
    }
  }

  const handleAdminSendOtp = async () => {
    if (!user?.email) return
    const p1 = toInternationalPhone(adminPhone)
    const p2 = toInternationalPhone(adminPhoneConfirm)
    if (p1 !== p2) { setAdminOTPError("Numbers don't match"); return }
    setAdminOTPLoading(true); setAdminOTPError("")
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) { setAdminOTPError("Session expired"); return }
      const response = await fetch('/.netlify/functions/request-payout-otp', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Unable to send code')
      setAdminOTPSent(true)
    } catch (err) { console.error(err); setAdminOTPError("Failed to send code") }
    finally { setAdminOTPLoading(false) }
  }

  const handleAdminConfirmPayout = async () => {
    if (!adminOTPCode.trim()) { setAdminOTPError("Enter the code"); return }
    setAdminOTPLoading(true); setAdminOTPError("")
    try {
      setAdminOTPLoading(false)
      setAdminWithdrawLoading(true)
      try {
        const intPhone = toInternationalPhone(adminPhone)
        const payoutResult = await PawaPayService.initiatePayout(Math.round(adminNetAfterFee * 100) / 100, "UGX", intPhone, payoutProvider, adminOTPCode.trim())
        if (!payoutResult.success) { Alert.alert("Payout Failed", payoutResult.error || "Unknown"); return }
        Alert.alert("✅ Payout Submitted!", `${currency} ${adminNetAfterFee.toLocaleString()} sent to ${intPhone}\nPayout ID: ${payoutResult.payoutId}`)
        setShowAdminWithdrawModal(false)
        setAdminOTPSent(false)
        setAdminOTPCode("")
      } catch (e: any) { Alert.alert("Error", e.message) }
      finally { setAdminWithdrawLoading(false) }
    } catch (err) { console.error(err); setAdminOTPError("Failed to verify code") }
    finally { setAdminOTPLoading(false) }
  }

  const handleScanTicket = () => {
    navigation.navigate("TicketScanner", { eventId, eventName: event?.name || "Event" })
  }

  const handleReentrySearch = async () => {
    if (!reentryQuery.trim() || !event?.slug) return
    setReentrySearching(true)
    setReentryTicket(null)
    setReentryMessage(null)
    const result = await TicketService.findTicketByRef(event.slug, reentryQuery.trim())
    setReentrySearching(false)
    if (!result) {
      setReentryMessage({ text: "No ticket found. Check the ref or name.", ok: false })
    } else {
      setReentryTicket(result)
    }
  }

  const handleGrantReentry = async () => {
    if (!reentryTicket || !user) return
    setReentryGranting(true)
    setReentryMessage(null)
    const result = await TicketService.grantReentryPass(
      reentryTicket.id,
      event?.slug || eventId,
      user.id,
      user.displayName || user.email || "Organiser"
    )
    setReentryGranting(false)
    if (result.success) {
      setReentryMessage({ text: `Re-entry pass granted for ${reentryTicket.buyerName}. They can now scan back in.`, ok: true })
      setReentryTicket({ ...reentryTicket, reentryPass: { used: false }, status: "used" })
    } else {
      setReentryMessage({ text: result.error || "Failed to grant re-entry.", ok: false })
    }
  }

  const handleValidateTicket = async (ticketId: string) => {
    if (!user) return
    setValidating(true)
    Alert.alert("Ticket Validation", "Click Validate to verify this ticket.", [
      { text: "Cancel", style: "cancel" },
      { text: "Validate", onPress: async () => {
        try {
          const result = await TicketService.validateTicket(ticketId, user.id, "Event Entrance", eventId)
          if (result.success && result.needsPhotoVerification && result.buyerPhotoUrl && result.ticketDocId) {
            setPendingTicketDocId(result.ticketDocId); setPendingQrText(ticketId); setBuyerPhotoUrl(result.buyerPhotoUrl); setBuyerName(result.buyerName || "Ticket Buyer"); setShowPhotoVerification(true); setValidating(false); return
          }
          Alert.alert(result.success ? "✅ Entry Granted" : "❌ Entry Denied", result.success ? "Ticket validated." : `Failed: ${result.reason}`)
          fetchScanLogs(); fetchTicketData()
        } catch { Alert.alert("Error", "Failed") }
      }}
    ])
    setValidating(false)
  }

  const handlePhotoConfirm = async (confirmed: boolean) => {
    if (!user || !pendingTicketDocId) { setShowPhotoVerification(false); return }
    setShowPhotoVerification(false); setValidating(true)
    try {
      if (confirmed) {
        const r = await TicketService.confirmTicketUsage(pendingTicketDocId, user.id, "Event Entrance", eventId, undefined, pendingQrText)
        Alert.alert(r.success ? "✅ Entry Granted" : "❌ Entry Denied", r.success ? `Photo verified for ${buyerName}.` : r.reason || "Failed")
        fetchScanLogs(); fetchTicketData()
      } else { Alert.alert("❌ Entry Denied", "Photo mismatch.") }
    } catch { Alert.alert("Error", "Failed") }
    finally { setPendingTicketDocId(null); setPendingQrText(""); setBuyerPhotoUrl(""); setBuyerName(""); setValidating(false) }
  }

  const handleEditPayment = () => {
    if (event?.paymentMethods) {
      const mm = event.paymentMethods.mobileMoney?.[0]; const bank = event.paymentMethods.bankAccounts?.[0]
      const savedProvider = mm?.provider === "mtn" ? "MTN_MOMO_UGA" : mm?.provider === "airtel" ? "AIRTEL_OAPI_UGA" : mm?.provider
      setEditForm({ mobileProvider: savedProvider || "", mobileNumber: mm?.number || "", mobileName: mm?.name || "", bankName: bank?.bankName || "", bankNumber: bank?.accountNumber || "", bankNameAccount: bank?.accountName || "" })
    }
    setIsEditingPayment(true)
  }

  const handleSavePaymentDetails = async () => {
    if (!event) return
    setPaymentFormErrors({})
    const errs: Record<string, string> = {}
    if (editForm.mobileNumber && !payoutRoutes.options.some(option => option.provider === editForm.mobileProvider)) errs.mobileProvider = "Select an available provider for this event"
    if (editForm.mobileNumber && !editForm.mobileName) errs.mobileName = "Enter account holder name for mobile money"
    if (editForm.mobileName && !editForm.mobileNumber) errs.mobileNumber = "Enter mobile money number"
    if (editForm.bankName && !editForm.bankNumber) errs.bankNumber = "Enter account number for bank"
    if (editForm.bankName && !editForm.bankNameAccount) errs.bankNameAccount = "Enter account holder name for bank"
    if (editForm.bankNumber && !editForm.bankName) errs.bankName = "Enter bank name"
    if (editForm.bankNameAccount && !editForm.bankName) errs.bankName = "Enter bank name"
    if (Object.keys(errs).length > 0) { setPaymentFormErrors(errs); setPaymentValidationErrors(Object.values(errs)); setPaymentValidationVisible(true); return }
    try {
      const mobileMoney: Array<{ provider: string; number: string; name: string }> = []
      if (editForm.mobileNumber && editForm.mobileName) mobileMoney.push({ provider: editForm.mobileProvider, number: editForm.mobileNumber, name: editForm.mobileName })
      const bankAccounts: Array<{ bankName: string; accountNumber: string; accountName: string }> = []
      if (editForm.bankName && editForm.bankNumber && editForm.bankNameAccount) bankAccounts.push({ bankName: editForm.bankName, accountNumber: editForm.bankNumber, accountName: editForm.bankNameAccount })
      await SupabaseService.updateEvent(event.id, { paymentMethods: { mobileMoney, bankAccounts } })
      setEvent({ ...event, paymentMethods: { mobileMoney, bankAccounts } }); setIsEditingPayment(false)
      Alert.alert("Success", "Payment details updated")
    } catch { Alert.alert("Error", "Failed to save") }
  }

  const loadPaymentDetails = async () => {
    if (!user) return
    try { const ud = await SupabaseService.getUserProfileOrNull(user.uid); if (ud?.paymentDetails) setOrganizerPaymentDetails(ud.paymentDetails) } catch {}
  }
  const loadEventCreatorPaymentDetails = async (creatorId: string) => {
    try { return (await SupabaseService.getUserProfileOrNull(creatorId))?.paymentDetails || null } catch { return null }
  }
  useEffect(() => { loadPaymentDetails(); if (user?.userType === 'admin' && event?.createdBy) loadEventCreatorPaymentDetails(event.createdBy).then(setEventCreatorPaymentDetails) }, [user?.uid, user?.userType, event?.slug, event?.createdBy])

  useEffect(() => {
    if (resendCooldown > 0) {
      const timer = setTimeout(() => setResendCooldown(resendCooldown - 1), 1000)
      return () => clearTimeout(timer)
    }
  }, [resendCooldown])

  // Reset state when modal closes or payout completes
  const resetPayoutState = useCallback(() => {
    setPayoutPhone("")
    setPayoutPhoneConfirm("")
    setOtpCode("")
    setOtpSent(false)
    setOtpError("")
    setBankName("")
    setBankAccountNumber("")
    setBankAccountName("")
    setPayoutTab("mobile_money")
    setPayoutFieldErrors({})
  }, [])

  // --- Payout handler ---
  // Send OTP
  const handleSendOtp = async () => {
    if (!user?.email) return;

    if (payoutTab === "mobile_money" && (!recipientPhone(payoutPhone) || recipientPhone(payoutPhone) !== recipientPhone(payoutPhoneConfirm))) {
      setOtpError("Numbers don't match");
      return;
    }

    setOtpLoading(true);
    setOtpError("");

    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) {
        setOtpError("Session expired. Please sign in again.");
        return;
      }
      const response = await fetch("/.netlify/functions/request-payout-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || "Unable to send payout code")
      setOtpSent(true);
      setResendCooldown(60);
    } catch (err) {
      console.error(err);
      setOtpError(err instanceof Error ? err.message : "Failed to send code. Please try again.");
    } finally {
      setOtpLoading(false);
    }
  };

  // Verify OTP
  const handlePayoutWithOtpCheck = async () => {
    if (!otpCode?.trim()) {
      setOtpError("Please enter the code");
      return;
    }

    setOtpError("");
    setOtpLoading(true);

    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) {
        setOtpError("Session expired. Please sign in again.");
        return;
      }
      // Verification and one-time consumption happen only inside payout.js;
      // the browser never reads OTP rows or receives the stored HMAC.
      await handlePayoutSubmit();

    } catch (err) {
      console.error(err);
      setOtpError("Verification failed. Please try again.");
    } finally {
      setOtpLoading(false);
    }
  };

  const handlePayoutSubmit = async () => {
    setPayoutFieldErrors({})
    /* console.log("[PayoutSubmit] 🚀 handlePayoutSubmit called") */
    /* console.log("[PayoutSubmit]    payoutTab:", payoutTab) */
    /* console.log("[PayoutSubmit]    user:", user?.id || "none") */

    if (!user) { /* console.log("[PayoutSubmit] ❌ No user — aborting"); */ Alert.alert("Error", "Sign in required"); return }

    // Validate based on tab
    if (payoutTab === "mobile_money") {
      /* console.log("[PayoutSubmit] 📱 Mobile money validation — phone:", payoutPhone) */
      if (!recipientPhone(payoutPhone)) { setPayoutFieldErrors({payoutPhone:"Enter a valid mobile money number"}); Alert.alert("Error", "Enter a valid mobile money number"); return }
    } else {
      /* console.log("[PayoutSubmit] 💳 Card validation — bankName:", bankName.trim(), "acct:", bankAccountNumber.trim(), "holder:", bankAccountName.trim()) */
      if (!bankName.trim()) { setPayoutFieldErrors({bankName:"Enter bank name"}); /* console.log("[PayoutSubmit] ❌ Missing bank name"); */ Alert.alert("Error", "Enter bank name"); return }
      if (!bankAccountNumber.trim()) { setPayoutFieldErrors({bankAccountNumber:"Enter account number"}); /* console.log("[PayoutSubmit] ❌ Missing account number"); */ Alert.alert("Error", "Enter account number"); return }
      if (!bankAccountName.trim()) { setPayoutFieldErrors({bankAccountName:"Enter account name"}); /* console.log("[PayoutSubmit] ❌ Missing account name"); */ Alert.alert("Error", "Enter account name"); return }
    }

    /* console.log("[PayoutSubmit] ✅ Validation passed") */
    /* console.log("[PayoutSubmit]    payoutSelections:", JSON.stringify(payoutSelections)) */
    /* console.log("[PayoutSubmit]    payoutTicketTypes keys:", Object.keys(payoutTicketTypes)) */
    /* console.log("[PayoutSubmit]    paymentMethodsByTicketId keys:", Object.keys(paymentMethodsByTicketId).length) */
    /* console.log("[PayoutSubmit]    eligiblePayoutTotal:", eligiblePayoutTotal) */

    // Collect selected tickets filtered by payment method
    const selectedTicketIds: string[] = []
    let totalAmount = 0
    const targetMethod = payoutTab === "mobile_money" ? "mobile_money" : "credit_card"
    /* console.log("[PayoutSubmit] 🎯 Target payment method:", targetMethod) */

    for (const [type, count] of Object.entries(payoutSelections)) {
      /* console.log(`[PayoutSubmit]    Processing type: ${type}, count: ${count}`) */
      if (count > 0 && payoutTicketTypes[type]) {
        const data = payoutTicketTypes[type]
        const isTableType = data.isTable || false
        const tableSize = data.tableSize || 1
        const actualTicketCount = isTableType ? count * tableSize : count
        // Filter before slicing so a mixed card/mobile ticket type cannot
        // consume the requested count with tickets from the other payout tab.
        const matchingIds = data.eligibleIds.filter(id => (paymentMethodsByTicketId[id] || "mobile_money") === targetMethod)
        const selectedIdsForType = matchingIds.slice(0, actualTicketCount)
        /* console.log(`[PayoutSubmit]    → Type ${type}: ${selectedIdsForType.length}/${actualTicketCount} IDs match ${targetMethod}`) */
        if (selectedIdsForType.length === 0) {
          /* console.log(`[PayoutSubmit]    → ⚠️ No ${targetMethod} tickets for type ${type}, skipping`) */
          continue
        }
        selectedTicketIds.push(...selectedIdsForType)
        const addedAmount = Math.round(count * (isTableType ? (data.price * tableSize) : (data.price || 0)) * 100) / 100
        totalAmount += addedAmount
        /* console.log(`[PayoutSubmit]    → Added ${selectedIdsForType.length} ticket(s), amount: ${currency} ${addedAmount.toLocaleString()}`) */
      } else {
        /* console.log(`[PayoutSubmit]    → Skipping type ${type} (count=${count}, exists=${!!payoutTicketTypes[type]})`) */
      }
    }
    /* console.log("[PayoutSubmit] 📊 Final selected tickets:", selectedTicketIds.length, "totalAmount:", totalAmount) */

    if (selectedTicketIds.length === 0) {
      /* console.log(`[PayoutSubmit] ❌ No tickets matched ${targetMethod} — showing alert`) */
      Alert.alert("Notice", `No ${payoutTab === "mobile_money" ? "mobile money" : "card"} tickets selected in your current selections. Try a different ticket type.`)
      return
    }
    totalAmount = Math.min(totalAmount, eligiblePayoutTotal)
    /* console.log("[PayoutSubmit] 💰 Amount after cap:", totalAmount, "(eligibleTotal:", eligiblePayoutTotal, ")") */
    if (totalAmount <= 0) { /* console.log("[PayoutSubmit] ❌ Amount is zero after cap"); */ Alert.alert("Error", "Payout amount cannot be zero"); return }

    /* console.log("[PayoutSubmit] ✅ All checks passed, setting withdrawLoading = true") */
    setWithdrawLoading(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const token = session?.access_token
      if (!token) { Alert.alert("Session expired", "Please sign in again."); return }

      const isMobile = payoutTab === "mobile_money"
      const intPhone = recipientPhone(payoutPhone)
      const response = await fetch("/.netlify/functions/payout", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
        body: JSON.stringify({
          action: "execute",
          otpCode: otpCode.trim(),
          ticketIds: selectedTicketIds,
          payoutMethod: isMobile ? "mobile_money" : "bank_transfer",
          recipientDetails: isMobile
            ? { name: user.displayName || user.email || "", phoneNumber: intPhone, provider: payoutProvider }
            : { name: bankAccountName.trim(), bankName: bankName.trim(), accountNumber: bankAccountNumber.trim() },
        }),
      })
      const data = await response.json()
      if (!response.ok || !data.success) throw new Error(data.error || "Payout request failed")
      const paidAmount = data.amount || totalAmount
      setPayoutHistory(prev => [{
        date: new Date().toLocaleDateString(),
        amount: `${currency} ${paidAmount.toLocaleString()}`,
        status: isMobile ? "Processing" : "Pending Review",
      }, ...prev])
      setEligiblePayoutTotal(prev => Math.max(0, prev - paidAmount))
      Alert.alert(
        isMobile ? "✅ Payout Submitted" : "✅ Payout Request Submitted",
        isMobile
          ? `${currency} ${paidAmount.toLocaleString()} is processing through PawaPay.\nRequest ID: ${data.payoutId || ""}`
          : `${currency} ${paidAmount.toLocaleString()} is pending admin review and PesaPal submission.`,
      )

      setShowWithdrawModal(false)
      resetPayoutState()
      const reset: Record<string, number> = {}; Object.keys(payoutTicketTypes).forEach(k => { reset[k] = 0 }); setPayoutSelections(reset)
      // Reload ticket data so payoutTicketTypes reflects the updated payout_eligible/payout_status
      /* console.log("[PayoutSubmit] 🔄 Reloading ticket data to sync payout eligibility...") */
      try { await fetchTicketData() } catch (err) { console.error("[PayoutSubmit] ⚠️ Failed to reload tickets:", err) }
    } catch (error: any) {
      console.error("[PayoutSubmit] ❌ FATAL ERROR:", error)
      console.error("[PayoutSubmit]    Error name:", error?.name)
      console.error("[PayoutSubmit]    Error message:", error?.message)
      console.error("[PayoutSubmit]    Error stack:", error?.stack?.substring(0, 300))
      Alert.alert("Error", error?.message || "Failed")
    } finally {
      /* console.log("[PayoutSubmit] ✅ Done (withdrawLoading = false)") */
      setWithdrawLoading(false)
    }
  }

  // Helper to update wallet after payout
  const updateWalletAfterPayout = async (totalAmount: number) => {
    try {
      let wallet = await SupabaseService.getOrganizerWallet(user?.id || "")
      if (!wallet) {
        await SupabaseService.createOrUpdateOrganizerWallet(user?.id || "", { available_balance: 0, pending_balance: 0, total_earnings: 0, total_payouts: 0 })
        wallet = await SupabaseService.getOrganizerWallet(user?.id || "")
      }
      await SupabaseService.createOrUpdateOrganizerWallet(user?.id || "", {
        available_balance: (wallet?.available_balance || 0) - totalAmount,
        total_payouts: (wallet?.total_payouts || 0) + totalAmount,
        last_payout_date: new Date().toISOString(),
      })
    } catch (err) { console.error("Failed to update wallet:", err) }
  }

  // Compute totals (account for table types where count = tables, price = per-person)
  const totalSelected = Object.entries(payoutSelections).reduce((sum, [type, count]) => {
    if (count <= 0) return sum
    const data = payoutTicketTypes[type]
    if (!data) return sum
    const isTableType = data.isTable || false
    // For table types, selected count is in tables, so total units is the same (just tables)
    return sum + count
  }, 0)
  const totalPayoutAmount = Object.entries(payoutSelections).reduce((sum, [type, count]) => {
    if (count <= 0 || !payoutTicketTypes[type]) return sum
    const data = payoutTicketTypes[type]
    const isTableType = data.isTable || false
    const tableSize = data.tableSize || 1
    // For table types: slider count is in tables, price per ticket * tableSize = price per table
    const effectivePrice = isTableType ? (data.price * tableSize) : (data.price || 0)
    return sum + (count * Math.round(effectivePrice * 100) / 100)
  }, 0)
  // Ensure payout amount never exceeds eligible total
  const cappedPayoutAmount = Math.min(totalPayoutAmount, eligiblePayoutTotal)

  if (loading) return <ResponsiveSkeleton variant="dashboard" />
  if (!event) return <View style={styles.loadingContainer}><Text style={styles.loadingText}>Event not found</Text></View>

  // ===========================================================================
  const estimatedFee = estimateFee(payoutProvider, "PAYOUT", totalPayoutAmount)
  // Payout Slider Modal
  // ===========================================================================
  const renderWithdrawModal = () => (
    <Modal visible={showWithdrawModal} transparent animationType="slide" onRequestClose={() => setShowWithdrawModal(false)}>
      <View style={[styles.modalOverlay, isLargeScreen && styles.modalOverlayDesktop]}>
        <View style={[styles.modalContainer, isLargeScreen && styles.modalContainerDesktop]}>
          {/* Header */}
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>💰 Withdraw Earnings</Text>
            <TouchableOpacity onPress={() => { setShowWithdrawModal(false); resetPayoutState(); }}>
              <Ionicons name="close-circle" size={28} color="#888" />
            </TouchableOpacity>
          </View>

          <ScrollView style={[styles.modalBody, isLargeScreen && styles.modalBodyDesktop]} showsVerticalScrollIndicator={false}>
            {/* Payment method tabs */}
            <View style={styles.payoutTabRow}>
                <TouchableOpacity
                  style={[styles.payoutTab, payoutTab === "mobile_money" && styles.payoutTabActive]}
                  onPress={() => { /* console.log("[PayoutTab] 🔄 Switching to Mobile Money tab"); */ setPayoutTab("mobile_money"); setPayoutSelections({}); }}
                >
                  <Ionicons name="phone-portrait" size={20} color={payoutTab === "mobile_money" ? "#00D4FF" : "#666"} />
                  <Text style={[styles.payoutTabText, payoutTab === "mobile_money" && styles.payoutTabTextActive]}>Mobile Money</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.payoutTab, payoutTab === "card" && styles.payoutTabActive]}
                  onPress={() => { /* console.log("[PayoutTab] 🔄 Switching to Card tab"); */ setPayoutTab("card"); setPayoutSelections({}); }}
                >
                <Ionicons name="card" size={20} color={payoutTab === "card" ? "#00D4FF" : "#666"} />
                <Text style={[styles.payoutTabText, payoutTab === "card" && styles.payoutTabTextActive]}>Card</Text>
              </TouchableOpacity>
            </View>

            {/* Ticket type sliders */}
            {Object.entries(payoutTicketTypes).length === 0 ? (
              <Text style={{ color: "#888", textAlign: "center", padding: 30 }}>No tickets are currently eligible for payout</Text>
            ) : (
              Object.entries(payoutTicketTypes).map(([typeName, data]) => {
                const isTableType = data.isTable || false
                const tableSize = data.tableSize || 1
                const targetMethod = payoutTab === "mobile_money" ? "mobile_money" : "credit_card"
                // Count only tickets matching the active tab's payment method
                const filteredCount = data.eligibleIds.filter(id => (paymentMethodsByTicketId[id] || "mobile_money") === targetMethod).length
                // For table types: slider counts in tables (1 = 1 full table)
                const sliderMax = isTableType ? Math.floor(filteredCount / tableSize) : filteredCount
                const sliderPrice = isTableType ? data.price * tableSize : data.price
                const currentVal = payoutSelections[typeName] || 0
                const unitLabel = isTableType ? "table" : "ticket"
                return (
                <View key={typeName} style={styles.sliderSection}>
                  <PayoutSlider
                    currency={currency}
                    label={typeName}
                    max={sliderMax}
                    price={sliderPrice}
                    value={Math.min(currentVal, sliderMax)}
                    onChange={(v) => setPayoutSelections(prev => ({ ...prev, [typeName]: v }))}
                    unitLabel={unitLabel}
                  />
                </View>
                )
              })
            )}

            {payoutTab === "mobile_money" && (
              <>
              {/* Provider selection */}
              <View style={[styles.phoneSection, isLargeScreen && styles.phoneSectionDesktop]}>
                <Text style={styles.phoneLabel}>📱 Provider</Text>
                <View style={styles.providerRow}>
                  {payoutRoutes.options.map(option => (
                    <TouchableOpacity key={option.provider} style={[styles.providerChip, payoutProvider === option.provider && styles.providerChipActive]}
                      onPress={() => setPayoutProvider(option.provider)}>
                      <Text style={[styles.providerChipText, payoutProvider === option.provider && styles.providerChipTextActive]}>{option.displayName}</Text>
                    </TouchableOpacity>
                  ))}
                  {!payoutRoutes.options.length && <Text style={styles.phoneLabel}>{payoutRoutes.loading ? "Checking providers..." : payoutRoutes.error || "No payout provider is available."}</Text>}
                </View>
              </View>

              {/* Mobile money number */}
              <View style={[styles.phoneSection, isLargeScreen && styles.phoneSectionDesktop]}>
                <Text style={styles.phoneLabel}>📱 Mobile Money Number</Text>
                <View style={styles.phoneRow}>
                  <TextInput
                    style={styles.phoneInput}
                    placeholder={payoutRoute ? "+" + payoutRoute.prefix + "..." : "Mobile money number"}
                    placeholderTextColor="#555"
                    value={payoutPhone}
                    onChangeText={(t) => {
                      setPayoutPhone(t)
                      if (otpSent) { setOtpSent(false); setOtpCode(""); setResendCooldown(0) }
                    }}
                    keyboardType="phone-pad"
                  />
              </View>
              {payoutFieldErrors.payoutPhone && <Text style={{ color: "#FF4444", fontSize: 12, marginBottom: 4 }}>{payoutFieldErrors.payoutPhone}</Text>}
              <Text style={{ color: "#888", fontSize: 12, marginBottom: 8 }}>Confirm Number</Text>
                <View style={styles.phoneRow}>
                  <TextInput
                    style={styles.phoneInput}
                    placeholder={payoutRoute ? "+" + payoutRoute.prefix + "..." : "Mobile money number"}
                    placeholderTextColor="#555"
                    value={payoutPhoneConfirm}
                    onChangeText={(t) => {
                      setPayoutPhoneConfirm(t)
                      if (otpSent) { setOtpSent(false); setOtpCode(""); setResendCooldown(0) }
                    }}
                    keyboardType="phone-pad"
                  />
                </View>
                <View style={{ height: 12 }} />
                <TouchableOpacity
                  style={[styles.sendOtpBtn, ((!recipientPhone(payoutPhone) || recipientPhone(payoutPhone) !== recipientPhone(payoutPhoneConfirm)) || otpLoading || resendCooldown > 0) && styles.sendOtpBtnDisabled]}
                  onPress={handleSendOtp}
                  disabled={(!recipientPhone(payoutPhone) || recipientPhone(payoutPhone) !== recipientPhone(payoutPhoneConfirm)) || otpLoading || resendCooldown > 0}
                >
                  {otpLoading ? <ActivityIndicator color="#FFF" size="small" /> : <Text style={styles.sendOtpBtnText}>Send OTP</Text>}
                </TouchableOpacity>
                {otpError ? <Text style={styles.otpErrorText}>{otpError}</Text> : null}
                {otpSent && (
                  <>
                    <Text style={styles.otpLabel}>Enter Code</Text>
                    <TextInput
                      style={styles.otpInput}
                      placeholder="6-digit code"
                    placeholderTextColor="#555"
                    value={otpCode}
                    onChangeText={setOtpCode}
                    keyboardType="numeric"
                    maxLength={6}
                  />
                </>
              )}
              {resendCooldown > 0 && <Text style={styles.resendText}>Resend available in {resendCooldown}s</Text>}
              <View style={{ height: 20 }} />
            </View>
            </>
          )}

          {payoutTab === "card" && (
            <View style={[styles.phoneSection, isLargeScreen && styles.phoneSectionDesktop]}>
              <Text style={styles.phoneLabel}>🏦 Bank Details</Text>
              <TextInput
                style={[styles.phoneInput, payoutFieldErrors.bankName && styles.inputError]}
                placeholder="Bank name (e.g. Stanbic Uganda)"
                placeholderTextColor="#555"
                value={bankName}
                onChangeText={(t) => { setBankName(t); setPayoutFieldErrors(prev => { const n = {...prev}; delete n.bankName; return n }) }}
              />
              {payoutFieldErrors.bankName && <Text style={{ color: "#FF4444", fontSize: 12, marginBottom: 4 }}>{payoutFieldErrors.bankName}</Text>}
              <View style={{ height: 10 }} />
              <TextInput
                style={[styles.phoneInput, payoutFieldErrors.bankAccountNumber && styles.inputError]}
                placeholder="Account number"
                placeholderTextColor="#555"
                value={bankAccountNumber}
                onChangeText={(t) => { setBankAccountNumber(t); setPayoutFieldErrors(prev => { const n = {...prev}; delete n.bankAccountNumber; return n }) }}
                keyboardType="numeric"
              />
              {payoutFieldErrors.bankAccountNumber && <Text style={{ color: "#FF4444", fontSize: 12, marginBottom: 4 }}>{payoutFieldErrors.bankAccountNumber}</Text>}
              <View style={{ height: 10 }} />
              <TextInput
                style={[styles.phoneInput, payoutFieldErrors.bankAccountName && styles.inputError]}
                placeholder="Account holder name"
                placeholderTextColor="#555"
                value={bankAccountName}
                onChangeText={(t) => { setBankAccountName(t); setPayoutFieldErrors(prev => { const n = {...prev}; delete n.bankAccountName; return n }) }}
              />
              {payoutFieldErrors.bankAccountName && <Text style={{ color: "#FF4444", fontSize: 12, marginBottom: 4 }}>{payoutFieldErrors.bankAccountName}</Text>}
              <View style={{ height: 16 }} />
              <Text style={styles.phoneLabel}>🔐 Confirm Payout by Email</Text>
              <TouchableOpacity
                style={[styles.sendOtpBtn, otpLoading && styles.sendOtpBtnDisabled]}
                onPress={handleSendOtp}
                disabled={otpLoading || resendCooldown > 0}
              >
                {otpLoading ? <ActivityIndicator color="#FFF" size="small" /> : <Text style={styles.sendOtpBtnText}>Send OTP</Text>}
              </TouchableOpacity>
              {otpError ? <Text style={styles.otpErrorText}>{otpError}</Text> : null}
              {otpSent && (
                <>
                  <Text style={styles.otpLabel}>Enter Code</Text>
                  <TextInput
                    style={styles.otpInput}
                    placeholder="6-digit code"
                    placeholderTextColor="#555"
                    value={otpCode}
                    onChangeText={setOtpCode}
                    keyboardType="numeric"
                    maxLength={6}
                  />
                </>
              )}
              {resendCooldown > 0 && <Text style={styles.resendText}>Resend available in {resendCooldown}s</Text>}
              <View style={{ height: 20 }} />
            </View>
          )}
          </ScrollView>

{/* Summary bar */}
          <View style={[styles.summaryBar, isLargeScreen && styles.summaryBarDesktop]}>
            <View style={styles.summaryLeft}>
              <Text style={styles.summaryLabel}>Selected</Text>
              <Text style={styles.summaryCount}>{totalSelected} item{totalSelected !== 1 ? "s" : ""}</Text>
            </View>
            <View style={styles.summaryCenter}>
              <Text style={styles.summaryLabel}>Total</Text>
              <Text style={[styles.summaryAmount, totalPayoutAmount > eligiblePayoutTotal && { color: "#FF6B6B" }]}>{currency} {cappedPayoutAmount.toLocaleString()}</Text>
            </View>
            <View style={styles.feeRight}>
              <Text style={styles.feeLabel}>Estimated provider fee</Text>
              <Text style={styles.feeAmount}>{currency} {estimatedFee?.toLocaleString() ?? "unavailable"}</Text>
              <Text style={styles.netLabel}>Payout amount</Text>
              <Text style={styles.netAmount}>{currency} {cappedPayoutAmount.toLocaleString()}</Text>
            </View>
            <TouchableOpacity
              style={[styles.payoutActionBtn, (totalSelected === 0 || withdrawLoading || totalPayoutAmount > eligiblePayoutTotal || !otpSent) && styles.payoutActionBtnDisabled]}
              onPress={handlePayoutWithOtpCheck}
              disabled={totalSelected === 0 || withdrawLoading || totalPayoutAmount > eligiblePayoutTotal || !otpSent}
            >
              {withdrawLoading ? (
                <ActivityIndicator color="#FFF" />
              ) : (
                <>
                  <Ionicons name="send" size={16} color="#FFF" />
                  <Text style={styles.payoutActionText}>Payout</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  )

  const renderOrganizerLeftColumn = () => (
    <>
      <View style={styles.dashboardSection}>
        <Text style={styles.dashboardSectionTitle}>🎫 Ticket Sales</Text>
        <View style={styles.statsRow}>
          <View style={styles.statCard}><Ionicons name="time" size={24} color={COLORS.primary} /><Text style={styles.statValue}>{ticketSalesEarly}</Text><Text style={styles.statLabel}>Early</Text></View>
          <View style={styles.statCard}><Ionicons name="alarm" size={24} color="#FF6B6B" /><Text style={styles.statValue}>{ticketSalesLate}</Text><Text style={styles.statLabel}>Late</Text></View>
        </View>
      </View>

      {event && (
        <View style={styles.dashboardSection}>
          <TouchableOpacity onPress={() => setEventStatusExpanded(prev => !prev)} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: eventStatusExpanded ? 8 : 0 }}>
            <Text style={styles.dashboardSectionTitle}>📋 Event Status</Text>
            <Ionicons name={eventStatusExpanded ? "chevron-up" : "chevron-down"} size={18} color="#888" />
          </TouchableOpacity>
          {eventStatusExpanded && <View style={styles.dashboardCard}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 }}>
              <Text style={{ color: "#888", fontSize: 13 }}>Current:</Text>
              <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, backgroundColor: (event.eventStatus === "cancelled" ? "rgba(255,107,107,0.15)" : event.eventStatus === "postponed" ? "rgba(245,158,11,0.15)" : "rgba(76,175,80,0.15)") }}>
                <Text style={{ fontSize: 12, fontWeight: "700", color: event.eventStatus === "cancelled" ? "#FF6B6B" : event.eventStatus === "postponed" ? "#F59E0B" : "#4CAF50" }}>
                  {(event.eventStatus || "scheduled").toUpperCase()}
                </Text>
              </View>
              {eventRefunds.length > 0 && (
                <View style={{ marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: "rgba(245,158,11,0.12)", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 }}>
                  <Ionicons name="receipt-outline" size={14} color="#F59E0B" />
                  <Text style={{ color: "#F59E0B", fontSize: 12, fontWeight: "700" }}>{eventRefunds.filter(r => r.status === "pending_admin_review").length} refund{(eventRefunds.filter(r => r.status === "pending_admin_review").length) !== 1 ? "s" : ""}</Text>
                </View>
              )}
            </View>
            {event.eventStatus !== "cancelled" && event.eventStatus !== "postponed" && (
              <View style={{ flexDirection: "row", gap: 8 }}>
                <TouchableOpacity style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", backgroundColor: "#DC2626", paddingVertical: 10, borderRadius: 8, gap: 4 }} onPress={() => { setShowEventStatusModal(true); setPendingEventAction("cancelled"); setPendingEventDate("") }}>
                  <Ionicons name="close-circle-outline" size={18} color="#FFF" />
                  <Text style={{ color: "#FFF", fontWeight: "700", fontSize: 13 }}>Cancel Event</Text>
                </TouchableOpacity>
                <TouchableOpacity style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", backgroundColor: "#F59E0B", paddingVertical: 10, borderRadius: 8, gap: 4 }} onPress={() => { setShowEventStatusModal(true); setPendingEventAction("postponed"); setPendingEventDate("") }}>
                  <Ionicons name="calendar-outline" size={18} color="#FFF" />
                  <Text style={{ color: "#FFF", fontWeight: "700", fontSize: 13 }}>Postpone Event</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>}
        </View>
      )}

      {event && (
        <View style={styles.dashboardSection}>
          <TouchableOpacity onPress={() => setLateFeeExpanded(prev => !prev)} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: lateFeeExpanded ? 8 : 0 }}>
            <Text style={styles.dashboardSectionTitle}>⚡ Late Fee</Text>
            <Ionicons name={lateFeeExpanded ? "chevron-up" : "chevron-down"} size={18} color="#888" />
          </TouchableOpacity>
          {lateFeeExpanded && <View style={styles.dashboardCard}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <TextInput
                style={[styles.input, { width: 80, marginBottom: 0, textAlign: "center", fontSize: 16, fontWeight: "700" }]}
                value={String(event.lateFeePercent ?? 0)}
                onChangeText={(t) => {
                  const val = Math.max(0, Math.min(100, Number(t) || 0))
                  setEvent(prev => prev ? { ...prev, lateFeePercent: val } : prev)
                }}
                keyboardType="numeric"
                placeholderTextColor="#555"
              />
              <Text style={{ color: "#FFF", fontSize: 18, fontWeight: "700" }}>%</Text>
              <Text style={{ color: "#888", fontSize: 12, flex: 1 }}>Applied to purchases made on the event date from 7am onwards</Text>
              <TouchableOpacity
                style={{ backgroundColor: COLORS.primary, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 }}
                onPress={async () => {
                  try {
                    await SupabaseService.updateEvent(event.slug || event.id, { lateFeePercent: event.lateFeePercent ?? 0 } as any)
                    Alert.alert("Saved", `Late fee set to ${event.lateFeePercent ?? 0}%`)
                  } catch (e: any) {
                    Alert.alert("Error", e.message)
                  }
                }}
              >
                <Text style={{ color: "#000", fontWeight: "700", fontSize: 12 }}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>}
        </View>
      )}

      <View style={styles.dashboardSection}>
        <Text style={styles.dashboardSectionTitle}>📊 Sales by Type</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View style={[styles.salesTable, { minWidth: 520 }]}>
          <View style={styles.salesTableHeader}>
            <Text style={[styles.salesTableHeaderText, { width: 90 }]}>Type</Text>
            <Text style={[styles.salesTableHeaderText, { width: 70, textAlign: "center" }]}>Early</Text>
            <Text style={[styles.salesTableHeaderText, { width: 70, textAlign: "center" }]}>Late</Text>
            <Text style={[styles.salesTableHeaderText, { width: 70, textAlign: "center" }]}>Scanned</Text>
            <Text style={[styles.salesTableHeaderText, { width: 70, textAlign: "center" }]}>Cap</Text>
            <Text style={[styles.salesTableHeaderText, { width: 70, textAlign: "center" }]}>Left</Text>
          </View>
          {Object.keys(ticketSalesByType).length > 0 ? Object.entries(ticketSalesByType).map(([typeName, s]) => {
            const feeInfo = getEntryFeeInfo(typeName) as any
            const isTableTicket = feeInfo?.isTable === true
            const tableSize = feeInfo?.tableSize || 1
            const maxTickets: number | undefined = feeInfo?.maxTickets
            const totalSold = s.early.count + s.late.count
            const soldTables = isTableTicket ? Math.floor(totalSold / tableSize) : totalSold
            const remaining = maxTickets ? Math.max(0, maxTickets - soldTables) : null
            const pct = maxTickets && maxTickets > 0 ? soldTables / maxTickets : null
            const remainColor = pct === null ? "#FFF" : pct >= 1 ? "#FF4444" : pct >= 0.5 ? "#F59E0B" : "#4CAF50"
            const formatCount = (count: number) => {
              if (isTableTicket && tableSize > 0) {
                const tables = Math.floor(count / tableSize)
                const rem = count % tableSize
                let label = `${count}`
                if (tables > 0) label += ` (${tables}t`
                if (rem > 0) label += `+${rem}`
                if (tables > 0) label += `)`
                return label
              }
              return `${count}`
            }
            return (
            <View key={typeName} style={styles.salesTableRow}>
              <Text style={[styles.salesTableCellText, { width: 90 }]} numberOfLines={1}>{typeName}</Text>
              <View style={{ width: 70, alignItems: "center" }}><Text style={styles.salesTableCountText}>{formatCount(s.early.count)}</Text><Text style={styles.salesTableRevenueText}>{currency} {s.early.revenue.toLocaleString()}</Text></View>
              <View style={{ width: 70, alignItems: "center" }}><Text style={styles.salesTableCountText}>{formatCount(s.late.count)}</Text><Text style={styles.salesTableRevenueText}>{currency} {s.late.revenue.toLocaleString()}</Text></View>
              <View style={{ width: 70, alignItems: "center" }}><Text style={styles.salesTableCountText}>{formatCount(s.scanned?.count || 0)}</Text><Text style={styles.salesTableRevenueText}>{currency} {(s.scanned?.revenue || 0).toLocaleString()}</Text></View>
              <View style={{ width: 70, alignItems: "center" }}><Text style={styles.salesTableCountText}>{maxTickets ?? '--'}</Text></View>
              <View style={{ width: 70, alignItems: "center" }}>
                <Text style={[styles.salesTableCountText, { color: remainColor }]}>
                  {remaining !== null ? (remaining === 0 ? 'SOLD OUT' : remaining) : '--'}
                </Text>
              </View>
            </View>
            )
          }) : <Text style={styles.noDataText}>No sales yet</Text>}
          {Object.keys(ticketSalesByType).length > 0 && (
            <View style={styles.salesTableSummary}>
              <Text style={[styles.salesTableSummaryText, { width: 90 }]}>TOTAL</Text>
              <View style={{ width: 70, alignItems: "center" }}><Text style={styles.salesTableSummaryCount}>{Object.values(ticketSalesByType).reduce((s, t) => s + t.early.count, 0)}</Text></View>
              <View style={{ width: 70, alignItems: "center" }}><Text style={styles.salesTableSummaryCount}>{Object.values(ticketSalesByType).reduce((s, t) => s + t.late.count, 0)}</Text></View>
              <View style={{ width: 70, alignItems: "center" }}><Text style={styles.salesTableSummaryCount}>{Object.values(ticketSalesByType).reduce((s, t) => s + (t.scanned?.count || 0), 0)}</Text></View>
              <View style={{ width: 70 }} />
              <View style={{ width: 70 }} />
            </View>
          )}
        </View>
        </ScrollView>
      </View>

      <View style={styles.dashboardSection}>
        <Text style={styles.dashboardSectionTitle}>🔄 Grant Re-entry</Text>
        <View style={styles.dashboardCard}>
          <Text style={styles.dashboardLabel}>Search by ticket ref or attendee name</Text>
          <View style={{ flexDirection: "row", gap: 8, marginBottom: 12 }}>
            <TextInput
              style={[styles.input, { flex: 1, marginBottom: 0 }]}
              placeholder="e.g. YV-ABC123 or John"
              placeholderTextColor="#555"
              value={reentryQuery}
              onChangeText={setReentryQuery}
              onSubmitEditing={handleReentrySearch}
              returnKeyType="search"
            />
            <TouchableOpacity
              style={{ backgroundColor: COLORS.primary, paddingHorizontal: 16, borderRadius: 8, justifyContent: "center" }}
              onPress={handleReentrySearch}
              disabled={reentrySearching}
            >
              {reentrySearching
                ? <ActivityIndicator color="#000" size="small" />
                : <Ionicons name="search" size={20} color="#000" />}
            </TouchableOpacity>
          </View>

          {reentryTicket && (
            <View style={{ backgroundColor: "#111", borderRadius: 10, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: reentryTicket.reentryPass && !reentryTicket.reentryPass.used ? "#F59E0B" : "#333" }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                <Text style={{ color: "#888", fontSize: 13 }}>Attendee</Text>
                <Text style={{ color: "#FFF", fontSize: 13, fontWeight: "700" }}>{reentryTicket.buyerName}</Text>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                <Text style={{ color: "#888", fontSize: 13 }}>Ticket type</Text>
                <Text style={{ color: "#FFF", fontSize: 13 }}>{reentryTicket.entryFeeType}</Text>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 12 }}>
                <Text style={{ color: "#888", fontSize: 13 }}>Status</Text>
                <Text style={{
                  fontSize: 13, fontWeight: "700",
                  color: reentryTicket.status === "used" ? "#F59E0B" : reentryTicket.status === "active" ? "#4CAF50" : "#FF6B6B"
                }}>
                  {reentryTicket.status.toUpperCase()}
                </Text>
              </View>

              {reentryTicket.reentryPass && !reentryTicket.reentryPass.used ? (
                <View style={{ backgroundColor: "rgba(245,158,11,0.1)", borderRadius: 8, padding: 10, borderWidth: 1, borderColor: "rgba(245,158,11,0.3)" }}>
                  <Text style={{ color: "#F59E0B", fontSize: 13, textAlign: "center" }}>
                    ✓ Re-entry pass active — attendee can scan back in
                  </Text>
                </View>
              ) : reentryTicket.status !== "used" ? (
                <View style={{ backgroundColor: "rgba(255,107,107,0.1)", borderRadius: 8, padding: 10 }}>
                  <Text style={{ color: "#FF6B6B", fontSize: 13, textAlign: "center" }}>
                    Ticket must be scanned (used) before granting re-entry
                  </Text>
                </View>
              ) : (
                <TouchableOpacity
                  style={{ backgroundColor: "#F59E0B", paddingVertical: 12, borderRadius: 8, alignItems: "center", flexDirection: "row", justifyContent: "center", gap: 8 }}
                  onPress={handleGrantReentry}
                  disabled={reentryGranting}
                >
                  {reentryGranting
                    ? <ActivityIndicator color="#000" size="small" />
                    : <Ionicons name="refresh-circle" size={20} color="#000" />}
                  <Text style={{ color: "#000", fontWeight: "bold", fontSize: 15 }}>Grant Re-entry Pass</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          {reentryMessage && (
            <View style={{ backgroundColor: reentryMessage.ok ? "rgba(76,175,80,0.1)" : "rgba(255,107,107,0.1)", borderRadius: 8, padding: 12, borderWidth: 1, borderColor: reentryMessage.ok ? "rgba(76,175,80,0.3)" : "rgba(255,107,107,0.3)" }}>
              <Text style={{ color: reentryMessage.ok ? "#4CAF50" : "#FF6B6B", fontSize: 13, textAlign: "center" }}>
                {reentryMessage.text}
              </Text>
            </View>
          )}
        </View>
      </View>

      <View style={styles.dashboardSection}>
        <Text style={styles.dashboardSectionTitle}>🔍 Scan Logs</Text>
        <View style={styles.dashboardCard}>
          {scanLogs.length > 0 ? scanLogs.map((log, i) => (
            <View key={i} style={styles.scanLogItem}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Text style={styles.scanLogTicketRef}>{log.ticketRef}</Text>
                  {log.status === "Invalid" && log.reason ? <Text style={styles.scanLogInvalidReason}>{log.reason}</Text> : null}
                </View>
                <Text style={styles.scanLogName}>{log.name}</Text>
                <Text style={styles.scanLogDetail}>{log.feeType}{log.tableNumber !== "—" ? ` · Table ${log.tableNumber}` : log.seatNumber !== "—" ? ` · Seat ${log.seatNumber}` : ""}</Text>
              </View>
              <View style={{ alignItems: "flex-end" }}>
                <Text style={styles.scanLogTime}>{log.time}</Text>
                <Text style={[styles.scanLogStatus, log.status === 'Valid' ? styles.scanLogValid : styles.scanLogInvalid]}>{log.status}</Text>
              </View>
            </View>
          )) : <Text style={styles.noDataText}>No scan logs</Text>}
        </View>
      </View>

      <View style={styles.dashboardSection}>
        <Text style={styles.dashboardSectionTitle}>📜 Payout History</Text>
        <View style={styles.dashboardCard}>
          {payoutHistory.length > 0 ? payoutHistory.map((p, i) => (
            <View key={i} style={styles.payoutItem}>
              <Text style={styles.payoutDate}>{p.date}</Text>
              <Text style={styles.payoutAmount}>{p.amount}</Text>
              <Text style={[styles.payoutStatus, p.status === 'Completed' ? styles.payoutCompleted : styles.payoutPending]}>{p.status}</Text>
            </View>
          )) : <Text style={styles.noDataText}>No payouts yet</Text>}
        </View>
      </View>
    </>
  )

  const renderOrganizerRightColumn = () => (
    <>
      <View style={[styles.dashboardSection, { marginTop: 0 }]}>
        <Text style={styles.dashboardSectionTitle}>💸 Withdraw</Text>
        <View style={styles.eligibleCard}>
          <View style={styles.eligibleRow}>
            <Ionicons name="wallet-outline" size={24} color="#4CAF50" />
            <View>
              <Text style={styles.eligibleLabel}>Eligible for Payout</Text>
              <Text style={styles.eligibleAmount}>{currency} {eligiblePayoutTotal.toLocaleString()}</Text>
            </View>
          </View>
          <Text style={styles.eligibleDesc}>
            {payoutEligibilityLoading
              ? "Checking this event's payout policy..."
              : salePayoutEnabled
                ? "Verified sales are eligible before scanning. Select tickets by type to cash out."
                : "Tickets become eligible after scanning. Select tickets by type to cash out."}
          </Text>
          <TouchableOpacity style={[styles.withdrawBtn, eligiblePayoutTotal === 0 && { opacity: 0.4 }]} onPress={() => setShowWithdrawModal(true)} disabled={eligiblePayoutTotal === 0}>
            <Ionicons name="cash-outline" size={20} color="#FFF" />
            <Text style={styles.withdrawBtnText}>Withdraw Earnings</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.dashboardSection}>
        <Text style={styles.dashboardSectionTitle}>🎟️ Guest Tickets</Text>
        <View style={styles.dashboardCard}>
          <Text style={{ color: "#A8B3C7", fontSize: 13, lineHeight: 19, marginBottom: 13 }}>
            Issue complimentary tickets, create secure claim links and redemption codes, manage guest lists, and collect sponsor-funded allocations.
          </Text>
          <TouchableOpacity
            style={[styles.withdrawBtn, { backgroundColor: "#0E7490" }]}
            onPress={() => navigatePath(`/events/organiser/${eventId}/guest-tickets`)}
          >
            <Ionicons name="ticket-outline" size={20} color="#FFF" />
            <Text style={styles.withdrawBtnText}>Open Guest Tickets</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.dashboardSection}>
        <Text style={styles.dashboardSectionTitle}>📣 Event Promotion QR</Text>
        <View style={styles.eventPromotionCard}>
          {eventPromotionQr ? (
            <Image source={{ uri: eventPromotionQr }} style={styles.eventPromotionQr} accessibilityLabel="QR code linking to this event's details page" />
          ) : (
            <View style={styles.eventPromotionPlaceholder}>
              <Ionicons name="qr-code-outline" size={44} color="#00D4FF" />
              <Text style={styles.eventPromotionDescription}>Create a scan-ready link to your public event page.</Text>
            </View>
          )}
          <TouchableOpacity
            style={[styles.eventPromotionGenerateButton, generatingEventPromotionQr && styles.eventPromotionButtonDisabled]}
            onPress={handleGenerateEventPromotionQr}
            disabled={generatingEventPromotionQr || !event}
          >
            {generatingEventPromotionQr ? <ActivityIndicator color="#001018" /> : <Ionicons name="qr-code-outline" size={18} color="#001018" />}
            <Text style={styles.eventPromotionGenerateText}>{eventPromotionQr ? "Regenerate QR Code" : "Generate QR Code"}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.eventPromotionLinkButton} onPress={handleCopyEventPromotionLink} disabled={!event}>
            <Ionicons name="link-outline" size={18} color="#00D4FF" />
            <Text style={styles.eventPromotionLinkText}>Copy Event Link</Text>
          </TouchableOpacity>
          {eventPromotionLinkCopied && (
            <View style={styles.eventPromotionCopiedNotice} accessibilityLiveRegion="polite">
              <Ionicons name="checkmark-circle" size={16} color="#55E6A5" />
              <Text style={styles.eventPromotionCopiedText}>Link copied</Text>
            </View>
          )}
          <View style={styles.eventPromotionDownloadRow}>
            <TouchableOpacity
              style={[styles.eventPromotionDownloadButton, (!eventPromotionQr || downloadingEventPromotion !== null) && styles.eventPromotionButtonDisabled]}
              onPress={() => handleDownloadEventPromotion("png")}
              disabled={!eventPromotionQr || downloadingEventPromotion !== null}
            >
              {downloadingEventPromotion === "png" ? <ActivityIndicator color="#FFF" /> : <Ionicons name="image-outline" size={18} color="#FFF" />}
              <Text style={styles.eventPromotionDownloadText}>PNG</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.eventPromotionDownloadButton, (!eventPromotionQr || downloadingEventPromotion !== null) && styles.eventPromotionButtonDisabled]}
              onPress={() => handleDownloadEventPromotion("pdf")}
              disabled={!eventPromotionQr || downloadingEventPromotion !== null}
            >
              {downloadingEventPromotion === "pdf" ? <ActivityIndicator color="#FFF" /> : <Ionicons name="document-text-outline" size={18} color="#FFF" />}
              <Text style={styles.eventPromotionDownloadText}>PDF</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      <View style={styles.dashboardSection}>
        <Text style={styles.dashboardSectionTitle}>📷 Ticket Scanner</Text>
        <TouchableOpacity style={styles.scannerButton} onPress={handleScanTicket} disabled={scanning || validating}>
          <Ionicons name="qr-code-outline" size={48} color={COLORS.primary} />
          <Text style={styles.scannerButtonTitle}>Scan Tickets</Text>
          <Text style={styles.scannerButtonText}>Tap to scan and validate tickets at event entrances</Text>
          <View style={styles.scannerButtonArrow}>
            <Ionicons name="chevron-forward" size={24} color={COLORS.primary} />
          </View>
        </TouchableOpacity>
      </View>

      <View style={styles.dashboardSection}>
        <View style={styles.dashboardRow}>
          <Text style={styles.dashboardSectionTitle}>🔐 Staff Scanner Links</Text>
          <TouchableOpacity onPress={() => setShowTokenModal(true)}>
            <Ionicons name="add-circle-outline" size={28} color={COLORS.primary} />
          </TouchableOpacity>
        </View>
        <View style={styles.dashboardCard}>
          {activeTokens.length > 0 ? (
            activeTokens.map((token) => (
              <View key={token.id} style={styles.tokenItem}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.tokenLabel}>{token.label || "Staff"}</Text>
                  <Text style={styles.tokenExpiry}>Expires: {formatTimeRemaining(token.expires_at)}</Text>
                </View>
                <TouchableOpacity onPress={() => copyToClipboard(`${publicSiteUrl()}/scan/${token.token}`)}>
                  <Ionicons name="link-outline" size={20} color={COLORS.primary} />
                </TouchableOpacity>
                <TouchableOpacity onPress={() => handleRevokeToken(token.id)}>
                  <Ionicons name="close-circle" size={20} color="#FF6B6B" />
                </TouchableOpacity>
              </View>
            ))
          ) : (
            <Text style={styles.noDataText}>No staff links generated yet</Text>
          )}
        </View>
      </View>

      <View style={styles.dashboardSection}>
        <Text style={styles.dashboardSectionTitle}>⚙️ Payment Details</Text>
        <View style={styles.dashboardCard}>
          {isEditingPayment ? (
            <View>
              <Text style={styles.dashboardLabel}>Mobile Money</Text>
              <View style={styles.inputContainer}>
                {payoutRoutes.options.map(option => <TouchableOpacity key={option.provider} style={[styles.providerButton, editForm.mobileProvider === option.provider && styles.providerButtonActive]} onPress={() => setEditForm({ ...editForm, mobileProvider: option.provider })}><Text style={styles.providerButtonText}>{option.displayName}</Text></TouchableOpacity>)}
              </View>
              <TextInput style={[styles.input, paymentFormErrors.mobileNumber && styles.inputError]} placeholder="Phone Number" value={editForm.mobileNumber} onChangeText={(t) => { setEditForm({ ...editForm, mobileNumber: t }); setPaymentFormErrors(prev => { const n = {...prev}; delete n.mobileNumber; return n }) }} placeholderTextColor="#888" keyboardType="phone-pad" />
              {paymentFormErrors.mobileNumber && <Text style={{ color: "#FF4444", fontSize: 12, marginBottom: 4 }}>{paymentFormErrors.mobileNumber}</Text>}
              <TextInput style={[styles.input, paymentFormErrors.mobileName && styles.inputError]} placeholder="Account Name" value={editForm.mobileName} onChangeText={(t) => { setEditForm({ ...editForm, mobileName: t }); setPaymentFormErrors(prev => { const n = {...prev}; delete n.mobileName; return n }) }} placeholderTextColor="#888" />
              {paymentFormErrors.mobileName && <Text style={{ color: "#FF4444", fontSize: 12, marginBottom: 4 }}>{paymentFormErrors.mobileName}</Text>}
              <Text style={[styles.dashboardLabel, { marginTop: 16 }]}>Bank Account</Text>
              <TextInput style={[styles.input, paymentFormErrors.bankName && styles.inputError]} placeholder="Bank Name" value={editForm.bankName} onChangeText={(t) => { setEditForm({ ...editForm, bankName: t }); setPaymentFormErrors(prev => { const n = {...prev}; delete n.bankName; return n }) }} placeholderTextColor="#888" />
              {paymentFormErrors.bankName && <Text style={{ color: "#FF4444", fontSize: 12, marginBottom: 4 }}>{paymentFormErrors.bankName}</Text>}
              <TextInput style={[styles.input, paymentFormErrors.bankNumber && styles.inputError]} placeholder="Account Number" value={editForm.bankNumber} onChangeText={(t) => { setEditForm({ ...editForm, bankNumber: t }); setPaymentFormErrors(prev => { const n = {...prev}; delete n.bankNumber; return n }) }} placeholderTextColor="#888" keyboardType="numeric" />
              {paymentFormErrors.bankNumber && <Text style={{ color: "#FF4444", fontSize: 12, marginBottom: 4 }}>{paymentFormErrors.bankNumber}</Text>}
              <TextInput style={[styles.input, paymentFormErrors.bankNameAccount && styles.inputError]} placeholder="Account Name" value={editForm.bankNameAccount} onChangeText={(t) => { setEditForm({ ...editForm, bankNameAccount: t }); setPaymentFormErrors(prev => { const n = {...prev}; delete n.bankNameAccount; return n }) }} placeholderTextColor="#888" />
              {paymentFormErrors.bankNameAccount && <Text style={{ color: "#FF4444", fontSize: 12, marginBottom: 4 }}>{paymentFormErrors.bankNameAccount}</Text>}
              <View style={styles.buttonRow}>
                <TouchableOpacity style={[styles.actionButtonSmall, { backgroundColor: '#666' }]} onPress={() => setIsEditingPayment(false)}><Text style={styles.actionButtonSmallText}>Cancel</Text></TouchableOpacity>
                <TouchableOpacity style={[styles.actionButtonSmall, { backgroundColor: COLORS.primary }]} onPress={handleSavePaymentDetails}><Text style={styles.actionButtonSmallText}>Save</Text></TouchableOpacity>
              </View>
            </View>
          ) : (
            <View>
              {event?.paymentMethods ? (
                <View>
                  {event.paymentMethods.mobileMoney?.map((mm, i) => (
                    <View key={i} style={styles.paymentDetailRow}><Text style={styles.paymentDetailText}>{mm.provider.toUpperCase()} - {mm.number}</Text><Text style={styles.paymentDetailSubtext}>{mm.name}</Text></View>
                  ))}
                  {event.paymentMethods.bankAccounts?.map((b, i) => (
                    <View key={i} style={styles.paymentDetailRow}><Text style={styles.paymentDetailText}>{b.bankName} - {b.accountNumber}</Text><Text style={styles.paymentDetailSubtext}>{b.accountName}</Text></View>
                  ))}
                </View>
              ) : <Text style={styles.noDataText}>No payment details</Text>}
              <TouchableOpacity style={styles.editButton} onPress={handleEditPayment}><Text style={styles.editButtonText}>Edit</Text></TouchableOpacity>
            </View>
          )}
        </View>
      </View>
    </>
  )

  return (
    <View style={[styles.dashboardContainer, { backgroundColor: COLORS.background }]}>
      <View style={styles.dashboardHeader}>
        <Text style={styles.dashboardTitle}>Organiser Dashboard</Text>
      </View>
      <ScrollView style={styles.dashboardContent}>
        <View style={[styles.dashboardTabs, isLargeScreen && { maxWidth: 600, alignSelf: "center", width: "100%" }]}>
          <TouchableOpacity style={[styles.dashboardTab, activeDashboardTab === 'organizer' && styles.dashboardTabActive]} onPress={() => setActiveDashboardTab('organizer')}>
            <Text style={[styles.dashboardTabText, activeDashboardTab === 'organizer' && styles.dashboardTabTextActive]}>Organizer</Text>
          </TouchableOpacity>
          {user?.userType === 'admin' && (
            <TouchableOpacity style={[styles.dashboardTab, activeDashboardTab === 'admin' && styles.dashboardTabActive]} onPress={() => setActiveDashboardTab('admin')}>
              <Text style={[styles.dashboardTabText, activeDashboardTab === 'admin' && styles.dashboardTabTextActive]}>Admin</Text>
            </TouchableOpacity>
          )}
        </View>

        {activeDashboardTab === 'organizer' ? (
          isLargeScreen ? (
            <View style={styles.desktopDashboardLayout}>
              <View style={styles.desktopLeftColumn}>
                {renderOrganizerLeftColumn()}
              </View>
              <View style={styles.desktopRightColumn}>
                {renderOrganizerRightColumn()}
              </View>
            </View>
          ) : (
            <>
              {renderOrganizerLeftColumn()}
              {renderOrganizerRightColumn()}
            </>
          )
        ) : (
          <>
            {/* Event Status — Admin can cancel or postpone */}
            {event && (
              <View style={styles.dashboardSection}>
                <TouchableOpacity onPress={() => setEventStatusExpanded(prev => !prev)} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: eventStatusExpanded ? 8 : 0 }}>
                  <Text style={styles.dashboardSectionTitle}>📋 Event Status</Text>
                  <Ionicons name={eventStatusExpanded ? "chevron-up" : "chevron-down"} size={18} color="#888" />
                </TouchableOpacity>
                {eventStatusExpanded && <View style={styles.dashboardCard}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 }}>
                    <Text style={{ color: "#888", fontSize: 13 }}>Current:</Text>
                    <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, backgroundColor: (event.eventStatus === "cancelled" ? "rgba(255,107,107,0.15)" : event.eventStatus === "postponed" ? "rgba(245,158,11,0.15)" : "rgba(76,175,80,0.15)") }}>
                      <Text style={{ fontSize: 12, fontWeight: "700", color: event.eventStatus === "cancelled" ? "#FF6B6B" : event.eventStatus === "postponed" ? "#F59E0B" : "#4CAF50" }}>
                        {(event.eventStatus || "scheduled").toUpperCase()}
                      </Text>
                    </View>
                  </View>
                  {event.eventStatus !== "cancelled" && event.eventStatus !== "postponed" && (
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <TouchableOpacity style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", backgroundColor: "#DC2626", paddingVertical: 10, borderRadius: 8, gap: 4 }} onPress={() => { setShowEventStatusModal(true); setPendingEventAction("cancelled"); setPendingEventDate("") }}>
                        <Ionicons name="close-circle-outline" size={18} color="#FFF" />
                        <Text style={{ color: "#FFF", fontWeight: "700", fontSize: 13 }}>Cancel Event</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", backgroundColor: "#F59E0B", paddingVertical: 10, borderRadius: 8, gap: 4 }} onPress={() => { setShowEventStatusModal(true); setPendingEventAction("postponed"); setPendingEventDate("") }}>
                        <Ionicons name="calendar-outline" size={18} color="#FFF" />
                        <Text style={{ color: "#FFF", fontWeight: "700", fontSize: 13 }}>Postpone Event</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>}
              </View>
            )}

            <View style={styles.dashboardSection}>
              <EventPricingSettings eventId={eventId} />
            </View>

            {/* Per-event payout policy — administrators only */}
            <View style={styles.dashboardSection}>
              <Text style={styles.dashboardSectionTitle}>⚙️ Payout Eligibility Policy</Text>
              <View style={styles.dashboardCard}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: "#FFF", fontSize: 14, fontWeight: "700" }}>Eligible after successful sale</Text>
                    <Text style={{ color: "#888", fontSize: 12, marginTop: 4, lineHeight: 17 }}>
                      {salePayoutEnabled
                        ? "New verified sales can be paid out before ticket scanning."
                        : "New tickets become eligible after a successful scan."}
                    </Text>
                  </View>
                  <View style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, backgroundColor: salePayoutEnabled ? "rgba(16,185,129,0.16)" : "rgba(148,163,184,0.14)" }}>
                    <Text style={{ color: salePayoutEnabled ? "#10B981" : "#94A3B8", fontSize: 11, fontWeight: "800" }}>
                      {payoutEligibilityLoading ? "LOADING" : salePayoutEnabled ? "ENABLED" : "SCAN-GATED"}
                    </Text>
                  </View>
                </View>
                <Text style={{ color: "#F59E0B", fontSize: 11, lineHeight: 16, marginTop: 12 }}>
                  This changes future completed sales only. It never sends a payout automatically and does not change existing ticket eligibility.
                </Text>
                {payoutEligibilityError ? (
                  <Text style={{ color: "#FCA5A5", fontSize: 12, lineHeight: 17, marginTop: 10 }}>
                    {payoutEligibilityError}
                  </Text>
                ) : null}
                {payoutEligibilityNotice ? (
                  <Text style={{ color: "#6EE7B7", fontSize: 12, lineHeight: 17, marginTop: 10 }}>
                    {payoutEligibilityNotice}
                  </Text>
                ) : null}
                <TouchableOpacity
                  style={[styles.withdrawBtn, { marginTop: 14, backgroundColor: salePayoutEnabled ? "#475569" : "#0F766E" }, (payoutEligibilityLoading || payoutEligibilityUpdating) && { opacity: 0.55 }]}
                  disabled={payoutEligibilityLoading || payoutEligibilityUpdating}
                  onPress={confirmSalePayoutEligibilityChange}
                >
                  {payoutEligibilityUpdating ? <ActivityIndicator size="small" color="#FFF" /> : <Ionicons name={salePayoutEnabled ? "pause-circle-outline" : "flash-outline"} size={20} color="#FFF" />}
                  <Text style={styles.withdrawBtnText}>{salePayoutEnabled ? "Use Scan-Gated Eligibility" : "Enable Sale-Time Eligibility"}</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Admin Revenue Summary */}
            <View style={styles.dashboardSection}>
              <Text style={styles.dashboardSectionTitle}>💰 Admin Revenue</Text>
              <View style={styles.dashboardCard}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 8 }}>
                  <Text style={{ color: "#888", fontSize: 13 }}>App Commission Collected</Text>
                  <Text style={{ color: "#FFF", fontSize: 14, fontWeight: "700" }}>{currency} {adminTotalAppCommission.toLocaleString()}</Text>
                </View>
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 8 }}>
                  <Text style={{ color: "#888", fontSize: 13 }}>Gateway Fees</Text>
                  <Text style={{ color: "#FF6B6B", fontSize: 14, fontWeight: "700" }}>- {currency} {adminTotalGatewayFees.toLocaleString()}</Text>
                </View>
                <View style={{ borderTopWidth: 1, borderTopColor: "#2a2a2a", paddingTop: 8, marginTop: 4 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                    <Text style={{ color: "#00D4FF", fontSize: 15, fontWeight: "700" }}>Net Revenue</Text>
                    <Text style={{ color: "#00D4FF", fontSize: 18, fontWeight: "800" }}>{currency} {adminNetRevenue.toLocaleString()}</Text>
                  </View>
                </View>
                {adminNetRevenue > 0 && (
                  <TouchableOpacity style={styles.withdrawBtn} disabled={currency !== "UGX"} onPress={() => { setAdminPhone(""); setAdminPhoneConfirm(""); setAdminOTPSent(false); setAdminOTPCode(""); setAdminOTPError(""); setShowAdminWithdrawModal(true) }}>
                    <Ionicons name="cash-outline" size={20} color="#FFF" />
                    <Text style={styles.withdrawBtnText}>Withdraw Net Revenue</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[styles.withdrawBtn, { backgroundColor: "#8B5CF6", marginTop: 10 }]}
                  onPress={handleDownloadEventReport}
                  disabled={reportDownloading}
                >
                  {reportDownloading ? (
                    <ActivityIndicator size="small" color="#FFF" />
                  ) : (
                    <Ionicons name="download-outline" size={20} color="#FFF" />
                  )}
                  <Text style={styles.withdrawBtnText}>Download Sales Report</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Admin Refund Management */}
            <View style={styles.dashboardSection}>
              <Text style={styles.dashboardSectionTitle}>↩️ Refund Requests</Text>
              <View style={styles.dashboardCard}>
                {refundsLoading ? (
                  <ActivityIndicator size="small" color="#F59E0B" />
                ) : eventRefunds.length === 0 ? (
                  <Text style={styles.noDataText}>No refund requests for this event</Text>
                ) : (
                  eventRefunds.slice(0, 10).map((ref, i) => {
                    const statusColors: Record<string, string> = { pending_admin_review: "#F59E0B", approved: "#3B82F6", rejected: "#EF4444", completed: "#10B981", needs_attention: "#F97316", failed: "#DC2626" }
                    return (
                      <View key={ref.id} style={{ paddingVertical: 10, borderBottomWidth: i < Math.min(eventRefunds.length, 10) - 1 ? 1 : 0, borderBottomColor: "#2a2a2a" }}>
                        <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 4 }}>
                          <Text style={{ color: "#FFF", fontSize: 12, fontFamily: "monospace" }}>{ref.request_reference}</Text>
                          <Text style={{ color: statusColors[ref.status] || "#888", fontSize: 11, fontWeight: "700" }}>{ref.status?.replace(/_/g, " ")}</Text>
                        </View>
                        <Text style={{ color: "#888", fontSize: 11 }}>{ref.reason_code?.replace(/_/g, " ")} · {currency} {Number(ref.requested_amount).toLocaleString()} · {ref.buyer_email}</Text>
                      </View>
                    )
                  })
                )}
              </View>
            </View>

            {/* Event Creator Payment Details (admin visibility) */}
            <View style={styles.dashboardSection}>
              <Text style={styles.dashboardSectionTitle}>Event Creator Payment Details</Text>
              <View style={styles.dashboardCard}>
                {eventCreatorPaymentDetails ? (
                  <View>
                    {eventCreatorPaymentDetails.mobileMoney && <><Text style={styles.dashboardLabel}>Mobile Money</Text><Text style={{ color: "#FFF" }}>{eventCreatorPaymentDetails.mobileMoney.provider?.toUpperCase()} - {eventCreatorPaymentDetails.mobileMoney.phoneNumber}</Text></>}
                    {eventCreatorPaymentDetails.bankAccount && <><Text style={[styles.dashboardLabel, { marginTop: 8 }]}>Bank</Text><Text style={{ color: "#FFF" }}>{eventCreatorPaymentDetails.bankAccount.bankName} - {eventCreatorPaymentDetails.bankAccount.accountNumber}</Text></>}
                  </View>
                ) : <Text style={styles.noDataText}>No details</Text>}
              </View>
            </View>
          </>
        )}
      </ScrollView>

      {/* Photo Verification Modal */}
      <Modal visible={showPhotoVerification} transparent animationType="fade" onRequestClose={() => setShowPhotoVerification(false)}>
        <View style={styles.overlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Photo Verification</Text>
            <Text style={styles.modalSub}>Does this person match the photo?</Text>
            <View style={styles.photoWrap}>
              {buyerPhotoUrl ? <Image source={{ uri: buyerPhotoUrl }} style={styles.photo} resizeMode="cover" /> : <View style={styles.photoPlace}><Ionicons name="person" size={60} color="#666" /></View>}
              <Text style={styles.nameText}>{buyerName}</Text>
            </View>
            <View style={styles.btnRow}>
              <TouchableOpacity style={styles.denyBtn} onPress={() => handlePhotoConfirm(false)}><Ionicons name="close-circle" size={24} color="#FFF" /><Text style={styles.btnText}>No</Text></TouchableOpacity>
              <TouchableOpacity style={styles.confirmBtn} onPress={() => handlePhotoConfirm(true)}><Ionicons name="checkmark-circle" size={24} color="#FFF" /><Text style={styles.btnText}>Yes</Text></TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Withdraw Modal */}
      {renderWithdrawModal()}

      {/* Event Status Change Modal */}
      <Modal visible={showEventStatusModal} transparent animationType="fade" onRequestClose={() => setShowEventStatusModal(false)}>
        <View style={styles.overlay}>
          <View style={[styles.modalBox, { maxWidth: 400 }]}>
            <Text style={styles.modalTitle}>{pendingEventAction === "cancelled" ? "Cancel Event" : "Postpone Event"}</Text>
            <Text style={[styles.modalSub, { marginBottom: 12 }]}>
              {pendingEventAction === "cancelled"
                ? "This will mark the event as cancelled. All ticket buyers will be eligible for refunds."
                : "Set a new date for this event. Existing tickets remain valid for the new date."}
            </Text>
            <Text style={{ color: "#F59E0B", fontSize: 16, fontWeight: "700", marginBottom: 16 }}>{event?.name}</Text>
            {pendingEventAction === "postponed" && (
              <TextInput
                style={[styles.input, { marginBottom: 16 }]}
                value={pendingEventDate}
                onChangeText={setPendingEventDate}
                placeholder="New date (YYYY-MM-DD)"
                placeholderTextColor="#666"
              />
            )}
            <View style={{ flexDirection: "row", gap: 12 }}>
              <TouchableOpacity style={{ flex: 1, padding: 14, borderRadius: 10, backgroundColor: "#222", alignItems: "center" }} onPress={() => setShowEventStatusModal(false)}>
                <Text style={{ color: "#888", fontWeight: "600" }}>Go Back</Text>
              </TouchableOpacity>
              <TouchableOpacity style={{ flex: 1, padding: 14, borderRadius: 10, backgroundColor: pendingEventAction === "cancelled" ? "#DC2626" : "#F59E0B", alignItems: "center" }} onPress={confirmEventStatusChange} disabled={eventStatusUpdating}>
                {eventStatusUpdating ? <ActivityIndicator size="small" color="#FFF" /> : <Text style={{ color: "#FFF", fontWeight: "700" }}>{pendingEventAction === "cancelled" ? "Confirm Cancellation" : "Confirm Postponement"}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Sale-time payout eligibility confirmation. Native Alert is not reliable on web/PWA. */}
      <Modal
        visible={showPayoutEligibilityConfirm}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setShowPayoutEligibilityConfirm(false)
          setPendingSalePayoutEnabled(null)
        }}
      >
        <View style={styles.overlay}>
          <View style={[styles.modalBox, { maxWidth: 430, alignItems: "stretch" }]}>
            <View style={{ alignItems: "center", marginBottom: 12 }}>
              <Ionicons
                name={pendingSalePayoutEnabled ? "flash-outline" : "scan-outline"}
                size={32}
                color={pendingSalePayoutEnabled ? "#2DD4BF" : "#94A3B8"}
              />
            </View>
            <Text style={[styles.modalTitle, { textAlign: "center", marginBottom: 10 }]}>
              {pendingSalePayoutEnabled ? "Enable Sale-Time Eligibility?" : "Use Scan-Gated Eligibility?"}
            </Text>
            <Text style={[styles.modalSub, { marginBottom: 12 }]}>
              {pendingSalePayoutEnabled
                ? "Future successfully paid tickets for this event will become eligible for payout without waiting to be scanned."
                : "Future ticket sales will require scanning before payout eligibility. Tickets already eligible will remain unchanged."}
            </Text>
            <Text style={{ color: "#FCD34D", fontSize: 12, textAlign: "center", lineHeight: 17, marginBottom: 20 }}>
              No payout is sent automatically. Organisers must still request and authorise payouts with their OTP.
            </Text>
            <View style={{ flexDirection: "row", gap: 12 }}>
              <TouchableOpacity
                style={{ flex: 1, padding: 14, borderRadius: 10, backgroundColor: "#222", alignItems: "center" }}
                onPress={() => {
                  setShowPayoutEligibilityConfirm(false)
                  setPendingSalePayoutEnabled(null)
                }}
              >
                <Text style={{ color: "#A3A3A3", fontWeight: "700" }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ flex: 1, padding: 14, borderRadius: 10, backgroundColor: pendingSalePayoutEnabled ? "#0F766E" : "#475569", alignItems: "center" }}
                onPress={() => {
                  const nextEnabled = pendingSalePayoutEnabled
                  setShowPayoutEligibilityConfirm(false)
                  setPendingSalePayoutEnabled(null)
                  if (typeof nextEnabled === "boolean") void updateSalePayoutEligibility(nextEnabled)
                }}
              >
                <Text style={{ color: "#FFF", fontWeight: "800" }}>{pendingSalePayoutEnabled ? "Enable" : "Use Scan-Gated"}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Admin Withdraw Modal */}
      <Modal visible={showAdminWithdrawModal} transparent animationType="slide" onRequestClose={() => setShowAdminWithdrawModal(false)}>
        <View style={styles.tokenModalOverlay}>
          <View style={styles.tokenModalContainer}>
            <View style={styles.tokenModalHeader}>
              <Text style={styles.tokenModalTitle}>💰 Withdraw Admin Revenue</Text>
              <TouchableOpacity onPress={() => { setShowAdminWithdrawModal(false); setAdminOTPSent(false); setAdminOTPCode("") }}>
                <Ionicons name="close-circle" size={28} color="#888" />
              </TouchableOpacity>
            </View>
            <ScrollView style={{ padding: 20 }}>
              <Text style={{ color: "#888", fontSize: 13, marginBottom: 4 }}>Net Revenue</Text>
              <Text style={{ color: "#00D4FF", fontSize: 28, fontWeight: "800", marginBottom: 4 }}>{currency} {adminNetRevenue.toLocaleString()}</Text>
              <Text style={{ color: "#666", fontSize: 12, marginBottom: 20 }}>Withdraw fee: {currency} {adminWithdrawFee.toLocaleString()} · You receive: {currency} {adminNetAfterFee.toLocaleString()}</Text>

              <Text style={{ color: "#FFF", fontSize: 14, fontWeight: "600", marginBottom: 8 }}>Mobile Money Number</Text>
              <TextInput style={styles.staffInput} value={adminPhone} onChangeText={setAdminPhone} placeholder="e.g. 0772123456" placeholderTextColor="#555" keyboardType="phone-pad" />
              <TextInput style={[styles.staffInput, { marginTop: 8 }]} value={adminPhoneConfirm} onChangeText={setAdminPhoneConfirm} placeholder="Confirm number" placeholderTextColor="#555" keyboardType="phone-pad" />

              {!adminOTPSent ? (
                <TouchableOpacity style={[styles.withdrawBtn, { marginTop: 16 }, (!adminPhone || !adminPhoneConfirm || adminOTPLoading) && { opacity: 0.4 }]} onPress={handleAdminSendOtp} disabled={!adminPhone || !adminPhoneConfirm || adminOTPLoading}>
                  {adminOTPLoading ? <ActivityIndicator color="#FFF" /> : <><Ionicons name="lock-closed-outline" size={20} color="#FFF" /><Text style={styles.withdrawBtnText}>Send Verification Code</Text></>}
                </TouchableOpacity>
              ) : (
                <>
                  <Text style={{ color: "#FFF", fontSize: 14, fontWeight: "600", marginTop: 16, marginBottom: 8 }}>Enter Code Sent to Email</Text>
                  <TextInput style={styles.staffInput} value={adminOTPCode} onChangeText={setAdminOTPCode} placeholder="Enter code" placeholderTextColor="#555" keyboardType="number-pad" maxLength={6} />
                  {adminOTPError ? <Text style={{ color: "#FF6B6B", fontSize: 12, marginTop: 4 }}>{adminOTPError}</Text> : null}
                  <TouchableOpacity style={[styles.withdrawBtn, { marginTop: 16 }, (!adminOTPCode || adminOTPLoading) && { opacity: 0.4 }]} onPress={handleAdminConfirmPayout} disabled={!adminOTPCode || adminOTPLoading}>
                    {adminWithdrawLoading ? <ActivityIndicator color="#FFF" /> : <><Ionicons name="cash-outline" size={20} color="#FFF" /><Text style={styles.withdrawBtnText}>Confirm Withdrawal</Text></>}
                  </TouchableOpacity>
                </>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Staff Token Modal */}
      <Modal visible={showTokenModal} transparent animationType="slide" onRequestClose={() => setShowTokenModal(false)}>
        <View style={styles.tokenModalOverlay}>
          <View style={styles.tokenModalContainer}>
            <View style={styles.tokenModalHeader}>
              <Text style={styles.tokenModalTitle}>🔐 Generate Staff Link</Text>
              <TouchableOpacity onPress={() => setShowTokenModal(false)}>
                <Ionicons name="close-circle" size={28} color="#888" />
              </TouchableOpacity>
            </View>
            <View style={styles.tokenModalBody}>
              <Text style={styles.staffInputLabel}>Label (optional)</Text>
              <TextInput
                style={styles.staffInput}
                placeholder="e.g. Main Entrance Scanner"
                placeholderTextColor="#888"
                value={newTokenLabel}
                onChangeText={setNewTokenLabel}
              />
              <Text style={styles.staffHelperText}>Maximum 15 active links per event. Links expire in 24 hours.</Text>
              <TouchableOpacity
                style={[styles.staffGenerateBtn, tokenLoading && styles.staffGenerateBtnDisabled]}
                onPress={handleGenerateToken}
                disabled={tokenLoading}
              >
                {tokenLoading ? (
                  <ActivityIndicator color="#000" />
                ) : (
                  <Text style={styles.staffGenerateBtnText}>Generate Link</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <ValidationDialog
        visible={paymentValidationVisible}
        title="Missing Information"
        missingFields={paymentValidationErrors}
        onDismiss={() => setPaymentValidationVisible(false)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  dashboardContainer: { flex: 1, backgroundColor: "#000000" },
  dashboardHeader: { flexDirection: "row", alignItems: "center", padding: 16, paddingTop: 48 },
  dashboardTitle: { color: "#FFF", fontSize: 24, fontWeight: "bold" },
  dashboardContent: { flex: 1, paddingBottom: 80 },
  loadingContainer: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#000" },
  loadingText: { color: "#FFF", fontSize: 16, marginTop: 12 },
  dashboardTabs: { flexDirection: "row", margin: 16 },
  dashboardTab: { flex: 1, paddingVertical: 10, marginHorizontal: 4, borderRadius: 8, backgroundColor: "#2a2a2a", alignItems: "center" },
  dashboardTabActive: { backgroundColor: "#00D4FF" },
  dashboardTabText: { color: "#888", fontSize: 14, fontWeight: "600" },
  dashboardTabTextActive: { color: "#FFF" },
  dashboardSection: { marginBottom: 16, marginHorizontal: 16 },
  dashboardSectionTitle: { color: "#FFF", fontSize: 18, fontWeight: "bold", marginBottom: 12 },
  dashboardCard: { backgroundColor: "#1a1a1a", borderRadius: 12, padding: 16 },
  dashboardRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  dashboardLabel: { color: "#888", fontSize: 14, marginBottom: 8 },
  statsRow: { flexDirection: "row", gap: 12 },
  statCard: { flex: 1, backgroundColor: "#1a1a1a", padding: 16, borderRadius: 12, alignItems: "center" },
  statValue: { color: "#FFF", fontSize: 32, fontWeight: "bold", marginTop: 8 },
  statLabel: { color: "#888", fontSize: 12, marginTop: 4 },
  salesTable: { backgroundColor: "#1a1a1a", borderRadius: 12, padding: 12 },
  salesTableHeader: { flexDirection: "row", paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: "#333" },
  salesTableHeaderText: { color: "#888", fontSize: 12, fontWeight: "bold", textTransform: "uppercase" },
  salesTableRow: { flexDirection: "row", paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: "#2a2a2a" },
  salesTableCellText: { color: "#FFF", fontSize: 13 },
  salesTableCountText: { color: "#FFF", fontSize: 14, fontWeight: "bold" },
  salesTableRevenueText: { color: "#00D4FF", fontSize: 11, marginTop: 2 },
  salesTableSummary: { flexDirection: "row", paddingTop: 12, borderTopWidth: 2, borderTopColor: "#00D4FF" },
  salesTableSummaryText: { color: "#00D4FF", fontSize: 13, fontWeight: "bold" },
  salesTableSummaryCount: { color: "#00D4FF", fontSize: 14, fontWeight: "bold" },
  noDataText: { color: "#888", fontSize: 14, textAlign: "center", paddingVertical: 20 },
  scanLogItem: { flexDirection: "row", alignItems: "center", paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: "#2a2a2a" },
  scanLogTicketRef: { color: "#FFF", fontSize: 13, fontWeight: "600" },
  scanLogName: { color: "#AAA", fontSize: 12, marginTop: 1 },
  scanLogDetail: { color: "#888", fontSize: 11, marginTop: 1 },
  scanLogTime: { color: "#666", fontSize: 11 },
  scanLogStatus: { fontSize: 11, fontWeight: "bold", marginTop: 2 },
  scanLogInvalidReason: { color: "#FF4444", fontSize: 12, fontWeight: "700", marginTop: 4, textTransform: "capitalize" },
  scanLogValid: { color: "#4CAF50" }, scanLogInvalid: { color: "#FF6B6B" },
  eligibleCard: { backgroundColor: "#1a1a1a", borderRadius: 12, padding: 16, borderWidth: 1, borderColor: "rgba(0,212,255,0.2)" },
  eligibleRow: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 8 },
  eligibleLabel: { color: "#888", fontSize: 13 },
  eligibleAmount: { color: "#4CAF50", fontSize: 22, fontWeight: "bold" },
  eligibleDesc: { color: "#666", fontSize: 12, marginBottom: 16 },
  withdrawBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", backgroundColor: "#2196F3", paddingVertical: 14, borderRadius: 8, gap: 8 },
  withdrawBtnText: { color: "#FFF", fontSize: 16, fontWeight: "bold" },
  payoutItem: { flexDirection: "row", alignItems: "center", paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: "#2a2a2a" },
  payoutDate: { color: "#888", fontSize: 12, flex: 1 },
  payoutAmount: { color: "#FFF", fontSize: 14, fontWeight: "bold", flex: 1, textAlign: "center" },
  payoutStatus: { fontSize: 12, fontWeight: "bold", width: 80, textAlign: "right" },
  payoutCompleted: { color: "#4CAF50" }, payoutPending: { color: "#FF9800" },
  inputContainer: { flexDirection: "row", gap: 10, marginBottom: 12 },
  providerButton: { flex: 1, padding: 12, alignItems: "center", backgroundColor: "#333", borderRadius: 8, borderWidth: 1, borderColor: "transparent" },
  providerButtonActive: { backgroundColor: "#2196F3", borderColor: "#2196F3" },
  providerButtonText: { color: "#FFF", fontWeight: "600" },
  input: { backgroundColor: "#333", color: "#FFF", padding: 12, borderRadius: 8, marginBottom: 12, fontSize: 14 },
  buttonRow: { flexDirection: "row", gap: 10, marginTop: 8 },
  actionButtonSmall: { flex: 1, padding: 12, borderRadius: 8, alignItems: "center" },
  actionButtonSmallText: { color: "#FFF", fontWeight: "600" },
  scannerButton: { backgroundColor: "#1a1a1a", borderRadius: 12, padding: 24, alignItems: "center", borderWidth: 2, borderColor: "#00D4FF", borderStyle: "dashed" },
  scannerButtonTitle: { color: "#00D4FF", fontSize: 18, fontWeight: "bold", marginTop: 12 },
  scannerButtonText: { color: "#888", fontSize: 14, marginTop: 4 },
  scannerButtonArrow: { position: "absolute", right: 16, top: "50%", marginTop: -12 },
  eventPromotionCard: { backgroundColor: "#1a1a1a", borderRadius: 12, padding: 16, borderWidth: 1, borderColor: "rgba(0,212,255,0.26)", alignItems: "center" },
  eventPromotionPlaceholder: { minHeight: 138, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  eventPromotionDescription: { color: "#9BA7B7", fontSize: 13, lineHeight: 19, textAlign: "center", marginTop: 10 },
  eventPromotionQr: { width: 178, height: 178, borderRadius: 8, backgroundColor: "#FFF", marginBottom: 14 },
  eventPromotionGenerateButton: { width: "100%", minHeight: 44, flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center", backgroundColor: "#00D4FF", borderRadius: 8, paddingHorizontal: 12 },
  eventPromotionGenerateText: { color: "#001018", fontSize: 14, fontWeight: "800" },
  eventPromotionLinkButton: { width: "100%", minHeight: 42, flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(0,212,255,0.5)", borderRadius: 8, marginTop: 10, paddingHorizontal: 12 },
  eventPromotionLinkText: { color: "#00D4FF", fontSize: 14, fontWeight: "700" },
  eventPromotionCopiedNotice: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 },
  eventPromotionCopiedText: { color: "#55E6A5", fontSize: 13, fontWeight: "700" },
  eventPromotionDownloadRow: { width: "100%", flexDirection: "row", gap: 10, marginTop: 10 },
  eventPromotionDownloadButton: { flex: 1, minHeight: 42, flexDirection: "row", gap: 7, alignItems: "center", justifyContent: "center", backgroundColor: "#273449", borderRadius: 8, paddingHorizontal: 10 },
  eventPromotionDownloadText: { color: "#FFF", fontSize: 13, fontWeight: "800" },
  eventPromotionButtonDisabled: { opacity: 0.45 },
  paymentDetailRow: { marginBottom: 4 },
  paymentDetailText: { color: "#FFF", fontSize: 14 },
  paymentDetailSubtext: { color: "#888", fontSize: 12, marginTop: 2 },
  editButton: { marginTop: 12, padding: 10, backgroundColor: "#2a2a2a", borderRadius: 8, alignItems: "center" },
  editButtonText: { color: "#00D4FF", fontSize: 14, fontWeight: "600" },

  // -- Withdraw Modal --
  modalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.85)", justifyContent: "flex-end" },
  modalOverlayDesktop: { justifyContent: "center", alignItems: "center", padding: 24 },
  modalContainer: { backgroundColor: "#111", borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, maxHeight: 800 },
  modalContainerDesktop: { width: "94%", maxWidth: 760, height: "92%", maxHeight: "92%", alignSelf: "center", borderRadius: 24, padding: 24, overflow: "hidden" },
  modalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 16 },
  modalTitle: { color: "#FFF", fontSize: 20, fontWeight: "bold" },
  modalBody: { maxHeight: 750 },
  modalBodyDesktop: { flex: 1, maxHeight: undefined },
  sliderSection: { marginBottom: 0 },
  phoneSection: { marginTop: 4, marginBottom: 80 },
  phoneSectionDesktop: { marginBottom: 16 },
  phoneLabel: { color: "#FFF", fontSize: 15, fontWeight: "600", marginBottom: 8 },
  phoneRow: { marginBottom: 8 },
  phoneInput: { backgroundColor: "#1a1a1a", color: "#FFF", padding: 14, borderRadius: 10, fontSize: 16, borderWidth: 1, borderColor: "#333" },
  inputError: { borderColor: "#FF4444", borderWidth: 1.5 },
  providerRow: { flexDirection: "row", gap: 12 },
  providerChip: { flex: 1, padding: 12, alignItems: "center", backgroundColor: "#1a1a1a", borderRadius: 10, borderWidth: 1, borderColor: "#333" },
  providerChipActive: { borderColor: "#00D4FF", backgroundColor: "rgba(0,212,255,0.1)" },
  providerChipText: { color: "#888", fontWeight: "600" },
  providerChipTextActive: { color: "#00D4FF" },
  summaryBar: { flexDirection: "row", alignItems: "center", paddingTop: 12, borderTopWidth: 1, borderTopColor: "#222", position: "absolute", bottom: 0, left: 0, right: 0, backgroundColor: "#111", padding: 16, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  summaryBarDesktop: { position: "relative", left: undefined, right: undefined, bottom: undefined, marginHorizontal: -24, marginBottom: -24, paddingHorizontal: 24, borderRadius: 0 },
  summaryLeft: { flex: 1 },
  summaryCenter: { flex: 1, alignItems: "center" },
  summaryLabel: { color: "#666", fontSize: 11 },
  summaryCount: { color: "#FFF", fontSize: 16, fontWeight: "bold" },
  summaryAmount: { color: "#4CAF50", fontSize: 16, fontWeight: "bold" },
  feeRight: { flex: 1, alignItems: "flex-end", marginRight: 12 },
  feeLabel: { color: "#888", fontSize: 10 },
  feeAmount: { color: "#FF6B6B", fontSize: 12, fontWeight: "bold" },
  netLabel: { color: "#888", fontSize: 10, marginTop: 2 },
  netAmount: { color: "#4CAF50", fontSize: 12, fontWeight: "bold" },
  payoutActionBtn: { backgroundColor: "#2196F3", flexDirection: "row", alignItems: "center", paddingVertical: 12, paddingHorizontal: 20, borderRadius: 10, gap: 6 },
  payoutActionBtnDisabled: { backgroundColor: "#444" },
  payoutTabRow: { flexDirection: "row", gap: 8, marginBottom: 16 },
  payoutTab: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 10, borderRadius: 8, backgroundColor: "#1a1a1a", borderWidth: 1, borderColor: "#333" },
  payoutTabActive: { backgroundColor: "rgba(0,212,255,0.1)", borderColor: "#00D4FF" },
  payoutTabText: { color: "#666", fontSize: 13, fontWeight: "600" },
  payoutTabTextActive: { color: "#00D4FF" },
  payoutActionText: { color: "#FFF", fontWeight: "bold", fontSize: 14 },
  sendOtpBtn: { backgroundColor: "#00D4FF", paddingVertical: 12, paddingHorizontal: 20, borderRadius: 10, alignItems: "center", marginTop: 8 },
  sendOtpBtnDisabled: { backgroundColor: "#666" },
  sendOtpBtnText: { color: "#000", fontWeight: "bold", fontSize: 14 },
  otpErrorText: { color: "#FF6B6B", fontSize: 12, marginTop: 8, textAlign: "center" },
  otpLabel: { color: "#FFF", fontSize: 14, fontWeight: "600", marginTop: 16, marginBottom: 8 },
  otpInput: { backgroundColor: "#1a1a1a", color: "#FFF", padding: 14, borderRadius: 10, fontSize: 16, textAlign: "center", letterSpacing: 8, width: 200 },
  resendText: { color: "#888", fontSize: 12, marginTop: 8, textAlign: "center" },
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.9)", justifyContent: "center", alignItems: "center", padding: 20 },
  modalBox: { backgroundColor: "#1a1a1a", borderRadius: 16, padding: 24, width: "100%", maxWidth: 400, alignItems: "center" },
  modalSub: { color: "#888", fontSize: 14, textAlign: "center", marginBottom: 20 },
  photoWrap: { alignItems: "center", marginBottom: 20 },
  photo: { width: 180, height: 180, borderRadius: 90, borderWidth: 3, borderColor: "#00D4FF", marginBottom: 12 },
  photoPlace: { width: 180, height: 180, borderRadius: 90, backgroundColor: "#333", alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: "#666", marginBottom: 12 },
  nameText: { color: "#FFF", fontSize: 18, fontWeight: "bold", marginBottom: 4 },
  btnRow: { flexDirection: "row", gap: 16, marginBottom: 16 },
  denyBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", backgroundColor: "#FF4444", paddingVertical: 14, borderRadius: 8 },
  confirmBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", backgroundColor: "#4CAF50", paddingVertical: 14, borderRadius: 8 },
  btnText: { color: "#FFF", fontSize: 16, fontWeight: "bold", marginLeft: 8 },

  // -- Staff Token --
  tokenItem: { flexDirection: "row", alignItems: "center", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "#2a2a2a" },
  tokenLabel: { color: "#FFF", fontSize: 15, fontWeight: "500" },
  tokenExpiry: { color: "#888", fontSize: 12, marginTop: 2 },
  tokenModalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.85)", justifyContent: "flex-end" },
  tokenModalContainer: { backgroundColor: "#111", borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, maxHeight: 800 },
  tokenModalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 16 },
  tokenModalTitle: { color: "#FFF", fontSize: 20, fontWeight: "bold" },
  tokenModalBody: { maxHeight: 750, paddingHorizontal: 0 },
  staffInputLabel: { color: "#FFF", fontSize: 14, fontWeight: "600", marginBottom: 8 },
  staffInput: { backgroundColor: "#1a1a1a", color: "#FFF", padding: 14, borderRadius: 10, fontSize: 16, borderWidth: 1, borderColor: "#333", marginBottom: 16 },
  staffHelperText: { color: "#666", fontSize: 12, textAlign: "center", marginBottom: 16 },
  staffGenerateBtn: { backgroundColor: "#00D4FF", paddingVertical: 14, paddingHorizontal: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  staffGenerateBtnDisabled: { backgroundColor: "#666" },
  staffGenerateBtnText: { color: "#000", fontWeight: "bold", fontSize: 16 },
  desktopDashboardLayout: {
    flexDirection: "row",
    gap: 16,
    paddingHorizontal: 16,
    paddingVertical: 8,
    alignItems: "flex-start",
  },
  desktopLeftColumn: {
    flex: 2,
    minWidth: 0,
  },
  desktopRightColumn: {
    flex: 1,
    minWidth: 280,
    maxWidth: 380,
  },
})

export default OrganiserDashboardScreen
