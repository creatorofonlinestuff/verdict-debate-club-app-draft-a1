// Evidence-card formatting, duplicate-quote tracking and live source
// verification against open APIs (OpenAlex, CrossRef, Wikipedia, World Bank).
// Network failures degrade to a clear offline message - nothing is cached as
// though it were verified.

export type EvidenceCard = {
  id: string;
  tagline: string;
  citation: string;
  warrant: string;
  fullText: string;
  sourceUrl: string;
  usedIn: string[];
  createdAt: string;
};

export type SourceResult = { id: string; title: string; byline: string; year: string; provider: 'OpenAlex' | 'CrossRef' | 'Wikipedia' | 'World Bank'; url: string; snippet: string };
export type VerifyOutcome = { query: string; results: SourceResult[]; errors: string[]; offline: boolean };

const clean = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function sanitizeCards(value: unknown): EvidenceCard[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    const tagline = clean(item.tagline, 160);
    if (!tagline) return [];
    return [{
      id: clean(item.id, 80) || `card-${Math.random().toString(36).slice(2, 8)}`,
      tagline,
      citation: clean(item.citation, 300),
      warrant: clean(item.warrant, 800),
      fullText: clean(item.fullText, 4000),
      sourceUrl: clean(item.sourceUrl, 500),
      usedIn: Array.isArray(item.usedIn) ? item.usedIn.map(label => clean(label, 60)).filter(Boolean).slice(0, 20) : [],
      createdAt: clean(item.createdAt, 40) || new Date().toISOString(),
    }];
  }).slice(0, 60);
}

export function formatCitation(input: { author?: string; year?: string; title: string; publisher?: string; url?: string }): string {
  const author = clean(input.author, 80);
  const year = clean(input.year, 12);
  const title = clean(input.title, 180);
  const publisher = clean(input.publisher, 80);
  const url = clean(input.url, 300);
  return [author ? `${author}${author.endsWith('.') ? '' : '.'}` : '', year ? `(${year}).` : '', `${title}${title.endsWith('.') ? '' : '.'}`, publisher ? `${publisher}.` : '', url].filter(Boolean).join(' ');
}

