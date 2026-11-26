# lkw-parking-pull

Pulls the live truck-parking status for German motorway rest areas (Stellplatz-Informationsdienst SID,
Toll Collect GmbH, via the BMV Mobilithek) every 10 minutes and stores it in Cloudflare KV for the live
map on [eutrucknews.com](https://eutrucknews.com/de/lkw-parkplatz/).

- `.github/workflows/pull.yml`: the schedule, the certificate handling and the KV upload
- `src/pull.ts`: the Mobilithek pull with the machine certificate
- `src/datex.ts`: DATEX II parser (copy of `workers/lkw-parking/src/datex.ts` in the site repo; keep them the same)

This repo holds code only. No data from the feed is printed, committed or published here.
Source of the data: Toll Collect GmbH, Stellplatzinformationsdienst (SID), via the Mobilithek of the BMV.
Estimated occupancy from toll data, not a count; no guarantee that a space is free.

Test locally with the sample packet:

```
node --experimental-strip-types src/pull.ts --file src/test-dynamic.xml /tmp/live.json
```
