/**
 * ZERODAY-M Perceptual DSP Engine — Phase 5: Closed-Loop Perceptual Auto-Mastering Controller
 * Implements:
 *   1. Feature-Driven Residual Parameter Policy: p_t = clip(p_neutral + q_t * delta_p, p_min, p_max)
 *   2. Data-Driven Safety Confidence Head q_t in [0, 1] (Do-No-Harm fallback on already-balanced masters)
 *   3. Perceptual Masking Safety Margin m_b in [-6, -3] dB enforcing max spectral modification bounds
 *   4. Input-Adaptive BE-AFX Multiband Threshold Anchoring (adapts to quiet -26 LUFS stems & loud -8 LUFS AI tracks)
 *   5. Multi-Pass Closed-Loop ITU-R BS.1770-5 Loudness & Limiter GR Budget Feasibility Solver
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./primitives.js'),
      require('./metering.js'),
      require('./engine.js')
    );
  } else {
    root.ZerodayController = factory(
      root.ZerodayPrimitives,
      root.ZerodayMetering,
      root.ZerodayEngine
    );
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Primitives, Metering, Engine) {
  'use strict';

  const { clamp } = Primitives;

  const GENRE_PROFILES = {
    streaming: {
      label: 'Streaming Safe',
      targetCrest: 11.5,
      grBudgetDb: 2.2,
      subTilt: 0.6,
      lowMidTilt: -0.5,
      presTilt: 0.9,
      airTilt: 1.2,
      sat: 1.0,
      glue: 2.0,
      width: 105,
      hpf: 28
    },
    pop: {
      label: 'Mainstream Pop',
      targetCrest: 9.8,
      grBudgetDb: 2.4,
      subTilt: 1.0,
      lowMidTilt: -0.8,
      presTilt: 1.5,
      airTilt: 1.8,
      sat: 1.4,
      glue: 2.4,
      width: 112,
      hpf: 28
    },
    hiphop: {
      label: 'Hip-Hop / Trap',
      targetCrest: 9.5,
      grBudgetDb: 2.5,
      subTilt: 2.0,
      lowMidTilt: -1.1,
      presTilt: 1.3,
      airTilt: 1.5,
      sat: 1.6,
      glue: 2.5,
      width: 108,
      hpf: 24
    },
    edm: {
      label: 'Competitive EDM',
      targetCrest: 8.5,
      grBudgetDb: 2.8,
      subTilt: 1.8,
      lowMidTilt: -1.3,
      presTilt: 1.1,
      airTilt: 2.0,
      sat: 1.8,
      glue: 2.8,
      width: 116,
      hpf: 26
    },
    acoustic: {
      label: 'Acoustic / Jazz',
      targetCrest: 13.5,
      grBudgetDb: 1.6,
      subTilt: 0.2,
      lowMidTilt: -0.2,
      presTilt: 0.7,
      airTilt: 1.0,
      sat: 0.4,
      glue: 1.5,
      width: 102,
      hpf: 24
    },
    classical: {
      label: 'Classical Wide',
      targetCrest: 16.0,
      grBudgetDb: 1.2,
      subTilt: 0.0,
      lowMidTilt: 0.0,
      presTilt: 0.3,
      airTilt: 0.5,
      sat: 0.0,
      glue: 1.2,
      width: 100,
      hpf: 20
    }
  };

  /**
   * Builds a representative multi-segment stereo test slice (up to 6.0 seconds) from active sections of the track
   * so closed-loop BS.1770-5 loudness & limiter GR optimization runs in <35 ms even on 5-minute songs.
   */
  function extractRepresentativeSlice(chL, chR, sampleRate) {
    const len = chL.length;
    const right = chR && chR.length === len ? chR : chL;
    const maxSliceSamples = Math.min(len, Math.round(sampleRate * 6.0));

    if (len <= maxSliceSamples) {
      return { sliceL: chL, sliceR: right };
    }

    // Assemble 6 x 1.0s segments distributed across the core body (12% .. 88%) of the song
    const numSegs = 6;
    const segLen = Math.floor(maxSliceSamples / numSegs);
    const sliceL = new Float32Array(numSegs * segLen);
    const sliceR = new Float32Array(numSegs * segLen);
    const fadeLen = Math.min(256, Math.floor(segLen * 0.05));

    for (let s = 0; s < numSegs; s++) {
      const frac = 0.12 + (0.76 * s) / (numSegs - 1);
      const start = Math.min(len - segLen, Math.max(0, Math.floor(frac * len)));
      const dstBase = s * segLen;
      for (let i = 0; i < segLen; i++) {
        let win = 1.0;
        if (i < fadeLen) win = i / fadeLen;
        else if (i > segLen - fadeLen) win = (segLen - i) / fadeLen;
        sliceL[dstBase + i] = chL[start + i] * win;
        sliceR[dstBase + i] = right[start + i] * win;
      }
    }
    return { sliceL, sliceR };
  }

  /**
   * Evaluates candidate parameters through the real ZerodayMasterKernel and returns post-DSP BS.1770-5 metrics.
   */
  function evaluateCandidateDsp(sliceL, sliceR, sampleRate, candidateParams) {
    const kernel = new Engine.ZerodayMasterKernel(sampleRate, 1024);
    const evalParams = Object.assign({}, candidateParams, {
      bypass: false,
      abLoudnessMatch: false
    });
    kernel.updateParameters(evalParams, true);

    const nTotal = sliceL.length;
    const outL = new Float32Array(nTotal);
    const outR = new Float32Array(nTotal);
    const blk = 1024;

    for (let off = 0; off < nTotal; off += blk) {
      const n = Math.min(blk, nTotal - off);
      kernel.processBlock(
        sliceL.subarray(off, off + n),
        sliceR.subarray(off, off + n),
        outL.subarray(off, off + n),
        outR.subarray(off, off + n),
        n,
        false
      );
    }

    // Discard initial 3ms lookahead ramp zeros when measuring
    const trimStart = Math.min(Math.floor(nTotal * 0.1), Math.round(0.005 * sampleRate));
    const report = Metering.analyzePcmStereo(
      outL.subarray(trimStart),
      outR.subarray(trimStart),
      sampleRate
    );

    return {
      integratedLufs: report.integratedLufs,
      truePeakDbtp: report.truePeakDbtp,
      lra: report.lra,
      corrWide: report.corrWide,
      corrLow: report.corrLow,
      p99GrDb: kernel.dynamics.getLimiterP99GrDb(),
      maxGrDb: kernel.dynamics.tpLimiter.maxGrDb,
      erbDb: report.erbDb,
      erbMaskThresholdDb: report.erbMaskThresholdDb
    };
  }

  /**
   * Runs the full 4-Stage Closed-Loop Perceptual Auto-Mastering Optimizer on real PCM audio.
   */
  function solveClosedLoopMaster(chL, chR, sampleRate, options) {
    const fs = Math.max(8000, sampleRate || 48000);
    const genreKey = (options && options.genreKey) || 'streaming';
    const genre = GENRE_PROFILES[genreKey] || GENRE_PROFILES.streaming;
    const targetLufs = options && Number.isFinite(options.targetLufs) ? options.targetLufs : -14.0;
    const targetTp = options && Number.isFinite(options.targetTp) ? options.targetTp : -1.0;
    const maskMarginDb = clamp(
      options && Number.isFinite(options.maskMarginDb) ? options.maskMarginDb : -4.5,
      -6.0,
      -3.0
    );

    // STAGE 1: Full-Buffer ITU-R BS.1770-5 + 40-ERB / 24-Bark Scan
    const inputScan = Metering.analyzePcmStereo(chL, chR, fs);
    const feat = inputScan.features;

    // Masking safety margin m_b (-6 dB transparent .. -3 dB assertive) governs max allowed spectral delta
    // At m_b = -6.0 dB -> max spectral boost/cut = 2.2 dB; at m_b = -3.0 dB -> up to 4.6 dB
    const maxSpectralMoveDb = clamp(7.0 + maskMarginDb * 0.8, 1.8, 4.8);

    // STAGE 2: Compute Data-Driven Safety Confidence q_t in [0.55, 0.94] (Do-No-Harm residual confidence)
    const artifactSeverity =
      clamp(Math.max(0, feat.mudIndexDb) / 4.5, 0, 1) * 0.28 +
      clamp(Math.max(0, feat.harshIndexDb) / 5.0, 0, 1) * 0.28 +
      clamp(Math.max(0, feat.airDeficitDb) / 8.0, 0, 1) * 0.24 +
      clamp(Math.max(0, 0.75 - inputScan.corrLow), 0, 1) * 0.20;
    const loudnessGapNorm = clamp(Math.abs(targetLufs - inputScan.integratedLufs) / 8.0, 0.0, 1.0);
    const computedSafetyQ = Math.round(clamp(0.60 + 0.22 * artifactSeverity + 0.12 * loudnessGapNorm, 0.58, 0.94) * 100) / 100;

    // STAGE 2B: AI Artifact Restoration Parameters derived from real spectral diagnostics
    let monoCutoffHz = 105;
    if (inputScan.corrLow < 0.45) monoCutoffHz = 140;
    else if (inputScan.corrLow < 0.75) monoCutoffHz = 120;
    else if (genreKey === 'edm' || genreKey === 'hiphop') monoCutoffHz = 115;
    else if (genreKey === 'classical' || genreKey === 'acoustic') monoCutoffHz = 80;

    // Mud De-Box (200-500 Hz): cut proportional to measured mud excess
    const rawMudCut = -(0.8 + Math.max(0.0, feat.mudIndexDb) * 0.55) + genre.lowMidTilt * 0.5;
    const mudCutDb = Math.round(clamp(rawMudCut, -maxSpectralMoveDb - 0.8, 0.6) * 5) / 5;

    // Dynamic Sibilance / Harshness Tamer (5-8 kHz)
    const rawDeHarsh = -(0.9 + Math.max(0.0, feat.harshIndexDb) * 0.52);
    const deHarshDb = Math.round(clamp(rawDeHarsh, -maxSpectralMoveDb - 1.2, -0.3) * 10) / 10;

    // Nonlinear Harmonic Air Synthesis (12-20 kHz): boost when AI vocoder rolled off highs
    const rawAirExc = 0.6 + Math.max(0.0, feat.airDeficitDb) * 0.34 + genre.airTilt * 0.35;
    const airExciterDb = Math.round(clamp(rawAirExc, 0.2, maxSpectralMoveDb) * 5) / 5;

    // Differential Transient Shaper: restore punch if input crest factor is flatter than genre target
    const crestDeficit = genre.targetCrest - inputScan.crestDb;
    const rawTransPct = clamp(18.0 + crestDeficit * 4.5, -10.0, 65.0);
    const transientPct = genreKey === 'classical' ? 0 : Math.round(rawTransPct / 5) * 5;

    // STAGE 3: Perceptual 4-Band EQ & Input-Adaptive 3-Band LR4 Thresholds (BE-AFX Bounds)
    const subDeficit = clamp(-2.0 - feat.subBalanceDb, -2.5, 2.5);
    const eqSubDb = Math.round(clamp(genre.subTilt * 0.7 + subDeficit * 0.45, -maxSpectralMoveDb, maxSpectralMoveDb) * 5) / 5;
    const eqLowMidDb = Math.round(clamp(genre.lowMidTilt * 0.75 - Math.max(0, feat.mudIndexDb) * 0.2, -maxSpectralMoveDb, maxSpectralMoveDb) * 5) / 5;
    const eqPresenceDb = Math.round(clamp(genre.presTilt * 0.8 - Math.max(0, feat.harshIndexDb - 2.0) * 0.2, -maxSpectralMoveDb, maxSpectralMoveDb) * 5) / 5;
    const eqAirDb = Math.round(clamp(genre.airTilt * 0.75 + Math.max(0, feat.airDeficitDb) * 0.15, -maxSpectralMoveDb, maxSpectralMoveDb) * 5) / 5;

    // Anchor 3-Band LR4 thresholds to actual measured input loudness so quiet & loud tracks compress musically!
    const refLevel = clamp(inputScan.integratedLufs, -34.0, -7.0);
    const mbLowThreshDb = Math.round(clamp(refLevel - 3.5, -45.0, -8.0));
    const mbMidThreshDb = Math.round(clamp(refLevel - 2.0, -40.0, -6.0));
    const mbHighThreshDb = Math.round(clamp(refLevel - 0.5, -38.0, -5.0));

    const stereoWidthPct = inputScan.corrWide < 0.30
      ? 95
      : (inputScan.corrWide > 0.92 && genre.width > 100 ? Math.min(125, genre.width + 5) : genre.width);

    const candidate = {
      inputGainDb: 0.0,
      safetyQ: computedSafetyQ,
      stereoWidthPct,
      masterTrimDb: 0.0,
      macroPushDb: 0.0,
      monoCutoffHz,
      mudCutDb,
      hpfHz: genre.hpf,
      deHarshDb,
      airExciterDb,
      transientPct,
      eqSubDb,
      eqLowMidDb,
      eqPresenceDb,
      eqAirDb,
      saturationDb: genre.sat,
      maskMarginDb,
      mbLowThreshDb,
      mbMidThreshDb,
      mbHighThreshDb,
      busGlueRatio: genre.glue,
      tpCeilingDb: targetTp,
      lookaheadMs: 2.0,
      bypass: false,
      abLoudnessMatch: false,
      monoCheck: false
    };

    // STAGE 4: Closed-Loop Loudness & Limiting-Budget Solver (Iterative DSP Simulation)
    const { sliceL, sliceR } = extractRepresentativeSlice(chL, chR, fs);

    // Adjust grBudget upward responsibly only when user explicitly selects Club (-7 LUFS) or CD (-8 LUFS)
    const grBudgetDb = targetLufs >= -9.5 ? Math.max(genre.grBudgetDb, 3.2) : genre.grBudgetDb;

    // Initial analytical estimate (expanded range [-18, +14] dB so EBU R128 -23 LUFS & ATSC -24 LUFS work!)
    const PUSH_MIN = -18.0;
    const PUSH_MAX = 14.0;
    let pushDb = clamp((targetLufs - inputScan.integratedLufs) / Math.max(0.35, computedSafetyQ), PUSH_MIN, PUSH_MAX);

    let bestEval = null;
    let budgetConstrained = false;
    let highestSafePush = PUSH_MIN;
    let lowestOverBudgetPush = PUSH_MAX + 1.0;

    for (let iter = 0; iter < 5; iter++) {
      candidate.macroPushDb = pushDb;
      const ev = evaluateCandidateDsp(sliceL, sliceR, fs, candidate);
      bestEval = ev;

      const lufsErr = targetLufs - ev.integratedLufs;

      if (ev.p99GrDb > grBudgetDb + 0.15) {
        // Limiting budget exceeded -> record upper bound and back off to protect transients (Spec 4.5 / 5.3)
        budgetConstrained = true;
        lowestOverBudgetPush = Math.min(lowestOverBudgetPush, pushDb);
        if (highestSafePush > PUSH_MIN) {
          pushDb = 0.5 * (highestSafePush + lowestOverBudgetPush);
        } else {
          const excessGr = ev.p99GrDb - grBudgetDb;
          pushDb = clamp(pushDb - Math.max(0.8, excessGr * 1.15) / computedSafetyQ, PUSH_MIN, PUSH_MAX);
        }
      } else {
        highestSafePush = Math.max(highestSafePush, pushDb);
        if (Math.abs(lufsErr) <= 0.14) {
          break; // Converged within ±0.14 LU!
        }
        // Damped secant-like gain update accounting for q_t scaling and soft-limiter compression slope
        const step = (lufsErr / Math.max(0.35, computedSafetyQ)) * 0.92;
        let nextPush = clamp(pushDb + step, PUSH_MIN, PUSH_MAX);
        if (budgetConstrained && nextPush >= lowestOverBudgetPush) {
          nextPush = 0.5 * (pushDb + lowestOverBudgetPush);
        }
        if (Math.abs(nextPush - pushDb) < 0.05) {
          pushDb = nextPush;
          break;
        }
        pushDb = nextPush;
      }
    }

    // Finalize quantized slider value (0.1 dB precision) and run exact final confirmation pass
    candidate.macroPushDb = Math.round(clamp(pushDb, PUSH_MIN, PUSH_MAX) * 10) / 10;
    bestEval = evaluateCandidateDsp(sliceL, sliceR, fs, candidate);
    candidate.abCompensationDb = clamp(bestEval.integratedLufs - inputScan.integratedLufs, -18.0, 14.0);

    return {
      appliedParams: candidate,
      inputScan,
      outputEval: bestEval,
      grBudgetDb,
      budgetConstrained: bestEval.p99GrDb >= grBudgetDb - 0.15 && bestEval.integratedLufs < targetLufs - 0.35
    };
  }

  return {
    GENRE_PROFILES,
    extractRepresentativeSlice,
    evaluateCandidateDsp,
    solveClosedLoopMaster
  };
});