export function createEvidenceCard(input: Partial<EvidenceCard>): EvidenceCard | null {
  const tagline = clean(input.tagline, 160);
  if (!tagline) return null;
  const warrant = clean(input.warrant, 800);
  const fullText = clean(input.fullText, 4000);
  return {
    id: clean(input.id, 80) || `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    tagline,
    citation: clean(input.citation, 300),
    warrant,
    fullText: fullText || warrant,
    sourceUrl: clean(input.sourceUrl, 500),
    usedIn: Array.isArray(input.usedIn) ? input.usedIn.slice(0, 20) : [],
    createdAt: clean(input.createdAt, 40) || new Date().toISOString(),
  };
}

export function markCardUsed(card: EvidenceCard, speech: string): EvidenceCard {
  const label = clean(speech, 60) || `Speech ${card.usedIn.length + 1}`;
  return { ...card, usedIn: [...card.usedIn, label].slice(0, 20) };
}

const shingles = (text: string): Set<string> => {
  const tokens = clean(text, 2000).toLowerCase().match(/[a-z][a-z'-]{1,}/g) ?? [];
  const result = new Set<string>();
  for (let index = 0; index + 4 <= tokens.length; index += 1) result.add(tokens.slice(index, index + 4).join(' '));
  return result;
};

/** Cards reused across speeches, or near-duplicate warrants, are flagged before a judge hears the same quote twice. */
export function cardUsageWarnings(cards: EvidenceCard[]): { cardId: string; tagline: string; warning: string }[] {
  const warnings: { cardId: string; tagline: string; warning: string }[] = [];
  for (const card of cards) {
    if (card.usedIn.length > 1) warnings.push({ cardId: card.id, tagline: card.tagline, warning: `Used ${card.usedIn.length} times (${card.usedIn.join(', ')}). Re-check it is not double-quoted.` });
    for (const other of cards) {
      if (other.id === card.id) continue;
      const a = shingles(card.warrant);
      const b = shingles(other.warrant);
      if (!a.size || !b.size) continue;
      const overlap = [...a].filter(shingle => b.has(shingle)).length / Math.min(a.size, b.size);
      if (overlap >= 0.8 && card.id < other.id) warnings.push({ cardId: card.id, tagline: card.tagline, warning: `Nearly duplicates “${other.tagline}” - cite once and distinguish them.` });
    }
  }
  return warnings.slice(0, 12);
}

async function fetchJson(url: string, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const COUNTRY_CODES: Record<string, string> = {
  india: 'IN', 'united states': 'US', usa: 'US', 'united kingdom': 'GB', uk: 'GB', china: 'CN', brazil: 'BR',
  nigeria: 'NG', kenya: 'KE', japan: 'JP', germany: 'DE', france: 'FR', canada: 'CA', australia: 'AU',
  indonesia: 'ID', mexico: 'MX', southafrica: 'ZA', 'south africa': 'ZA', pakistan: 'PK', bangladesh: 'BD',
};

/**
 * Query the four open APIs in parallel. Each provider is independent: one
 * failing (CORS, offline, rate limit) never hides the others' results.
 */
export async function verifySources(query: string, fetcher: typeof fetch = fetch): Promise<VerifyOutcome> {
  const text = clean(query, 200);
  if (text.length < 2) return { query: text, results: [], errors: ['Type at least two characters.'], offline: false };
  const encoded = encodeURIComponent(text);
  const errors: string[] = [];
  const results: SourceResult[] = [];

  const openAlex = fetchJson(`https://api.openalex.org/works?search=${encoded}&per-page=4`, fetcher).then((data: unknown) => {
    const payload = data as { results?: Record<string, unknown>[] };
    for (const work of (payload.results ?? []).slice(0, 4)) {
      const authors = Array.isArray(work.authorships) ? (work.authorships as Record<string, unknown>[]).map(author => String((author.author as Record<string, unknown> | undefined)?.display_name ?? '')).filter(Boolean) : [];
      const url = String(work.doi ?? '') || String(work.id ?? '');
      results.push({ id: `openalex-${String(work.id ?? results.length)}`, title: clean(work.display_name, 200), byline: authors.slice(0, 3).join(', '), year: clean(work.publication_year, 6), provider: 'OpenAlex', url, snippet: clean((work.primary_location as Record<string, unknown> | undefined)?.source ? String(((work.primary_location as Record<string, unknown>).source as Record<string, unknown>)?.display_name ?? '') : '', 160) });
    }
  }).catch(error => { errors.push(`OpenAlex: ${error instanceof Error ? error.message : 'unavailable'}`); });

  const crossRef = fetchJson(`https://api.crossref.org/works?query=${encoded}&rows=4&select=DOI,title,author,issued,container-title`, fetcher).then((data: unknown) => {
    const payload = data as { message?: { items?: Record<string, unknown>[] } };
    for (const item of (payload.message?.items ?? []).slice(0, 4)) {
      const title = Array.isArray(item.title) ? String(item.title[0] ?? '') : String(item.title ?? '');
      const authors = Array.isArray(item.author) ? (item.author as Record<string, unknown>[]).map(author => [author.given, author.family].filter(Boolean).join(' ')).filter(Boolean) : [];
      const issued = (item.issued as Record<string, unknown> | undefined)?.['date-parts'];
      const year = Array.isArray(issued) && Array.isArray(issued[0]) ? String((issued[0] as unknown[])[0] ?? '') : '';
      results.push({ id: `crossref-${String(item.DOI ?? results.length)}`, title: clean(title, 200), byline: authors.slice(0, 3).join(', '), year, provider: 'CrossRef', url: item.DOI ? `https://doi.org/${String(item.DOI)}` : '', snippet: Array.isArray(item['container-title']) ? clean(item['container-title'][0], 160) : '' });
    }
  }).catch(error => { errors.push(`CrossRef: ${error instanceof Error ? error.message : 'unavailable'}`); });

  const wikipedia = fetchJson(`https://en.wikipedia.org/w/api.php?action=opensearch&search=${encoded}&limit=3&format=json&origin=*`, fetcher).then((data: unknown) => {
    const payload = Array.isArray(data) ? data : [];
    const titles = Array.isArray(payload[1]) ? payload[1] as string[] : [];
    const descriptions = Array.isArray(payload[2]) ? payload[2] as string[] : [];
    const urls = Array.isArray(payload[3]) ? payload[3] as string[] : [];
    titles.forEach((title, index) => results.push({ id: `wikipedia-${title}`, title: clean(title, 200), byline: 'Wikipedia', year: '', provider: 'Wikipedia', url: urls[index] ?? '', snippet: clean(descriptions[index], 160) }));
  }).catch(error => { errors.push(`Wikipedia: ${error instanceof Error ? error.message : 'unavailable'}`); });

  const countryKey = Object.keys(COUNTRY_CODES).find(name => text.toLowerCase().includes(name));
  const worldBank = countryKey
    ? fetchJson(`https://api.worldbank.org/v2/country/${COUNTRY_CODES[countryKey]}/indicator/NY.GDP.MKTP.CD?format=json&per_page=3&mrnev=1`, fetcher).then((data: unknown) => {
      const rows = Array.isArray(data) ? (Array.isArray(data[1]) ? data[1] as Record<string, unknown>[] : []) : [];
      for (const row of rows.slice(0, 3)) {
        results.push({ id: `worldbank-${String(row.countryiso3code ?? countryKey)}-${String(row.date ?? '')}`, title: `GDP, PPP (current US$) - ${String((row.country as Record<string, unknown> | undefined)?.value ?? countryKey)}`, byline: 'World Bank', year: clean(row.date, 6), provider: 'World Bank', url: `https://data.worldbank.org/indicator/NY.GDP.MKTP.CD?locations=${String(row.countryiso3code ?? '')}`, snippet: row.value !== null && row.value !== undefined ? `US$ ${Number(row.value).toLocaleString()}` : 'No value published for that year.' });
      }
    }).catch(error => { errors.push(`World Bank: ${error instanceof Error ? error.message : 'unavailable'}`); })
    : Promise.resolve();

  await Promise.allSettled([openAlex, crossRef, wikipedia, worldBank]);
  return { query: text, results: results.slice(0, 16), errors, offline: errors.length === 4 };
}
