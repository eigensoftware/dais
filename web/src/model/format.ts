export const words = (s: string | null | undefined) => (s ?? '').replace(/_/g, ' ').replace(/\b(qa|ci|pr|sla|slo|gm)\b/gi, (m) => m.toUpperCase());
export const sentence = (s: string | null | undefined) => {
  const w = words(s);
  return w.charAt(0).toUpperCase() + w.slice(1);
};

const ROLE_NAMES: Record<string, string> = { qa: 'QA', ops: 'Ops', sre: 'SRE', gm: 'GM' };
export const roleName = (role: string) => ROLE_NAMES[role.toLowerCase()] ?? sentence(role);

/** Server stamps are UTC without a zone: `2026-09-09 14:03:22`. */
export function parseTs(ts: string | number | null | undefined): number | null {
  if (ts === null || ts === undefined || ts === '') return null;
  if (typeof ts === 'number') return ts < 1e12 ? ts * 1000 : ts;
  const iso = ts.includes('T') ? ts : ts.replace(' ', 'T');
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(t) ? null : t;
}

export function duration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return 'n/a';
  const s = Math.max(0, seconds);
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86_400) {
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return m && h < 10 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${Math.round(s / 86_400)}d`;
}

export function age(ts: string | null | undefined): string {
  const t = parseTs(ts);
  return t === null ? '' : duration((Date.now() - t) / 1000);
}

export function compact(n: number | null | undefined): string {
  if (n === null || n === undefined) return 'n/a';
  const abs = Math.abs(n);
  const f = (v: number, u: string) => `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, '')}${u}`;
  if (abs >= 1e9) return f(n / 1e9, 'B');
  if (abs >= 1e6) return f(n / 1e6, 'M');
  if (abs >= 1e4) return f(n / 1e3, 'K');
  return Math.round(n).toLocaleString('en-US');
}

export const money = (n: number | null | undefined) =>
  n === null || n === undefined ? 'n/a' : `$${n < 100 ? n.toFixed(2) : Math.round(n).toLocaleString('en-US')}`;

/** `claude-opus-5-6` reads as `Opus 5.6`. Unknown ids stay as they are. */
export function modelName(id: string | null | undefined): string {
  if (!id) return '';
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:$|-|\[)/.exec(id);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id;
}

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Only follow links with a scheme we expect. The data comes from agents. */
export function safeLink(url: string | null | undefined): string | null {
  return url && /^(https?|t3|t3code|t3-code):/i.test(url.trim()) ? url.trim() : null;
}

/** Local wall clock time of a server stamp. */
export function clock(ts: string | null | undefined, seconds = true): string {
  const t = parseTs(ts);
  return t === null ? '' : new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, hour12: false });
}
