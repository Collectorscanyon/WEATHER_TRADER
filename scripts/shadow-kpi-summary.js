#!/usr/bin/env node
/**
 * Shadow KPI summary + missing-sample watchdog
 *
 * Reads state/shadow-compare.jsonl and emits a summary snapshot for promotion readiness.
 * Optionally returns non-zero when sample cadence is unhealthy.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}
const DEFAULT_FILE = path.join(STATE_DIR, 'shadow-compare.jsonl');
const DEFAULT_SUMMARY_FILE = path.join(STATE_DIR, 'shadow-kpi-summary.json');
const ALERTS_FILE = path.join(STATE_DIR, 'shadow-alerts.jsonl');

const argv = process.argv.slice(2);

function hasFlag(flag) {
  return argv.includes(flag);
}

function getArg(name, fallback = null) {
  const direct = argv.find(a => a.startsWith(`--${name}=`));
  if (!direct) return fallback;
  const [, value] = direct.split('=');
  return value ?? fallback;
}

function getNum(name, fallback) {
  const raw = getArg(name, null);
  if (raw == null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function round(n, d = 2) {
  if (!Number.isFinite(n)) return null;
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return { rows: [], badLines: 0 };
  const txt = fs.readFileSync(file, 'utf8');
  const lines = txt.split(/\r?\n/).filter(Boolean);
  const rows = [];
  let badLines = 0;
  for (const line of lines) {
    try {
      rows.push(JSON.parse(line));
    } catch {
      badLines += 1;
    }
  }
  return { rows, badLines };
}

function latestTimestamp(rows = []) {
  let best = null;
  for (const r of rows) {
    const ts = r?.ts;
    if (!ts) continue;
    const t = new Date(ts).getTime();
    if (!Number.isFinite(t)) continue;
    if (best === null || t > best) best = t;
  }
  return best;
}

function appendAlert(event) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.appendFileSync(ALERTS_FILE, JSON.stringify(event) + '\n');
}

(function main() {
  const hours = Math.max(1, getNum('hours', 24));
  const expectedEveryMin = Math.max(1, getNum('expected-every-min', 30));
  const minCoverage = Math.max(0, Math.min(1, getNum('min-coverage', 0.7)));
  const maxSilenceMin = Math.max(1, getNum('max-silence-min', Math.max(90, expectedEveryMin * 3)));

  const file = getArg('file', DEFAULT_FILE);
  const summaryFile = getArg('summary-file', DEFAULT_SUMMARY_FILE);
  const alertIfMissing = hasFlag('--alert-if-missing');

  const now = Date.now();
  const windowStartMs = now - (hours * 60 * 60 * 1000);

  const { rows, badLines } = readJsonl(file);
  const inWindow = rows.filter(r => {
    const t = new Date(r?.ts || 0).getTime();
    return Number.isFinite(t) && t >= windowStartMs;
  });

  const attempts = inWindow.length;
  const expectedSamples = Math.max(1, Math.floor((hours * 60) / expectedEveryMin));
  const coveragePct = round((attempts / expectedSamples) * 100, 1) || 0;

  const okRows = inWindow.filter(r => r?.ok !== false && r?.quick && r?.agents && r?.diff);
  const failRows = inWindow.filter(r => r?.ok === false);

  let overlapPctSum = 0;
  let overlapPctN = 0;
  let quickQual = 0;
  let agentQual = 0;
  let overlapCount = 0;
  let quickOnlyCount = 0;
  let agentOnlyCount = 0;
  let quickTopEdgeSum = 0;
  let quickTopEdgeN = 0;
  let agentTopEdgeSum = 0;
  let agentTopEdgeN = 0;

  for (const r of okRows) {
    const q = Number(r.quick?.qualifying || 0);
    const a = Number(r.agents?.qualifying || 0);
    const o = Number(r.diff?.overlap || 0);
    const qo = Number(r.diff?.quickOnly || 0);
    const ao = Number(r.diff?.agentOnly || 0);

    quickQual += q;
    agentQual += a;
    overlapCount += o;
    quickOnlyCount += qo;
    agentOnlyCount += ao;

    const union = o + qo + ao;
    const runOverlapPct = union > 0 ? (100 * o / union) : 100;
    overlapPctSum += runOverlapPct;
    overlapPctN += 1;

    const qTop = Number(r.quick?.top?.[0]?.edge);
    const aTop = Number(r.agents?.top?.[0]?.edge);
    if (Number.isFinite(qTop)) {
      quickTopEdgeSum += qTop;
      quickTopEdgeN += 1;
    }
    if (Number.isFinite(aTop)) {
      agentTopEdgeSum += aTop;
      agentTopEdgeN += 1;
    }
  }

  const lastTs = latestTimestamp(rows);
  const minsSinceLast = lastTs == null ? null : round((now - lastTs) / 60000, 1);
  const sampleCoverage = attempts / expectedSamples;
  const failureRate = attempts > 0 ? failRows.length / attempts : 1;

  const gates = {
    cadenceCoverage: sampleCoverage >= minCoverage,
    recentSample: minsSinceLast != null && minsSinceLast <= maxSilenceMin,
    failureRateOk: failureRate <= 0.35
  };

  const alerts = [];
  if (!gates.cadenceCoverage) alerts.push(`Coverage low (${coveragePct}% < ${round(minCoverage * 100, 1)}%)`);
  if (!gates.recentSample) alerts.push(`No recent sample in ${maxSilenceMin}m (last ${minsSinceLast ?? 'n/a'}m)`);
  if (!gates.failureRateOk) alerts.push(`Failure rate high (${round(failureRate * 100, 1)}%)`);

  const status = alerts.length ? 'alert' : 'ok';

  const summary = {
    generatedAt: new Date(now).toISOString(),
    windowHours: hours,
    expectedEveryMin,
    thresholds: {
      minCoveragePct: round(minCoverage * 100, 1),
      maxSilenceMin,
      maxFailureRatePct: 35
    },
    files: {
      input: file,
      output: summaryFile
    },
    samples: {
      totalRows: rows.length,
      badLines,
      inWindow: attempts,
      expected: expectedSamples,
      coveragePct,
      ok: okRows.length,
      failed: failRows.length,
      failureRatePct: round(failureRate * 100, 1),
      lastSampleTs: lastTs == null ? null : new Date(lastTs).toISOString(),
      minsSinceLast
    },
    signalComparison: {
      avgQuickQualifying: okRows.length ? round(quickQual / okRows.length, 2) : 0,
      avgAgentQualifying: okRows.length ? round(agentQual / okRows.length, 2) : 0,
      avgOverlapPct: overlapPctN ? round(overlapPctSum / overlapPctN, 1) : 0,
      totalOverlap: overlapCount,
      totalQuickOnly: quickOnlyCount,
      totalAgentOnly: agentOnlyCount,
      avgTopEdgeQuick: quickTopEdgeN ? round(quickTopEdgeSum / quickTopEdgeN, 2) : null,
      avgTopEdgeAgent: agentTopEdgeN ? round(agentTopEdgeSum / agentTopEdgeN, 2) : null
    },
    gates,
    status,
    alerts
  };

  fs.mkdirSync(path.dirname(summaryFile), { recursive: true });
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2));

  console.log(JSON.stringify(summary, null, 2));

  if (alertIfMissing && status === 'alert') {
    const event = {
      ts: new Date(now).toISOString(),
      status,
      alerts,
      minsSinceLast,
      coveragePct,
      failureRatePct: round(failureRate * 100, 1)
    };
    appendAlert(event);
    console.error(`ALERT shadow-watchdog: ${alerts.join(' | ')}`);
    process.exit(2);
  }
})();
