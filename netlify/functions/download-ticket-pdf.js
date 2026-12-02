const { renderTicketPdf } = require("../shared/ticketPdfArtwork");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers: { Allow: "POST" }, body: "Method not allowed" };
  }

  try {
    const input = JSON.parse(event.body || "{}");
    console.info('[TicketPdf] request', { source: 'download', hasPoster: !!input.posterUrl, hasQr: !!input.qrCodeDataUrl });
    const required = ["eventName", "ticketType", "date", "time", "ticketRef", "qrCodeDataUrl"];
    const missing = required.filter((key) => !input[key]);
    if (missing.length) {
      return { statusCode: 400, body: JSON.stringify({ error: "Missing ticket fields", missing }) };
    }

    const bytes = await renderTicketPdf({ ...input, seatNumber: input.seatNumber, tableNumber: input.tableNumber });

    return {
      statusCode: 200,
      isBase64Encoded: true,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="ticket-${String(input.ticketRef).replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf"`,
        "Cache-Control": "no-store",
      },
      body: Buffer.from(bytes).toString("base64"),
    };
  } catch (error) {
    console.error("download-ticket-pdf: generation failed", error);
    return { statusCode: 500, body: JSON.stringify({ error: "Unable to generate ticket PDF" }) };
  }
};
