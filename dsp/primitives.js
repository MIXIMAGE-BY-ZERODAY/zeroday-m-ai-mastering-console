/**
 * ZERODAY-M Perceptual DSP Engine — Phase 2A: Zero-GC DSP Primitives, Biquads, Smoothers & Oversamplers
 * Precision: Float64 internal filter states & coefficients (eliminates low-frequency limit cycles & denormals).
 */
(function (root, factory) {
  const mod = factory();
  mod.__factory = factory;
  if (typeof module === 'object' && module.exports) {
    module.exports = mod;
  } else {
    root.ZerodayPrimitives = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DENORMAL_GUARD = 1e-24;

  function dbToLin(db) {
    return Math.pow(10.0, db / 20.0);
  }

  function linToDb(lin) {
    return 20.0 * Math.log10(Math.max(1e-12, lin));
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // ==================== ONE-POLE DE-ZIPPERING PARAMETER SMOOTHER (~20 ms) ====================
  class OnePoleSmoother {
    constructor(initialValue, tauSec, sampleRate) {
      this.current = initialValue;
      this.target = initialValue;
      this.setTimeConstant(tauSec || 0.020, sampleRate || 48000);
    }

    setTimeConstant(tauSec, sampleRate) {
      const fs = Math.max(8000, sampleRate || 48000);
      const tau = Math.max(0.0005, tauSec);
      this.alpha = Math.exp(-1.0 / (fs * tau));
      this.oneMinusAlpha = 1.0 - this.alpha;
    }

    setImmediate(val) {
      this.current = val;
      this.target = val;
    }

    setTarget(val) {
      this.target = val;
    }

    next() {
      const diff = this.target - this.current;
      if (diff > -1e-7 && diff < 1e-7) {
        this.current = this.target;
        return this.current;
      }
      this.current = this.alpha * this.current + this.oneMinusAlpha * this.target;
      return this.current;
    }
  }

  // ==================== AUDIO EQ COOKBOOK & LR4 BIQUAD DESIGNERS (FLOAT64) ====================
  class StereoBiquad {
    constructor() {
      this.b0 = 1.0; this.b1 = 0.0; this.b2 = 0.0;
      this.a1 = 0.0; this.a2 = 0.0;
      this.z1L = 0.0; this.z2L = 0.0;
      this.z1R = 0.0; this.z2R = 0.0;
    }

    resetState() {
      this.z1L = 0.0; this.z2L = 0.0;
      this.z1R = 0.0; this.z2R = 0.0;
    }

    setCoeffs(b0, b1, b2, a0, a1, a2) {
      const invA0 = 1.0 / a0;
      this.b0 = b0 * invA0;
      this.b1 = b1 * invA0;
      this.b2 = b2 * invA0;
      this.a1 = a1 * invA0;
      this.a2 = a2 * invA0;
    }

    setBypass() {
      this.b0 = 1.0; this.b1 = 0.0; this.b2 = 0.0;
      this.a1 = 0.0; this.a2 = 0.0;
    }

    setHighpass(freqHz, Q, fs) {
      const f = clamp(freqHz, 10.0, fs * 0.48);
      const w0 = (2.0 * Math.PI * f) / fs;
      const cosW = Math.cos(w0);
      const alpha = Math.sin(w0) / (2.0 * Math.max(0.1, Q));
      this.setCoeffs(
        (1.0 + cosW) * 0.5,
        -(1.0 + cosW),
        (1.0 + cosW) * 0.5,
        1.0 + alpha,
        -2.0 * cosW,
        1.0 - alpha
      );
    }

    setLowpass(freqHz, Q, fs) {
      const f = clamp(freqHz, 10.0, fs * 0.48);
      const w0 = (2.0 * Math.PI * f) / fs;
      const cosW = Math.cos(w0);
      const alpha = Math.sin(w0) / (2.0 * Math.max(0.1, Q));
      this.setCoeffs(
        (1.0 - cosW) * 0.5,
        1.0 - cosW,
        (1.0 - cosW) * 0.5,
        1.0 + alpha,
        -2.0 * cosW,
        1.0 - alpha
      );
    }

    setBandpass(freqHz, Q, fs) {
      const f = clamp(freqHz, 20.0, fs * 0.47);
      const w0 = (2.0 * Math.PI * f) / fs;
      const cosW = Math.cos(w0);
      const alpha = Math.sin(w0) / (2.0 * Math.max(0.15, Q));
      this.setCoeffs(alpha, 0.0, -alpha, 1.0 + alpha, -2.0 * cosW, 1.0 - alpha);
    }

    setPeaking(freqHz, Q, gainDb, fs) {
      if (Math.abs(gainDb) < 0.005) {
        this.setBypass();
        return;
      }
      const f = clamp(freqHz, 15.0, fs * 0.475);
      const A = Math.pow(10.0, gainDb / 40.0);
      const w0 = (2.0 * Math.PI * f) / fs;
      const cosW = Math.cos(w0);
      const alpha = Math.sin(w0) / (2.0 * Math.max(0.15, Q));
      this.setCoeffs(
        1.0 + alpha * A,
        -2.0 * cosW,
        1.0 - alpha * A,
        1.0 + alpha / A,
        -2.0 * cosW,
        1.0 - alpha / A
      );
    }

    setLowShelf(freqHz, slopeQ, gainDb, fs) {
      if (Math.abs(gainDb) < 0.005) {
        this.setBypass();
        return;
      }
      const f = clamp(freqHz, 15.0, fs * 0.45);
      const A = Math.pow(10.0, gainDb / 40.0);
      const w0 = (2.0 * Math.PI * f) / fs;
      const cosW = Math.cos(w0);
      const sinW = Math.sin(w0);
      const alpha = (sinW * 0.5) / Math.max(0.25, slopeQ || Math.SQRT1_2);
      const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * alpha;
      this.setCoeffs(
        A * ((A + 1.0) - (A - 1.0) * cosW + twoSqrtAAlpha),
        2.0 * A * ((A - 1.0) - (A + 1.0) * cosW),
        A * ((A + 1.0) - (A - 1.0) * cosW - twoSqrtAAlpha),
        (A + 1.0) + (A - 1.0) * cosW + twoSqrtAAlpha,
        -2.0 * ((A - 1.0) + (A + 1.0) * cosW),
        (A + 1.0) + (A - 1.0) * cosW - twoSqrtAAlpha
      );
    }

    setHighShelf(freqHz, slopeQ, gainDb, fs) {
      if (Math.abs(gainDb) < 0.005) {
        this.setBypass();
        return;
      }
      const f = clamp(freqHz, 40.0, fs * 0.475);
      const A = Math.pow(10.0, gainDb / 40.0);
      const w0 = (2.0 * Math.PI * f) / fs;
      const cosW = Math.cos(w0);
      const sinW = Math.sin(w0);
      const alpha = (sinW * 0.5) / Math.max(0.25, slopeQ || Math.SQRT1_2);
      const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * alpha;
      this.setCoeffs(
        A * ((A + 1.0) + (A - 1.0) * cosW + twoSqrtAAlpha),
        -2.0 * A * ((A - 1.0) + (A + 1.0) * cosW),
        A * ((A + 1.0) + (A - 1.0) * cosW - twoSqrtAAlpha),
        (A + 1.0) - (A - 1.0) * cosW + twoSqrtAAlpha,
        2.0 * ((A - 1.0) - (A + 1.0) * cosW),
        (A + 1.0) - (A - 1.0) * cosW - twoSqrtAAlpha
      );
    }

    /**
     * 2nd-order Butterworth All-Pass filter matching the exact phase shift of an LR4 (2x Butterworth Q=1/sqrt(2))
     * crossover at freqHz, enabling flat magnitude + coherent phase reconstruction across 3-band LR4 splits!
     */
    setLr4Allpass(freqHz, fs) {
      const f = clamp(freqHz, 15.0, fs * 0.47);
      const w0 = (2.0 * Math.PI * f) / fs;
      const cosW = Math.cos(w0);
      const alpha = Math.sin(w0) / (2.0 * Math.SQRT1_2);
      // H_LP2(z) + H_HP2(z) for Butterworth Q = 1/sqrt(2) equals an exact 2nd-order All-Pass:
      // b0 = 1 - alpha, b1 = -2*cosW, b2 = 1 + alpha, a0 = 1 + alpha, a1 = -2*cosW, a2 = 1 - alpha
      this.setCoeffs(
        1.0 - alpha,
        -2.0 * cosW,
        1.0 + alpha,
        1.0 + alpha,
        -2.0 * cosW,
        1.0 - alpha
      );
    }

    processMono(x) {
      const y = this.b0 * x + this.z1L;
      this.z1L = this.b1 * x - this.a1 * y + this.z2L + DENORMAL_GUARD;
      this.z2L = this.b2 * x - this.a2 * y - DENORMAL_GUARD;
      return y;
    }

    processL(xL) {
      const yL = this.b0 * xL + this.z1L;
      this.z1L = this.b1 * xL - this.a1 * yL + this.z2L + DENORMAL_GUARD;
      this.z2L = this.b2 * xL - this.a2 * yL - DENORMAL_GUARD;
      return yL;
    }

    processR(xR) {
      const yR = this.b0 * xR + this.z1R;
      this.z1R = this.b1 * xR - this.a1 * yR + this.z2R + DENORMAL_GUARD;
      this.z2R = this.b2 * xR - this.a2 * yR - DENORMAL_GUARD;
      return yR;
    }

    processBlockStereo(bufL, bufR, n) {
      const b0 = this.b0, b1 = this.b1, b2 = this.b2;
      const a1 = this.a1, a2 = this.a2;
      let z1L = this.z1L, z2L = this.z2L;
      let z1R = this.z1R, z2R = this.z2R;

      for (let i = 0; i < n; i++) {
        const xL = bufL[i];
        const yL = b0 * xL + z1L;
        z1L = b1 * xL - a1 * yL + z2L;
        z2L = b2 * xL - a2 * yL;
        bufL[i] = yL;

        const xR = bufR[i];
        const yR = b0 * xR + z1R;
        z1R = b1 * xR - a1 * yR + z2R;
        z2R = b2 * xR - a2 * yR;
        bufR[i] = yR;
      }

      this.z1L = Math.abs(z1L) < 1e-20 ? 0.0 : z1L;
      this.z2L = Math.abs(z2L) < 1e-20 ? 0.0 : z2L;
      this.z1R = Math.abs(z1R) < 1e-20 ? 0.0 : z1R;
      this.z2R = Math.abs(z2R) < 1e-20 ? 0.0 : z2R;
    }
  }

  // ==================== 2X HALF-BAND POLYPHASE FIR OVERSAMPLER (FOR NONLINEAR SATURATION & EXCITER) ====================
  // 12-tap Half-Band Linear-Phase FIR (odd taps except center are zero -> super fast 2x upsample/downsample!)
  const HB_TAPS = new Float64Array([-0.0118908, 0.0887456, 0.4231452, 0.4231452, 0.0887456, -0.0118908]);

  class Oversampler2xStereo {
    constructor() {
      this.upL = new Float64Array(6);
      this.upR = new Float64Array(6);
      this.dnL = new Float64Array(12);
      this.dnR = new Float64Array(12);
      this.upIdx = 0;
      this.dnIdx = 0;
    }

    reset() {
      this.upL.fill(0); this.upR.fill(0);
      this.dnL.fill(0); this.dnR.fill(0);
      this.upIdx = 0; this.dnIdx = 0;
    }

    /**
     * Upsamples 1 stereo sample (xL, xR) -> writes 2 oversampled frames [s0L, s0R, s1L, s1R] into out4,
     * lets caller apply nonlinear waveshaper to out4, then call downsamplePair(out4) -> [yL, yR].
     */
    upsampleSample(xL, xR, out4) {
      this.upL[this.upIdx] = xL;
      this.upR[this.upIdx] = xR;

      // Phase 0: exact delayed center sample (index - 2)
      const centerIdx = (this.upIdx + 6 - 2) % 6;
      out4[0] = this.upL[centerIdx];
      out4[1] = this.upR[centerIdx];

      // Phase 1: 6-tap half-band interpolated midpoint
      let mL = 0.0, mR = 0.0;
      let idx = this.upIdx;
      for (let k = 0; k < 6; k++) {
        const h = HB_TAPS[k];
        mL += this.upL[idx] * h;
        mR += this.upR[idx] * h;
        idx = idx === 0 ? 5 : idx - 1;
      }
      out4[2] = mL;
      out4[3] = mR;

      this.upIdx = (this.upIdx + 1) % 6;
    }

    downsamplePair(in4, out2) {
      // Push two 2x-rate samples into anti-aliasing half-band decimator
      this.dnL[this.dnIdx] = in4[0];
      this.dnR[this.dnIdx] = in4[1];
      const i1 = (this.dnIdx + 1) % 12;
      this.dnL[i1] = in4[2];
      this.dnR[i1] = in4[3];

      // Half-band decimation filter: 0.5 * center + 0.5 * sum(HB_TAPS * odd neighbors)
      const cIdx = (i1 + 12 - 5) % 12;
      let yL = 0.5 * this.dnL[cIdx];
      let yR = 0.5 * this.dnR[cIdx];

      const offsets = [0, 2, 4, 6, 8, 10];
      for (let k = 0; k < 6; k++) {
        const tapIdx = (i1 + 12 - offsets[k]) % 12;
        const h = 0.5 * HB_TAPS[k];
        yL += this.dnL[tapIdx] * h;
        yR += this.dnR[tapIdx] * h;
      }

      this.dnIdx = (this.dnIdx + 2) % 12;
      out2[0] = yL;
      out2[1] = yR;
    }
  }

  return {
    dbToLin,
    linToDb,
    clamp,
    OnePoleSmoother,
    StereoBiquad,
    Oversampler2xStereo
  };
});
