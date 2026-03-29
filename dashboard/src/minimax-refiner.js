#!/usr/bin/env node
/**
 * Minimax M2.7 Highspeed Refinement Layer
 * 
 * Takes ensemble probability + GFS member data and gets a
 * quant-meteorologist refinement from Minimax M2.7.
 * 
 * This is the "Claude-style" final probability boost.
 */

const axios = require('axios');

const MINIMAX_API_URL = 'https://api.minimax.io/v1/chat/completions';

/**
 * Get refined probability from Minimax M2.7.
 * 
 * @param {object} edgeObj - edge data from scanner
 * @param {array} gfsMembersC - array of max temps in °C from GFS ensemble
 * @returns {object} - { refinedProb, reasoning, edge, confidence }
 */
async function getMinimaxRefinedProbability(edgeObj, gfsMembersC) {
  const apiKey = process.env.MINIMAX_API_KEY;
  if (!apiKey) return null;

  const membersF = gfsMembersC.map(c => Math.round((c * 9 / 5 + 32) * 10) / 10);
  const station = edgeObj.settlementStation || 'unknown';
  const market = edgeObj.market || edgeObj.question || 'unknown market';
  const marketProb = edgeObj.marketProb ?? edgeObj.forecastProb ?? 50;
  const forecastProb = edgeObj.forecastProb ?? 50;

  const ensembleFraction = edgeObj.ensembleFraction != null ? `${Math.round(edgeObj.ensembleFraction * 100)}%` : 'N/A';
  const sourceAgreement = edgeObj.sourceAgreement != null ? `${edgeObj.sourceAgreement} of ${edgeObj.sourceCount || '?'} sources` : 'N/A';
  const ensembleSpread = edgeObj.ensembleSpread != null ? `${edgeObj.ensembleSpread}°C σ` : 'N/A';
  const direction = edgeObj.direction || 'unknown';
  const hoursToEnd = edgeObj.hoursToEnd != null ? `${edgeObj.hoursToEnd}h` : 'N/A';

  const prompt = `You are a world-class meteorologist and Polymarket quant trader specializing in binary weather markets.

=== MARKET ===
"${market}"
Direction: ${direction}
Market price: ${marketProb}% YES
Hours to resolution: ${hoursToEnd}

=== ENSEMBLE SIGNALS ===
GFS 31-member max temps (°F) for ${station}:
${membersF.join(', ')}

GFS ensemble fraction saying YES: ${ensembleFraction}
Ensemble spread (σ): ${ensembleSpread}
Blended forecast probability: ${forecastProb}% YES
Source model agreement: ${sourceAgreement}

=== YOUR TASK ===
1. Are GFS members clustered (low spread = high confidence) or scattered (high spread = uncertain)?
2. Does the ensemble fraction support the trade direction strongly or weakly?
3. Is the market price a clear mispricing given all signals?
4. Any meteorological reasons the ensemble could be systematically wrong (urban heat bias, coastal effects, season)?

Output ONLY valid JSON (no markdown, no explanation):
{"refinedProb": <0-100>, "reasoning": "<one crisp sentence explaining the key signal>", "confidence": <0-100>}`;

  try {
    const res = await axios.post(MINIMAX_API_URL, {
      model: 'MiniMax-M2.7-highspeed',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.0,
      max_tokens: 300
    }, {
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: 15000
    });

    const text = res?.data?.choices?.[0]?.message?.content || '';
    
    // Parse JSON from response (handle markdown wrapping)
    const jsonMatch = text.match(/\{[^}]+\}/);
    if (!jsonMatch) return null;
    
    const parsed = JSON.parse(jsonMatch[0]);
    
    return {
      refinedProb: Number(parsed.refinedProb) || forecastProb,
      reasoning: parsed.reasoning || '',
      confidence: Number(parsed.confidence) || 50,
      rawResponse: text.slice(0, 200)
    };
  } catch (e) {
    // Don't let Minimax failure break the scan
    return null;
  }
}

/**
 * Apply Minimax refinement to an edge object.
 * Blends ensemble prob with Minimax refined prob (70/30 weight).
 */
async function refineEdge(edgeObj, gfsMembersC) {
  const refinement = await getMinimaxRefinedProbability(edgeObj, gfsMembersC);
  if (!refinement) return { ...edgeObj, probabilityMethod: (edgeObj.probabilityMethod || 'ensemble') + '_no_minimax' };

  // Blend: 70% ensemble, 30% Minimax
  const ensembleProb = edgeObj.forecastProb ?? 50;
  const blendedProb = Math.round(ensembleProb * 0.7 + refinement.refinedProb * 0.3);
  
  return {
    ...edgeObj,
    forecastProb: blendedProb,
    rawEnsembleProb: ensembleProb,
    minimaxProb: refinement.refinedProb,
    minimaxReasoning: refinement.reasoning,
    minimaxConfidence: refinement.confidence,
    probabilityMethod: (edgeObj.probabilityMethod || 'ensemble') + '_minimax_m2.7'
  };
}

module.exports = {
  getMinimaxRefinedProbability,
  refineEdge
};
