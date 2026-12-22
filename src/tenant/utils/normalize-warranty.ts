/** Trims warranty text; blank values are stored as null. */
export function normalizeWarranty(
  value?: string | null,
): string | null {
  if (value == null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

const warrantyLabels: Record<string, string> = {
  fan: 'Fan',
  'fan warranty': 'Fan',
  circuit: 'Ckt',
  ckt: 'Ckt',
  'circuit warranty': 'Ckt',
  motor: 'Mtr',
  mtr: 'Mtr',
  'motor warranty': 'Mtr',
};

const warrantyUnits: Record<string, string> = {
  y: 'y', yr: 'y', yrs: 'y', year: 'y', years: 'y',
  m: 'm', mo: 'm', mos: 'm', month: 'm', months: 'm',
  d: 'd', day: 'd', days: 'd',
};

function compactDuration(amount: string, unit: string): string | null {
  const digits = amount.replace(/^0+/, '');
  const key = (unit || 'y').toLowerCase();
  return digits && Object.hasOwn(warrantyUnits, key) ? `${digits}${warrantyUnits[key]}` : null;
}

/** Format the saved string for print while preserving unrecognized legacy values. */
export function formatWarrantyForPrint(value?: string | null): string {
  const warranty = normalizeWarranty(value);
  if (!warranty) return '';

  const single = warranty.match(/^(\d+)\s*([a-zA-Z]+)$/);
  if (single) return compactDuration(single[1], single[2]) ?? warranty;

  const parts = new Map<string, string>();
  for (const token of warranty.split(/\s*[;|,\n·]\s*/).filter(Boolean)) {
    const match = token.match(
      /^(fan(?:\s+warranty)?|circuit(?:\s+warranty)?|ckt|motor(?:\s+warranty)?|mtr)\s*[:=]?\s*(\d+)\s*([a-zA-Z]*)$/i,
    );
    if (!match) return warranty;
    const label = warrantyLabels[match[1].toLowerCase().replace(/\s+/g, ' ')];
    const duration = compactDuration(match[2], match[3]);
    if (!label || !duration) return warranty;
    parts.set(label, duration);
  }
  return ['Fan', 'Ckt', 'Mtr']
    .filter((label) => parts.has(label))
    .map((label) => `${label} ${parts.get(label)}`)
    .join('\n') || warranty;
}

export function getWarrantyPrintFields(value?: string | null) {
  const wty = formatWarrantyForPrint(value);
  return {
    wty,
    warrantyText: wty ? `Wty ${wty.replaceAll('\n', ' · ')}` : '',
  };
}
