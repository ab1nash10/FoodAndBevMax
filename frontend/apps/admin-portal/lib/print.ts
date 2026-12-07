export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '"': '&quot;', '&': '&amp;', "'": '&#39;', '<': '&lt;', '>': '&gt;' })[char]!,
  );
}

/**
 * Black only, nothing lighter than #333: thermal heads print no grey, and laser greys fade on
 * copies. Bold and size carry the hierarchy instead of colour.
 */
const baseCss = `
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0 auto; color: #000; background: #fff; font-family: "Segoe UI", Arial, "Helvetica Neue", sans-serif; font-variant-numeric: tabular-nums; }
h1, h2, p { margin: 0; }
table { width: 100%; border-collapse: collapse; }
td, th { vertical-align: top; text-align: left; font-weight: inherit; }
.c { text-align: center; } .b { font-weight: 700; }
.num { text-align: right; white-space: nowrap; }
.mono { font-family: Consolas, "Cascadia Mono", Menlo, monospace; }
hr { border: 0; border-top: 1px dashed #000; margin: 7px 0; }
`;

/*
 * A receipt roll, as thermal POS printers take it. The printer's own paper sets the page (its driver
 * says 80 or 72 mm for an 80 mm roll, 58 or 48 mm for a 58 mm one); no page margin, so nothing is
 * left to Chrome's headers and footers. The slip is centred in the width the head prints: 72 mm on
 * 80 mm paper, 48 mm on 58 mm paper (576 and 384 dots at 203 dpi), so nothing falls in the strip
 * the head cannot reach. On A4 or a PDF it is the 80 mm slip, top centre, clear of the edge.
 */
const receiptCss = `
@page { margin: 0; }
/* Typewriter face, as a thermal POS prints. */
body { width: 100%; max-width: 72mm; padding: 1mm 0.5mm 4mm; font-family: Consolas, "Cascadia Mono", "Courier New", monospace; font-size: 12px; line-height: 1.35; }
@media (min-width: 100mm) { body { padding-top: 10mm; } }
/* A line, a total or a fact never splits across two pages of the roll. */
tr, .facts div, .kot-line, .kot-note { break-inside: avoid; }
.title { font-size: 15px; font-weight: 800; letter-spacing: 0.06em; text-align: center; }
.tag { display: inline-block; border: 1.5px solid #000; border-radius: 3px; padding: 1px 8px; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; }
.issuer { margin-top: 4px; font-size: 11px; text-align: center; }
.brand { display: block; margin-top: 3px; font-size: 14px; font-weight: 800; }
.qr { margin-bottom: 6px; text-align: center; }
.qr img { display: block; width: 42mm; height: 42mm; margin: 0 auto 2px; }
.ids { margin-top: 2px; font-size: 13px; font-weight: 700; line-height: 1.4; }
.facts div { padding: 1px 0; font-size: 11.5px; overflow-wrap: anywhere; }
/* Columns as wide as their content: amounts and codes never wrap, the item name takes the rest. */
.items { font-size: 11px; }
.items thead tr { border-bottom: 1px solid #000; }
.items th { padding: 0 4px 3px 0; font-size: 10px; font-weight: 800; white-space: nowrap; }
.items td { padding: 3px 4px 0 0; overflow-wrap: anywhere; }
.items th:last-child, .items td:last-child { padding-right: 0; }
.items :is(th, td):first-child, .items .code { white-space: nowrap; }
.items .name { font-weight: 600; }
.items small { display: block; font-size: 10px; font-style: italic; font-weight: 400; }
.totals td { padding: 1.5px 0; }
.totals .tax td { padding-left: 8px; font-size: 11.5px; }
.totals .sep td { padding: 0; border-top: 1px dashed #000; height: 5px; }
.grand td { padding: 5px 0 4px; border-top: 2px solid #000; border-bottom: 2px solid #000; font-size: 17px; font-weight: 800; }
.footer { margin-top: 8px; font-size: 11px; text-align: center; }
.fine { margin-top: 5px; font-size: 9.5px; line-height: 1.3; text-align: center; }
.order-no { margin: 4px 0 6px; padding: 4px 0 6px; border: 2.5px solid #000; border-radius: 6px; text-align: center; }
.order-no span { display: block; font-size: 12px; font-weight: 700; }
.order-no strong { display: block; font-size: 44px; font-weight: 900; line-height: 1.05; letter-spacing: 0.02em; }
.service { margin: 0 0 6px; padding: 3px 0; border: 2px solid #000; font-size: 18px; font-weight: 900; text-align: center; }
.kot-line { display: flex; gap: 8px; padding: 4px 0; border-bottom: 1px dotted #000; font-size: 14px; font-weight: 700; }
.kot-line .qty { flex: none; min-width: 12mm; font-size: 20px; font-weight: 900; line-height: 1; }
.kot-line .note { display: block; margin-top: 1px; font-size: 12.5px; font-weight: 800; }
.kot-note { margin-top: 6px; padding: 4px 6px; border: 2px solid #000; font-size: 13px; font-weight: 800; }
/*
 * A 58 mm roll: 48 mm of print, about 30 characters a line. Each invoice line takes two rows, as
 * 58 mm POS receipts print it: the item and quantity across, then HSN, rate and price beneath.
 */
@media (max-width: 65mm) {
  body { max-width: 48mm; font-size: 11px; }
  .title { font-size: 14px; }
  .brand { font-size: 13px; }
  .ids { font-size: 12px; }
  .facts div { font-size: 11px; }
  .qr img { width: 40mm; height: 40mm; }
  /* One grid for the whole table, so HSN, rate and price line up down the slip. The rate gives
     way first: a lakh-rupee rate wraps rather than print over its neighbours. */
  .invoice-lines { display: grid; grid-template-columns: auto auto minmax(0, 1fr) auto; font-size: 10px; }
  .invoice-lines thead, .invoice-lines tbody, .invoice-lines tr { display: contents; }
  .invoice-lines th, .invoice-lines td { padding: 0 0 0 1mm; }
  .invoice-lines th:first-child, .invoice-lines td:first-child { padding-left: 0; }
  .invoice-lines td:nth-child(-n+2) { padding-top: 4px; }
  .invoice-lines :is(th, td):nth-child(2) { grid-column: 2 / -1; }
  .invoice-lines :is(th, td):nth-child(3) { grid-column: 2; }
  .invoice-lines th:first-child { grid-row: span 2; }
  .invoice-lines th:not(:nth-child(2)) { padding-bottom: 3px; border-bottom: 1px solid #000; }
  .invoice-lines td:nth-child(4) { white-space: normal; overflow-wrap: anywhere; }
  .grand td { font-size: 15px; }
  .order-no strong { font-size: 40px; }
  .service { font-size: 16px; }
  .kot-line { font-size: 13px; }
}
`;

/** A slip's look for a page that is the slip itself: the QR guest's invoice on their phone. */
export const receiptStyles = baseCss + receiptCss;

/** The whole printable document: one look for every slip and sheet the portal prints. */
export function printDocument(title: string, body: string, pageCss = receiptCss): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>${baseCss}${pageCss}</style></head><body>${body}</body></html>`;
}

/** Prints through a hidden frame, so the page keeps its screen and the printer gets the paper. */
export function printHtml(title: string, body: string, pageCss = receiptCss) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument;

  if (!doc || !frame.contentWindow) {
    frame.remove();
    return;
  }

  doc.open();
  doc.write(printDocument(title, body, pageCss));
  doc.close();
  frame.contentWindow.focus();
  frame.contentWindow.print();
  window.setTimeout(() => frame.remove(), 60_000);
}
