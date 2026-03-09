/**
 * bankr-executor.js - Bankr API Integration for WeatherClaw
 * 
 * Uses Bankr's ASYNC JOB API (not REST endpoints)
 * 1. POST /agent/prompt - Submit prompt
 * 2. GET /agent/job/{jobId} - Poll until complete
 * 
 * API Docs: https://docs.bankr.bot/
 */

const axios = require('axios');
const winston = require('winston');

const BANKR_API_URL = (process.env.BANKRBOT_API_URL || 'https://api.bankr.bot').replace(/\/+$/, '').replace(/\/v1$/, '');

// Logger setup
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      )
    })
  ]
});

/**
 * Normalize raw Bankr job status strings into canonical status enum:
 * idle | submitting | pending | completed | completed_empty | timeout | failed | stale_cache | terminal_error
 */
function normalizeBankrStatus(rawStatus) {
  if (!rawStatus) return 'pending';
  const s = String(rawStatus).toLowerCase().trim();
  if (s === 'completed') return 'completed';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'cancelled' || s === 'canceled') return 'failed';
  if (s === 'timeout' || s === 'timed_out') return 'timeout';
  if (s === 'pending' || s === 'queued' || s === 'running' || s === 'processing') return 'pending';
  return 'pending';
}

/**
 * Submit a prompt to Bankr and get job ID
 */
async function submitBankrPrompt(prompt) {
  const apiKey = process.env.BANKR_API_KEY || process.env.BANKRBOT_API_KEY;
  
  if (!apiKey) {
    logger.error('Bankr API key not configured');
    return { success: false, error: 'BANKR_API_KEY not set' };
  }

  const submitAt = new Date().toISOString();
  logger.info('[Bankr] Submitting prompt', { submitAt, promptLength: prompt.length });
  
  try {
    const response = await axios.post(
      `${BANKR_API_URL}/agent/prompt`,
      { prompt },
      {
        headers: {
          'X-API-Key': apiKey,
          'Content-Type': 'application/json',
          'User-Agent': 'WeatherClaw/1.0'
        },
        timeout: 30000
      }
    );
    
    if (response.data?.jobId) {
      logger.info('[Bankr] Prompt submitted successfully', { jobId: response.data.jobId, submitAt, succeededAt: new Date().toISOString() });
      return {
        success: true,
        jobId: response.data.jobId,
        status: response.data.status,
        submittedAt: submitAt
      };
    }
    
    logger.warn('[Bankr] Prompt submit returned no jobId', { responseStatus: response.status });
    return {
      success: false,
      error: 'No jobId in response',
      raw: response.data
    };
    
  } catch (error) {
    logger.error('[Bankr] Failed to submit prompt', {
      error: error.message,
      submitAt,
      httpStatus: error.response?.status
    });
    return {
      success: false,
      error: error.message,
      details: error.response?.data
    };
  }
}

/**
 * Poll Bankr job until complete
 * Returns structured telemetry: { success, status, response, raw, jobId, pollAttempts, verificationSummary, lastAttemptAt }
 */
async function pollBankrJob(jobId, maxAttempts = 60, intervalMs = 5000) {
  const apiKey = process.env.BANKR_API_KEY || process.env.BANKRBOT_API_KEY;
  const pollStartAt = new Date().toISOString();
  
  logger.info(`[Bankr] Starting job poll`, { jobId, maxAttempts, intervalMs, pollStartAt });
  
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const attemptAt = new Date().toISOString();
    try {
      const response = await axios.get(
        `${BANKR_API_URL}/agent/job/${jobId}`,
        {
          headers: {
            'X-API-Key': apiKey,
            'User-Agent': 'WeatherClaw/1.0'
          },
          timeout: 10000
        }
      );
      
      const data = response.data;
      const rawStatus = data.status;
      const normalizedStatus = normalizeBankrStatus(rawStatus);
      const safeMsg = String(data.message || data.statusMessage || '').replace(/key|token|secret|auth/gi, '[REDACTED]').slice(0, 200);
      
      logger.info('[Bankr] Poll attempt', { jobId, attempt, maxAttempts, rawStatus, normalizedStatus, attemptAt, message: safeMsg || undefined });
      
      if (normalizedStatus === 'completed') {
        const summary = `completed after ${attempt} poll attempt(s)`;
        logger.info('[Bankr] Job completed', { jobId, attempt, summary });
        return {
          success: true,
          status: 'completed',
          response: data.response,
          raw: data,
          jobId,
          pollAttempts: attempt,
          verificationSummary: summary,
          lastAttemptAt: attemptAt
        };
      }
      
      if (normalizedStatus === 'failed') {
        const summary = `failed at attempt ${attempt}: ${data.error || rawStatus}`;
        logger.error('[Bankr] Job failed', { jobId, attempt, rawStatus, summary });
        return {
          success: false,
          status: 'failed',
          error: data.error || 'Job failed',
          raw: data,
          jobId,
          pollAttempts: attempt,
          verificationSummary: summary,
          lastAttemptAt: attemptAt
        };
      }
      
      // Still pending, wait and retry
      logger.debug(`[Bankr] Job ${jobId} still ${rawStatus} (normalized: ${normalizedStatus}), attempt ${attempt}/${maxAttempts}`);
      await new Promise(r => setTimeout(r, intervalMs));
      
    } catch (error) {
      logger.error(`[Bankr] Poll error at attempt ${attempt}`, { jobId, attempt, error: error.message, attemptAt });
      if (attempt === maxAttempts) {
        const summary = `poll error after ${maxAttempts} attempts: ${error.message}`;
        return {
          success: false,
          status: 'failed',
          error: `Polling failed after ${maxAttempts} attempts: ${error.message}`,
          jobId,
          pollAttempts: attempt,
          verificationSummary: summary,
          lastAttemptAt: attemptAt
        };
      }
      await new Promise(r => setTimeout(r, intervalMs));
    }
  }
  
  const summary = `timeout after ${maxAttempts} poll attempts`;
  logger.warn('[Bankr] Job poll timeout', { jobId, maxAttempts, summary });
  return {
    success: false,
    status: 'timeout',
    error: `Timeout: Job ${jobId} did not complete within ${maxAttempts * intervalMs / 1000}s`,
    jobId,
    pollAttempts: maxAttempts,
    verificationSummary: summary,
    lastAttemptAt: new Date().toISOString()
  };
}

