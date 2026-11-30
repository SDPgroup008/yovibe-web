const FUNCTIONS_BASE_URL =
  process.env.EXPO_PUBLIC_FUNCTIONS_BASE_URL ||
  process.env.NEXT_PUBLIC_FUNCTIONS_BASE_URL ||
  process.env.EXPO_PUBLIC_SITE_URL ||
  process.env.NEXT_PUBLIC_SITE_URL || ""

function url(name: string) {
  const base = FUNCTIONS_BASE_URL.replace(/\/$/, "")
  return base ? `${base}/.netlify/functions/${name}` : `/.netlify/functions/${name}`
}

export type CheckoutQuote = {
  listedTicketAmount: number
  ticketAmount: number
  lateFee: number
  customerServiceFee: number
  totalCharge: number
  serviceFeeEnabled: boolean
  commissionPercent: number
}

export async function getCheckoutQuote(eventSlug: string, ticketType: string, quantity: number): Promise<CheckoutQuote> {
  const response = await fetch(url("checkout-quote"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ eventSlug, ticketType, quantity }),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error || "Could not confirm checkout pricing")
  return {
    ...body,
    listedTicketAmount: Number(body.listedTicketAmount),
    ticketAmount: Number(body.ticketAmount),
    lateFee: Number(body.lateFee),
    customerServiceFee: Number(body.customerServiceFee),
    totalCharge: Number(body.totalCharge),
    commissionPercent: Number(body.commissionPercent),
  }
}
