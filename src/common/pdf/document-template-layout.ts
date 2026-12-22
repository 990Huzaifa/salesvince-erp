export const DOCUMENT_LAYOUT_MARKER = '<!--document-template-layout-->';

const LEGACY_ROW_BREAK = /\.line-items-layout\s+\.records\s*>\s*tbody:first-of-type\s*>\s*tr:nth-child\(\s*12n\s*\+\s*13\s*\)\s*\{\s*page-break-before\s*:\s*always\s*;\s*break-before\s*:\s*page\s*;?\s*\}/g;

export function getDocumentLayoutNamespace(content: string) {
  if (content.includes(DOCUMENT_LAYOUT_MARKER)) return 'document';
  // Older stored layouts declare their own namespace in the document marker.
  const namespace = content.match(/<!--([a-z][a-z0-9]*)-[a-z0-9-]+-document-->/)?.[1];
  return namespace && content.includes(`<!--${namespace}-verification-->`) &&
    content.includes(`<!--/${namespace}-verification-->`) ? namespace : null;
}

export function removeLegacyDocumentRowBreaks(content: string | null) {
  if (!content || !getDocumentLayoutNamespace(content)) return content;

  // Saved layouts can still have the old forced break after every twelve rows.
  return content.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (style) =>
    style.replace(LEGACY_ROW_BREAK, ''),
  );
}

export const SALE_WARRANTY_TEXT = '<div class="second-line" style="font-size:10px;color:#667085;line-height:1.25;white-space:normal;overflow-wrap:anywhere"><span class="value">{{warrantyText}}</span></div>';

const SALE_ITEMS_BLOCK = /\{\{#each\s+(?:(?:invoice|order|saleOrder|saleInvoice)\.)?items\s*\}\}([\s\S]*?)\{\{\/each\}\}/i;
const PRODUCT_NAME_BINDING = /\{\{\s*(?:(?:item|this)\.)?(?:documentProductName|product_name|productName|product\.(?:name|title)|service\.name|name)\s*\}\}/i;
const WARRANTY_BINDING = /\{\{\s*(?:(?:item|this)\.)?(?:wty|warranty|warrantyText)\s*\}\}/i;

function removeWarrantyColumn(table: string) {
  const rows = table.match(SALE_ITEMS_BLOCK)?.[1];
  if (!rows) return table;
  const header = table.match(/<thead\b[^>]*>[\s\S]*?<\/thead>/i)?.[0];
  const headings = header?.match(/<th\b[^>]*>[\s\S]*?<\/th>/gi) || [];
  const column = headings.findIndex((heading) =>
    /^(?:wty|warranty)$/i.test(heading.replace(/<[^>]+>/g, '').trim()));
  const cells = rows.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) || [];
  if (column < 0 || cells.length !== headings.length || !WARRANTY_BINDING.test(cells[column])) return table;

  return table.replace(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi, (row) => {
    let position = 0;
    return row.replace(/<(th|td)\b([^>]*)>[\s\S]*?<\/\1>/gi, (cell, _tag, attributes) => {
      const span = Number(attributes.match(/\bcolspan\s*=\s*["']?(\d+)/i)?.[1] || 1);
      const start = position;
      position += span;
      if (column < start || column >= position) return cell;
      if (span === 1) return '';
      return cell.replace(/\bcolspan\s*=\s*(?:"\d+"|'\d+'|\d+)/i, `colspan="${span - 1}"`);
    });
  }).replace(/<colgroup\b[^>]*>[\s\S]*?<\/colgroup>/gi, (group) => {
    let index = 0;
    return group.replace(/<col\b[^>]*>/gi, (col) => index++ === column ? '' : col);
  });
}

/** Keep saved sales layouts compatible with the item-level warranty text. */
export function withSaleWarrantyText(content: string | null, documentType: string) {
  if (!content || !['SALE_ORDER', 'SALE_INVOICE'].includes(documentType)) return content;

  return content
    .replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, removeWarrantyColumn)
    .replace(new RegExp(SALE_ITEMS_BLOCK.source, 'gi'), (block) => {
      let foundProduct = false;
      return block.replace(/<td\b[^>]*>[\s\S]*?<\/td>/gi, (cell) => {
        if (foundProduct || !PRODUCT_NAME_BINDING.test(cell)) return cell;
        foundProduct = true;
        return WARRANTY_BINDING.test(cell)
          ? cell
          : cell.replace(/<\/td>$/i, `${SALE_WARRANTY_TEXT}</td>`);
      });
    });
}
