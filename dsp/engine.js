/**
 * ZERODAY-M Perceptual DSP Engine — Phase 2B: Unified Zero-GC DSP Engine, Signal Chain & AudioWorklet Factory
 * Guarantees:
 *   1. Identical deterministic sample-level DSP graph between Live AudioWorklet playback and Offline Export.
 *   2. Mastering-correct signal chain order: Brickwall True-Peak Limiter is ALWAYS the final dynamic stage
 *      (AFTER Band-Split M/S Stereo Width and Master Output Trim — eliminating post-limiter clipping).
 *   3. Automatic Mono-to-Stereo Dual-Mono input up-mix guard (fixes right-channel silence bug on mono files).
 *   4. True Closed-Loop Loudness-Matched A/B listening router (compensates actual Wet - Dry LUFS delta).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const mod = factory(
      require('./primitives.js'),
      require('./metering.js'),
      require('./restoration.js'),
      require('./dynamics.js')
    );
    mod.__factory = factory;
    module.exports = mod;
  } else {
    const mod = factory(
      root.ZerodayPrimitives,
      root.ZerodayMetering,
      root.ZerodayRestoration,
      root.ZerodayDynamics
    );
    mod.__factory = factory;
    root.ZerodayEngine = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Primitives, Metering, Restoration, Dynamics) {
  'use strict';

  const { dbToLin, clamp, OnePoleSmoother } = Primitives;

  const DEFAULT_PARAMS = {
    inputGainDb: 0.0,
    safetyQ: 0.85,
    stereoWidthPct: 105.0,
    masterTrimDb: 0.0,
    macroPushDb: 2.5,
    monoCutoffHz: 110.0,
    mudCutDb: -2.2,
    hpfHz: 28.0,
    deHarshDb: -2.5,
    airExciterDb: 2.4,
    transientPct: 25.0,
    eqSubDb: 0.8,
    eqLowMidDb: -0.6,
    eqPresenceDb: 1.0,
    eqAirDb: 1.5,
    saturationDb: 1.2,
    maskMarginDb: -4.5,
    mbLowThreshDb: -20.0,
    mbMidThreshDb: -18.0,
    mbHighThreshDb: -16.0,
    busGlueRatio: 2.0,
    tpCeilingDb: -1.0,
    lookaheadMs: 2.0,
    bypass: false,
    abLoudnessMatch: false,
    abCompensationDb: 2.0,
    monoCheck: false
  };

  class ZerodayMasterKernel {
    constructor(sampleRate, maxBlockSize) {
      this.fs = Math.max(8000, sampleRate || 48000);
      this.maxBlock = Math.max(128, maxBlockSize || 1024);

      // Pre-allocated stereo work buffers (Zero GC during processBlock!)
      this.workL = new Float32Array(this.maxBlock);
      this.workR = new Float32Array(this.maxBlock);
      this.dryL = new Float32Array(this.maxBlock);
      this.dryR = new Float32Array(this.maxBlock);

      this.params = Object.assign({}, DEFAULT_PARAMS);

      // 20 ms de-zippering smoothers for continuous click-free gain/mix transitions
      this.inGainSmooth = new OnePoleSmoother(1.0, 0.020, this.fs);
      this.pushTrimSmooth = new OnePoleSmoother(dbToLin(2.5 * 0.85), 0.020, this.fs);
      this.wetMixSmooth = new OnePoleSmoother(1.0, 0.015, this.fs);
      this.dryMixSmooth = new OnePoleSmoother(0.0, 0.015, this.fs);

      this.restoration = new Restoration.AiRestorationChain(this.fs, this.maxBlock);
      this.dynamics = new Dynamics.MasteringDynamicsChain(this.fs, this.maxBlock);
      this.liveMeter = new Metering.StreamingBs1770Meter(this.fs);
      this.dryMeter = new Metering.StreamingBs1770Meter(this.fs);

      this.updateParameters(this.params, true);
    }

    reset() {
      this.restoration.reset();
      this.dynamics.reset();
      this.liveMeter.reset(this.fs);
      this.dryMeter.reset(this.fs);
    }

    updateParameters(partialParams, immediate) {
      Object.assign(this.params, partialParams);
      const p = this.params;
      const q = p.bypass ? 0.0 : clamp(p.safetyQ, 0.0, 1.0);

      const inLin = dbToLin(clamp(p.inputGainDb, -24.0, 24.0));
      // Push scales with AI safety confidence q_t; Master Out Trim is user monitor/output trim pre-limiter
      const pushTrimLin = dbToLin(clamp(p.macroPushDb * q + p.masterTrimDb, -24.0, 24.0));

      let wetTarget = 1.0;
      let dryTarget = 0.0;
      if (p.bypass) {
        wetTarget = 0.0;
        dryTarget = 1.0;
      } else if (p.abLoudnessMatch) {
        wetTarget = 0.0;
        dryTarget = dbToLin(clamp(p.abCompensationDb, -18.0, 14.0));
      }

      if (immediate) {
        this.inGainSmooth.setImmediate(inLin);
        this.pushTrimSmooth.setImmediate(pushTrimLin);
        this.wetMixSmooth.setImmediate(wetTarget);
        this.dryMixSmooth.setImmediate(dryTarget);
      } else {
        this.inGainSmooth.setTarget(inLin);
        this.pushTrimSmooth.setTarget(pushTrimLin);
        this.wetMixSmooth.setTarget(wetTarget);
        this.dryMixSmooth.setTarget(dryTarget);
      }

      this.restoration.setParams(p, immediate);
      this.dynamics.setParams(p, immediate);
    }

    /**
     * Processes n samples cleanly without allocating a single object.
     * If inR is null/undefined or empty (Mono 1-channel input), automatically duplicates inL -> Dual-Mono!
     */
    processBlock(inL, inR, outL, outR, numSamples, enableLiveMeter) {
      const n = Math.min(numSamples, this.maxBlock);
      const hasRight = inR && inR.length >= n;
      const wL = this.workL;
      const wR = this.workR;
      const dL = this.dryL;
      const dR = this.dryR;

      // 1) Input Gain + Mono-to-Stereo Dual-Mono Guard
      for (let i = 0; i < n; i++) {
        const gIn = this.inGainSmooth.next();
        const sL = inL[i] * gIn;
        const sR = (hasRight ? inR[i] : inL[i]) * gIn;
        wL[i] = sL;
        wR[i] = sR;
        dL[i] = sL;
        dR[i] = sR;
      }

      // 2) AI Artifact Restoration Chain (HPF -> Mud De-Box -> Dynamic De-Harsh -> Transient Shaper -> Harmonic Air Exciter)
      this.restoration.processRepairStage(wL, wR, n);

      // 3) 4-Band Perceptual Mastering EQ -> 3-Band Phase-Coherent LR4 Multiband -> Master Bus Glue -> Oversampled Saturator
      this.dynamics.processEqAndMultiband(wL, wR, n);

      // 4) Band-Split M/S Stereo Matrix (Low-End < monoCutoffHz locked to 100% Mono; Stereo Width only above cutoff!)
      this.restoration.processBandSplitStereoField(wL, wR, n);

      // 5) Loudness Push & Master Trim (placed BEFORE Brickwall True-Peak Limiter!)
      for (let i = 0; i < n; i++) {
        const gPush = this.pushTrimSmooth.next();
        wL[i] *= gPush;
        wR[i] *= gPush;
      }

      // 6) Final 8x Polyphase FIR Lookahead Brickwall True-Peak Limiter (guarantees TP <= C_delivery!)
      this.dynamics.processTruePeakLimiter(wL, wR, n);

      // 7) Click-free Wet / Bypass / Loudness-Matched A/B Crossfade Router
      const ceilLin = dbToLin(this.params.tpCeilingDb);
      for (let i = 0; i < n; i++) {
        const gWet = this.wetMixSmooth.next();
        const gDry = this.dryMixSmooth.next();
        let yL = wL[i] * gWet + dL[i] * gDry;
        let yR = wR[i] * gWet + dR[i] * gDry;

        // Protect A/B loudness-matched dry signal from accidental digital clipping above ceiling
        if (gDry > 0.001 && !this.params.bypass) {
          if (yL > ceilLin) yL = ceilLin;
          else if (yL < -ceilLin) yL = -ceilLin;
          if (yR > ceilLin) yR = ceilLin;
          else if (yR < -ceilLin) yR = -ceilLin;
        }
        outL[i] = yL;
        outR[i] = yR;
      }

      // 8) Live BS.1770-5 Telemetry & Real-Time Wet/Dry Loudness Delta Tracking for A/B Match
      if (enableLiveMeter) {
        this.liveMeter.processBlock(outL, outR);
        this.dryMeter.processBlock(dL, dR);

        // Continuously refine A/B compensation gain while playing wet so toggling A/B is loudness-matched!
        if (!this.params.bypass && !this.params.abLoudnessMatch && this.dryMeter.subFilled >= 6) {
          const measuredDelta = clamp(
            this.liveMeter.shortTermLufs - this.dryMeter.shortTermLufs,
            -18.0,
            14.0
          );
          if (Number.isFinite(measuredDelta)) {
            this.params.abCompensationDb = this.params.abCompensationDb * 0.9 + measuredDelta * 0.1;
          }
        }
      }
    }

    getLiveTelemetrySnapshot() {
      return {
        integrated: this.liveMeter.integratedLufs,
        shortTerm: this.liveMeter.shortTermLufs,
        momentary: this.liveMeter.momentaryLufs,
        lra: this.liveMeter.lra,
        truePeak: this.liveMeter.truePeakHoldDbtp,
        gr: this.dynamics.getCombinedGainReductionDb(),
        limiterGr: this.dynamics.getLimiterGainReductionDb(),
        limiterP99Gr: this.dynamics.getLimiterP99GrDb(),
        deHarshDynDb: this.restoration.lastDynamicDeHarshDb,
        crest: Math.max(2.0, this.liveMeter.truePeakHoldDbtp - this.liveMeter.shortTermLufs),
        corr: this.params.monoCheck ? 1.0 : this.liveMeter.corrWide,
        corrLow: this.params.monoCheck ? 1.0 : this.liveMeter.corrLow,
        abCompensationDb: this.params.abCompensationDb
      };
    }
  }

  return {
    DEFAULT_PARAMS,
    ZerodayMasterKernel
  };
});
