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
