// Small DATEX II v2 readers for the truck-parking service SID (Toll Collect, via Mobilithek).
// Workers have no DOMParser, so these use tolerant regular expressions: any namespace prefix
// (<d2:parkingRecord …>) is accepted, and unknown elements are ignored.

/** One rest area from the static "Parking Table Publication". */
export type Site = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  road: string; // e.g. "A11"
  dest: string; // roadDestination, e.g. "Berlin" (the direction of travel)
  spaces: number; // parkingNumberOfSpaces
};

/** Status codes kept small for the JSON: 0 unknown, 1 spaces available, 2 almost full, 3 full. */
export type Status = { id: string; s: 0 | 1 | 2 | 3; veh: number | null; at: string };

const P = '(?:[\\w-]+:)?'; // optional namespace prefix

// Free Workers plan: 10 ms CPU per run. Every regular expression is compiled once here (not per rest area),
// which makes the parsers several times faster.
const RE = new Map<string, RegExp>();
function re(key: string, src: string, flags = ''): RegExp {
  let r = RE.get(key);
  if (!r) RE.set(key, (r = new RegExp(src, flags)));
  return r;
}
const blockRe = (tag: string) => re('b:' + tag, `<${P}${tag}(?=[\\s>])[^>]*>[\\s\\S]*?</${P}${tag}>`, 'g');
const textRe = (tag: string) => re('t:' + tag, `<${P}${tag}(?=[\\s>])[^>]*>([^<]*)</${P}${tag}>`);
const innerRe = (tag: string) => re('i:' + tag, `<${P}${tag}(?=[\\s>])[^>]*>([\\s\\S]*?)</${P}${tag}>`);
const attrRe = (name: string) => re('a:' + name, `\\s${name}="([^"]*)"`);

function blocks(xml: string, tag: string): string[] {
  // `tag` followed by whitespace or ">" so parkingRecord does not match parkingRecordVersionTime.
  return xml.match(blockRe(tag)) ?? [];
}

function text(xml: string, tag: string): string | null {
  const m = textRe(tag).exec(xml);
  return m ? decode(m[1].trim()) : null;
}

/** First <value> inside <tag>…</tag> (DATEX multilingual strings). */
function value(xml: string, tag: string): string | null {
  const b = innerRe(tag).exec(xml);
  return b ? text(b[1], 'value') : null;
}

function attr(openTag: string, name: string): string | null {
  const m = attrRe(name).exec(openTag);
  return m ? m[1] : null;
}

const ENT = /&(?:lt|gt|quot|apos|amp|#\d+);/;
function decode(s: string): string {
  if (!ENT.test(s)) return s;
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&amp;/g, '&');
}

const num = (s: string | null) => (s === null || s === '' || isNaN(+s) ? null : +s);

export function publicationTime(xml: string): string | null {
  return text(xml, 'publicationTime');
}

export function parseStatic(xml: string): Site[] {
  const sites: Site[] = [];
  for (const b of blocks(xml, 'parkingRecord')) {
    const open = b.slice(0, b.indexOf('>') + 1);
    const id = attr(open, 'id');
    // Coordinates of the site itself (parkingLocation), not of the access point.
    const loc = innerRe('parkingLocation').exec(b);
    const lat = num(loc ? text(loc[0], 'latitude') : null);
    const lon = num(loc ? text(loc[0], 'longitude') : null);
    if (!id || lat === null || lon === null) continue;
    sites.push({
      id,
      name: value(b, 'parkingName') ?? '',
      lat: Math.round(lat * 1e5) / 1e5,
      lon: Math.round(lon * 1e5) / 1e5,
      road: (value(b, 'roadIdentifier') ?? '').replace(/\s+/g, ''),
      dest: value(b, 'roadDestination') ?? '',
      spaces: num(text(b, 'parkingNumberOfSpaces')) ?? 0,
    });
  }
  return sites;
}

const CODES: Record<string, Status['s']> = { spacesAvailable: 1, almostFull: 2, full: 3 };

/**
 * Text of the first <tag> (any prefix, no attributes) between from and to, found with indexOf instead of
 * a regular expression. undefined = not found by this fast path (the caller then uses the regex reader).
 */