/**
 * Place a bet via Bankr API
 */
async function placeBankrOrder(params) {
  const { marketId, outcome, amountUSD, marketTitle, edge } = params;
  
  // Normalize outcome
  const normalizedOutcome = outcome.toLowerCase();
  if (!['yes', 'no'].includes(normalizedOutcome)) {
    return { success: false, error: 'Invalid outcome: ' + outcome };
  }
  
  // Build the prompt
  const prompt = `Place $${amountUSD} on ${normalizedOutcome.toUpperCase()} for Polymarket market "${marketTitle}" (Market ID: ${marketId})`;
  
  logger.info('Submitting Bankr order', {
    marketId,
    outcome: normalizedOutcome,
    amountUSD,
    title: marketTitle?.substring(0, 50)
  });
  
  // Test mode
  if (process.env.DRY_RUN === 'true' || process.env.TEST_MODE === 'true') {
    logger.info('TEST MODE - Order simulated', { marketId, amountUSD });
    return {
      success: true,
      dryRun: true,
      orderId: `BANKR_TEST_${Date.now()}`,
      marketId,
      outcome: normalizedOutcome,
      amountUSD,
      edge
    };
  }
  
  // Submit prompt
  const submitResult = await submitBankrPrompt(prompt);
  if (!submitResult.success) {
    return { success: false, error: submitResult.error };
  }
  
  // Poll for result
  const pollResult = await pollBankrJob(submitResult.jobId);
  
  if (pollResult.success) {
    return {
      success: true,
      orderId: submitResult.jobId,
      marketId,
      outcome: normalizedOutcome,
      amountUSD,
      edge,
      response: pollResult.response,
      raw: pollResult.raw
    };
  }
  
  return {
    success: false,
    error: pollResult.error,
    jobId: submitResult.jobId
  };
}

/**
 * Check Bankr API status and balance
 */
async function checkBankrStatus() {
  const apiKey = process.env.BANKR_API_KEY || process.env.BANKRBOT_API_KEY;
  
  if (!apiKey) {
    return { configured: false, error: 'BANKR_API_KEY not set' };
  }
  
  // Submit balance check prompt
  const submitResult = await submitBankrPrompt('What is my wallet address and USDC balance?');
  if (!submitResult.success) {
    return { configured: true, status: 'error', error: submitResult.error };
  }
  
  // Poll for result
  const pollResult = await pollBankrJob(submitResult.jobId, 12, 5000); // 60s timeout
  
  if (pollResult.success) {
    return {
      configured: true,
      status: 'connected',
      response: pollResult.response
    };
  }
  
  return {
    configured: true,
    status: 'error',
    error: pollResult.error
  };
}

/**
 * Batch place multiple orders
 */
async function placeBankrLadderOrders(marketData, opportunities) {
  const results = [];
  
  for (let i = 0; i < Math.min(3, opportunities.length); i++) {
    const opp = opportunities[i];
    const tradeSize = Math.min(3, 10 / 3);
    
    const result = await placeBankrOrder({
      marketId: marketData.marketId,
      outcome: opp.direction === 'BUY' ? 'yes' : 'no',
      amountUSD: tradeSize,
      marketTitle: marketData.marketTitle,
      edge: opp.edge
    });
    
    results.push(result);
    
    if (result.success) {
      logger.info(`Ladder ${i+1}/3 placed`, { amount: tradeSize });
    }
    
    if (i < opportunities.length - 1) {
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  
  return results;
}

module.exports = {
  placeBankrOrder,
  checkBankrStatus,
  placeBankrLadderOrders,
  submitBankrPrompt,
  pollBankrJob,
  normalizeBankrStatus
};
