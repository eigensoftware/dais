const SPECIAL_WORDS: Record<string, string> = {
  qa: 'QA',
  ci: 'CI',
  pr: 'PR',
  sla: 'SLA',
  slo: 'SLO',
  gm: 'GM',
  ux: 'UX',
  ui: 'UI',
  os: 'OS',
  ios: 'iOS',
  macos: 'macOS',
  ipados: 'iPadOS',
  api: 'API',
  sdk: 'SDK',
  cli: 'CLI',
  ai: 'AI',
  seo: 'SEO',
  mcp: 'MCP',
};
const SPECIAL_RE = new RegExp(`\\b(${Object.keys(SPECIAL_WORDS).join('|')})\\b`, 'gi');

const hasUpper = (s: string) => /[A-Z]/.test(s);
const hasInnerUpper = (s: string) => /[A-Z]/.test(s.slice(1));
const compactKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export const words = (s: string | null | undefined) =>
  (s ?? '').replace(/_/g, ' ').replace(SPECIAL_RE, (m) => SPECIAL_WORDS[m.toLowerCase()] ?? m);

export const sentence = (s: string | null | undefined) => {
  const w = words(s);
  if (!w) return w;
  const first = w.split(/\s+/, 1)[0];
  return hasInnerUpper(first) ? w : w.charAt(0).toUpperCase() + w.slice(1);
};

interface CompanyCandidate {
  text: string;
  key: string;
  startOnly: boolean;
}

function companyCandidates(company: string | null | undefined): CompanyCandidate[] {
  const owner = (company ?? '').trim();
  if (!owner) return [];
  const out: CompanyCandidate[] = [];
  const seen = new Set<string>();
  const add = (text: string, startOnly: boolean) => {
    if (!hasUpper(text)) return;
    const key = compactKey(text);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ text, key, startOnly: startOnly || key.length < 2 });
  };
  const parts = owner.split(/\s+/).filter(Boolean);
  add(owner, false);
  for (let len = parts.length - 1; len >= 1; len--) {
    const prefix = parts.slice(0, len).join(' ');
    add(prefix, len === 1 && !hasInnerUpper(prefix));
  }
  for (const part of owner.split(/[\s-]+/).filter(Boolean)) {
    if (hasInnerUpper(part)) add(part, false);
  }
  return out;
}

/**
 * Human-readable 3D label for a wing slug (e.g. `acmecorp-ios` under `AcmeCorp` -> `AcmeCorp iOS`).
 * Preserves branded / CamelCase company capitalization and formats known acronyms (`UX`, `iOS`, `OS`, `GM`, …).
 */
export function wingLabel(name: string | null | undefined, company?: string | null): string {
  const tokens = (name ?? '').trim().split(/[-_\s]+/).filter(Boolean);
  if (!tokens.length) return '';
  const candidates = companyCandidates(company);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    let matched: { text: string; end: number } | null = null;
    if (candidates.length) {
      for (let end = tokens.length; end > i; end--) {
        const key = tokens.slice(i, end).map(compactKey).join('');
        if (!key) continue;
        const hit = candidates.find((c) => c.key === key && (i === 0 || !c.startOnly));
        if (hit) {
          matched = { text: hit.text, end };
          break;
        }
      }
    }
    if (matched) {
      out.push(matched.text);
      i = matched.end;
      continue;
    }
    const token = tokens[i];
    const special = SPECIAL_WORDS[token.toLowerCase()];
    if (special) {
      out.push(special);
    } else if (out.length === 0 && !hasInnerUpper(token)) {
      out.push(token.charAt(0).toUpperCase() + token.slice(1));
    } else {
      out.push(token);
    }
    i++;
  }
  return out.join(' ');
}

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