function scanText(xml: string, tag: string, from: number, to: number): string | undefined {
  const key = tag + '>';
  let i = xml.indexOf(key, from);
  while (i !== -1 && i < to) {
    // walk back over an optional "prefix:" to the "<"; a "/" there means a closing tag
    let j = i - 1;
    let c = xml.charCodeAt(j);
    if (c === 58 /* : */) {
      j--;
      while (j > from) {
        c = xml.charCodeAt(j);
        if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45) j--;
        else break;
      }
      c = xml.charCodeAt(j);
    }
    if (c === 60 /* < */) {
      const start = i + key.length;
      const end = xml.indexOf('<', start);
      if (end === -1 || end > to) return undefined;
      const v = xml.slice(start, end);
      return v.indexOf('&') === -1 ? v.trim() : decode(v.trim());
    }
    i = xml.indexOf(key, i + key.length);
  }
  return undefined;
}

const recStart = () => re('dynStart', `<${P}parkingRecordStatus(?=[\\s>])[^>]*>`, 'g');
const recEnd = () => re('dynEnd', `</${P}parkingRecordStatus>`, 'g');

export function parseDynamic(xml: string): Status[] {
  const out: Status[] = [];
  const rs = recStart(), rend = recEnd();
  rs.lastIndex = 0;
  for (let m = rs.exec(xml); m; m = rs.exec(xml)) {
    const from = m.index + m[0].length;
    rend.lastIndex = from;
    const e = rend.exec(xml);
    if (!e) break;
    const to = e.index;
    rs.lastIndex = to;
    // the reference is an empty element with attributes: <d2:parkingRecordReference id="…" … />
    const r0 = xml.indexOf('parkingRecordReference', from);
    let id: string | null = null;
    if (r0 !== -1 && r0 < to) {
      const gt = xml.indexOf('>', r0);
      const q = xml.indexOf(' id="', r0);
      if (q !== -1 && q < gt) id = xml.slice(q + 5, xml.indexOf('"', q + 5));
      else id = attr(xml.slice(r0, gt + 1), 'id');
    }
    if (!id) continue;
    const scan = (tag: string) => {
      const v = scanText(xml, tag, from, to);
      if (v !== undefined) return v;
      // not in the simple form: use the regex reader, but only if the tag occurs in this record at all
      const k = xml.indexOf(tag, from);
      return k !== -1 && k < to ? text(xml.slice(from, to), tag) : null;
    };
    const status = scan('parkingSiteStatus') ?? '';
    out.push({
      id,
      s: CODES[status] ?? 0,
      // counts are published in groups of three and can be missing
      veh: num(scan('parkingNumberOfVehicles')),
      at: scan('parkingStatusOriginTime') ?? '',
    });
  }
  return out;
}

export const SOURCE = 'Toll Collect GmbH, Stellplatzinformationsdienst (SID), über die Mobilithek des BMV';
export const NOTE = 'Geschätzte Belegung aus Mautdaten, kein gezählter Wert. Keine Gewähr, dass ein Stellplatz frei ist.';

/**
 * Static file (KV "static"), built once a day by GitHub Actions: names and positions of ~1,850 rest areas.
 * Rows instead of objects keep it small: [id, name, lat, lon, road, direction, spaces]
 */
export function staticFile(sites: Site[], published: string | null) {
  return {
    published,
    source: SOURCE,
    cols: ['id', 'name', 'lat', 'lon', 'road', 'dest', 'spaces'],
    rows: sites.map((x) => [x.id, x.name, x.lat, x.lon, x.road, x.dest, x.spaces]),
  };
}

/**
 * Live file (KV "live"), written by the Worker every 15 minutes. Only what changes:
 * [id, status, vehicles, minutes since the status was measured]. The map joins it with the static file by id.
 */
export function liveFile(statuses: Status[], published: string, now = Date.now()) {
  return {
    published,
    fetched: new Date(now).toISOString(),
    source: SOURCE,
    note: NOTE,
    cols: ['id', 'status', 'vehicles', 'ageMin'],
    rows: statuses.map((st) => {
      const age = st.at ? Math.max(0, Math.round((now - Date.parse(st.at)) / 60000)) : null;
      return [st.id, st.s, st.veh, Number.isFinite(age) ? age : null];
    }),
  };
}
