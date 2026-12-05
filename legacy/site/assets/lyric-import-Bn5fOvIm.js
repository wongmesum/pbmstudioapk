function timecode(input) {
  const v = input.trim().replace(',', '.').split(':').map(Number);
  if (v.length < 2 || v.length > 3 || v.some(x => !Number.isFinite(x) || x < 0)) return NaN;
  return v.reduce((total, part) => total * 60 + part, 0);
}
export function parseLyricText(content, filename = '', duration = 0) {
  const text = String(content ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rows = [];
  if (/\.(srt|vtt)$/i.test(filename) || /\d{1,2}:\d{2}(?::\d{2})?[.,]\d+\s*-->/.test(text)) {
    for (const block of text.split(/\n\s*\n/)) {
      const lines = block.split('\n');
      const index = lines.findIndex(x => x.includes('-->'));
      if (index < 0) continue;
      const match = lines[index].match(/([^\s]+)\s*-->\s*([^\s]+)/);
      if (!match) continue;
      const start = timecode(match[1]), end = timecode(match[2]);
      const value = lines.slice(index + 1).join(' ').replace(/<[^>]*>/g, '').trim();
      if (value && Number.isFinite(start) && Number.isFinite(end) && end > start) rows.push({start, end, text:value});
    }
  } else if (/\.lrc$/i.test(filename) || /\[\d{1,3}:\d{2}/.test(text)) {
    for (const line of text.split('\n')) {
      const value = line.replace(/\[(?:\d{1,3}:\d{2}(?:[.:]\d{1,3})?)\]/g, '').trim();
      if (!value) continue;
      for (const m of line.matchAll(/\[(\d{1,3}:\d{2}(?:[.:]\d{1,3})?)\]/g)) {
        const start = timecode(m[1].replace(/^(\d+:\d{2}):(\d+)$/, '$1.$2'));
        if (Number.isFinite(start)) rows.push({start, end:start + 4, text:value});
      }
    }
    rows.sort((a,b) => a.start-b.start);
    rows.forEach((row,i) => { if (rows[i+1]) row.end = rows[i+1].start; else if (Number.isFinite(duration) && duration > row.start) row.end = duration; });
  } else {
    const lines = text.split('\n').map(x => x.trim()).filter(Boolean);
    const step = Number.isFinite(duration) && duration > 0 ? duration / Math.max(lines.length,1) : 4;
    lines.forEach((value,i)=>rows.push({start:i*step,end:(i+1)*step,text:value}));
  }
  return rows.filter(x => x.end > x.start).sort((a,b) => a.start-b.start);
}
