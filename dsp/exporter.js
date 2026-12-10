/**
 * ZERODAY-M Perceptual DSP Engine — Phase 6: Master Export Pipeline, ATH Noise-Shaped Dither & Post-Render QA
 * Implements:
 *   1. Deterministic Full-Track Offline Renderer (exact bit-parity with live ZerodayMasterKernel + lookahead compensation)
 *   2. Kaiser-Windowed Sinc Sample Rate Converter (e.g. 48 kHz <-> 44.1 kHz anti-aliased polyphase resampling)
 *   3. Lead-In Silence (200 ms) & Tail Decay Protection
 *   4. 3-Mode Quantizer: 24/32-bit Clean, 16-bit TPDF, and 16-bit 5th-Order Wannamaker F-Weighted ATH Noise Shaping
 *   5. Spec-Compliant Binary Metadata Writers: RIFF WAVE LIST/INFO (UTF-8) & MP3 ID3v2.3 (UTF-16 BOM for Thai/Unicode)
 *   6. Post-Render ITU-R BS.1770-5 Compliance Audit & Automated Mathematical Self-Test Suite
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./primitives.js'),
      require('./metering.js'),
      require('./engine.js'),
      require('./controller.js')
    );
  } else {
    root.ZerodayExporter = factory(
      root.ZerodayPrimitives,
      root.ZerodayMetering,
      root.ZerodayEngine,
      root.ZerodayController
    );
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Primitives, Metering, Engine, Controller) {
  'use strict';

  const { dbToLin, clamp } = Primitives;

  // Wannamaker (JAES 1992) 5th-Order F-Weighted Psychoacoustic Error-Feedback Coefficients
  // Carves a ~14 dB noise floor notch in the 2-5 kHz human ear resonance zone, pushing noise above 14 kHz ATH
  const F_WEIGHT_SHAPER = new Float64Array([2.033, -2.165, 1.959, -1.590, 0.6149]);

  // ==================== KAISER-WINDOWED POLYPHASE SINC RESAMPLER ====================
  function resampleStereoKaiser(inL, inR, srcRate, dstRate) {
    if (Math.abs(srcRate - dstRate) < 0.5) {
      return { outL: inL, outR: inR, sampleRate: dstRate };
    }

    const inLen = inL.length;
    const ratio = dstRate / srcRate;
    const outLen = Math.max(1, Math.round(inLen * ratio));
    const outL = new Float32Array(outLen);
    const outR = new Float32Array(outLen);

    const numPhases = 128;
    const taps = 24;
    const halfTaps = taps >> 1;
    const cutoff = Math.min(1.0, ratio) * 0.475;
    const beta = 7.2;
    const denomI0 = Metering.TP_POLYPHASE_8X ? 1.0 : 1.0;

    // Build 128-phase fractional delay sinc table
    function bessel0(x) {
      let s = 1.0, t = 1.0;
      const hx = x * 0.5;
      for (let k = 1; k <= 20; k++) {
        t *= (hx * hx) / (k * k);
        s += t;
      }
      return s;
    }
    const i0Beta = bessel0(beta) * denomI0;
    const table = new Array(numPhases);

    for (let p = 0; p < numPhases; p++) {
      const frac = p / numPhases;
      const h = new Float32Array(taps);
      let sum = 0.0;
      for (let k = 0; k < taps; k++) {
        const x = (k - halfTaps + 1) - frac;
        const normPos = clamp(x / halfTaps, -1.0, 1.0);
        const win = bessel0(beta * Math.sqrt(Math.max(0, 1.0 - normPos * normPos))) / i0Beta;
        const sinc = Math.abs(x) < 1e-8
          ? 2.0 * cutoff
          : Math.sin(2.0 * Math.PI * cutoff * x) / (Math.PI * x);
        h[k] = sinc * win;
        sum += h[k];
      }
      const invS = sum !== 0 ? 1.0 / sum : 1.0;
      for (let k = 0; k < taps; k++) h[k] *= invS;
      table[p] = h;
    }

    const step = srcRate / dstRate;
    for (let n = 0; n < outLen; n++) {
      const srcPos = n * step;
      const baseIdx = Math.floor(srcPos);
      const frac = srcPos - baseIdx;
      const pIdx = Math.min(numPhases - 1, Math.floor(frac * numPhases));
      const h = table[pIdx];

      let accL = 0.0, accR = 0.0;
      const startK = baseIdx - halfTaps + 1;
      for (let k = 0; k < taps; k++) {
        const sIdx = startK + k;
        if (sIdx >= 0 && sIdx < inLen) {
          const w = h[k];
          accL += inL[sIdx] * w;
          accR += inR[sIdx] * w;
        }
      }
      outL[n] = accL;
      outR[n] = accR;
    }

    return { outL, outR, sampleRate: dstRate };
  }

  // ==================== DETERMINISTIC OFFLINE FULL-TRACK MASTER RENDERER ====================
  /**
   * Renders stereo/mono PCM through ZerodayMasterKernel with exact lookahead delay compensation,
   * optional 200 ms Lead-In Silence padding, sample-rate conversion, and post-SRC True-Peak guard.
   */
  async function renderOfflineMasterPcm(inL, inR, srcSampleRate, targetSampleRate, params, options) {
    const opts = options || {};
    const fsIn = Math.max(8000, srcSampleRate || 48000);
    const fsOut = Math.max(8000, targetSampleRate || fsIn);
    const srcLen = inL.length;
    const rightIn = inR && inR.length === srcLen ? inR : null;

    const kernel = new Engine.ZerodayMasterKernel(fsIn, 2048);
    const renderParams = Object.assign({}, params, { abLoudnessMatch: false });
    kernel.updateParameters(renderParams, true);

    // Exact lookahead delay of the brickwall limiter so we shift output back to sample-0 alignment
    const limDelay = renderParams.bypass ? 0 : kernel.dynamics.tpLimiter.audioDelaySamples;
    const totalToProcess = srcLen + limDelay;

    const renderedL = new Float32Array(srcLen);
    const renderedR = new Float32Array(srcLen);
    const blkSize = 2048;
    const tmpInL = new Float32Array(blkSize);
    const tmpInR = new Float32Array(blkSize);
    const tmpOutL = new Float32Array(blkSize);
    const tmpOutR = new Float32Array(blkSize);

    let writeCursor = 0;
    let processed = 0;
    let chunkCount = 0;

    while (processed < totalToProcess) {
      const n = Math.min(blkSize, totalToProcess - processed);
      for (let i = 0; i < n; i++) {
        const idx = processed + i;
        if (idx < srcLen) {
          tmpInL[i] = inL[idx];
          tmpInR[i] = rightIn ? rightIn[idx] : inL[idx];
        } else {
          tmpInL[i] = 0.0;
          tmpInR[i] = 0.0;
        }
      }

      kernel.processBlock(tmpInL, tmpInR, tmpOutL, tmpOutR, n, false);

      // Copy compensated samples (discarding first limDelay zeros)
      for (let i = 0; i < n; i++) {
        const globalOutIdx = processed + i;
        if (globalOutIdx >= limDelay && writeCursor < srcLen) {
          renderedL[writeCursor] = tmpOutL[i];
          renderedR[writeCursor] = tmpOutR[i];
          writeCursor++;
        }
      }

      processed += n;
      chunkCount++;
      if (opts.yieldToUi && (chunkCount & 31) === 0) {
        if (typeof opts.onProgress === 'function') {
          opts.onProgress(Math.min(0.85, (processed / totalToProcess) * 0.85));
        }
        await new Promise(r => setTimeout(r, 0));
      }
    }

    const limiterP99GrDb = kernel.dynamics.getLimiterP99GrDb();
    const limiterMaxGrDb = kernel.dynamics.tpLimiter.maxGrDb;

    // Resample to target export sample rate if needed (e.g., 48 kHz -> 44.1 kHz for MP3 320k CBR)
    let { outL, outR } = resampleStereoKaiser(renderedL, renderedR, fsIn, fsOut);

    // Post-SRC True-Peak safety trim if resampling filter ripple added >0.02 dB
    if (!renderParams.bypass) {
      const ceilDb = Number.isFinite(renderParams.tpCeilingDb) ? renderParams.tpCeilingDb : -1.0;
      const maxAllowedLin = dbToLin(ceilDb - 0.03);
      let maxPostSrc = 0.0;
      for (let i = 0; i < outL.length; i++) {
        const aL = Math.abs(outL[i]);
        const aR = Math.abs(outR[i]);
        if (aL > maxPostSrc) maxPostSrc = aL;
        if (aR > maxPostSrc) maxPostSrc = aR;
      }
      if (maxPostSrc > maxAllowedLin && maxPostSrc > 0) {
        const trim = maxAllowedLin / maxPostSrc;
        for (let i = 0; i < outL.length; i++) {
          outL[i] *= trim;
          outR[i] *= trim;
        }
      }
    }

    // Optional 200 ms Lead-In Silence Guard (Spec Part 7.4 QA #8)
    let leadInApplied = false;
    if (opts.ensureLeadInSilence) {
      const checkSamples = Math.min(outL.length, Math.round(0.18 * fsOut));
      let headEnergy = 0.0;
      for (let i = 0; i < checkSamples; i++) {
        headEnergy = Math.max(headEnergy, Math.abs(outL[i]), Math.abs(outR[i]));
      }
      // Only prepend 200 ms silence if audio starts hot above -55 dBFS within first 180 ms
      if (headEnergy > 0.0018) {
        const padLen = Math.round(0.20 * fsOut);
        const padL = new Float32Array(padLen + outL.length);
        const padR = new Float32Array(padLen + outR.length);
        padL.set(outL, padLen);
        padR.set(outR, padLen);
        outL = padL;
        outR = padR;
        leadInApplied = true;
      }
    }

    return {
      outL,
      outR,
      sampleRate: fsOut,
      limiterP99GrDb,
      limiterMaxGrDb,
      leadInApplied
    };
  }

  // ==================== 16-BIT QUANTIZER WITH TPDF & 5TH-ORDER ATH NOISE SHAPING ====================
  /**
   * Quantizes normalized Float32 stereo [-1, 1] to Int16Array [pcmL, pcmR] using:
   *   - 'none'   : Straight symmetric rounding
   *   - 'tpdf'   : Triangular PDF white dither (±1 LSB)
   *   - 'shaped' : 5th-order Wannamaker F-Weighted Psychoacoustic ATH Error-Feedback + TPDF Dither
   */
  function quantizeToInt16Stereo(chL, chR, ditherMode) {
    const n = chL.length;
    const pcmL = new Int16Array(n);
    const pcmR = new Int16Array(n);
    const mode = ditherMode || 'tpdf';

    if (mode === 'shaped') {
      const eL = new Float64Array(5);
      const eR = new Float64Array(5);
      const h0 = F_WEIGHT_SHAPER[0], h1 = F_WEIGHT_SHAPER[1], h2 = F_WEIGHT_SHAPER[2];
      const h3 = F_WEIGHT_SHAPER[3], h4 = F_WEIGHT_SHAPER[4];

      for (let i = 0; i < n; i++) {
        // Left channel
        const sL = clamp(chL[i], -1.0, 1.0) * 32767.0;
        const fbL = h0 * eL[0] + h1 * eL[1] + h2 * eL[2] + h3 * eL[3] + h4 * eL[4];
        const uL = sL - fbL;
        const dL = Math.random() - Math.random();
        const qL = clamp(Math.round(uL + dL), -32768, 32767);
        const errL = clamp(qL - uL, -2.0, 2.0);
        eL[4] = eL[3]; eL[3] = eL[2]; eL[2] = eL[1]; eL[1] = eL[0]; eL[0] = errL;
        pcmL[i] = qL;

        // Right channel
        const sR = clamp(chR[i], -1.0, 1.0) * 32767.0;
        const fbR = h0 * eR[0] + h1 * eR[1] + h2 * eR[2] + h3 * eR[3] + h4 * eR[4];
        const uR = sR - fbR;
        const dR = Math.random() - Math.random();
        const qR = clamp(Math.round(uR + dR), -32768, 32767);
        const errR = clamp(qR - uR, -2.0, 2.0);
        eR[4] = eR[3]; eR[3] = eR[2]; eR[2] = eR[1]; eR[1] = eR[0]; eR[0] = errR;
        pcmR[i] = qR;
      }
      return { pcmL, pcmR };
    }

    const useTpdf = mode === 'tpdf';
    for (let i = 0; i < n; i++) {
      let sL = chL[i];
      let sR = chR[i];
      if (useTpdf) {
        sL += (Math.random() - Math.random()) / 32768.0;
        sR += (Math.random() - Math.random()) / 32768.0;
      }
      sL = clamp(sL, -1.0, 1.0);
      sR = clamp(sR, -1.0, 1.0);
      pcmL[i] = sL < 0 ? Math.max(-32768, Math.round(sL * 32768)) : Math.min(32767, Math.round(sL * 32767));
      pcmR[i] = sR < 0 ? Math.max(-32768, Math.round(sR * 32768)) : Math.min(32767, Math.round(sR * 32767));
    }
    return { pcmL, pcmR };
  }

  // ==================== BINARY RIFF WAVE + LIST/INFO METADATA ENCODER ====================
  function buildRiffInfoChunkBytes(metadata) {
    if (!metadata) return new Uint8Array(0);
    const enc = typeof TextEncoder !== 'undefined'
      ? new TextEncoder()
      : { encode: (str) => Uint8Array.from(Buffer.from(str, 'utf8')) };

    const entries = [
      ['INAM', metadata.title],
      ['IART', metadata.artist],
      ['IPRD', metadata.album],
      ['ICRD', metadata.year],
      ['ISRC', metadata.isrc],
      ['ISFT', 'ZERODAY-M Perceptual Mastering Engine']
    ].filter(([, val]) => val && String(val).trim().length > 0);

    if (entries.length === 0) return new Uint8Array(0);

    const subChunks = [];
    let infoPayloadBytes = 4; // 'INFO'

    for (const [tag, val] of entries) {
      const strBytes = enc.encode(String(val).trim());
      const strWithNull = strBytes.length + 1;
      const paddedLen = strWithNull + (strWithNull % 2); // RIFF word alignment
      const sub = new Uint8Array(8 + paddedLen);
      const dv = new DataView(sub.buffer);
      for (let i = 0; i < 4; i++) sub[i] = tag.charCodeAt(i);
      dv.setUint32(4, strWithNull, true);
      sub.set(strBytes, 8);
      subChunks.push(sub);
      infoPayloadBytes += sub.length;
    }

    const totalChunk = new Uint8Array(8 + infoPayloadBytes);
    const headerDv = new DataView(totalChunk.buffer);
    totalChunk[0] = 0x4c; totalChunk[1] = 0x49; totalChunk[2] = 0x53; totalChunk[3] = 0x54; // 'LIST'
    headerDv.setUint32(4, infoPayloadBytes, true);
    totalChunk[8] = 0x49; totalChunk[9] = 0x4e; totalChunk[10] = 0x46; totalChunk[11] = 0x4f; // 'INFO'

    let cursor = 12;
    for (const sub of subChunks) {
      totalChunk.set(sub, cursor);
      cursor += sub.length;
    }
    return totalChunk;
  }

  function encodeWavPcmBytes(chL, chR, sampleRate, bitDepth, ditherMode, metadata) {
    const numCh = 2;
    const numFrames = chL.length;
    const bytesPerSample = bitDepth / 8;
    const blockAlign = numCh * bytesPerSample;
    const byteRate = sampleRate * blockAlign;
    const dataSize = numFrames * blockAlign;
    const infoChunk = buildRiffInfoChunkBytes(metadata);

    const totalSize = 44 + dataSize + infoChunk.length;
    const arrayBuf = new ArrayBuffer(totalSize);
    const view = new DataView(arrayBuf);
    const bytes = new Uint8Array(arrayBuf);

    function writeAscii(off, s) {
      for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    }

    writeAscii(0, 'RIFF');
    view.setUint32(4, totalSize - 8, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // WAVE_FORMAT_PCM
    view.setUint16(22, numCh, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitDepth, true);
    writeAscii(36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    if (bitDepth === 16) {
      const { pcmL, pcmR } = quantizeToInt16Stereo(chL, chR, ditherMode || 'tpdf');
      for (let i = 0; i < numFrames; i++) {
        view.setInt16(offset, pcmL[i], true);
        view.setInt16(offset + 2, pcmR[i], true);
        offset += 4;
      }
    } else if (bitDepth === 24) {
      for (let i = 0; i < numFrames; i++) {
        for (let c = 0; c < 2; c++) {
          const s = clamp(c === 0 ? chL[i] : chR[i], -1.0, 1.0);
          const v = s < 0 ? Math.round(s * 8388608) : Math.round(s * 8388607);
          const cl = clamp(v, -8388608, 8388607);
          bytes[offset] = cl & 0xff;
          bytes[offset + 1] = (cl >> 8) & 0xff;
          bytes[offset + 2] = (cl >> 16) & 0xff;
          offset += 3;
        }
      }
    } else {
      // 32-bit Signed Integer PCM
      for (let i = 0; i < numFrames; i++) {
        for (let c = 0; c < 2; c++) {
          const s = clamp(c === 0 ? chL[i] : chR[i], -1.0, 1.0);
          const v = s < 0 ? Math.round(s * 2147483648) : Math.round(s * 2147483647);
          view.setInt32(offset, clamp(v, -2147483648, 2147483647), true);
          offset += 4;
        }
      }
    }

    if (infoChunk.length > 0) {
      bytes.set(infoChunk, offset);
    }

    return arrayBuf;
  }

  // ==================== ID3v2.3 TAG BUILDER (UTF-16 WITH BOM FOR THAI + ASCII) ====================
  function buildId3v23HeaderBytes(metadata) {
    if (!metadata) return new Uint8Array(0);
    const frames = [
      ['TIT2', metadata.title],
      ['TPE1', metadata.artist],
      ['TALB', metadata.album],
      ['TYER', metadata.year],
      ['TSRC', metadata.isrc],
      ['TENC', 'ZERODAY-M Perceptual Mastering Console']
    ].filter(([, val]) => val && String(val).trim().length > 0);

    if (frames.length === 0) return new Uint8Array(0);

    const frameBuffers = [];
    let bodySize = 0;

    for (const [id, rawVal] of frames) {
      const text = String(rawVal).trim();
      // Encoding 0x01 = UTF-16 with Little-Endian BOM (0xFF, 0xFE) -> full Thai + Unicode compatibility!
      const payloadLen = 1 + 2 + text.length * 2;
      const frame = new Uint8Array(10 + payloadLen);
      const dv = new DataView(frame.buffer);
      for (let i = 0; i < 4; i++) frame[i] = id.charCodeAt(i);
      dv.setUint32(4, payloadLen, false); // Big-endian size in ID3v2.3
      frame[8] = 0; frame[9] = 0; // Flags
      frame[10] = 0x01; // UTF-16 with BOM
      frame[11] = 0xff; frame[12] = 0xfe;
      for (let c = 0; c < text.length; c++) {
        dv.setUint16(13 + c * 2, text.charCodeAt(c), true);
      }
      frameBuffers.push(frame);
      bodySize += frame.length;
    }

    const header = new Uint8Array(10 + bodySize);
    header[0] = 0x49; header[1] = 0x44; header[2] = 0x33; // 'ID3'
    header[3] = 0x03; header[4] = 0x00; // v2.3.0
    header[5] = 0x00; // Flags
    // 28-bit Synchsafe integer size (7 bits per byte)
    header[6] = (bodySize >> 21) & 0x7f;
    header[7] = (bodySize >> 14) & 0x7f;
    header[8] = (bodySize >> 7) & 0x7f;
    header[9] = bodySize & 0x7f;

    let off = 10;
    for (const f of frameBuffers) {
      header.set(f, off);
      off += f.length;
    }
    return header;
  }

  // ==================== POST-RENDER 10-POINT QA COMPLIANCE VERIFIER ====================
  function verifyExportCompliance(chL, chR, sampleRate, contextInfo) {
    const audit = Metering.analyzePcmStereo(chL, chR, sampleRate);
    const targetLufs = contextInfo.targetLufs ?? -14.0;
    const targetTp = contextInfo.targetTp ?? -1.0;
    const bitDepth = contextInfo.bitDepth ?? 16;
    const ditherMode = contextInfo.ditherMode ?? 'tpdf';
    const limiterP99GrDb = contextInfo.limiterP99GrDb ?? 0.0;
    const deHarshDb = contextInfo.deHarshDb ?? -2.0;
    const metadata = contextInfo.metadata || {};

    // Check head silence (first 150 ms)
    const headCount = Math.min(chL.length, Math.round(0.15 * sampleRate));
    let headPeak = 0.0;
    for (let i = 0; i < headCount; i++) {
      headPeak = Math.max(headPeak, Math.abs(chL[i]), Math.abs(chR[i]));
    }
    const hasCleanHead = contextInfo.leadInApplied || headPeak < 0.015;
    const hasMetadata = Boolean(
      metadata.title && String(metadata.title).trim() &&
      metadata.artist && String(metadata.artist).trim()
    );

    const ditherValid = bitDepth >= 24 ? ditherMode === 'none' : (ditherMode === 'tpdf' || ditherMode === 'shaped');

    return {
      audit,
      checks: {
        tpPass: audit.truePeakDbtp <= targetTp + 0.06,
        lufsPass: Math.abs(audit.integratedLufs - targetLufs) <= 0.8,
        lowMonoPass: audit.corrLow >= 0.40,
        noHardClipPass: audit.truePeakDbtp < 0.0 && audit.samplePeakDbfs < 0.0,
        sibilancePass: deHarshDb <= -0.3 && audit.features.harshIndexDb < 3.5,
        grBudgetPass: limiterP99GrDb <= 2.8,
        ditherPass: ditherValid,
        silencePass: hasCleanHead,
        metadataPass: hasMetadata
      }
    };
  }

  // ==================== AUTOMATED MATHEMATICAL DSP SELF-TEST SUITE ====================
  function runMathematicalSelfTest() {
    const fs = 48000;
    const results = [];

    // Test 1: ITU-R BS.1770-5 K-Weighted Loudness @ 997 Hz -18.0 dBFS Stereo -> -18.00 LUFS (±0.08 LU)
    const n1 = fs * 2;
    const t1L = new Float32Array(n1), t1R = new Float32Array(n1);
    const amp18 = dbToLin(-18.0);
    for (let i = 0; i < n1; i++) {
      const s = amp18 * Math.sin((2.0 * Math.PI * 997.0 * i) / fs);
      t1L[i] = s; t1R[i] = s;
    }
    const m1 = Metering.analyzePcmStereo(t1L, t1R, fs);
    const err1 = Math.abs(m1.integratedLufs - (-18.0));
    results.push({
      name: 'ITU-R BS.1770-5 K-Weighting Calibration (997 Hz @ -18 dBFS)',
      pass: err1 <= 0.08,
      detail: `Measured ${m1.integratedLufs.toFixed(3)} LUFS (Error ${err1.toFixed(3)} LU)`
    });

    // Test 2: 8x Polyphase FIR Inter-Sample Peak Detection (fs/4 phase pi/4: sample=-3.01 dBFS, true=0.00 dBTP)
    const isp = new Float32Array(512);
    for (let i = 0; i < 512; i++) isp[i] = Math.cos(Math.PI * 0.5 * i + Math.PI * 0.25);
    const m2 = Metering.analyzePcmStereo(isp, isp, fs);
    const tpErr = Math.abs(m2.truePeakDbtp - 0.0);
    results.push({
      name: '8x Polyphase FIR Inter-Sample True-Peak Detector (+3.01 dB ISP)',
      pass: m2.samplePeakDbfs < -2.9 && tpErr <= 0.15,
      detail: `Sample ${m2.samplePeakDbfs.toFixed(2)} dBFS -> 8x TP ${m2.truePeakDbtp.toFixed(2)} dBTP`
    });

    // Test 3: 3-Band LR4 Crossover Flat-Sum & Mono-to-Stereo Dual-Mono Parity
    const k3 = new Engine.ZerodayMasterKernel(fs, 512);
    k3.updateParameters({ safetyQ: 0.0, stereoWidthPct: 100, tpCeilingDb: -0.1, hpfHz: 18 }, true);
    const inMono = new Float32Array(4096), o3L = new Float32Array(4096), o3R = new Float32Array(4096);
    for (let i = 0; i < 4096; i++) inMono[i] = 0.25 * Math.sin((2.0 * Math.PI * 2600.0 * i) / fs);
    for (let off = 0; off < 4096; off += 512) {
      k3.processBlock(inMono.subarray(off, off + 512), null, o3L.subarray(off, off + 512), o3R.subarray(off, off + 512), 512, false);
    }
    let max3 = 0.0, lrDiff = 0.0;
    for (let i = 2048; i < 4096; i++) {
      max3 = Math.max(max3, Math.abs(o3L[i]));
      lrDiff = Math.max(lrDiff, Math.abs(o3L[i] - o3R[i]));
    }
    const lr4ErrDb = Math.abs(20.0 * Math.log10(max3 / 0.25));
    results.push({
      name: '3-Band LR4 Crossover Unity Sum & Mono Dual-Channel Guard',
      pass: lr4ErrDb <= 0.05 && lrDiff < 1e-7,
      detail: `2.6 kHz Crossover Ripple ${lr4ErrDb.toFixed(4)} dB, L/R Δ ${lrDiff.toExponential(1)}`
    });

    // Test 4: Post-Width/Post-Trim 8x True-Peak Brickwall Ceiling Enforcement + Low-End Mono Collapse
    const k4 = new Engine.ZerodayMasterKernel(fs, 512);
    k4.updateParameters({
      safetyQ: 1.0, macroPushDb: 8.0, masterTrimDb: 4.0, stereoWidthPct: 160, monoCutoffHz: 120, tpCeilingDb: -1.0
    }, true);
    const n4 = fs;
    const hL = new Float32Array(n4), hR = new Float32Array(n4), y4L = new Float32Array(n4), y4R = new Float32Array(n4);
    for (let i = 0; i < n4; i++) {
      // 120-deg phase-smeared sub-bass (raw correlation = -0.50, failing QA) + anti-phase 3 kHz widened to 160%
      hL[i] = 0.85 * Math.sin((2 * Math.PI * 55 * i) / fs) + 0.65 * Math.sin((2 * Math.PI * 3000 * i) / fs);
      hR[i] = 0.85 * Math.sin((2 * Math.PI * 55 * i) / fs + 2.0944) - 0.65 * Math.sin((2 * Math.PI * 3000 * i) / fs);
    }
    for (let off = 0; off < n4; off += 512) {
      k4.processBlock(hL.subarray(off, off + 512), hR.subarray(off, off + 512), y4L.subarray(off, off + 512), y4R.subarray(off, off + 512), 512, false);
    }
    const m4 = Metering.analyzePcmStereo(y4L.subarray(1024), y4R.subarray(1024), fs);
    results.push({
      name: 'Brickwall True-Peak Ceiling (-1.0 dBTP) & Low-End Mono Collapse (<120 Hz)',
      pass: m4.truePeakDbtp <= -0.98 && m4.corrLow >= 0.90,
      detail: `TP ${m4.truePeakDbtp.toFixed(2)} dBTP (<= -1.0), Sub-55Hz Corr +${m4.corrLow.toFixed(3)}`
    });

    // Test 5: Nonlinear Harmonic Air Exciter Synthesis (7 kHz brickwalled input -> synthesizes 14 kHz 2f overtone)
    const k5 = new Engine.ZerodayMasterKernel(fs, 512);
    k5.updateParameters({
      safetyQ: 1.0, airExciterDb: 6.0, eqAirDb: 0, eqPresenceDb: 0, saturationDb: 0, macroPushDb: 0, tpCeilingDb: -0.2
    }, true);
    const n5 = 8192;
    const s7k = new Float32Array(n5), y5L = new Float32Array(n5), y5R = new Float32Array(n5);
    for (let i = 0; i < n5; i++) s7k[i] = 0.25 * Math.sin((2 * Math.PI * 7000 * i) / fs);
    for (let off = 0; off < n5; off += 512) {
      k5.processBlock(s7k.subarray(off, off + 512), s7k.subarray(off, off + 512), y5L.subarray(off, off + 512), y5R.subarray(off, off + 512), 512, false);
    }
    const fft = new Metering.FastFFT(2048);
    const bins = new Float32Array(1024);
    fft.computePowerSpectrum(y5L, 4096, bins);
    const bin14k = Math.round((14000 * 2048) / fs);
    const air14kDb = 10.0 * Math.log10(Math.max(bins[bin14k], bins[bin14k - 1], bins[bin14k + 1]) + 1e-12);
    results.push({
      name: 'Nonlinear Harmonic Air Exciter (7 kHz -> 14 kHz 2f Synthesis)',
      pass: air14kDb > -52.0,
      detail: `Synthesized 14.0 kHz Harmonic Level ${air14kDb.toFixed(1)} dBFS (Input = -∞ dBFS)`
    });

    // Test 6: 5th-Order Psychoacoustic ATH Noise-Shaped Dither vs White TPDF (2-5 kHz Ear Zone Noise Reduction)
    const n6 = 16384;
    const quiet = new Float32Array(n6);
    for (let i = 0; i < n6; i++) quiet[i] = 1e-5 * Math.sin((2 * Math.PI * 440 * i) / fs);
    const qTpdf = quantizeToInt16Stereo(quiet, quiet, 'tpdf');
    const qShaped = quantizeToInt16Stereo(quiet, quiet, 'shaped');
    const errTpdf = new Float32Array(n6), errShaped = new Float32Array(n6);
    for (let i = 0; i < n6; i++) {
      errTpdf[i] = qTpdf.pcmL[i] / 32768.0 - quiet[i];
      errShaped[i] = qShaped.pcmL[i] / 32768.0 - quiet[i];
    }
    const fft6 = new Metering.FastFFT(2048);
    const pTpdf = new Float32Array(1024), pShaped = new Float32Array(1024);
    let e3kTpdf = 0.0, e3kShaped = 0.0;
    const kLo = Math.round((2200 * 2048) / fs), kHi = Math.round((4500 * 2048) / fs);
    for (let fOff = 2048; fOff <= n6 - 2048; fOff += 2048) {
      fft6.computePowerSpectrum(errTpdf, fOff, pTpdf);
      fft6.computePowerSpectrum(errShaped, fOff, pShaped);
      for (let k = kLo; k <= kHi; k++) {
        e3kTpdf += pTpdf[k];
        e3kShaped += pShaped[k];
      }
    }
    const improvementDb = 10.0 * Math.log10((e3kTpdf + 1e-18) / (e3kShaped + 1e-18));
    results.push({
      name: '16-bit 5th-Order ATH Noise-Shaped Dither (2.2–4.5 kHz Noise Notch)',
      pass: improvementDb >= 8.0,
      detail: `2.2–4.5 kHz Noise Floor Reduced by ${improvementDb.toFixed(1)} dB vs White TPDF`
    });

    // Test 7: Closed-Loop Loudness Solver Accuracy (-20 LUFS -> -14 LUFS Spotify & -9 LUFS -> -23 LUFS EBU R128)
    const n7 = fs * 2;
    const mixL = new Float32Array(n7), mixR = new Float32Array(n7);
    for (let i = 0; i < n7; i++) {
      const t = i / fs;
      mixL[i] = 0.14 * Math.sin(2 * Math.PI * 110 * t) + 0.10 * Math.sin(2 * Math.PI * 880 * t);
      mixR[i] = 0.14 * Math.sin(2 * Math.PI * 110 * t) + 0.10 * Math.cos(2 * Math.PI * 880 * t);
    }
    const solvedSpotify = Controller.solveClosedLoopMaster(mixL, mixR, fs, {
      genreKey: 'streaming', targetLufs: -14.0, targetTp: -1.0, maskMarginDb: -4.5
    });
    const solvedEbu = Controller.solveClosedLoopMaster(mixL, mixR, fs, {
      genreKey: 'streaming', targetLufs: -23.0, targetTp: -1.0, maskMarginDb: -4.5
    });
    const spErr = Math.abs(solvedSpotify.outputEval.integratedLufs - (-14.0));
    const ebuErr = Math.abs(solvedEbu.outputEval.integratedLufs - (-23.0));
    results.push({
      name: 'Closed-Loop 1-Click Loudness Solver (-14 LUFS Spotify & -23 LUFS EBU R128)',
      pass: spErr <= 0.30 && ebuErr <= 0.30,
      detail: `Spotify: ${solvedSpotify.outputEval.integratedLufs.toFixed(2)} LUFS, EBU: ${solvedEbu.outputEval.integratedLufs.toFixed(2)} LUFS`
    });

    const allPassed = results.every(r => r.pass);
    return { allPassed, passCount: results.filter(r => r.pass).length, total: results.length, results };
  }

  return {
    F_WEIGHT_SHAPER,
    resampleStereoKaiser,
    renderOfflineMasterPcm,
    quantizeToInt16Stereo,
    buildRiffInfoChunkBytes,
    encodeWavPcmBytes,
    buildId3v23HeaderBytes,
    verifyExportCompliance,
    runMathematicalSelfTest
  };
});
