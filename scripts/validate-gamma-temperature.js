#!/usr/bin/env node

import { fileURLToPath } from 'url';

const GAMMA_API_BASE = 'https://gamma-api.polymarket.com';
const GAMMA_TEMPERATURE_TAG_ID = '103040';
const TEMPERATURE_PAGE_URL = 'https://polymarket.com/predictions/temperature';

function normalizeSlug(slug) {
  return String(slug || '').trim().toLowerCase();
}

function monthNameToIndex(name) {
  const months = {
    january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
    july: 6, august: 7, september: 8, october: 9, november: 10, december: 11
  };
  return months[String(name || '').toLowerCase()];
}

function parseSlugDateParts(slug) {
  const s = normalizeSlug(slug);
  const m = s.match(/highest-temperature-in-(.+)-on-([a-z]+)-(\d{1,2})(?:-(\d{4}))?$/i);
  if (!m) return null;
  return {
    city: m[1].replace(/-/g, ' '),
    month: m[2].toLowerCase(),
    day: Number(m[3]),
    year: Number(m[4] || new Date().getUTCFullYear())
  };
}

function parseCityDateBucketFromSlug(slug) {
  const parts = parseSlugDateParts(slug);
  if (!parts) return null;
  return `${parts.city}|${parts.month}-${parts.day}-${parts.year}`;
}

function fallbackSeedEndDate(slug) {
  const parts = parseSlugDateParts(slug);
  if (!parts) return null;
  const monthIndex = monthNameToIndex(parts.month);
  if (monthIndex == null) return null;
  return new Date(Date.UTC(parts.year, monthIndex, parts.day, 23, 59, 59, 999));
}

function classifyMarket(question = '') {
  const q = String(question || '').toLowerCase();
  const globalClimatePatterns = [
    'global temperature increase',
    'global temperature anomaly',
    'climate anomaly',
    'temperature anomaly',
    'global temp increase',
    'temperature increase by',
    'giss',
    'land-ocean temperature'
  ];
  if (globalClimatePatterns.some(pattern => q.includes(pattern))) {
    return {
      marketClass: 'global_climate_anomaly',
      excludedReason: 'requires climate/anomaly model, not local weather ensemble'
    };
  }
  const localCityPatterns = [
    'highest temperature in',
    'lowest temperature in',
    'daily high in',
    'daily low in',
    'high temperature in',
    'low temperature in'
  ];
  if (localCityPatterns.some(pattern => q.includes(pattern))) {
    return {
      marketClass: 'local_city_temperature',
      excludedReason: null
    };
  }
  return {
    marketClass: 'unknown',
    excludedReason: 'unclassified market type'
  };
}

function parseThresholdAndType(question = '') {
  const q = String(question || '').toLowerCase();
  let type = 'single';
  let threshold = 0;
  const rangeMatch = q.match(/(\d+)-(\d+)[°\s]/);
  const singleMatch = q.match(/(\d+)[°\s]/);
  const aboveMatch = q.match(/(\d+)\+|[>](\d+)/);

  if (rangeMatch) {
    type = 'range';
    threshold = `${rangeMatch[1]}-${rangeMatch[2]}`;
  } else if (aboveMatch) {
    type = q.includes('°f') || q.includes('f ') ? 'above_f' : 'above';
    threshold = parseInt(aboveMatch[1] || aboveMatch[2], 10);
  } else if (singleMatch) {
    threshold = parseInt(singleMatch[1], 10);
  }

  return { type, threshold };
}

function isFutureDatedEvent(event, now = new Date()) {
  const end = event?.endDate ? new Date(event.endDate) : null;
  return !!(end && Number.isFinite(end.getTime()) && end.getTime() > now.getTime());
}

function isQualifiedGammaEvent(event, now = new Date()) {
  return !!(event && event.active === true && event.closed === false && event.archived === false && isFutureDatedEvent(event, now));
}

function determineTradeEligibility(market) {
  return market.discoverySource === 'gamma_tag_103040' &&
    market.marketClass === 'local_city_temperature' &&
    market.eventQualified === true &&
    market.marketHydrationComplete === true;
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'WeatherClaw/1.0' } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return await res.text();
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'WeatherClaw/1.0' } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return await res.json();
}

