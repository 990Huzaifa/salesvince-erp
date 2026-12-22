import {
  escapeHtml,
  formatDocumentDate,
  formatPrintedAt,
  printThemeCssVars,
  resolvePrintThemeColors,
  toFiniteNumber,
  type BusinessPdfContext,
  type PrintThemeColors,
} from 'src/common/pdf';
import { getWarrantyPrintFields } from '../../utils/normalize-warranty';

type DeliveryNotePdfItem = {
  service?: { name?: string | null } | null;
  product?: { name?: string | null } | null;
  productFlavour?: { flavour?: { name?: string | null } | null } | null;
  uom?: { name?: string | null } | null;
  orderedQuantity: number;
  deliveredQuantity: number;
  warranty?: string | null;
};

type DeliveryNotePdfDocument = {
  deliveryNoteNumber: string;
  deliveryNoteDate: Date | string;
  saleOrder?: { orderNumber?: string | null } | null;
  customer?: {
    code?: string | null;
    name?: string | null;
    address?: string | null;
  } | null;
  status?: string;
  items: DeliveryNotePdfItem[];
};

const quantities = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
const quantity = (value: unknown) => quantities.format(toFiniteNumber(value));

const detailRow = (label: string, value?: string | null) =>
  `<div class="detail-row"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(value || '—')}</span></div>`;

export function buildDeliveryNotePdfHtml(
  note: DeliveryNotePdfDocument,
  company: Pick<BusinessPdfContext, 'name' | 'address' | 'phone'>,
  logoDataUri?: string | null,
  printedAt = new Date(),
  theme: PrintThemeColors = resolvePrintThemeColors(),
): string {
  const items = note.items ?? [];
  const companyName = company.name?.trim() || 'Company';
  const initials = companyName
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join('')
    .toUpperCase();
  const orderedTotal = items.reduce((sum, item) => sum + toFiniteNumber(item.orderedQuantity), 0);
  const deliveredTotal = items.reduce((sum, item) => sum + toFiniteNumber(item.deliveredQuantity), 0);
  const rows = items.map((item, index) => {
    const productName = item.service?.name || item.product?.name || '-';
    const flavour = item.productFlavour?.flavour?.name;
    const { warrantyText } = getWarrantyPrintFields(item.warranty);
    return `<tr>
      <td>${index + 1}</td>
      <td class="product">${escapeHtml(productName)}
        ${flavour ? `<span class="secondary">${escapeHtml(flavour)}</span>` : ''}
        ${warrantyText ? `<span class="secondary">${escapeHtml(warrantyText)}</span>` : ''}
      </td>
      <td>${escapeHtml(item.uom?.name || '-')}</td>
      <td>${quantity(item.orderedQuantity)}</td>
      <td class="delivered">${quantity(item.deliveredQuantity)}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="5">No items</td></tr>';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Delivery Note ${escapeHtml(note.deliveryNoteNumber)}</title>
  <style>
    :root { ${printThemeCssVars(theme)}; --foreground:#17182a; --muted:#667085; --border:#cfd8d4; }
    @page { size:A4 portrait; margin:10mm; }
    * { box-sizing:border-box; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    html, body { margin:0; padding:0; background:#fff; color:var(--foreground); font-family:Arial,sans-serif; }
    main { width:190mm; margin:0 auto; font-size:11px; line-height:1.45; }
    header { display:flex; justify-content:space-between; align-items:flex-end; gap:16px; padding-bottom:10px; margin-bottom:14px; border-bottom:3px solid var(--primary); break-inside:avoid; }
    h1 { margin:0; font-size:56px; line-height:1; font-weight:300; }
    .document-meta { margin-top:10px; font-size:12px; }
    .company { width:34%; min-width:130px; text-align:center; color:var(--muted); overflow-wrap:anywhere; }
    .company > strong { display:block; margin-top:4px; font-size:13px; color:var(--foreground); }
    .logo { width:76px; height:76px; display:grid; place-items:center; margin:0 auto; }
    .logo img { width:100%; height:100%; object-fit:contain; }
    .logo span { font-size:44px; font-weight:700; color:var(--primary); }
    .details { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:14px; break-inside:avoid; }
    h2 { margin:0 0 8px; padding:4px 10px; background:var(--primary); color:var(--primary-text); font-size:14px; }
    .detail-row { display:grid; grid-template-columns:86px minmax(0,1fr); font-size:12px; line-height:1.8; }
    .detail-row span { min-width:0; border-bottom:1px solid var(--border); overflow-wrap:anywhere; }
    table { width:100%; border-collapse:collapse; table-layout:fixed; font-size:11px; }
    thead { display:table-header-group; background:var(--primary); color:var(--primary-text); }
    th { padding:8px 6px; border:1px solid var(--primary); text-align:center; }
    td { padding:6px; height:24px; line-height:1.25; border:1px solid var(--border); text-align:center; overflow-wrap:anywhere; vertical-align:middle; }
    tr { break-inside:avoid; page-break-inside:avoid; }
    tbody tr:nth-child(odd) { background:var(--row-a); }
    tbody tr:nth-child(even) { background:var(--row-b); }
    .product { text-align:left; }
    .secondary { display:block; margin-top:2px; color:var(--muted); font-size:10px; }
    .delivered { font-weight:700; }
    tfoot { display:table-row-group; background:#f7f8fb; font-weight:700; }
    tfoot .delivered { color:var(--primary); }
    footer { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:24px; margin-top:44px; text-align:center; color:var(--muted); font-size:11px; break-inside:avoid; }
    footer div { border-top:1px solid var(--border); padding-top:6px; }
  </style>
</head>
<body><main>
  <header>
    <div>
      <h1>Delivery Note</h1>
      <div class="document-meta">
        <div><strong>Delivery Note No.</strong> ${escapeHtml(note.deliveryNoteNumber)}</div>
        <div><strong>Printed On:</strong> ${escapeHtml(formatPrintedAt(printedAt))}</div>
      </div>
    </div>
    <div class="company">
      <div class="logo">${logoDataUri ? `<img src="${escapeHtml(logoDataUri)}" alt="Company logo" />` : `<span>${escapeHtml(initials)}</span>`}</div>
      <strong>${escapeHtml(companyName)}</strong>
      ${company.phone ? `<div>Mobile No: ${escapeHtml(company.phone)}</div>` : ''}
      ${company.address ? `<div>${escapeHtml(company.address)}</div>` : ''}
    </div>
  </header>
  <section class="details">
    <div>
      <h2>Customer</h2>
      ${detailRow('Code', note.customer?.code)}
      ${detailRow('Name', note.customer?.name)}
      ${note.customer?.address ? detailRow('Address', note.customer.address) : ''}
    </div>
    <div>
      <h2>Delivery Details</h2>
      ${detailRow('Date', formatDocumentDate(note.deliveryNoteDate))}
      ${detailRow('Sale Order', note.saleOrder?.orderNumber)}
      ${note.status ? detailRow('Status', note.status) : ''}
    </div>
  </section>
  <table>
    <colgroup><col style="width:6%"/><col style="width:58%"/><col style="width:10%"/><col style="width:13%"/><col style="width:13%"/></colgroup>
    <thead><tr><th>No.</th><th class="product">Product</th><th>UOM</th><th>Ordered Qty</th><th>Delivered Qty</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td colspan="3" class="product">Total Qty</td><td>${quantity(orderedTotal)}</td><td class="delivered">${quantity(deliveredTotal)}</td></tr></tfoot>
  </table>
  <footer><div>Prepared By</div><div>Delivered By</div><div>Received By</div></footer>
</main></body>
</html>`;
}
