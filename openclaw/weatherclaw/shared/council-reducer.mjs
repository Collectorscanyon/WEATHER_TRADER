import { validatePacket } from './packet-contract.mjs';

export const COUNCIL_PRECEDENCE = Object.freeze([
  'BLOCKED_INFRA',
  'BLOCKED_DATA',
  'REJECTED',
  'WATCHLIST',
  'APPROVED_SMALL',
  'APPROVED'
]);

const REQUIRED_PACKET_TYPES = Object.freeze({
  forecast: 'forecast_packet',
  mispricing: 'mispricing_packet',
  risk: 'risk_gate_packet',
  execution: 'execution_readiness_packet',
  position: 'position_recon_packet'
});

function normalizeCanonicalExecutor(value) {
  if (value === 'dashboard') return 'dashboard/server.js';
  return value;
}

function recommendationRank(value) {
  const idx = COUNCIL_PRECEDENCE.indexOf(value);
  return idx === -1 ? Number.POSITIVE_INFINITY : idx;
}

function bestByPrecedence(values) {
  return [...values].sort((a, b) => recommendationRank(a) - recommendationRank(b))[0];
}

function packetBlockedData(packet, validation) {
  if (!validation.ok || validation.stale) return true;
  if (packet.authoritative === 'no' && (packet.recommendation === 'APPROVED' || packet.recommendation === 'APPROVED_SMALL')) return true;
  return packet.recommendation === 'BLOCKED_DATA';
}

function packetBlockedInfra(packet) {
  return packet.recommendation === 'BLOCKED_INFRA';
}

function toArray(value) {
  return Array.isArray(value) ? value : [];
}

export function reduceCouncilDecision(input, options = {}) {
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  const packets = {
    forecast: input?.forecast,
    mispricing: input?.mispricing,
    risk: input?.risk,
    execution: input?.execution,
    position: input?.position
  };

  const reasons = [];
  const validations = {};

  for (const [lane, expectedType] of Object.entries(REQUIRED_PACKET_TYPES)) {
    const packet = packets[lane];
    if (!packet) {
      validations[lane] = { ok: false, stale: true, errors: [`missing ${lane} packet`] };
      reasons.push(`missing packet: ${lane}`);
      continue;
    }
    const validation = validatePacket(packet, { expectedType, now });
    validations[lane] = validation;
    if (!validation.ok) reasons.push(`${lane} invalid: ${validation.errors.join('; ')}`);
    if (validation.stale) reasons.push(`${lane} stale`);
  }

  const presentPackets = Object.values(packets).filter(Boolean);
  const recommendations = presentPackets.map(packet => packet.recommendation);

  const executionPacket = packets.execution;
  const executionPayload = executionPacket?.payload || {};
  const canonicalExecutor = normalizeCanonicalExecutor(executionPayload.canonicalExecutor);
  const executionInfraReasons = [];
  if (executionPacket) {
    if (canonicalExecutor && canonicalExecutor !== 'dashboard/server.js') executionInfraReasons.push(`canonical executor mismatch: ${canonicalExecutor}`);
    if (executionPayload.liveTradingEnabled === false) executionInfraReasons.push('live trading disabled');
    if (executionPayload.executionEnabled === false) executionInfraReasons.push('execution disabled');
    if (executionPayload.bankrReachable === false) executionInfraReasons.push('Bankr not reachable enough for send-path');
    if (executionPayload.sendPathReady === false && (executionPacket.recommendation === 'APPROVED' || executionPacket.recommendation === 'APPROVED_SMALL')) {
      executionInfraReasons.push('execution packet marked approving while sendPathReady=false');
    }
  }

  if (executionInfraReasons.length > 0 || recommendations.some(value => value === 'BLOCKED_INFRA')) {
    return {
      finalState: 'BLOCKED_INFRA',
      reasons: [...reasons, ...executionInfraReasons],
      validations,
      precedence: COUNCIL_PRECEDENCE,
      derived: {
        riskVeto: Boolean(packets.risk?.payload?.veto),
        mixedAuthority: presentPackets.some(packet => packet.authoritative === 'mixed'),
        truthSplit: Boolean(packets.position?.payload?.truthSplit) || packets.position?.failureClass === 'TRUTH_SPLIT'
      }
    };
  }

  const truthSplit = Boolean(packets.position?.payload?.truthSplit) || packets.position?.failureClass === 'TRUTH_SPLIT';
  const anyBlockedData = Object.entries(packets).some(([lane, packet]) => packet && packetBlockedData(packet, validations[lane]));
  const anyMissingOrInvalid = Object.values(validations).some(validation => !validation.ok || validation.stale);
  if (truthSplit || anyBlockedData || anyMissingOrInvalid) {
    if (truthSplit) reasons.push('position truth split detected');
    return {
      finalState: 'BLOCKED_DATA',
      reasons,
      validations,
      precedence: COUNCIL_PRECEDENCE,
      derived: {
        riskVeto: Boolean(packets.risk?.payload?.veto),
        mixedAuthority: presentPackets.some(packet => packet.authoritative === 'mixed'),
        truthSplit
      }
    };
  }

  const riskVeto = Boolean(packets.risk?.payload?.veto) || packets.risk?.failureClass === 'RISK_VETO';
  if (riskVeto || recommendations.some(value => value === 'REJECTED')) {
    if (riskVeto) reasons.push('risk veto active');
    return {
      finalState: 'REJECTED',
      reasons,
      validations,
      precedence: COUNCIL_PRECEDENCE,
      derived: {
        riskVeto,
        mixedAuthority: presentPackets.some(packet => packet.authoritative === 'mixed'),
        truthSplit
      }
    };
  }

  if (recommendations.some(value => value === 'WATCHLIST')) {
    return {
      finalState: 'WATCHLIST',
      reasons,
      validations,
      precedence: COUNCIL_PRECEDENCE,
      derived: {
        riskVeto,
        mixedAuthority: presentPackets.some(packet => packet.authoritative === 'mixed'),
        truthSplit
      }
    };
  }

  const mixedAuthority = presentPackets.some(packet => packet.authoritative === 'mixed');
  if (mixedAuthority || recommendations.some(value => value === 'APPROVED_SMALL')) {
    if (mixedAuthority) reasons.push('one or more packets marked mixed authority');
    return {
      finalState: 'APPROVED_SMALL',
      reasons,
      validations,
      precedence: COUNCIL_PRECEDENCE,
      derived: {
        riskVeto,
        mixedAuthority,
        truthSplit
      }
    };
  }

  const finalState = recommendations.length ? bestByPrecedence(toArray(recommendations)) : 'BLOCKED_DATA';
  return {
    finalState: finalState === 'APPROVED' ? 'APPROVED' : 'WATCHLIST',
    reasons,
    validations,
    precedence: COUNCIL_PRECEDENCE,
    derived: {
      riskVeto,
      mixedAuthority,
      truthSplit
    }
  };
}

export function reduceCouncilState(input, options = {}) {
  return reduceCouncilDecision(input, options).finalState;
}