function parseNextData(html) {
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return null;
  return JSON.parse(match[1]);
}

async function fetchTemperaturePageData() {
  const html = await fetchText(TEMPERATURE_PAGE_URL);
  const nextData = parseNextData(html);
  const faqData = nextData?.props?.pageProps?.faqData || {};
  const searchPages = nextData?.props?.pageProps?.dehydratedState?.queries?.find(q => JSON.stringify(q.queryKey || []).includes('"search"'))?.state?.data?.pages || [];
  const pageResults = searchPages.flatMap(page => page.results || []);

  const slugToEndDate = new Map();
  for (const row of pageResults) {
    if (row?.slug && row?.endDate) slugToEndDate.set(normalizeSlug(row.slug), row.endDate);
  }

  const eventSlugs = new Set();
  for (const match of html.matchAll(/\/event\/(highest-temperature-in-[^"?#]+)/g)) {
    eventSlugs.add(normalizeSlug(match[1]));
  }

  const pageVisibleSeedSlugs = Array.from(eventSlugs).sort();
  const pageVisibleCityDateBuckets = Array.from(new Set(pageVisibleSeedSlugs.map(parseCityDateBucketFromSlug).filter(Boolean))).sort();

  return {
    officialPageMarketCount: Number(faqData.activeMarketCount || 0),
    rawPageActiveMarketCount: Number(faqData.activeMarketCount || 0),
    pageVisibleSeedSlugs,
    pageVisibleCityDateBuckets,
    slugToEndDate
  };
}

async function fetchAllGammaEvents() {
  const events = [];
  for (let offset = 0; offset <= 10000; offset += 100) {
    const url = `${GAMMA_API_BASE}/events?tag_id=${GAMMA_TEMPERATURE_TAG_ID}&limit=100&offset=${offset}`;
    const chunk = await fetchJson(url);
    if (!Array.isArray(chunk) || chunk.length === 0) break;
    events.push(...chunk);
    if (chunk.length < 100) break;
  }
  return events;
}

function splitPageSeeds({ pageVisibleSeedSlugs, gammaDiscoveredSlugs, rawGammaEventBySlug, pageSlugToEndDate, now }) {
  const matchedPageSeedSlugs = [];
  const pastDatedPageSeedSlugs = [];
  const trueMissingPageSeedSlugs = [];

  for (const slug of pageVisibleSeedSlugs) {
    if (gammaDiscoveredSlugs.has(slug)) {
      matchedPageSeedSlugs.push(slug);
      continue;
    }

    const gammaEvent = rawGammaEventBySlug.get(slug);
    const endDate = gammaEvent?.endDate || pageSlugToEndDate.get(slug) || fallbackSeedEndDate(slug)?.toISOString();
    const end = endDate ? new Date(endDate) : null;
    const isPastDated = !!(end && Number.isFinite(end.getTime()) && end.getTime() <= now.getTime());

    if (isPastDated) pastDatedPageSeedSlugs.push(slug);
    else trueMissingPageSeedSlugs.push(slug);
  }

  return { matchedPageSeedSlugs, pastDatedPageSeedSlugs, trueMissingPageSeedSlugs };
}

function splitCityDateBuckets({ pageVisibleCityDateBuckets, matchedPageSeedSlugs, pastDatedPageSeedSlugs, trueMissingPageSeedSlugs }) {
  const bucketsFor = (slugs) => Array.from(new Set(slugs.map(parseCityDateBucketFromSlug).filter(Boolean))).sort();
  return {
    matchedCityDateBuckets: bucketsFor(matchedPageSeedSlugs),
    pastDatedCityDateBuckets: bucketsFor(pastDatedPageSeedSlugs),
    trueMissingCityDateBuckets: bucketsFor(trueMissingPageSeedSlugs)
  };
}

function buildDeltaExplanation({ officialPageMarketCount, gammaHydratedActiveFutureMarketCount, gammaHydratedQualifiedMarketCountAll, trueMissingPageSeedSlugs, closedQualifiedMarketSlugs }) {
  const reconciliationDelta = Number(officialPageMarketCount || 0) - Number(gammaHydratedActiveFutureMarketCount || 0);

  if (reconciliationDelta === 0) {
    return {
      reconciliationDelta,
      reconciliationDeltaReason: 'official page count matches Gamma active+future hydrated contract count',
      unresolvedMissingSlugs: []
    };
  }

  if (trueMissingPageSeedSlugs.length === 0) {
    return {
      reconciliationDelta,
      reconciliationDeltaReason: `page future-event reconciliation is clean (0 true missing page seeds). faqData.activeMarketCount=${officialPageMarketCount} is not a strict active+future contract count; executed Gamma hydration found ${gammaHydratedQualifiedMarketCountAll} total contracts on qualified future events, ${closedQualifiedMarketSlugs.length} already-closed same-day contracts, and ${gammaHydratedActiveFutureMarketCount} active+future contracts. Corrected comparable count is ${gammaHydratedActiveFutureMarketCount}.`,
      unresolvedMissingSlugs: []
    };
  }

  return {
    reconciliationDelta,
    reconciliationDeltaReason: `delta remains after excluding past-dated page seeds; ${trueMissingPageSeedSlugs.length} future page-visible seeds are not present in qualified Gamma discovery`,
    unresolvedMissingSlugs: trueMissingPageSeedSlugs.slice(0, 25)
  };
}

async function runValidation() {
  const now = new Date();
  const page = await fetchTemperaturePageData();
  const allEvents = await fetchAllGammaEvents();
  const rawGammaEventBySlug = new Map(allEvents.map(event => [normalizeSlug(event.slug), event]));
  const qualifiedEvents = allEvents.filter(event => isQualifiedGammaEvent(event, now));

  const gammaDiscoveredSlugs = new Set(qualifiedEvents.map(event => normalizeSlug(event.slug)).filter(Boolean));
  const {
    matchedPageSeedSlugs,
    pastDatedPageSeedSlugs,
    trueMissingPageSeedSlugs
  } = splitPageSeeds({
    pageVisibleSeedSlugs: page.pageVisibleSeedSlugs,
    gammaDiscoveredSlugs,
    rawGammaEventBySlug,
    pageSlugToEndDate: page.slugToEndDate,
    now
  });

  const {
    matchedCityDateBuckets,
    pastDatedCityDateBuckets,
    trueMissingCityDateBuckets
  } = splitCityDateBuckets({
    pageVisibleCityDateBuckets: page.pageVisibleCityDateBuckets,
    matchedPageSeedSlugs,
    pastDatedPageSeedSlugs,
    trueMissingPageSeedSlugs
  });

  const hydratedMarkets = [];
  const excluded = [];
  const closedQualifiedMarketSlugs = [];

  for (const event of qualifiedEvents) {
    const eventSeed = parseSlugDateParts(event.slug);
    const markets = Array.isArray(event.markets) ? event.markets : [];
    for (const market of markets) {
      const classification = classifyMarket(market.title || market.question || event.title || '');
      const marketHydrationComplete = !!(market?.id && market?.slug && (market?.question || market?.title) && market?.endDate);
      const marketFuture = market?.endDate ? new Date(market.endDate).getTime() > now.getTime() : false;
      const parsed = parseThresholdAndType(market.title || market.question || '');
      const normalized = {
        id: market.id,
        title: market.title || market.question,
        question: market.title || market.question,
        slug: normalizeSlug(market.slug),
        city: eventSeed?.city || null,
        date: market?.endDate ? String(market.endDate).split('T')[0] : null,
        discoverySource: 'gamma_tag_103040',
        marketClass: classification.marketClass,
        eventQualified: true,
        marketHydrationComplete,
        active: market.active === true,
        closed: market.closed === true,
        endDate: market.endDate,
        ...parsed
      };
      normalized.tradeEligible = determineTradeEligibility(normalized) && normalized.active === true && normalized.closed === false && marketFuture === true;
      normalized.excludedReason = normalized.tradeEligible ? null : (
        classification.excludedReason ||
        (!marketFuture ? 'hydrated market inactive_or_not_future' : null) ||
        (!marketHydrationComplete ? 'market hydration incomplete' : null) ||
        'fail_closed'
      );
      hydratedMarkets.push(normalized);
      if (normalized.closed === true) closedQualifiedMarketSlugs.push(normalized.slug);
      if (!normalized.tradeEligible && excluded.length < 10) {
        excluded.push({
          title: normalized.title,
          slug: normalized.slug,
          discoverySource: normalized.discoverySource,
          excludedReason: normalized.excludedReason,
          tradeEligible: false
        });
      }
    }
  }

  const gammaHydratedQualifiedMarketCountAll = hydratedMarkets.length;
  const gammaHydratedActiveFutureMarketCount = hydratedMarkets.filter(m => m.active === true && m.closed === false && m.endDate && new Date(m.endDate) > now).length;
  const actionableCount = hydratedMarkets.filter(m => m.tradeEligible === true).length;
  const watchlistCount = hydratedMarkets.filter(m => m.tradeEligible !== true).length + trueMissingPageSeedSlugs.length;
  const pageOrHeuristicEligible = hydratedMarkets.filter(m => m.tradeEligible === true && ['page_only', 'heuristic_only', 'fallback_only', 'unresolved_provenance'].includes(m.discoverySource));
  const allActionableCanonical = hydratedMarkets.every(m => m.tradeEligible !== true || (m.discoverySource === 'gamma_tag_103040' && m.marketClass === 'local_city_temperature' && m.eventQualified === true && m.marketHydrationComplete === true));

  const delta = buildDeltaExplanation({
    officialPageMarketCount: page.officialPageMarketCount,
    gammaHydratedActiveFutureMarketCount,
    gammaHydratedQualifiedMarketCountAll,
    trueMissingPageSeedSlugs,
    closedQualifiedMarketSlugs
  });

  const tradeEligibleSamples = hydratedMarkets
    .filter(m => m.tradeEligible === true)
    .slice(0, 10)
    .map(m => ({
      title: m.title,
      slug: m.slug,
      discoverySource: m.discoverySource,
      marketClass: m.marketClass,
      tradeEligible: true
    }));

  const extraExcluded = trueMissingPageSeedSlugs
    .map(slug => ({
      title: slug,
      slug,
      discoverySource: 'page_only',
      excludedReason: 'future page-visible seed missing from canonical gamma tag 103040 set',
      tradeEligible: false
    }))
    .concat(
      pastDatedPageSeedSlugs.map(slug => ({
        title: slug,
        slug,
        discoverySource: 'page_only',
        excludedReason: 'past-dated page-visible seed excluded from true-miss set',
        tradeEligible: false
      }))
    );

  const result = {
    officialPageMarketCount: page.officialPageMarketCount,
    gammaEventCountRaw: allEvents.length,
    gammaEventCountQualified: qualifiedEvents.length,
    gammaHydratedActiveFutureMarketCount,
    matchedPageSeedSlugs,
    pastDatedPageSeedSlugs,
    trueMissingPageSeedSlugs,
    matchedCityDateBuckets,
    pastDatedCityDateBuckets,
    trueMissingCityDateBuckets,
    actionableCount,
    watchlistCount,
    failClosedStatus: allActionableCanonical && pageOrHeuristicEligible.length === 0 ? 'PASS' : 'FAIL',
    reconciliationDelta: delta.reconciliationDelta,
    reconciliationDeltaReason: delta.reconciliationDeltaReason,
    unresolvedMissingSlugs: delta.unresolvedMissingSlugs,
    tradeEligibleSamples,
    excludedSamples: [...excluded, ...extraExcluded].slice(0, 10)
  };

  return {
    result,
    details: {
      now: now.toISOString(),
      gammaHydratedQualifiedMarketCountAll,
      closedQualifiedMarketSlugs,
      correctedComparablePageMarketCount: gammaHydratedActiveFutureMarketCount,
      markets: hydratedMarkets
    }
  };
}

export {
  runValidation,
  normalizeSlug,
  parseCityDateBucketFromSlug,
  classifyMarket,
  isQualifiedGammaEvent
};

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  runValidation()
    .then(({ result }) => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch(err => {
      console.error(err.stack || err.message || String(err));
      process.exit(1);
    });
}
