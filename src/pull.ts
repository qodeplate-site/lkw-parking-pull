// Pulls the live truck-parking status (SID "Parking Status", Toll Collect) from the BMV Mobilithek with
// the machine certificate and writes the compact live file the eutrucknews.com map reads from Cloudflare KV.
//
// Why here and not in the Cloudflare Worker: a Worker cannot present a client certificate to this server
// (Cloudflare answers HTTP 500 before the request leaves), while a normal client works. This public repo
// gets unlimited free GitHub Actions minutes; the data itself is never published here (no files, no logs).
//
//   node --experimental-strip-types src/pull.ts <cert.pem> <key.pem> <subscriptionId> <out.json>
//   node --experimental-strip-types src/pull.ts --file <dynamic.xml> <out.json>   (local test)
//
// Exit 0 with no output file = nothing new (204/304); the site keeps the last file until it is 45 min old.
import { readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { gunzipSync } from 'node:zlib';
import { liveFile, parseDynamic, publicationTime } from './datex.ts';

const BASE = 'https://mobilithek.info:8443/mobilithek/api/v1.0/subscription?subscriptionID=';
const MIN_RECORDS = 500; // SID covers ~1,850 rest areas; fewer means a broken or partial packet

function pull(certFile: string, keyFile: string, sub: string): Promise<{ status: number; xml: string; lastModified: string | null }> {
  return new Promise((resolve, reject) => {
    const req = request(BASE + encodeURIComponent(sub), {
      cert: readFileSync(certFile), key: readFileSync(keyFile),
      headers: { 'Accept-Encoding': 'gzip', Accept: 'application/xml' }, timeout: 60_000,
    }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => {
        let buf = Buffer.concat(parts);
        if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
        const lm = res.headers['last-modified'];
        resolve({ status: res.statusCode ?? 0, xml: buf.toString('utf8'), lastModified: typeof lm === 'string' ? lm : null });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout after 60 s')));
    req.on('error', reject);
    req.end();
  });
}

const args = process.argv.slice(2);
let xml: string;
let out: string;
let lastModified: string | null = null;
if (args[0] === '--file') {
  xml = readFileSync(args[1], 'utf8');
  out = args[2];
} else {
  const [cert, key, sub, o] = args;
  out = o;
  const r = await pull(cert, key, sub);
  if (r.status === 204 || r.status === 304) {
    console.log(`Mobilithek answered ${r.status}: nothing new, KV keeps the current live file`);
    process.exit(0);
  }
  if (r.status !== 200) {
    console.error(`::error::dynamic pull returned HTTP ${r.status}`);
    process.exit(1);
  }
  xml = r.xml;
  lastModified = r.lastModified;
}

const statuses = parseDynamic(xml);
console.log(`parsed ${statuses.length} rest-area statuses (Last-Modified ${lastModified})`);
if (statuses.length < MIN_RECORDS && args[0] !== '--file') {
  console.error(`::error::only ${statuses.length} statuses (expected about 1,850); KV keeps the current live file`);
  process.exit(1);
}
const live = liveFile(statuses, publicationTime(xml) ?? new Date().toISOString());
writeFileSync(out, JSON.stringify(live));
// metadata for KV: the site checks "fetched" for the 45-minute age limit without parsing the file
writeFileSync(out + '.meta', JSON.stringify({ lm: lastModified, fetched: live.fetched }));
const counts = [0, 0, 0, 0];
for (const s of statuses) counts[s.s]++;
console.log(`status counts: no data ${counts[0]}, free ${counts[1]}, almost full ${counts[2]}, full ${counts[3]}; fetched ${live.fetched}`);
