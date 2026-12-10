/**
 * ZERODAY-M Perceptual DSP Engine — Phase 3: Real AI Audio Artifact Restoration Chain
 * Modules:
 *   1. Corrective Sub-Rumble 2nd-Order Butterworth High-Pass Filter (18–80 Hz)
 *   2. Mud Buildup De-Box Peaking Filter (320 Hz, Q=1.3)
 *   3. Level-Invariant Dynamic Sibilance & Vocoder Harshness Tamer (5–8 kHz Dynamic Peaking EQ)
 *   4. Differential Dual-Envelope Transient Attack Shaper (1.2 ms fast vs 24 ms slow detector)
 *   5. 2x-Oversampled Nonlinear Harmonic Air Synthesis Exciter (synthesizes genuine 2f/3f 12–20 kHz overtones)
 *   6. Phase-Coherent LR4 Band-Split M/S Stereo Field (locks < monoCutoffHz to 100% Mono while widening highs)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const mod = factory(require('./primitives.js'));
    mod.__factory = factory;
    module.exports = mod;
  } else {
    const mod = factory(root.ZerodayPrimitives);
    mod.__factory = factory;
    root.ZerodayRestoration = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Primitives) {
  'use strict';

  const { dbToLin, clamp, OnePoleSmoother, StereoBiquad, Oversampler2xStereo } = Primitives;

  class AiRestorationChain {
    constructor(sampleRate, maxBlockSize) {
      this.fs = Math.max(8000, sampleRate || 48000);
      this.maxBlock = Math.max(128, maxBlockSize || 1024);

      // 1. Sub-rumble HPF & 2. Mud De-Box EQ
      this.hpf = new StereoBiquad();
      this.mudEq = new StereoBiquad();

      // 3. Dynamic Sibilance / Harshness Tamer (6.2 kHz Dynamic EQ + sidechain bandpass)
      this.deHarshScBp = new StereoBiquad();
      this.deHarshEq = new StereoBiquad();
      this.sibEnv = 0.0;
      this.refEnv = 1e-5;
      this.dynCutSmoothDb = 0.0;
      this.lastDynamicDeHarshDb = 0.0;

      const sibAtkSec = 0.0012;
      const sibRelSec = 0.032;
      this.sibAlphaAtk = Math.exp(-1.0 / (this.fs * sibAtkSec));
      this.sibAlphaRel = Math.exp(-1.0 / (this.fs * sibRelSec));
      this.refAlpha = Math.exp(-1.0 / (this.fs * 0.035));

      // 4. Differential Envelope Transient Shaper (>100 Hz percussion detector)
      this.transLpState = 0.0;
      this.transLpAlpha = Math.exp((-2.0 * Math.PI * 105.0) / this.fs);
      this.envFast = 0.0;
      this.envSlow = 0.0;
      this.fastAtk = Math.exp(-1.0 / (this.fs * 0.0012));
      this.fastRel = Math.exp(-1.0 / (this.fs * 0.020));
      this.slowAtk = Math.exp(-1.0 / (this.fs * 0.024));
      this.slowRel = Math.exp(-1.0 / (this.fs * 0.055));

      // 5. 2x Oversampled Nonlinear Harmonic Air Synthesis Exciter (12–20 kHz)
      this.airDriverHp = new StereoBiquad();
      this.airPostHp = new StereoBiquad();
      this.airOversampler = new Oversampler2xStereo();
      this.airDriverHp.setHighpass(5200.0, Math.SQRT1_2, this.fs);
      this.airPostHp.setHighpass(Math.min(11800.0, this.fs * 0.42), Math.SQRT1_2, this.fs);
      this.osUp4 = new Float64Array(4);
      this.osDn2 = new Float64Array(2);
      this.airBlendSmooth = new OnePoleSmoother(0.0, 0.020, this.fs);

      // 6. Phase-Coherent LR4 Band-Split M/S Matrix (Low-End Mono Collapse + Upper Stereo Width)
      this.sideHp1 = new StereoBiquad();
      this.sideHp2 = new StereoBiquad();
      this.midAp = new StereoBiquad();
      this.widthSmooth = new OnePoleSmoother(1.05, 0.020, this.fs);

      // Cached parameter state
      this.safetyQ = 0.85;
      this.targetDeHarshDb = -2.5;
      this.transientAmt = 0.25;
      this.monoCheck = false;
      this.currentMonoCutoff = -1;
      this.currentHpfHz = -1;
      this.currentMudDb = -999;
    }

    reset() {
      this.hpf.resetState();
      this.mudEq.resetState();
      this.deHarshScBp.resetState();
      this.deHarshEq.resetState();
      this.airDriverHp.resetState();
      this.airPostHp.resetState();
      this.airOversampler.reset();
      this.sideHp1.resetState();
      this.sideHp2.resetState();
      this.midAp.resetState();
      this.sibEnv = 0.0;
      this.refEnv = 1e-5;
      this.dynCutSmoothDb = 0.0;
      this.transLpState = 0.0;
      this.envFast = 0.0;
      this.envSlow = 0.0;
    }

    setParams(p, immediate) {
      const q = p.bypass ? 0.0 : clamp(p.safetyQ, 0.0, 1.0);
      this.safetyQ = q;
      this.monoCheck = !!p.monoCheck;

      const hpfHz = clamp(p.hpfHz, 16.0, 100.0);
      if (Math.abs(hpfHz - this.currentHpfHz) > 0.05) {
        this.hpf.setHighpass(hpfHz, Math.SQRT1_2, this.fs);
        this.currentHpfHz = hpfHz;
      }

      const mudDb = clamp(p.mudCutDb * q, -10.0, 4.0);
      if (Math.abs(mudDb - this.currentMudDb) > 0.01) {
        this.mudEq.setPeaking(320.0, 1.3, mudDb, this.fs);
        this.currentMudDb = mudDb;
      }

      this.deHarshScBp.setBandpass(6200.0, 2.0, this.fs);
      this.targetDeHarshDb = clamp(p.deHarshDb * q, -12.0, 0.0);

      // Differential transient shaper scaling
      this.transientAmt = clamp((p.transientPct / 100.0) * q, -0.4, 1.0);

      // Harmonic Air Synthesis amount (nonlinear harmonic blend gain)
      const airDb = clamp(p.airExciterDb * q, 0.0, 9.0);
      const airLinBlend = airDb <= 0.01 ? 0.0 : (dbToLin(airDb) - 1.0) * 1.15;
      if (immediate) {
        this.airBlendSmooth.setImmediate(airLinBlend);
      } else {
        this.airBlendSmooth.setTarget(airLinBlend);
      }

      // LR4 Low-End Mono Collapse crossover (60 - 160 Hz)
      const monoHz = clamp(p.monoCutoffHz, 45.0, 200.0);
      if (Math.abs(monoHz - this.currentMonoCutoff) > 0.1) {
        this.sideHp1.setHighpass(monoHz, Math.SQRT1_2, this.fs);
        this.sideHp2.setHighpass(monoHz, Math.SQRT1_2, this.fs);
        this.midAp.setLr4Allpass(monoHz, this.fs);
        this.currentMonoCutoff = monoHz;
      }

      const targetWidth = this.monoCheck ? 0.0 : clamp(p.stereoWidthPct / 100.0, 0.0, 1.8);
      if (immediate) {
        this.widthSmooth.setImmediate(targetWidth);
      } else {
        this.widthSmooth.setTarget(targetWidth);
      }
    }

    processRepairStage(bufL, bufR, n) {
      // 1. Corrective Sub-Rumble HPF
      this.hpf.processBlockStereo(bufL, bufR, n);

      // 2. Mud Buildup De-Box Filter (200-500 Hz centered @ 320 Hz)
      this.mudEq.processBlockStereo(bufL, bufR, n);

      // 3. Level-Invariant Dynamic Sibilance & Harshness Tamer (5-8 kHz)
      const maxCutDb = this.targetDeHarshDb; // negative or 0
      if (maxCutDb < -0.02) {
        let sibEnv = this.sibEnv;
        let refEnv = this.refEnv;
        let dynCut = this.dynCutSmoothDb;
        const baseTrim = maxCutDb * 0.25; // subtle constant hash trim
        const dynRange = maxCutDb * 0.75; // dynamic de-essing range

        for (let i = 0; i < n; i++) {
          const m = 0.5 * (bufL[i] + bufR[i]);
          const sib = this.deHarshScBp.processMono(m);
          const sibPwr = sib * sib;
          const refPwr = m * m;

          const aSib = sibPwr > sibEnv ? this.sibAlphaAtk : this.sibAlphaRel;
          sibEnv = aSib * sibEnv + (1.0 - aSib) * sibPwr;
          refEnv = this.refAlpha * refEnv + (1.0 - this.refAlpha) * refPwr;

          // Update peaking EQ gain at 32-sample sub-blocks (~0.66 ms @ 48kHz -> smooth, click-free, low CPU)
          if ((i & 31) === 0) {
            // Trigger dynamic attenuation when 6.2 kHz energy exceeds ~ -9.5 dB relative to wideband program level
            const ratio = (sibEnv + 1e-11) / (refEnv * 0.11 + 1e-10);
            const overDb = ratio > 1.0 ? Math.min(1.0, Math.log10(ratio) * 1.45) : 0.0;
            const desiredCut = baseTrim + dynRange * overDb;
            dynCut = dynCut * 0.65 + desiredCut * 0.35;
            this.deHarshEq.setPeaking(6200.0, 2.6, dynCut, this.fs);
          }

          bufL[i] = this.deHarshEq.processL(bufL[i]);
          bufR[i] = this.deHarshEq.processR(bufR[i]);
        }

        this.sibEnv = sibEnv;
        this.refEnv = refEnv;
        this.dynCutSmoothDb = dynCut;
        this.lastDynamicDeHarshDb = dynCut;
      } else {
        this.lastDynamicDeHarshDb = 0.0;
      }

      // 4. Differential Dual-Envelope Transient Shaper + 5. 2x-Oversampled Nonlinear Harmonic Air Synthesis
      const transAmt = this.transientAmt;
      let lpState = this.transLpState;
      const lpAlpha = this.transLpAlpha;
      let eFast = this.envFast;
      let eSlow = this.envSlow;
      const up4 = this.osUp4;
      const dn2 = this.osDn2;

      for (let i = 0; i < n; i++) {
        let xL = bufL[i];
        let xR = bufR[i];

        // 4A. Differential Transient Reconstruction (isolates drum attacks >100 Hz without amplifying noise floor)
        if (Math.abs(transAmt) > 0.005) {
          const mid = 0.5 * (xL + xR);
          lpState = lpAlpha * lpState + (1.0 - lpAlpha) * mid;
          const hpPerc = Math.abs(mid - lpState);

          eFast = hpPerc > eFast
            ? this.fastAtk * eFast + (1.0 - this.fastAtk) * hpPerc
            : this.fastRel * eFast + (1.0 - this.fastRel) * hpPerc;

          eSlow = hpPerc > eSlow
            ? this.slowAtk * eSlow + (1.0 - this.slowAtk) * hpPerc
            : this.slowRel * eSlow + (1.0 - this.slowRel) * hpPerc;

          const diffNorm = (eFast - eSlow) / (eSlow + 0.015);
          if (diffNorm > 0.0) {
            const shaped = Math.min(1.4, diffNorm);
            const gTrans = transAmt >= 0.0
              ? 1.0 + shaped * transAmt * 0.72
              : 1.0 / (1.0 + shaped * (-transAmt) * 0.55);
            xL *= gTrans;
            xR *= gTrans;
          }
        }

        // 5A. Nonlinear Harmonic Air Synthesis Exciter (synthesizes real 2f & 3f overtones in 12–20 kHz)
        const airGain = this.airBlendSmooth.next();
        if (airGain > 0.001) {
          const drvL = this.airDriverHp.processL(xL);
          const drvR = this.airDriverHp.processR(xR);

          this.airOversampler.upsampleSample(drvL, drvR, up4);
          for (let k = 0; k < 4; k++) {
            const u = clamp(up4[k] * 3.6, -2.5, 2.5);
            // 0.55 * u^2 (pure 2f even harmonic) + 0.45 * (u - tanh(u)) (pure 3f odd harmonic, fundamental suppressed!)
            up4[k] = 0.55 * (u * u) + 0.45 * (u - Math.tanh(u));
          }
          this.airOversampler.downsamplePair(up4, dn2);

          const airL = this.airPostHp.processL(dn2[0]);
          const airR = this.airPostHp.processR(dn2[1]);
          xL += airL * airGain;
          xR += airR * airGain;
        }

        bufL[i] = xL;
        bufR[i] = xR;
      }

      this.transLpState = lpState;
      this.envFast = eFast;
      this.envSlow = eSlow;
    }

    /**
     * Phase-Coherent Band-Split M/S Stereo Field:
     *   - Below monoCutoffHz (60-160 Hz): Side channel attenuated at 24 dB/oct (LR4) -> pure Mono sub-bass!
     *   - Mid channel passes through exact matching LR4 All-Pass -> 100% phase-coherent L/R reconstruction!
     *   - Above monoCutoffHz: Stereo width smoothly scaled by widthSmooth (0% Mono .. 160% Wide).
     */
    processBandSplitStereoField(bufL, bufR, n) {
      for (let i = 0; i < n; i++) {
        const l = bufL[i];
        const r = bufR[i];
        const mid = 0.5 * (l + r);
        const side = 0.5 * (l - r);
        const w = this.widthSmooth.next();

        if (this.monoCheck && w < 0.0001) {
          bufL[i] = mid;
          bufR[i] = mid;
        } else {
          // Phase-align Mid with LR4 All-Pass while filtering Side through LR4 High-Pass
          const midAligned = this.midAp.processMono(mid);
          const s1 = this.sideHp1.processMono(side);
          const sideHighOnly = this.sideHp2.processMono(s1) * w;

          bufL[i] = midAligned + sideHighOnly;
          bufR[i] = midAligned - sideHighOnly;
        }
      }
    }
  }

  return {
    AiRestorationChain
  };
});
