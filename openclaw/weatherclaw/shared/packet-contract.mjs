export const COUNCIL_OUTPUT_ENUM = Object.freeze([
  'APPROVED',
  'APPROVED_SMALL',
  'WATCHLIST',
  'REJECTED',
  'BLOCKED_INFRA',
  'BLOCKED_DATA'
]);

export const PACKET_TYPES = Object.freeze([
  'forecast_packet',
  'mispricing_packet',
  'risk_gate_packet',
  'execution_readiness_packet',
  'position_recon_packet',
  'council_decision_packet',
  'general_summary_packet'
]);

export const PACKET_AUTHORITATIVE_VALUES = Object.freeze(['yes', 'no', 'mixed']);
export const PACKET_CONFIDENCE_VALUES = Object.freeze(['low', 'medium', 'high']);
export const PACKET_FAILURE_CLASSES = Object.freeze([
  'NONE',
  'AUTH_MISSING',
  'BACKEND_UNAVAILABLE',
  'TIMEOUT',
  'STALE_SCAN',
  'BANKR_DEGRADED',
  'NON_AUTHORITATIVE_LOCAL',
  'TRUTH_SPLIT',
  'MALFORMED_RESPONSE',
  'FAIL_CLOSED',
  'MISSING_UPSTREAM_PACKET',
  'EXECUTION_DISABLED',
  'RISK_VETO'
]);

export function isCouncilOutput(value) {
  return COUNCIL_OUTPUT_ENUM.includes(value);
}

export function isPacketType(value) {
  return PACKET_TYPES.includes(value);
}

export function isFailureClass(value) {
  return PACKET_FAILURE_CLASSES.includes(value);
}

export function createPacket(input = {}) {
  return {
    schemaVersion: 1,
    packetType: input.packetType ?? null,
    agentId: input.agentId ?? null,
    lane: input.lane ?? null,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    ttlMs: Number.isFinite(Number(input.ttlMs)) ? Number(input.ttlMs) : 10 * 60 * 1000,
    topicId: input.topicId ?? null,
    role: input.role ?? input.agentId ?? null,
    status: input.status ?? 'healthy',
    authoritative: input.authoritative ?? 'yes',
    failureClass: input.failureClass ?? 'NONE',
    statusDetail: input.statusDetail ?? '',
    inputsUsed: Array.isArray(input.inputsUsed) ? input.inputsUsed : [],
    claim: input.claim ?? '',
    confidence: input.confidence ?? 'medium',
    recommendation: input.recommendation ?? 'WATCHLIST',
    blockers: Array.isArray(input.blockers) ? input.blockers : [],
    handoff: input.handoff ?? 'none',
    payload: input.payload && typeof input.payload === 'object' ? input.payload : {}
  };
}

export function validatePacket(packet, options = {}) {
  const errors = [];
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();

  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) {
    return { ok: false, errors: ['packet must be an object'], stale: true, ageMs: null };
  }

  if (!Number.isInteger(packet.schemaVersion) || packet.schemaVersion < 1) {
    errors.push('schemaVersion must be an integer >= 1');
  }

  if (!isPacketType(packet.packetType)) {
    errors.push(`invalid packetType: ${packet.packetType}`);
  }

  if (options.expectedType && packet.packetType !== options.expectedType) {
    errors.push(`expected packetType ${options.expectedType} but received ${packet.packetType}`);
  }

  if (typeof packet.agentId !== 'string' || !packet.agentId.trim()) {
    errors.push('agentId must be a non-empty string');
  }

  if (typeof packet.lane !== 'string' || !packet.lane.trim()) {
    errors.push('lane must be a non-empty string');
  }

  const generatedAtMs = Date.parse(packet.generatedAt || '');
  if (!Number.isFinite(generatedAtMs)) {
    errors.push('generatedAt must be a valid ISO timestamp');
  }

  const ttlMs = Number(packet.ttlMs);
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    errors.push('ttlMs must be a positive number');
  }

  if (!PACKET_AUTHORITATIVE_VALUES.includes(packet.authoritative)) {
    errors.push(`authoritative must be one of ${PACKET_AUTHORITATIVE_VALUES.join(', ')}`);
  }

  if (!isFailureClass(packet.failureClass)) {
    errors.push(`invalid failureClass: ${packet.failureClass}`);
  }

  if (!PACKET_CONFIDENCE_VALUES.includes(packet.confidence)) {
    errors.push(`confidence must be one of ${PACKET_CONFIDENCE_VALUES.join(', ')}`);
  }

  if (!isCouncilOutput(packet.recommendation)) {
    errors.push(`invalid recommendation: ${packet.recommendation}`);
  }

  if (!Array.isArray(packet.inputsUsed)) {
    errors.push('inputsUsed must be an array');
  }

  if (!Array.isArray(packet.blockers)) {
    errors.push('blockers must be an array');
  }

  if (typeof packet.role !== 'string' || !packet.role.trim()) {
    errors.push('role must be a non-empty string');
  }

  if (typeof packet.status !== 'string' || !packet.status.trim()) {
    errors.push('status must be a non-empty string');
  }

  if (typeof packet.statusDetail !== 'string') {
    errors.push('statusDetail must be a string');
  }

  if (typeof packet.claim !== 'string') {
    errors.push('claim must be a string');
  }

  if (typeof packet.handoff !== 'string' || !packet.handoff.trim()) {
    errors.push('handoff must be a non-empty string');
  }

  if (packet.payload == null || typeof packet.payload !== 'object' || Array.isArray(packet.payload)) {
    errors.push('payload must be an object');
  }

  const ageMs = Number.isFinite(generatedAtMs) ? Math.max(0, now - generatedAtMs) : null;
  const stale = Number.isFinite(ageMs) && Number.isFinite(ttlMs) ? ageMs > ttlMs : true;

  return {
    ok: errors.length === 0,
    errors,
    stale,
    ageMs,
    expiresAt: Number.isFinite(generatedAtMs) && Number.isFinite(ttlMs) ? new Date(generatedAtMs + ttlMs).toISOString() : null
  };
}
