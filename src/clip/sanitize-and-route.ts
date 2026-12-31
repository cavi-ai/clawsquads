// URL canonicalization, source-kind classification, markdown sanitization, and Librarian-first
// domain-lead routing for incoming ClawClip items.

import { listFirstClassMembers, type SquadManifest } from "../manifest/squad-manifest.js";

export const CLIP_SOURCE_KINDS = ["x", "youtube", "spotify", "github", "arxiv", "reddit", "web"] as const;
export type ClipSourceKind = (typeof CLIP_SOURCE_KINDS)[number];

const GLOBAL_TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
]);

const X_HOSTS = new Set(["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]);
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"]);
const SPOTIFY_HOSTS = new Set(["open.spotify.com", "spotify.com", "www.spotify.com"]);
const GITHUB_HOSTS = new Set(["github.com", "www.github.com", "gist.github.com"]);
const ARXIV_HOSTS = new Set(["arxiv.org", "www.arxiv.org"]);
const REDDIT_HOSTS = new Set(["reddit.com", "www.reddit.com", "old.reddit.com", "np.reddit.com"]);

const ZERO_WIDTH_OR_BIDI_RE = /[\u200B-\u200D\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const UNSAFE_SCHEME_RE = /^(?:(?:javascript|vbscript):|data:(?:text\/html|image\/svg\+xml)(?:[,;]|$))/i;

function decodeLinkTarget(raw: string): string {
  let target = raw.trim().replace(/^<|>$/g, "");
  target = target
    .replace(/&#x([0-9a-f]+);?/gi, (m, hex: string) => {
      const code = parseInt(hex, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    })
    .replace(/&#([0-9]+);?/g, (m, dec: string) => {
      const code = parseInt(dec, 10);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    })
    .replace(/&colon;/gi, ":");
  try {
    target = decodeURIComponent(target);
  } catch {
    // Keep partially decoded target so unsafe prefixes are still caught below.
  }
  return target.replace(/[\s\u0000-\u001f]+/g, "");
}

const TOKEN_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "have", "about", "into", "over",
  "will", "just", "than", "then", "them", "they", "what", "when", "where", "which", "while",
  "http", "https", "www", "com", "org", "net", "clip", "post", "page", "link", "note", "squad",
  "team", "lead", "agent", "role", "member", "work", "task", "file", "data", "make", "more",
]);

export function detectClipSourceKind(rawUrl: string): ClipSourceKind {
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase();
    if (X_HOSTS.has(host)) return "x";
    if (YOUTUBE_HOSTS.has(host)) return "youtube";
    if (SPOTIFY_HOSTS.has(host)) return "spotify";
    if (GITHUB_HOSTS.has(host)) return "github";
    if (ARXIV_HOSTS.has(host)) return "arxiv";
    if (REDDIT_HOSTS.has(host)) return "reddit";
    return "web";
  } catch {
    return "web";
  }
}

export function canonicalizeClipUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return trimmed;
  }
  if (url.port || url.username || url.password) return trimmed;
  const host = url.hostname.toLowerCase();
  const isX = X_HOSTS.has(host);
  const isYouTube = YOUTUBE_HOSTS.has(host);
  const isSpotify = SPOTIFY_HOSTS.has(host);
  if (isX) {
    url.hostname = "x.com";
  } else if (host === "youtu.be") {
    const videoId = url.pathname.replace(/^\/+/, "").split("/")[0] ?? "";
    if (videoId) {
      url.hostname = "www.youtube.com";
      url.pathname = "/watch";
      url.searchParams.set("v", videoId);
    }
  }
  for (const key of new Set(url.searchParams.keys())) {
    const lower = key.toLowerCase();
    if (lower.startsWith("utm_") || GLOBAL_TRACKING_PARAMS.has(lower) ||
      (isX && (lower === "s" || lower === "t" || lower === "ref_src" || lower === "ref_url")) ||
      (isYouTube && (lower === "feature" || lower === "pp")) ||
      ((isYouTube || isSpotify) && lower === "si") ||
      ((host === "instagram.com" || host.endsWith(".instagram.com")) && lower === "igshid")) {
      url.searchParams.delete(key);
    }
  }
  // Sort distinct names without changing the order of repeated values.
  url.searchParams.sort();
  return url.toString();
}

function closingParentheses(input: string): Uint32Array {
  const ends = new Uint32Array(input.length);
  const openings: number[] = [];
  for (let i = 0; i < input.length; i++) {
    if (input[i] === "(") openings.push(i);
    else if (input[i] === ")" && openings.length) ends[openings.pop()!] = i;
  }
  return ends;
}

