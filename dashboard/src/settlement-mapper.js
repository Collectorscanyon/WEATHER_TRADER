#!/usr/bin/env node
/**
 * Settlement Station Mapper
 * 
 * Maps Polymarket weather cities to the exact ICAO/NWS stations
 * used for market resolution. This is the #1 bug that kills
 * other weather bots — wrong station = wrong settlement.
 * 
 * Polymarket uses Weather Underground / NWS station data.
 * Resolution: daily high temp in °F, rounded to nearest whole degree.
 */

/**
 * Canonical city → settlement station mapping.
 * station: ICAO code used by NWS/Weather Underground for resolution.
 * nwsZone: NWS forecast zone for official forecasts.
 * rounding: how the exchange rounds the temp (whole_f = nearest whole °F).
 */
const SETTLEMENT_MAP = {
  'nyc': {
    station: 'KLGA',       // LaGuardia — Polymarket's typical NYC station
    stationAlt: ['KJFK', 'KNYC'],
    nwsZone: 'NYZ072',
    nwsOffice: 'OKX',
    lat: 40.7772, lon: -73.8726,
    rounding: 'whole_f',
    notes: 'Polymarket typically uses KLGA. Verify against specific market.'
  },
  'new york': { alias: 'nyc' },
  'new york city': { alias: 'nyc' },
  'chicago': {
    station: 'KORD',
    stationAlt: ['KMDW'],
    nwsZone: 'ILZ014',
    nwsOffice: 'LOT',
    lat: 41.9742, lon: -87.9073,
    rounding: 'whole_f'
  },
  'miami': {
    station: 'KMIA',
    stationAlt: ['KFLL'],
    nwsZone: 'FLZ072',
    nwsOffice: 'MFL',
    lat: 25.7959, lon: -80.2870,
    rounding: 'whole_f'
  },
  'atlanta': {
    station: 'KATL',
    nwsZone: 'GAZ030',
    nwsOffice: 'FFC',
    lat: 33.6407, lon: -84.4277,
    rounding: 'whole_f'
  },
  'dallas': {
    station: 'KDFW',
    nwsZone: 'TXZ119',
    nwsOffice: 'FWD',
    lat: 32.8998, lon: -97.0403,
    rounding: 'whole_f'
  },
  'seattle': {
    station: 'KSEA',
    nwsZone: 'WAZ035',
    nwsOffice: 'SEW',
    lat: 47.4502, lon: -122.3088,
    rounding: 'whole_f'
  },
  'los angeles': {
    station: 'KLAX',
    nwsZone: 'CAZ041',
    nwsOffice: 'LOX',
    lat: 33.9425, lon: -118.4081,
    rounding: 'whole_f'
  },
  'london': {
    station: 'EGLL',  // Heathrow
    stationAlt: ['EGKK'],
    lat: 51.4700, lon: -0.4543,
    rounding: 'whole_f',
    notes: 'International — verify station against market description.'
  },
  'paris': {
    station: 'LFPG',  // Charles de Gaulle
    lat: 49.0097, lon: 2.5479,
    rounding: 'whole_f'
  },
  'tokyo': {
    station: 'RJTT',  // Haneda
    lat: 35.5494, lon: 139.7798,
    rounding: 'whole_f'
  },
  'sydney': {
    station: 'YSSY',
    lat: -33.9399, lon: 151.1753,
    rounding: 'whole_f'
  },
  'toronto': {
    station: 'CYYZ',
    lat: 43.6777, lon: -79.6248,
    rounding: 'whole_f'
  },
  'singapore': {
    station: 'WSSS',
    lat: 1.3644, lon: 103.9915,
    rounding: 'whole_f'
  },
  'hong kong': {
    station: 'VHHH',
    lat: 22.3080, lon: 113.9185,
    rounding: 'whole_f'
  },
  'seoul': {
    station: 'RKSS',  // Gimpo
    lat: 37.5583, lon: 126.7906,
    rounding: 'whole_f'
  },
  'shanghai': {
    station: 'ZSPD',  // Pudong
    lat: 31.1443, lon: 121.8083,
    rounding: 'whole_f'
  },
  'munich': {
    station: 'EDDM',
    lat: 48.3538, lon: 11.7861,
    rounding: 'whole_f'
  },
  'buenos aires': {
    station: 'SAEZ',  // Ezeiza
    lat: -34.5592, lon: -58.4156,
    rounding: 'whole_f'
  },
  'sao paulo': {
    station: 'SBGR',  // Guarulhos
    lat: -23.4356, lon: -46.4731,
    rounding: 'whole_f'
  },
  'ankara': {
    station: 'LTAC',  // Esenboğa
    lat: 40.1281, lon: 32.9951,
    rounding: 'whole_f'
  },
  'lucknow': {
    station: 'VILK',
    lat: 26.7606, lon: 80.8893,
    rounding: 'whole_f'
  },
  'tel aviv': {
    station: 'LLBG',  // Ben Gurion
    lat: 32.0114, lon: 34.8867,
    rounding: 'whole_f'
  },
  'tel aviv yafo': { alias: 'tel aviv' },
  'auckland': {
    station: 'NZAA',
    lat: -37.0082, lon: 174.7850,
    rounding: 'whole_f'
  },
  'wellington': {
    station: 'NZWN',
    lat: -41.3272, lon: 174.8051,
    rounding: 'whole_f'
  }
};

/**
 * Resolve a city name to its settlement station info.
 */
function resolveSettlement(cityKey) {
  const key = String(cityKey || '').toLowerCase().trim();
  const entry = SETTLEMENT_MAP[key];
  if (!entry) return null;
  if (entry.alias) return resolveSettlement(entry.alias);
  return { city: key, ...entry };
}

/**
 * Get the forecast coordinates for a city (settlement station coords).
 */
function getSettlementCoords(cityKey) {
  const info = resolveSettlement(cityKey);
  if (!info) return null;
  return { lat: info.lat, lon: info.lon, station: info.station };
}

/**
 * Round temperature according to market settlement rules.
 * Polymarket: daily high in °F, rounded to nearest whole degree.
 */
function roundForSettlement(tempC, rounding = 'whole_f') {
  if (rounding === 'whole_f') {
    const tempF = tempC * 9 / 5 + 32;
    return Math.round(tempF); // returns whole °F
  }
  return Math.round(tempC); // fallback: whole °C
}

/**
 * Check if a temp falls within a range after settlement rounding.
 */
function settleRangeCheck(tempC, lowF, highF) {
  const settled = roundForSettlement(tempC, 'whole_f');
  return settled >= lowF && settled <= highF;
}

/**
 * Check if a temp is above a threshold after settlement rounding.
 */
function settleAboveCheck(tempC, thresholdF) {
  const settled = roundForSettlement(tempC, 'whole_f');
  return settled > thresholdF;
}

/**
 * Check if a temp matches an exact value after settlement rounding.
 */
function settleExactCheck(tempC, targetF) {
  const settled = roundForSettlement(tempC, 'whole_f');
  return settled === targetF;
}

module.exports = {
  SETTLEMENT_MAP,
  resolveSettlement,
  getSettlementCoords,
  roundForSettlement,
  settleRangeCheck,
  settleAboveCheck,
  settleExactCheck
};
