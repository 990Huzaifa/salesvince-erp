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
