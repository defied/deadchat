// Known-object checks: what bright things were in the sky at a case's time and place.
// Venus, Jupiter and the Moon explain a large share of historical night-time reports, so this is
// the first check. Uses astronomy-engine (pure JS, no network).
//
// Satellites and launches need historical orbit and launch data (Space-Track, launch logs): not
// included yet.

import * as Astronomy from 'astronomy-engine';

export interface SkyObject {
  body: string;
  altitude: number;
  azimuth: number;
  magnitude: number;
  /** Angle between the object and the reported direction, when the case gives one. */
  separation?: number;
}

export interface AstronomyResult {
  at: string;
  lat: number;
  lon: number;
  sunAltitude: number;
  sky: 'day' | 'twilight' | 'night';
  /** Bright objects above the horizon, brightest first. */
  visible: SkyObject[];
  /** Objects within 15° of the reported direction, closest first. */
  matches: SkyObject[];
  note: string;
}

const BODIES: Array<{ body: Astronomy.Body; name: string }> = [
  { body: Astronomy.Body.Moon, name: 'Moon' },
  { body: Astronomy.Body.Venus, name: 'Venus' },
  { body: Astronomy.Body.Jupiter, name: 'Jupiter' },
  { body: Astronomy.Body.Mars, name: 'Mars' },
  { body: Astronomy.Body.Saturn, name: 'Saturn' },
  { body: Astronomy.Body.Mercury, name: 'Mercury' },
];

// Brightest stars (J2000 RA hours, Dec degrees, magnitude): Sirius and friends get reported too.
const STARS: Array<{ name: string; ra: number; dec: number; mag: number }> = [
  { name: 'Sirius', ra: 6.7525, dec: -16.7161, mag: -1.46 },
  { name: 'Canopus', ra: 6.3992, dec: -52.6957, mag: -0.74 },
  { name: 'Arcturus', ra: 14.261, dec: 19.1825, mag: -0.05 },
  { name: 'Vega', ra: 18.6156, dec: 38.7837, mag: 0.03 },
  { name: 'Capella', ra: 5.2782, dec: 45.998, mag: 0.08 },
  { name: 'Rigel', ra: 5.2423, dec: -8.2016, mag: 0.13 },
  { name: 'Procyon', ra: 7.655, dec: 5.225, mag: 0.34 },
  { name: 'Betelgeuse', ra: 5.9195, dec: 7.4071, mag: 0.42 },
  { name: 'Altair', ra: 19.8464, dec: 8.8683, mag: 0.76 },
  { name: 'Aldebaran', ra: 4.5987, dec: 16.5093, mag: 0.86 },
];

/** Great-circle angle between two alt/az directions, degrees. */
export function separation(alt1: number, az1: number, alt2: number, az2: number): number {
  const r = Math.PI / 180;
  const c = Math.sin(alt1 * r) * Math.sin(alt2 * r) + Math.cos(alt1 * r) * Math.cos(alt2 * r) * Math.cos((az1 - az2) * r);
  return Math.acos(Math.min(1, Math.max(-1, c))) / r;
}

export function checkSky(at: Date, lat: number, lon: number, reported?: { azimuth?: number | null; elevation?: number | null }): AstronomyResult {
  const observer = new Astronomy.Observer(lat, lon, 0);
  const time = Astronomy.MakeTime(at);
  const altaz = (ra: number, dec: number) => Astronomy.Horizon(time, observer, ra, dec, 'normal');

  const sunEq = Astronomy.Equator(Astronomy.Body.Sun, time, observer, true, true);
  const sunAltitude = altaz(sunEq.ra, sunEq.dec).altitude;
  const sky = sunAltitude > -0.833 ? 'day' : sunAltitude > -12 ? 'twilight' : 'night';

  const objects: SkyObject[] = [];
  for (const b of BODIES) {
    const eq = Astronomy.Equator(b.body, time, observer, true, true);
    const h = altaz(eq.ra, eq.dec);
    const magnitude = Astronomy.Illumination(b.body, time).mag;
    objects.push({ body: b.name, altitude: h.altitude, azimuth: h.azimuth, magnitude });
  }
  for (const s of STARS) {
    // J2000 → of-date is a fraction of a degree over a century: fine for this purpose.
    const h = altaz(s.ra, s.dec);
    objects.push({ body: s.name, altitude: h.altitude, azimuth: h.azimuth, magnitude: s.mag });
  }

  // Visible: above the horizon and bright enough for the sky's darkness.
  const limit = sky === 'day' ? -4 : sky === 'twilight' ? 1 : 1.5;
  const visible = objects
    .filter((o) => o.altitude > 0 && o.magnitude <= limit)
    .sort((a, b) => a.magnitude - b.magnitude)
    .map(round);

  let matches: SkyObject[] = [];
  const az = reported?.azimuth ?? null;
  const el = reported?.elevation ?? null;
  if (az !== null) {
    matches = visible
      .map((o) => ({ ...o, separation: el !== null ? separation(o.altitude, o.azimuth, el, az) : Math.abs(((o.azimuth - az + 540) % 360) - 180) }))
      .filter((o) => (o.separation ?? 99) <= 15)
      .sort((a, b) => (a.separation ?? 0) - (b.separation ?? 0))
      .map(round);
  }

  const note =
    matches.length > 0
      ? `${matches[0].body} was ${matches[0].separation!.toFixed(0)}° from the reported direction (magnitude ${matches[0].magnitude.toFixed(1)}).`
      : visible.length > 0
        ? `Bright objects above the horizon: ${visible.slice(0, 4).map((o) => `${o.body} (alt ${o.altitude.toFixed(0)}°, az ${o.azimuth.toFixed(0)}°)`).join(', ')}.${az === null ? ' The record gives no direction to compare with.' : ''}`
        : 'No bright planet, star or Moon above the horizon.';

  return { at: at.toISOString(), lat, lon, sunAltitude: +sunAltitude.toFixed(1), sky, visible, matches, note };
}

function round(o: SkyObject): SkyObject {
  return {
    ...o,
    altitude: +o.altitude.toFixed(1),
    azimuth: +o.azimuth.toFixed(1),
    magnitude: +o.magnitude.toFixed(2),
    ...(o.separation !== undefined ? { separation: +o.separation.toFixed(1) } : {}),
  };
}