function rewriteMarkdownLinks(input: string): string {
  let out = "";
  let i = 0;
  let ends: Uint32Array | undefined;
  while (i < input.length) {
    const open = input.indexOf("[", i);
    if (open === -1) {
      out += input.slice(i);
      break;
    }
    out += input.slice(i, open);
    let close = -1;
    for (let j = open + 1; j < input.length; j++) {
      const ch = input[j];
      if (ch === "\r" || ch === "\n" || ch === "[") break;
      if (ch === "]") {
        close = j;
        break;
      }
    }
    if (close === -1 || input[close + 1] !== "(") {
      out += "[";
      i = open + 1;
      continue;
    }
    ends ??= closingParentheses(input);
    const end = ends[close + 1];
    if (!end) {
      out += "[";
      i = open + 1;
      continue;
    }
    const label = input.slice(open + 1, close);
    const target = input.slice(close + 2, end);
    out += UNSAFE_SCHEME_RE.test(decodeLinkTarget(target))
      ? `[${label}](blocked-unsafe-url)`
      : input.slice(open, end + 1);
    i = end + 1;
  }
  return out;
}

export function sanitizeClipMarkdown(markdown: string): string {
  return rewriteMarkdownLinks(markdown.replace(ZERO_WIDTH_OR_BIDI_RE, ""));
}

export type ClipRoutingTarget = {
  squadId: string;
  leadId: string;
  domain?: string;
  score: number;
  reasons: string[];
};

export type ClipRoutingPlan = {
  ingestSquadId: string;
  routedViaLibrarian: boolean;
  suggestedTarget?: ClipRoutingTarget;
};

function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  const matches = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  for (const match of matches) {
    if (!TOKEN_STOPWORDS.has(match)) tokens.add(match);
  }
  return tokens;
}

function isLibrarianSquad(manifest: SquadManifest): boolean {
  return isClipLibrarian(manifest.coordinator);
}

function hasLibrarianMember(manifest: SquadManifest): boolean {
  return listFirstClassMembers(manifest).some(isClipLibrarian);
}

export function isClipLibrarian(member: { role?: string }): boolean {
  return member.role?.toLowerCase() === "librarian";
}

function scoreTarget(manifest: SquadManifest, clipTokens: Set<string>): ClipRoutingTarget {
  const candidates = listFirstClassMembers(manifest).filter((m) => !isClipLibrarian(m));
  const members = candidates.length ? candidates : [manifest.coordinator];
  let best: ClipRoutingTarget = {
    squadId: manifest.id,
    leadId: manifest.coordinator.id,
    score: 0,
    reasons: [],
  };

  const squadTokens = tokenize([manifest.id, manifest.name ?? "", ...manifest.ephemerals.map((e) => `${e.id} ${e.purpose} ${e.domain ?? ""}`)].join(" "));
  const squadMatches = [...clipTokens].filter((t) => squadTokens.has(t));

  for (const member of members) {
    const domain = "domain" in member && typeof member.domain === "string" ? member.domain : undefined;
    const memberTokens = tokenize([member.id, member.identity?.name ?? "", member.role ?? "", domain ?? ""].join(" "));
    const memberMatches = [...clipTokens].filter((t) => memberTokens.has(t));
    const score = memberMatches.length * 3 + squadMatches.length;
    if (score > best.score) {
      const reasons = [...new Set([...memberMatches, ...squadMatches])].slice(0, 5);
      best = {
        squadId: manifest.id,
        leadId: member.id,
        ...(domain ? { domain } : {}),
        score,
        reasons,
      };
    }
  }
  return best;
}

export function suggestClipRouting(
  manifests: readonly SquadManifest[],
  clip: { title: string; url: string; tags: readonly string[]; markdown: string; sourceKind: ClipSourceKind },
  opts?: { explicitIngestSquadId?: string },
): ClipRoutingPlan | undefined {
  if (!manifests.length) return undefined;
  const clipTokens = tokenize([clip.title, clip.sourceKind, ...clip.tags, clip.markdown.slice(0, 1500)].join(" "));
  const dedicatedLibrarian = manifests.find(isLibrarianSquad);
  const librarianSquad = dedicatedLibrarian ?? manifests.find(hasLibrarianMember);

  const explicit = opts?.explicitIngestSquadId
    ? manifests.find((m) => m.id === opts.explicitIngestSquadId)
    : undefined;

  const targetPool = manifests.filter((m) => {
    if (explicit && isLibrarianSquad(explicit) && m.id === explicit.id) return false;
    if (!explicit && librarianSquad && m.id === librarianSquad.id && manifests.length > 1) return false;
    return true;
  });

  const scored = targetPool
    .map((m) => scoreTarget(m, clipTokens))
    .sort((a, b) => b.score - a.score || a.squadId.localeCompare(b.squadId));
  const bestTarget = scored[0] && scored[0].score > 0 ? scored[0] : undefined;

  if (explicit) {
    return {
      ingestSquadId: explicit.id,
      routedViaLibrarian: hasLibrarianMember(explicit),
      ...(bestTarget ? { suggestedTarget: bestTarget } : {}),
    };
  }
  if (librarianSquad) {
    return {
      ingestSquadId: librarianSquad.id,
      routedViaLibrarian: true,
      ...(bestTarget ? { suggestedTarget: bestTarget } : {}),
    };
  }
  const fallbackSquadId = bestTarget?.squadId ?? manifests[0]!.id;
  return {
    ingestSquadId: fallbackSquadId,
    routedViaLibrarian: false,
    ...(bestTarget ? { suggestedTarget: bestTarget } : {}),
  };
}
