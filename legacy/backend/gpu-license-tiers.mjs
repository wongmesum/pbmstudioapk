export const TIERS = Object.freeze(['pro', 'ultimate_pro']);

// Licenses created before tier support retain ordinary Pro access.
export function effectiveTier(license) {
  return license?.tier === 'ultimate_pro' ? 'ultimate_pro' : 'pro';
}

export function parseTier(value, { allowDefault = false } = {}) {
  if (value === undefined && allowDefault) return 'pro';
  if (typeof value !== 'string' || !TIERS.includes(value)) throw new TypeError('Paket lisensi tidak valid.');
  return value;
}

// Caller must authenticate and authorize the admin and persist the update atomically.
export function updateLicenseTier(license, value) {
  if (!license || typeof license !== 'object') throw new TypeError('Lisensi tidak ditemukan.');
  return { ...license, tier: parseTier(value) };
}
