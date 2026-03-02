/**
 * Agent contract helpers (Phase 1 scaffold)
 * Each agent exports: async run(input, ctx?) => structured output
 */

function assertObject(value, name = 'value') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
}

function toNumber(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function nowIso() {
  return new Date().toISOString();
}

module.exports = {
  assertObject,
  toNumber,
  nowIso
};
