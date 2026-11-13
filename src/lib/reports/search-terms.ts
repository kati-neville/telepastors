const MAX_SEARCH_TERMS = 10;

/**
 * Splits a search query into terms. Quoted text is kept as one phrase;
 * everything else is split on whitespace. Terms are lowercased and deduped.
 */
export function parseSearchTerms(query: string | undefined): string[] {
  if (!query?.trim()) {
    return [];
  }

  const terms: string[] = [];
  const pattern = /"([^"]+)"|(\S+)/g;

  for (const match of query.matchAll(pattern)) {
    const term = (match[1] ?? match[2] ?? "").replaceAll('"', "").trim();
    if (term) {
      terms.push(term.toLowerCase());
    }
  }

  return [...new Set(terms)].slice(0, MAX_SEARCH_TERMS);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type HighlightSegment = { text: string; match: boolean };

export function splitHighlightSegments(
  text: string,
  terms: string[],
): HighlightSegment[] {
  if (terms.length === 0 || !text) {
    return [{ text, match: false }];
  }

  const sorted = [...terms].sort((a, b) => b.length - a.length);
  const regex = new RegExp(`(${sorted.map(escapeRegExp).join("|")})`, "gi");

  return text
    .split(regex)
    .filter(Boolean)
    .map(part => ({
      text: part,
      match: sorted.some(term => term === part.toLowerCase()),
    }));
}
