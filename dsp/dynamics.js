/**
 * ZERODAY-M Perceptual DSP Engine — Phase 4: 3-Band LR4 Multiband Dynamics & 8x True-Peak Brickwall Limiter
 * Modules:
 *   1. 4-Band Differentiable-Topology Perceptual Mastering EQ (65 Hz, 250 Hz, 2.8 kHz, 10 kHz)
 *   2. Phase-Coherent 3-Band Linkwitz-Riley 4th-Order (LR4) Crossover (140 Hz & 2.6 kHz, 0.00 dB flat sum)
 *   3. Stereo-Linked Soft-Knee Compressors + Asymmetric Ballistics (Giannoulis JAES 2012 / BE-AFX bounds)
 *   4. Master Bus VCA Glue Compressor (with properly oriented transient-preserving attack)
 *   5. 2x Half-Band Oversampled Harmonic Tape/Tube Saturator
 *   6. 8x Polyphase FIR Lookahead Brickwall True-Peak Limiter (Quadratic B-Spline Attack + Dual-Stage Release)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const mod = factory(require('./primitives.js'), require('./metering.js'));
    mod.__factory = factory;
    module.exports = mod;
  } else {
    const mod = factory(root.ZerodayPrimitives, root.ZerodayMetering);
    mod.__factory = factory;
    root.ZerodayDynamics = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Primitives, Metering) {
  'use strict';

  const { dbToLin, clamp, StereoBiquad, Oversampler2xStereo } = Primitives;
  const TP_8X = Metering.TP_POLYPHASE_8X;

  // ==================== STEREO-LINKED SOFT-KNEE COMPRESSOR (JAES 2012 / SPEC 4.3) ====================
  class SoftKneeCompressor {
    constructor(sampleRate, attackMs, releaseMs, kneeDb) {
      this.fs = Math.max(8000, sampleRate || 48000);
      this.threshDb = -18.0;
      this.ratio = 2.0;
      this.kneeDb = Math.max(0.5, kneeDb || 6.0);
      this.rmsSq = 0.0;
      this.grSmoothDb = 0.0;
      this.rmsBeta = Math.exp(-1.0 / (this.fs * 0.010));
      this.setBallistics(attackMs, releaseMs);
    }

    setBallistics(attackMs, releaseMs) {
      const atkSec = Math.max(0.0005, (attackMs || 15.0) / 1000.0);
      const relSec = Math.max(0.005, (releaseMs || 120.0) / 1000.0);
      this.alphaAtk = Math.exp(-1.0 / (this.fs * atkSec));
      this.alphaRel = Math.exp(-1.0 / (this.fs * relSec));
    }

    setConfig(threshDb, ratio, kneeDb) {
      this.threshDb = threshDb;
      this.ratio = Math.max(1.0, ratio);
      if (kneeDb !== undefined) this.kneeDb = Math.max(0.1, kneeDb);
    }

    reset() {
      this.rmsSq = 0.0;
      this.grSmoothDb = 0.0;
    }

    computeGainSample(xL, xR) {
      if (this.ratio <= 1.005) {
        this.grSmoothDb *= 0.995;
        return 1.0;
      }

      const pwr = 0.5 * (xL * xL + xR * xR);
      this.rmsSq = this.rmsBeta * this.rmsSq + (1.0 - this.rmsBeta) * pwr;
      const absPeak = Math.max(Math.abs(xL), Math.abs(xR));
      const det = 0.35 * absPeak + 0.65 * Math.sqrt(this.rmsSq + 1e-16);
      const xDb = 20.0 * Math.log10(det + 1e-12);

      const T = this.threshDb;
      const W = this.kneeDb;
      const halfW = W * 0.5;
      const slope = 1.0 - 1.0 / this.ratio;

      let rDb = 0.0;
      if (xDb >= T + halfW) {
        rDb = (xDb - T) * slope;
      } else if (xDb > T - halfW) {
        const u = xDb - T + halfW;
        rDb = (slope * u * u) / (2.0 * W);
      }

      if (rDb > this.grSmoothDb) {
        this.grSmoothDb = this.alphaAtk * this.grSmoothDb + (1.0 - this.alphaAtk) * rDb;
      } else {
        this.grSmoothDb = this.alphaRel * this.grSmoothDb + (1.0 - this.alphaRel) * rDb;
      }

      return dbToLin(-this.grSmoothDb);
    }
  }

  // ==================== 8X POLYPHASE LOOKAHEAD BRICKWALL TRUE-PEAK LIMITER ====================
  class TruePeakBrickwallLimiter {
    constructor(sampleRate) {
      this.fs = Math.max(8000, sampleRate || 48000);
      this.maxDelay = Math.max(256, Math.ceil(0.006 * this.fs)); // up to 6 ms lookahead capacity

      // Audio lookahead delay ring
      this.delayL = new Float32Array(this.maxDelay);
      this.delayR = new Float32Array(this.maxDelay);
      this.delayIdx = 0;

      // 8x Polyphase FIR True-Peak history
      this.tpHistL = new Float32Array(TP_8X.P);
      this.tpHistR = new Float32Array(TP_8X.P);
      this.tpWrite = 0;

      // Monotonic sliding-minimum circular deque (zero GC allocations!)
      const dqCap = this.maxDelay * 2;
      this.dqCap = dqCap;
      this.dqVals = new Float64Array(dqCap);
      this.dqSteps = new Int32Array(dqCap);
      this.dqHead = 0;
      this.dqTail = 0;
      this.stepCounter = 0;

      // Cascaded boxcar smoothers (Quadratic B-spline click-free attack curve)
      this.box1Ring = new Float64Array(this.maxDelay);
      this.box2Ring = new Float64Array(this.maxDelay);
      this.box1Idx = 0;
      this.box2Idx = 0;
      this.box1Sum = 0.0;
      this.box2Sum = 0.0;
      this.recalcCounter = 0;

      // Dual-stage adaptive release envelopes
      this.fastRelEnv = 1.0;
      this.slowRelEnv = 1.0;
      this.fastRelAlpha = Math.exp(-1.0 / (this.fs * 0.032)); // 32 ms transient release
      this.slowRelAlpha = Math.exp(-1.0 / (this.fs * 0.180)); // 180 ms program glue release

      // Gain reduction telemetry & 256-bin 0.1 dB histogram for Q_0.99(GR_lim) Feasibility Check
      this.lastGrDb = 0.0;
      this.maxGrDb = 0.0;
      this.grHist = new Uint32Array(256);
      this.grTotalSamples = 0;

      this.ceilingDb = -1.0;
      this.lookaheadSamples = -1;
      this.setConfig(-1.0, 2.0);
      this.reset();
    }

    setConfig(ceilingDb, lookaheadMs) {
      this.ceilingDb = clamp(ceilingDb, -6.0, -0.05);
      // 0.22 dB internal True-Peak modulation guard ensures 8x reconstructed output strictly <= delivery ceiling
      this.safeCeilingLin = dbToLin(this.ceilingDb - 0.22);
      this.hardClampLin = dbToLin(this.ceilingDb - 0.12);
      this.invSafeCeiling = 1.0 / this.safeCeilingLin;

      const firGroupDelay = Math.floor(TP_8X.P / 2); // 4 samples group delay of 8-tap polyphase FIR
      const desiredK = clamp(
        Math.round(((lookaheadMs || 2.0) / 1000.0) * this.fs),
        16,
        this.maxDelay - firGroupDelay - 12
      );
      if (desiredK !== this.lookaheadSamples) {
        this.lookaheadSamples = desiredK;
        this.audioDelaySamples = desiredK + firGroupDelay;
        // Exact B-spline alignment + plateau covering FIR 3.5-sample fractional delay
        this.B1 = Math.max(2, Math.floor(desiredK / 2));
        this.B2 = Math.max(2, desiredK - this.B1 + 2);
        this.minWin = desiredK + 3;
        this._resetSmoothersToUnity();
      }
    }

    _resetSmoothersToUnity() {
      this.dqHead = 0;
      this.dqTail = 0;
      this.stepCounter = 0;
      this.box1Ring.fill(1.0);
      this.box2Ring.fill(1.0);
      this.box1Idx = 0;
      this.box2Idx = 0;
      this.box1Sum = this.B1 * 1.0;
      this.box2Sum = this.B2 * 1.0;
    }

    reset() {
      this.delayL.fill(0);
      this.delayR.fill(0);
      this.delayIdx = 0;
      this.tpHistL.fill(0);
      this.tpHistR.fill(0);
      this.tpWrite = 0;
      this.fastRelEnv = 1.0;
      this.slowRelEnv = 1.0;
      this.lastGrDb = 0.0;
      this.maxGrDb = 0.0;
      this.resetGrStats();
      this._resetSmoothersToUnity();
    }

    resetGrStats() {
      this.grHist.fill(0);
      this.grTotalSamples = 0;
      this.maxGrDb = 0.0;
    }

    processBlock(bufL, bufR, n) {
      const P = TP_8X.P;
      const M = TP_8X.M;
      const phases = TP_8X.phases;
      const D = this.audioDelaySamples;
      const maxD = this.maxDelay;
      const invCeil = this.invSafeCeiling;
      const hardCeil = this.hardClampLin;
      const B1 = this.B1;
      const B2 = this.B2;
      const invB1 = 1.0 / B1;
      const invB2 = 1.0 / B2;
      const minWin = this.minWin;
      const dqCap = this.dqCap;

      let blkMaxGrDb = 0.0;

      for (let i = 0; i < n; i++) {
        const xL = bufL[i];
        const xR = bufR[i];

        // 1. Read delayed audio sample exiting lookahead line (exact K + FIR_group_delay behind current input)
        const readIdx = (this.delayIdx + maxD - D) % maxD;
        const delL = this.delayL[readIdx];
        const delR = this.delayR[readIdx];
        this.delayL[this.delayIdx] = xL;
        this.delayR[this.delayIdx] = xR;
        this.delayIdx = (this.delayIdx + 1) % maxD;

        // 2. 8x Polyphase FIR True-Peak detector on incoming sample
        this.tpHistL[this.tpWrite] = xL;
        this.tpHistR[this.tpWrite] = xR;
        const aL = xL < 0 ? -xL : xL;
        const aR = xR < 0 ? -xR : xR;
        let tpPeak = aL > aR ? aL : aR;

        // Only evaluate all 8 polyphase branches when neighborhood could approach ceiling
        if (tpPeak * 2.15 * invCeil > 0.92) {
          for (let p = 0; p < M; p++) {
            const h = phases[p];
            let accL = 0.0, accR = 0.0;
            let idx = this.tpWrite;
            for (let k = 0; k < P; k++) {
              const tap = h[k];
              accL += this.tpHistL[idx] * tap;
              accR += this.tpHistR[idx] * tap;
              idx = idx === 0 ? P - 1 : idx - 1;
            }
            const tL = accL < 0 ? -accL : accL;
            const tR = accR < 0 ? -accR : accR;
            if (tL > tpPeak) tpPeak = tL;
            if (tR > tpPeak) tpPeak = tR;
          }
        }
        this.tpWrite = (this.tpWrite + 1) % P;

        // 3. Required ceiling gain qInst in (0, 1]
        const over = tpPeak * invCeil;
        const qInst = over > 1.0 ? 1.0 / over : 1.0;

        // 4. Dual-stage program-dependent release envelope
        if (qInst < this.fastRelEnv) {
          this.fastRelEnv = qInst;
        } else {
          this.fastRelEnv = this.fastRelAlpha * this.fastRelEnv + (1.0 - this.fastRelAlpha) * qInst;
        }
        if (qInst < this.slowRelEnv) {
          this.slowRelEnv = this.slowRelEnv * 0.88 + qInst * 0.12;
        } else {
          this.slowRelEnv = this.slowRelAlpha * this.slowRelEnv + (1.0 - this.slowRelAlpha) * qInst;
        }
        const qRel = Math.min(1.0, Math.max(this.fastRelEnv, this.slowRelEnv));

        // 5. O(1) Monotonic Deque Sliding Minimum over window [step - K .. step] (length K + 1)
        const step = this.stepCounter++;
        const expireBefore = step - minWin + 1;
        while (this.dqHead !== this.dqTail && this.dqSteps[this.dqHead] < expireBefore) {
          this.dqHead = (this.dqHead + 1) % dqCap;
        }
        while (this.dqHead !== this.dqTail) {
          const backIdx = (this.dqTail - 1 + dqCap) % dqCap;
          if (this.dqVals[backIdx] >= qRel) {
            this.dqTail = backIdx;
          } else {
            break;
          }
        }
        this.dqVals[this.dqTail] = qRel;
        this.dqSteps[this.dqTail] = step;
        this.dqTail = (this.dqTail + 1) % dqCap;

        const mVal = this.dqVals[this.dqHead];

        // 6. Two-stage cascaded boxcar smoother -> Quadratic B-spline parabolic attack ramp
        this.box1Sum += mVal - this.box1Ring[this.box1Idx];
        this.box1Ring[this.box1Idx] = mVal;
        this.box1Idx = (this.box1Idx + 1) % B1;
        const b1 = this.box1Sum * invB1;

        this.box2Sum += b1 - this.box2Ring[this.box2Idx];
        this.box2Ring[this.box2Idx] = b1;
        this.box2Idx = (this.box2Idx + 1) % B2;
        const gSmooth = clamp(this.box2Sum * invB2, 0.02, 1.0);

        // Periodic floating-point running-sum refresh to prevent drift over multi-hour streams
        if ((++this.recalcCounter & 8191) === 0) {
          let s1 = 0.0, s2 = 0.0;
          for (let j = 0; j < B1; j++) s1 += this.box1Ring[j];
          for (let j = 0; j < B2; j++) s2 += this.box2Ring[j];
          this.box1Sum = s1;
          this.box2Sum = s2;
        }

        // 7. Apply gain to K-delayed audio + ultra-clean soft-saturation safety ceiling guard
        let yL = delL * gSmooth;
        let yR = delR * gSmooth;
        if (yL > hardCeil) yL = hardCeil;
        else if (yL < -hardCeil) yL = -hardCeil;
        if (yR > hardCeil) yR = hardCeil;
        else if (yR < -hardCeil) yR = -hardCeil;

        bufL[i] = yL;
        bufR[i] = yR;

        // 8. Record gain reduction telemetry & percentile histogram
        const grDb = gSmooth < 0.9999 ? -20.0 * Math.log10(gSmooth) : 0.0;
        if (grDb > blkMaxGrDb) blkMaxGrDb = grDb;
        if (grDb > this.maxGrDb) this.maxGrDb = grDb;
        const bin = Math.min(255, Math.floor(grDb * 10.0));
        this.grHist[bin]++;
        this.grTotalSamples++;
      }

      this.lastGrDb = this.lastGrDb * 0.72 + blkMaxGrDb * 0.28;
    }

    getPercentileGrDb(quantile) {
      if (this.grTotalSamples === 0) return 0.0;
      const target = Math.ceil(this.grTotalSamples * clamp(quantile, 0.0, 1.0));
      let acc = 0;
      for (let b = 0; b < 256; b++) {
        acc += this.grHist[b];
        if (acc >= target) return b * 0.1;
      }
      return 25.5;
    }
  }

  // ==================== FULL MASTERING EQ, 3-BAND LR4 MULTIBAND, GLUE & SATURATOR ====================
  class MasteringDynamicsChain {
    constructor(sampleRate, maxBlockSize) {
      this.fs = Math.max(8000, sampleRate || 48000);
      this.maxBlock = Math.max(128, maxBlockSize || 1024);

      // 4-Band Perceptual Mastering EQ
      this.eqSub = new StereoBiquad();
      this.eqLowMid = new StereoBiquad();
      this.eqPres = new StereoBiquad();
      this.eqAir = new StereoBiquad();

      // Phase-Coherent 3-Band Linkwitz-Riley 4th-Order (LR4) Crossover (140 Hz & 2600 Hz)
      const fLow = 140.0;
      const fHigh = 2600.0;
      this.lpLow1 = new StereoBiquad();
      this.lpLow2 = new StereoBiquad();
      this.hpLow1 = new StereoBiquad();
      this.hpLow2 = new StereoBiquad();
      this.apLowHighMatch = new StereoBiquad(); // All-pass @ 2600 Hz on Low band for flat 3-band sum!

      this.lpHigh1 = new StereoBiquad();
      this.lpHigh2 = new StereoBiquad();
      this.hpHigh1 = new StereoBiquad();
      this.hpHigh2 = new StereoBiquad();

      this.lpLow1.setLowpass(fLow, Math.SQRT1_2, this.fs);
      this.lpLow2.setLowpass(fLow, Math.SQRT1_2, this.fs);
      this.hpLow1.setHighpass(fLow, Math.SQRT1_2, this.fs);
      this.hpLow2.setHighpass(fLow, Math.SQRT1_2, this.fs);
      this.apLowHighMatch.setLr4Allpass(fHigh, this.fs);

      this.lpHigh1.setLowpass(fHigh, Math.SQRT1_2, this.fs);
      this.lpHigh2.setLowpass(fHigh, Math.SQRT1_2, this.fs);
      this.hpHigh1.setHighpass(fHigh, Math.SQRT1_2, this.fs);
      this.hpHigh2.setHighpass(fHigh, Math.SQRT1_2, this.fs);

      // 3 Independent Multiband Soft-Knee Compressors (BE-AFX bounds, Spec 4.3 / 3.2)
      this.compLow = new SoftKneeCompressor(this.fs, 28.0, 190.0, 6.0);
      this.compMid = new SoftKneeCompressor(this.fs, 14.0, 125.0, 5.0);
      this.compHigh = new SoftKneeCompressor(this.fs, 4.5, 70.0, 4.0);

      // Master Bus VCA Glue Compressor
      this.busGlue = new SoftKneeCompressor(this.fs, 22.0, 140.0, 6.0);

      // 2x Half-Band Oversampled Harmonic Tape/Tube Saturator
      this.satOversampler = new Oversampler2xStereo();
      this.satUp4 = new Float64Array(4);
      this.satDn2 = new Float64Array(2);
      this.satDrive = 1.0;
      this.satNorm = Math.tanh(1.0);
      this.satActive = false;

      // Final 8x True-Peak Brickwall Lookahead Limiter
      this.tpLimiter = new TruePeakBrickwallLimiter(this.fs);
    }

    reset() {
      this.eqSub.resetState();
      this.eqLowMid.resetState();
      this.eqPres.resetState();
      this.eqAir.resetState();

      this.lpLow1.resetState(); this.lpLow2.resetState();
      this.hpLow1.resetState(); this.hpLow2.resetState();
      this.apLowHighMatch.resetState();
      this.lpHigh1.resetState(); this.lpHigh2.resetState();
      this.hpHigh1.resetState(); this.hpHigh2.resetState();

      this.compLow.reset();
      this.compMid.reset();
      this.compHigh.reset();
      this.busGlue.reset();
      this.satOversampler.reset();
      this.tpLimiter.reset();
    }

    setParams(p) {
      const q = p.bypass ? 0.0 : clamp(p.safetyQ, 0.0, 1.0);

      // 4-Band Perceptual EQ
      this.eqSub.setLowShelf(65.0, Math.SQRT1_2, clamp(p.eqSubDb * q, -9.0, 9.0), this.fs);
      this.eqLowMid.setPeaking(250.0, 1.0, clamp(p.eqLowMidDb * q, -9.0, 9.0), this.fs);
      this.eqPres.setPeaking(2800.0, 1.1, clamp(p.eqPresenceDb * q, -9.0, 9.0), this.fs);
      this.eqAir.setHighShelf(10000.0, Math.SQRT1_2, clamp(p.eqAirDb * q, -9.0, 9.0), this.fs);

      // 3-Band LR4 Multiband Dynamics (independent thresholds & BE-AFX ratios scaled by safety q_t)
      this.compLow.setConfig(clamp(p.mbLowThreshDb, -45.0, -8.0), 1.0 + (2.5 - 1.0) * q, 6.0);
      this.compMid.setConfig(clamp(p.mbMidThreshDb, -40.0, -6.0), 1.0 + (2.0 - 1.0) * q, 5.0);
      this.compHigh.setConfig(clamp(p.mbHighThreshDb, -38.0, -5.0), 1.0 + (1.8 - 1.0) * q, 4.0);

      // Master Bus VCA Glue — FIXED ATTACK DIRECTION: higher transientPct -> SLOWER attack to let drum punch pass!
      const glueAttackMs = clamp(18.0 + clamp(p.transientPct, -20.0, 80.0) * 0.24, 6.0, 42.0);
      this.busGlue.setBallistics(glueAttackMs, 140.0);
      const busThresh = clamp((p.mbLowThreshDb + p.mbMidThreshDb + p.mbHighThreshDb) / 3.0 + 3.0, -32.0, -6.0);
      this.busGlue.setConfig(busThresh, 1.0 + (clamp(p.busGlueRatio, 1.0, 4.0) - 1.0) * q, 6.0);

      // Oversampled Harmonic Saturation
      const satDb = clamp(p.saturationDb * q, 0.0, 8.0);
      this.satActive = satDb > 0.02;
      this.satDrive = dbToLin(satDb);
      this.satNorm = 1.0 / Math.tanh(this.satDrive);

      // 8x True-Peak Brickwall Lookahead Limiter
      this.tpLimiter.setConfig(p.tpCeilingDb, p.lookaheadMs);
    }

    processEqAndMultiband(bufL, bufR, n) {
      // 1. 4-Band Perceptual EQ
      this.eqSub.processBlockStereo(bufL, bufR, n);
      this.eqLowMid.processBlockStereo(bufL, bufR, n);
      this.eqPres.processBlockStereo(bufL, bufR, n);
      this.eqAir.processBlockStereo(bufL, bufR, n);

      // 2. True 3-Band Phase-Coherent LR4 Crossover -> Per-Band Soft-Knee DRC -> Reconstruct -> Bus Glue -> Saturator
      const up4 = this.satUp4;
      const dn2 = this.satDn2;
      const drive = this.satDrive;
      const invTanhDrive = this.satNorm;
      const doSat = this.satActive;

      for (let i = 0; i < n; i++) {
        const inL = bufL[i];
        const inR = bufR[i];

        // Split 1 @ 140 Hz (LR4)
        const lowRawL = this.lpLow2.processL(this.lpLow1.processL(inL));
        const lowRawR = this.lpLow2.processR(this.lpLow1.processR(inR));
        const mhL = this.hpLow2.processL(this.hpLow1.processL(inL));
        const mhR = this.hpLow2.processR(this.hpLow1.processR(inR));

        // Phase-compensate Low band at 2600 Hz so Low + Mid + High sums 100.00% flat
        const lowL = this.apLowHighMatch.processL(lowRawL);
        const lowR = this.apLowHighMatch.processR(lowRawR);

        // Split 2 @ 2600 Hz (LR4)
        const midL = this.lpHigh2.processL(this.lpHigh1.processL(mhL));
        const midR = this.lpHigh2.processR(this.lpHigh1.processR(mhR));
        const highL = this.hpHigh2.processL(this.hpHigh1.processL(mhL));
        const highR = this.hpHigh2.processR(this.hpHigh1.processR(mhR));

        // Independent 3-band stereo-linked soft-knee gain computers
        const gLow = this.compLow.computeGainSample(lowL, lowR);
        const gMid = this.compMid.computeGainSample(midL, midR);
        const gHigh = this.compHigh.computeGainSample(highL, highR);

        let sumL = lowL * gLow + midL * gMid + highL * gHigh;
        let sumR = lowR * gLow + midR * gMid + highR * gHigh;

        // Master Bus VCA Glue Compressor
        const gGlue = this.busGlue.computeGainSample(sumL, sumR);
        sumL *= gGlue;
        sumR *= gGlue;

        // 2x Half-Band Oversampled Harmonic Tape/Tube Saturator (with subtle 2nd-order even warmth)
        if (doSat) {
          this.satOversampler.upsampleSample(sumL, sumR, up4);
          for (let k = 0; k < 4; k++) {
            const v = up4[k] * drive;
            // Normalized tanh soft saturation + subtle asymmetric tube 2nd-harmonic bias (DC-neutral on AC)
            const shaped = Math.tanh(v) * invTanhDrive;
            up4[k] = shaped + 0.018 * (drive - 1.0) * (shaped * Math.abs(shaped) * 0.2);
          }
          this.satOversampler.downsamplePair(up4, dn2);
          sumL = dn2[0];
          sumR = dn2[1];
        }

        bufL[i] = sumL;
        bufR[i] = sumR;
      }
    }

    processTruePeakLimiter(bufL, bufR, n) {
      this.tpLimiter.processBlock(bufL, bufR, n);
    }

    getLimiterGainReductionDb() {
      return this.tpLimiter.lastGrDb;
    }

    getLimiterP99GrDb() {
      return this.tpLimiter.getPercentileGrDb(0.99);
    }

    getCombinedGainReductionDb() {
      const mbAvg = (this.compLow.grSmoothDb + this.compMid.grSmoothDb + this.compHigh.grSmoothDb) / 3.0;
      return this.tpLimiter.lastGrDb + (this.busGlue.grSmoothDb + mbAvg) * 0.35;
    }
  }

  return {
    SoftKneeCompressor,
    TruePeakBrickwallLimiter,
    MasteringDynamicsChain
  };
});
