#!/usr/bin/env node
/**
 * edge-calc.js - Compare NOAA forecast probability to Polymarket implied probability
 * Calculates edge % and determines if a trade should be made
 * 
 * Input: JSON with markets and forecasts arrays (from previous pipeline steps)
 * Output: Trade decisions with calculated edge
 */

const fs = require('fs');
const path = require('path');

// Load configuration
const CONFIG_PATH = path.join(__dirname, '..', 'config', 'thresholds.json');
let config;
try {
    config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
} catch (err) {
    console.error(JSON.stringify({
        error: `Failed to load config: ${err.message}`,
        timestamp: new Date().toISOString()
    }, null, 2));
    process.exit(1);
}

// Read input from stdin
let inputData = '';
process.stdin.setEncoding('utf8');

process.stdin.on('data', (chunk) => {
    inputData += chunk;
});

process.stdin.on('end', () => {
    try {
        const data = JSON.parse(inputData);
        const results = calculateEdge(data);
        console.log(JSON.stringify(results, null, 2));
    } catch (err) {
        console.error(JSON.stringify({
            error: `Failed to parse input: ${err.message}`,
            timestamp: new Date().toISOString()
        }, null, 2));
        process.exit(1);
    }
});

function calculateEdge(data) {
    const markets = data.markets || [];
    const forecasts = data.forecasts || [];
    
    const results = {
        calculationTime: new Date().toISOString(),
        opportunities: [],
        skipped: [],
        errors: []
    };
    
    // Create lookup map for forecasts by location
    const forecastMap = {};
    forecasts.forEach(f => {
        if (f.location) {
            forecastMap[f.location.toLowerCase()] = f;
        }
    });
    
    // Process each market
    markets.forEach(market => {
        try {
            // Skip if no location identified
            if (!market.location) {
                results.skipped.push({
                    marketId: market.id,
                    reason: 'No location identified for weather lookup'
                });
                return;
            }
            
            // Look up forecast for this location
            const forecast = forecastMap[market.location.toLowerCase()];
            if (!forecast) {
                results.skipped.push({
                    marketId: market.id,
                    marketTitle: market.title,
                    location: market.location,
                    reason: 'No forecast available for location'
                });
                return;
            }
            
            // Determine which probability to use based on market type
            let forecastProb = null;
            let forecastConfidence = forecast.confidence || 0;
            
            switch (market.marketType) {
                case 'precipitation':
                case 'rain':
                case 'snow':
                    // Use precipitation probability
                    forecastProb = forecast.precipitationProbability;
                    break;
                case 'temperature':
                    // For temperature markets, we need more complex logic
                    // For now, skip temperature markets as they need threshold parsing
                    results.skipped.push({
                        marketId: market.id,
                        marketTitle: market.title,
                        reason: 'Temperature markets require threshold parsing (not yet implemented)'
                    });
                    return;
                case 'storm':
                case 'hurricane':
                case 'tornado':
                    // Use precipitation as proxy for severe weather
                    forecastProb = forecast.precipitationProbability > 70 ? 
                        Math.min(100, forecast.precipitationProbability * 1.2) : 
                        forecast.precipitationProbability * 0.5;
                    break;
                default:
                    // For general weather markets, use precipitation as a proxy
                    forecastProb = forecast.precipitationProbability;
            }
            
            if (forecastProb === null) {
                results.skipped.push({
                    marketId: market.id,
                    marketTitle: market.title,
                    reason: 'Could not determine forecast probability'
                });
                return;
            }
            
            // Get market implied probability
            const marketProb = market.impliedProbability || 50;
            
            // Calculate edge: forecast - market
            const edge = forecastProb - marketProb;
            const edgePercent = parseFloat(edge.toFixed(2));
            
            // Check confidence threshold
            if (forecastConfidence < config.trading.minForecastConfidence) {
                results.skipped.push({
                    marketId: market.id,
                    marketTitle: market.title,
                    forecastProb: forecastProb,
                    marketProb: marketProb,
                    edge: edgePercent,
                    reason: `Forecast confidence (${forecastConfidence}%) below threshold (${config.trading.minForecastConfidence}%)`
                });
                return;
            }
            
            // Check if edge meets threshold
            if (edgePercent >= config.trading.minEdgePercent) {
                // Calculate trade size based on edge (more edge = bigger position, up to max)
                const edgeFactor = Math.min(edgePercent / config.trading.minEdgePercent, 2); // Cap at 2x
                const baseSize = 10; // Base trade size in USD
                const suggestedSize = Math.min(
                    baseSize * edgeFactor,
                    100 * (config.trading.maxBetPercent / 100) // Assuming $100 wallet for now
                );
                
                results.opportunities.push({
                    marketId: market.id,
                    marketTitle: market.title,
                    marketSlug: market.slug,
                    location: market.location,
                    marketType: market.marketType,
                    forecast: {
                        probability: forecastProb,
                        confidence: forecastConfidence,
                        condition: forecast.condition,
                        source: 'open-meteo'
                    },
                    market: {
                        impliedProbability: marketProb,
                        bestAsk: market.bestAsk,
                        bestBid: market.bestBid
                    },
                    edge: {
                        percent: edgePercent,
                        direction: edgePercent > 0 ? 'YES' : 'NO'
                    },
                    trade: {
                        action: 'BUY_YES',
                        suggestedSizeUSD: parseFloat(suggestedSize.toFixed(2)),
                        expectedReturn: parseFloat((edgePercent * suggestedSize / 100).toFixed(2))
                    },
                    timestamp: new Date().toISOString()
                });
            } else if (edgePercent <= -config.trading.minEdgePercent) {
                // Negative edge - market is overvaluing YES, buy NO
                const absEdge = Math.abs(edgePercent);
                const edgeFactor = Math.min(absEdge / config.trading.minEdgePercent, 2);
                const baseSize = 10;
                const suggestedSize = Math.min(
                    baseSize * edgeFactor,
                    100 * (config.trading.maxBetPercent / 100)
                );
                
                results.opportunities.push({
                    marketId: market.id,
                    marketTitle: market.title,
                    marketSlug: market.slug,
                    location: market.location,
                    marketType: market.marketType,
                    forecast: {
                        probability: forecastProb,
                        confidence: forecastConfidence,
                        condition: forecast.condition,
                        source: 'open-meteo'
                    },
                    market: {
                        impliedProbability: marketProb,
                        bestAsk: market.bestAsk,
                        bestBid: market.bestBid
                    },
                    edge: {
                        percent: edgePercent,
                        direction: 'NO'
                    },
                    trade: {
                        action: 'BUY_NO',
                        suggestedSizeUSD: parseFloat(suggestedSize.toFixed(2)),
                        expectedReturn: parseFloat((absEdge * suggestedSize / 100).toFixed(2))
                    },
                    timestamp: new Date().toISOString()
                });
            } else {
                results.skipped.push({
                    marketId: market.id,
                    marketTitle: market.title,
                    forecastProb: forecastProb,
                    marketProb: marketProb,
                    edge: edgePercent,
                    reason: `Edge (${edgePercent}%) below threshold (±${config.trading.minEdgePercent}%)`
                });
            }
            
        } catch (err) {
            results.errors.push({
                marketId: market.id,
                error: err.message
            });
        }
    });
    
    results.summary = {
        marketsAnalyzed: markets.length,
        opportunitiesFound: results.opportunities.length,
        skipped: results.skipped.length,
        errors: results.errors.length,
        totalEdgeAvailable: results.opportunities.reduce((sum, opp) => sum + Math.abs(opp.edge.percent), 0).toFixed(2)
    };
    
    return results;
}
