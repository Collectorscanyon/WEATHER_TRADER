const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ENSEMBLE_BASE_WEIGHTS,
  normalizeCityKey,
  resolveCityCoords,
  sanitizeSourceReason,
  pickWttrForecastDay,
  makeSourceOutcome,
  buildSourceDiagnostics,
  getECMWFPayloadFailureReason
} = require('./quick-edge');

test('normalizeCityKey strips accents and normalizes separators', () => {
  assert.equal(normalizeCityKey('São   Paulo'), 'sao paulo');
  assert.equal(normalizeCityKey('tel-aviv-yafo'), 'tel aviv yafo');
  assert.equal(normalizeCityKey('New_York'), 'new york');
});

test('resolveCityCoords maps active city aliases to station coords', () => {
  const sao = resolveCityCoords('São Paulo');
  assert.equal(sao.found, true);
  assert.equal(sao.cityKey, 'sao paulo');
  assert.equal(sao.coordSource, 'station:SBSP');

  const telAviv = resolveCityCoords('tel aviv-yafo');
  assert.equal(telAviv.found, true);
  assert.equal(telAviv.cityKey, 'tel aviv');
  assert.equal(telAviv.coordSource, 'station:TLV');

  const newYork = resolveCityCoords('new york');
  assert.equal(newYork.found, true);
  assert.equal(newYork.cityKey, 'nyc');
  assert.equal(newYork.coordSource, 'station:JFK');

  const hongKong = resolveCityCoords('Hong Kong');
  assert.equal(hongKong.found, true);
  assert.equal(hongKong.cityKey, 'hong kong');
  assert.equal(hongKong.coordSource, 'station:HKG');

  const shanghai = resolveCityCoords('Shanghai');
  assert.equal(shanghai.found, true);
  assert.equal(shanghai.cityKey, 'shanghai');
  assert.equal(shanghai.coordSource, 'station:PVG');

  const singapore = resolveCityCoords('Singapore');
  assert.equal(singapore.found, true);
  assert.equal(singapore.cityKey, 'singapore');
  assert.equal(singapore.coordSource, 'station:SIN');
});

test('pickWttrForecastDay selects the requested target date instead of the first day', () => {
  const weather = [
    { date: '2026-03-10', maxtempC: '12', mintempC: '7' },
    { date: '2026-03-11', maxtempC: '15', mintempC: '9' }
  ];
  assert.deepEqual(pickWttrForecastDay(weather, '2026-03-11'), weather[1]);
  assert.equal(pickWttrForecastDay(weather, '2026-03-12'), null);
});

test('getECMWFPayloadFailureReason hard-fails bogus zero payloads but keeps real non-zero days', () => {
  assert.equal(getECMWFPayloadFailureReason(0, 0), 'invalid_zero_payload');
  assert.equal(getECMWFPayloadFailureReason(Number.NaN, 10), 'missing_daily_temperatures');
  assert.equal(getECMWFPayloadFailureReason(-1.2, 3.4), null);
  assert.equal(getECMWFPayloadFailureReason(0, 6.2), null);
});

test('sanitizeSourceReason classifies 429 as rate_limited and timeouts explicitly', () => {
  assert.equal(sanitizeSourceReason({ response: { status: 429 } }), 'rate_limited');
  assert.equal(sanitizeSourceReason({ code: 'ECONNABORTED' }), 'timeout');
  assert.equal(sanitizeSourceReason({ response: { status: 503 } }), 'http_503');
});

test('buildSourceDiagnostics emits structured provider status labels and reasons', () => {
  const diagnostics = buildSourceDiagnostics([
    makeSourceOutcome('ECMWF', { forecast: { avgTemp: 12.4, minTemp: 10.2, maxTemp: 14.6 } }),
    makeSourceOutcome('NOAA', { status: 'na', reason: 'non_us_city' }),
    makeSourceOutcome('Xweather', { status: 'misconfigured', reason: 'missing_credentials' }),
    makeSourceOutcome('wttr.in', { status: 'fail', reason: 'target_date_not_found' })
  ]);

  assert.deepEqual(diagnostics.sourceStatus, {
    ecmwf: 'ok',
    noaa: 'na',
    xweather: 'misconfigured',
    wttr: 'fail'
  });

  assert.deepEqual(diagnostics.sourceValues, {
    ecmwf: { status: 'ok', tempC: 12.4, minTempC: 10.2, maxTempC: 14.6 },
    noaa: { status: 'na', reason: 'non_us_city' },
    xweather: { status: 'misconfigured', reason: 'missing_credentials' },
    wttr: { status: 'fail', reason: 'target_date_not_found' }
  });

  assert.deepEqual(diagnostics.sourceReasons, {
    noaa: 'non_us_city',
    xweather: 'missing_credentials',
    wttr: 'target_date_not_found'
  });

  assert.deepEqual(diagnostics.ensembleFailureReasons, [
    'noaa:non_us_city',
    'xweather:missing_credentials',
    'wttr:target_date_not_found'
  ]);
});

test('ensemble weights comment and code stay aligned to current live weights', () => {
  assert.deepEqual(ENSEMBLE_BASE_WEIGHTS, {
    ECMWF: 0.30,
    'Open-Meteo': 0.40,
    NOAA: 0.20,
    Xweather: 0.05,
    'wttr.in': 0.05
  });
});
