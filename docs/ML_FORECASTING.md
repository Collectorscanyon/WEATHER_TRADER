# ML Forecasting Module for WeatherClaw

## Overview
Machine learning post-processing for weather forecast enhancement.
Learns from historical Polymarket outcomes to calibrate ensemble predictions.

## Features
- Historical data training on closed markets
- Bias correction for each city/source
- Uncertainty quantification via Monte Carlo
- Auto-reweighting based on recent performance
- SHAP explainability for forecast variance

## Model Architecture
- Input: Ensemble forecasts (ECMWF, Open-Meteo, NOAA, wttr.in)
- Features: City, date, source temps, historical bias, time of year
- Output: Calibrated probability + confidence + uncertainty

## Training Data
- Fetch closed markets from Gamma API
- Match with actual weather outcomes
- Store in state/ml-training-data.json

## Usage
```javascript
const mlForecast = await getMLCalibratedForecast(city, date, ensembleData);
// Returns: { probability, confidence, uncertainty, explanation }
```

## Files
- ml-forecaster.js - Main ML module
- model/ - Trained model artifacts
- training/ - Historical training data