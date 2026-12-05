export function sanitizeLyricTimes(lines, duration = Infinity) {
  if (!Array.isArray(lines)) return [];
  return lines.filter(x => x && typeof x.text === 'string' && x.text.trim() && Number.isFinite(x.start) && Number.isFinite(x.end) && x.end > x.start).map(x => ({...x, start: Math.max(0, x.start), end: Math.min(duration, x.end), text: x.text.trim()})).filter(x => x.end > x.start).sort((a, b) => a.start - b.start);
}
