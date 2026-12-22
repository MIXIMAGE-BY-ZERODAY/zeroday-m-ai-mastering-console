/**
 * ZERODAY-M Perceptual DSP Engine — Phase 5 + Neural Brain v2:
 * Conditional Residual Neural Mastering Controller (ZERODAY-Net v2, ~166k params, Pure-JS < 2 ms, $0 API)
 * + 16 Platform / Playback Venue Matrix
 * + Closed-Loop ITU-R BS.1770-5 Loudness & Limiting-Budget Feasibility Solver
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const mod = factory(
      require('./primitives.js'),
      require('./metering.js'),
      require('./engine.js')
    );
    mod.__factory = factory;
    module.exports = mod;
  } else {
    const mod = factory(
      root.ZerodayPrimitives,
      root.ZerodayMetering,
      root.ZerodayEngine
    );
    mod.__factory = factory;
    root.ZerodayController = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Primitives, Metering, Engine) {
  'use strict';

  const { clamp } = Primitives;

  // Exact 16 Platform & Playback Venue Matrix matching ZERODAY_Net_Colab_Trainer.ipynb order (0..15)
  const VENUE_TARGETS = [
    { id: 'spotify',        name: 'Spotify',                      lufs: -14.0, tp: -1.0, lra: '6–10 LU',  grBudget: 2.2, monoHint: 105, note: 'มาตรฐานสตรีมมิ่งหลัก (Loudness Normalization -14 LUFS)' },
    { id: 'youtube',        name: 'YouTube Music / Video',        lufs: -14.0, tp: -1.0, lra: '6–10 LU',  grBudget: 2.2, monoHint: 110, note: 'ลดเพลงดังเกิน -14 LUFS อัตโนมัติ แนะนำส่งออก 48 kHz' },
    { id: 'facebook_reels', name: 'Facebook / Reels',             lufs: -14.0, tp: -1.0, lra: '5–9 LU',   grBudget: 2.4, monoHint: 120, note: 'เน้นเสียงร้องชัดพุ่งบนฟีดวิดีโอสั้นโซเชียลมีเดีย' },
    { id: 'tiktok_phone',   name: '📱 TikTok / ลำโพงมือถือ',        lufs: -13.0, tp: -1.0, lra: '4–8 LU',   grBudget: 2.6, monoHint: 130, note: 'เสริม Harmonic Bass + Presence 2.8 kHz ให้พุ่งชัดบนลำโพงมือถือ' },
    { id: 'apple_music',    name: 'Apple Music (ADM)',            lufs: -16.0, tp: -1.0, lra: '7–12 LU',  grBudget: 1.8, monoHint: 100, note: 'Sound Check + รองรับ Apple Digital Masters ไดนามิกโปร่ง' },
    { id: 'tidal_amazon',   name: 'Tidal / Amazon Music',         lufs: -14.0, tp: -1.0, lra: '6–12 LU',  grBudget: 2.0, monoHint: 100, note: 'สตรีมมิ่ง Hi-Res Lossless ตามมาตรฐาน BS.1770' },
    { id: 'car_audio',      name: '🚗 เครื่องเสียงรถยนต์',           lufs: -11.0, tp: -1.0, lra: '5–8 LU',   grBudget: 2.5, monoHint: 125, note: 'คุม Cabin Gain บวมย่าน 60–90 Hz + กดเสียงสะท้อนกระจก 6 kHz' },
    { id: 'club_pa',        name: '🔊 ผับ / PA / รถแห่ / กลางแจ้ง',   lufs: -8.0,  tp: -0.5, lra: '3–6 LU',   grBudget: 3.0, monoHint: 140, note: 'ล็อกเบสโมโน <140 Hz + กันดอกลำโพงขาด + เผื่อเพดาน PA DSP' },
    { id: 'bluetooth_tws',  name: '🎧 หูฟังไร้สาย TWS / AirPods',    lufs: -14.0, tp: -1.5, lra: '6–10 LU',  grBudget: 2.0, monoHint: 110, note: 'ลดเพดานเป็น -1.5 dBTP กันเสียงแตกจาก Bluetooth AAC/SBC Codec' },
    { id: 'podcast_voice',  name: '🎙️ พอดแคสต์ / สปอต / ไลฟ์สด',     lufs: -16.0, tp: -1.0, lra: '4–7 LU',   grBudget: 2.2, monoHint: 150, note: 'ตัดลมไมค์ HPF สูง + เน้นความชัดเจนคำพูดและกดเสียงซิบ S/T' },
    { id: 'cinema_bgm',     name: '🎬 ภาพยนตร์ / เกม / BGM',        lufs: -18.0, tp: -1.5, lra: '8–14 LU',  grBudget: 1.5, monoHint: 90,  note: 'ไดนามิกกว้าง 48 kHz / 24-bit ไม่กลบเสียงพูดนักแสดง' },
    { id: 'ebu_r128',       name: 'Broadcast EBU R128',           lufs: -23.0, tp: -1.0, lra: '8–15 LU',  grBudget: 1.5, monoHint: 100, note: 'มาตรฐานโทรทัศน์และวิทยุยุโรป (บังคับใช้ตามกฎหมาย)' },
    { id: 'atsc_a85',       name: 'Broadcast ATSC A/85',          lufs: -24.0, tp: -2.0, lra: '10–18 LU', grBudget: 1.5, monoHint: 100, note: 'มาตรฐานโทรทัศน์ดิจิทัลสหรัฐอเมริกา (-2.0 dBTP)' },
    { id: 'cd_master',      name: 'CD / Direct Sale',             lufs: -9.0,  tp: -0.3, lra: '5–8 LU',   grBudget: 2.8, monoHint: 115, note: 'มาสเตอร์เชิงพาณิชย์สำหรับจำหน่ายแผ่นซีดี / ดาวน์โหลดตรง' },
    { id: 'cafe_ambient',   name: '☕ ร้านกาแฟ / เปิดคลอ Ambient',    lufs: -16.0, tp: -1.0, lra: '7–12 LU',  grBudget: 1.8, monoHint: 130, note: 'โทนอบอุ่นฟังสบายไม่ล้าหู ลดความจัดจ้านย่านกลางสูง' },
    { id: 'vinyl_warm',     name: '💿 แผ่นเสียง Vinyl Warm',        lufs: -13.0, tp: -1.5, lra: '7–12 LU',  grBudget: 1.6, monoHint: 150, note: 'บังคับเบสโมโนเข้ม <150 Hz + กดปลายแหลมกันเข็มกระโดด' }
  ];

  // Legacy short-key aliases so existing buttons/saved links keep working seamlessly
  const VENUE_ALIASES = {
    facebook: 'facebook_reels',
    tiktok: 'tiktok_phone',
    apple: 'apple_music',
    tidal: 'tidal_amazon',
    ebu: 'ebu_r128',
    atsc: 'atsc_a85',
    club: 'club_pa',
    cd: 'cd_master'
  };

  function resolveVenue(key) {
    const canonical = VENUE_ALIASES[key] || key || 'spotify';
    const idx = VENUE_TARGETS.findIndex(v => v.id === canonical);
    if (idx >= 0) return { index: idx, venue: VENUE_TARGETS[idx] };
    return { index: 0, venue: VENUE_TARGETS[0] };
  }

  const GENRE_PROFILES = {
    auto:      { label: 'AI Auto-Detect (อัตโนมัติตามเพลง)', targetCrest: 11.0, grBudgetDb: 2.3, subTilt: 0.0, lowMidTilt: 0.0, presTilt: 0.0, airTilt: 0.0, sat: 0.9, glue: 2.0, width: 105, hpf: 26 },
    streaming: { label: 'Streaming Safe',   targetCrest: 11.5, grBudgetDb: 2.2, subTilt: 0.6, lowMidTilt: -0.5, presTilt: 0.9, airTilt: 1.2, sat: 1.0, glue: 2.0, width: 105, hpf: 28 },
    pop:       { label: 'Mainstream Pop',   targetCrest: 9.8,  grBudgetDb: 2.4, subTilt: 1.0, lowMidTilt: -0.8, presTilt: 1.5, airTilt: 1.8, sat: 1.4, glue: 2.4, width: 112, hpf: 28 },
    hiphop:    { label: 'Hip-Hop / Trap',   targetCrest: 9.5,  grBudgetDb: 2.5, subTilt: 2.0, lowMidTilt: -1.1, presTilt: 1.3, airTilt: 1.5, sat: 1.6, glue: 2.5, width: 108, hpf: 24 },
    edm:       { label: 'Competitive EDM',  targetCrest: 8.5,  grBudgetDb: 2.8, subTilt: 1.8, lowMidTilt: -1.3, presTilt: 1.1, airTilt: 2.0, sat: 1.8, glue: 2.8, width: 116, hpf: 26 },
    acoustic:  { label: 'Acoustic / Jazz',  targetCrest: 13.5, grBudgetDb: 1.6, subTilt: 0.2, lowMidTilt: -0.2, presTilt: 0.7, airTilt: 1.0, sat: 0.4, glue: 1.5, width: 102, hpf: 24 },
    classical: { label: 'Classical Wide',   targetCrest: 16.0, grBudgetDb: 1.2, subTilt: 0.0, lowMidTilt: 0.0,  presTilt: 0.3, airTilt: 0.5, sat: 0.0, glue: 1.2, width: 100, hpf: 20 }
  };

  // ==================== PURE-JS ZERODAY-NET v2 NEURAL INFERENCE ENGINE (< 2 ms, $0 API) ====================
  function sigmoid(x) {
    return 1.0 / (1.0 + Math.exp(-clamp(x, -30.0, 30.0)));
  }

  function gelu(x) {
    // Exact PyTorch tanh-approximation GELU
    const c = 0.7978845608028654; // sqrt(2 / pi)
    return 0.5 * x * (1.0 + Math.tanh(c * (x + 0.044715 * x * x * x)));
  }

  function linearForward(input, weight2d, bias) {
    const outDim = bias.length;
    const inDim = input.length;
    const out = new Float32Array(outDim);
    for (let o = 0; o < outDim; o++) {
      const row = weight2d[o];
      let acc = bias[o];
      for (let i = 0; i < inDim; i++) {
        acc += row[i] * input[i];
      }
      out[o] = acc;
    }
    return out;
  }

  function layerNormForward(vec, gamma, beta) {
    const n = vec.length;
    let mean = 0.0;
    for (let i = 0; i < n; i++) mean += vec[i];
    mean /= n;
    let variance = 0.0;
    for (let i = 0; i < n; i++) {
      const d = vec[i] - mean;
      variance += d * d;
    }
    const invStd = 1.0 / Math.sqrt(variance / n + 1e-5);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = (vec[i] - mean) * invStd * gamma[i] + beta[i];
    }
    return out;
  }

  function decodeBase64ToUint8(b64) {
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }

  function unpackBrainPayload(jsonPayload) {
    if (!jsonPayload || !jsonPayload.layers || !jsonPayload.layers['fc_in.weight']) {
      return null;
    }
    if (jsonPayload.encoding !== 'int16-b64') {
      return jsonPayload;
    }
    const unpackedLayers = {};
    const keys = Object.keys(jsonPayload.layers);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      const spec = jsonPayload.layers[key];
      const bytes = decodeBase64ToUint8(spec.b64);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const count = bytes.byteLength >> 1;
      const scale = spec.scale;
      if (spec.shape.length === 2) {
        const rows = spec.shape[0];
        const cols = spec.shape[1];
        const mat = new Array(rows);
        let ptr = 0;
        for (let r = 0; r < rows; r++) {
          const row = new Float32Array(cols);
          for (let c = 0; c < cols; c++) {
            row[c] = view.getInt16(ptr, true) * scale;
            ptr += 2;
          }
          mat[r] = row;
        }
        unpackedLayers[key] = mat;
      } else {
        const vec = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          vec[i] = view.getInt16(i * 2, true) * scale;
        }
        unpackedLayers[key] = vec;
      }
    }
    return {
      version: jsonPayload.version,
      input_dim: jsonPayload.input_dim,
      hidden_dim: jsonPayload.hidden_dim,
      output_dim: jsonPayload.output_dim,
      venues: jsonPayload.venues,
      best_val_loss: jsonPayload.best_val_loss,
      layers: unpackedLayers
    };
  }

  let activeNeuralBrain = null;

  function loadNeuralBrainWeights(jsonPayload) {
    const unpacked = unpackBrainPayload(jsonPayload);
    if (!unpacked) return false;
    activeNeuralBrain = unpacked;
    return true;
  }

  function getNeuralBrainInfo() {
    if (!activeNeuralBrain) return null;
    return {
      version: activeNeuralBrain.version || 'ZERODAY-Net-v2',
      bestValLoss: activeNeuralBrain.best_val_loss ?? null,
      venuesCount: (activeNeuralBrain.venues && activeNeuralBrain.venues.length) || 16,
      hiddenDim: activeNeuralBrain.hidden_dim || 192
    };
  }

  /**
   * Packs the exact 68-dim input vector matching ZERODAY_Net_Colab_Trainer.ipynb Cell 4 byte-for-byte!
   */
  function build68FeatureVector(inputScan, venueIndex, maskMarginDb, targetLufs) {
    const x = new Float32Array(68);
    const feat = inputScan.features;
    const anchorMid = feat.anchorMidDb;

    // [0..39]: 40-Band ERB normalized spectral profile
    for (let b = 0; b < 40; b++) {
      x[b] = clamp((inputScan.erbDb[b] - anchorMid) / 20.0, -4.0, 4.0);
    }

    // [40..51]: 12 Scalar loudness, dynamic, stereo & diagnostic features
    x[40] = (inputScan.integratedLufs + 18.0) / 12.0;
    x[41] = (inputScan.truePeakDbtp + 3.0) / 6.0;
    x[42] = (inputScan.lra - 7.0) / 6.0;
    x[43] = (inputScan.crestDb - 11.0) / 6.0;
    x[44] = clamp(inputScan.corrWide, -1.0, 1.0);
    x[45] = clamp(inputScan.corrLow, -1.0, 1.0);
    x[46] = clamp(feat.mudIndexDb / 6.0, -3.0, 3.0);
    x[47] = clamp(feat.harshIndexDb / 6.0, -3.0, 3.0);
    x[48] = clamp(feat.airDeficitDb / 10.0, -3.0, 3.0);
    x[49] = clamp(feat.subBalanceDb / 8.0, -3.0, 3.0);
    x[50] = (maskMarginDb + 4.5) / 1.5;
    x[51] = (targetLufs + 14.0) / 10.0;

    // [52..67]: 16-dim One-Hot Platform / Playback Venue Vector
    const vIdx = clamp(venueIndex, 0, 15);
    x[52 + vIdx] = 1.0;
    return x;
  }

  /**
   * Executes ZERODAY-Net v2 forward pass (~166k params) in pure JS (< 1.5 ms)
   * and maps bounded outputs onto physical ZERODAY-M DSP controls.
   */
  function runNeuralBrainInference(inputScan, venueIndex, maskMarginDb, targetLufs, genreBlend) {
    if (!activeNeuralBrain) return null;
    const L = activeNeuralBrain.layers;
    const x = build68FeatureVector(inputScan, venueIndex, maskMarginDb, targetLufs);

    // Input Layer -> LayerNorm -> GELU
    let h = layerNormForward(linearForward(x, L['fc_in.weight'], L['fc_in.bias']), L['ln_in.weight'], L['ln_in.bias']);
    for (let i = 0; i < h.length; i++) h[i] = gelu(h[i]);

    // Residual Block 1
    let r1 = linearForward(h, L['res1_a.weight'], L['res1_a.bias']);
    for (let i = 0; i < r1.length; i++) r1[i] = gelu(r1[i]);
    r1 = linearForward(r1, L['res1_b.weight'], L['res1_b.bias']);
    for (let i = 0; i < h.length; i++) r1[i] += h[i];
    h = layerNormForward(r1, L['ln1.weight'], L['ln1.bias']);

    // Residual Block 2
    let r2 = linearForward(h, L['res2_a.weight'], L['res2_a.bias']);
    for (let i = 0; i < r2.length; i++) r2[i] = gelu(r2[i]);
    r2 = linearForward(r2, L['res2_b.weight'], L['res2_b.bias']);
    for (let i = 0; i < h.length; i++) r2[i] += h[i];
    h = layerNormForward(r2, L['ln2.weight'], L['ln2.bias']);

    // Output Heads (17 DSP Controls + 1 AI Artifact Severity Score)
    const raw = linearForward(h, L['head_params.weight'], L['head_params.bias']);
    const artRaw = linearForward(h, L['head_artifact.weight'], L['head_artifact.bias']);
    const artifactScore = sigmoid(artRaw[0]); // [0..1]

    // Respect user Masking Safety Margin m_b (-6 dB conservative .. -3 dB assertive)
    const maxSpecMove = clamp(7.2 + maskMarginDb * 0.8, 2.0, 5.0);

    // Exact physical decoding matching DifferentiableZerodayDSP + subtle user genre accent when non-auto
    const q_t = clamp(sigmoid(raw[0]) * 0.95, 0.35, 0.95);
    const hpfHz = Math.round(clamp(18.0 + sigmoid(raw[1]) * 62.0, 18.0, 80.0) / 2) * 2;
    const mudCutDb = Math.round(clamp(Math.tanh(raw[2]) * 6.0, -maxSpecMove - 0.8, 1.0) * 5) / 5;
    const deHarshDb = Math.round(clamp(-sigmoid(raw[3]) * 7.5, -maxSpecMove - 1.2, -0.3) * 10) / 10;
    const airExciterDb = Math.round(clamp(sigmoid(raw[4]) * 6.5, 0.2, maxSpecMove + 0.5) * 5) / 5;
    const transientPct = Math.round(clamp(Math.tanh(raw[5]) * 65.0, -20.0, 65.0) / 5) * 5;

    const gSub = genreBlend ? genreBlend.subTilt * 0.35 : 0.0;
    const gMid = genreBlend ? genreBlend.lowMidTilt * 0.35 : 0.0;
    const gPres = genreBlend ? genreBlend.presTilt * 0.35 : 0.0;
    const gAir = genreBlend ? genreBlend.airTilt * 0.35 : 0.0;

    const eqSubDb = Math.round(clamp(Math.tanh(raw[6]) * 5.0 + gSub, -maxSpecMove, maxSpecMove) * 5) / 5;
    const eqLowMidDb = Math.round(clamp(Math.tanh(raw[7]) * 5.0 + gMid, -maxSpecMove, maxSpecMove) * 5) / 5;
    const eqPresenceDb = Math.round(clamp(Math.tanh(raw[8]) * 5.0 + gPres, -maxSpecMove, maxSpecMove) * 5) / 5;
    const eqAirDb = Math.round(clamp(Math.tanh(raw[9]) * 5.0 + gAir, -maxSpecMove, maxSpecMove) * 5) / 5;

    const saturationDb = Math.round(clamp(sigmoid(raw[10]) * 4.5, 0.0, 4.5) * 5) / 5;
    const monoCutoffHz = Math.round(clamp(65.0 + sigmoid(raw[11]) * 95.0, 65.0, 160.0) / 5) * 5;
    const stereoWidthPct = Math.round(clamp((0.75 + sigmoid(raw[12]) * 0.65) * 100.0, 75.0, 140.0) / 5) * 5;

    // Input-anchored 3-band LR4 thresholds modulated by neural residuals (stays musical on both quiet & loud tracks!)
    const refLevel = clamp(inputScan.integratedLufs, -34.0, -7.0);
    const mbLowThreshDb = Math.round(clamp(refLevel - 3.5 + (sigmoid(raw[13]) - 0.5) * 6.0, -45.0, -8.0));
    const mbMidThreshDb = Math.round(clamp(refLevel - 2.0 + (sigmoid(raw[14]) - 0.5) * 6.0, -40.0, -6.0));
    const mbHighThreshDb = Math.round(clamp(refLevel - 0.5 + (sigmoid(raw[15]) - 0.5) * 6.0, -38.0, -5.0));
    const busGlueRatio = Math.round(clamp(1.0 + sigmoid(raw[16]) * 2.5, 1.2, 3.5) * 5) / 5;

    return {
      artifactScore,
      params: {
        safetyQ: Math.round(q_t * 100) / 100,
        hpfHz,
        mudCutDb,
        deHarshDb,
        airExciterDb,
        transientPct,
        eqSubDb,
        eqLowMidDb,
        eqPresenceDb,
        eqAirDb,
        saturationDb,
        monoCutoffHz,
        stereoWidthPct,
        mbLowThreshDb,
        mbMidThreshDb,
        mbHighThreshDb,
        busGlueRatio
      }
    };
  }

  // ==================== REPRESENTATIVE SLICE & CLOSED-LOOP DSP EVALUATION ====================
  function extractRepresentativeSlice(chL, chR, sampleRate) {
    const len = chL.length;
    const right = chR && chR.length === len ? chR : chL;
    const maxSliceSamples = Math.min(len, Math.round(sampleRate * 6.0));

    if (len <= maxSliceSamples) {
      return { sliceL: chL, sliceR: right };
    }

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
   * Runs Full 4-Stage Perceptual Auto-Mastering:
   *   - Uses trained ZERODAY-Net v2 Neural Controller (when loaded) conditioned on the 16 Platform/Playback Venues
   *   - Falls back cleanly to Perceptual Feature Heuristic when weights aren't loaded
   *   - Always finishes with Closed-Loop ITU-R BS.1770-5 Loudness & Limiter GR Budget Enforcement!
   */
  function solveClosedLoopMaster(chL, chR, sampleRate, options) {
    const fs = Math.max(8000, sampleRate || 48000);
    const genreKey = (options && options.genreKey) || 'auto';
    const genre = GENRE_PROFILES[genreKey] || GENRE_PROFILES.auto;
    const { index: venueIdx, venue } = resolveVenue(options && options.platformKey);
    const targetLufs = options && Number.isFinite(options.targetLufs) ? options.targetLufs : venue.lufs;
    const targetTp = options && Number.isFinite(options.targetTp) ? options.targetTp : venue.tp;
    const maskMarginDb = clamp(
      options && Number.isFinite(options.maskMarginDb) ? options.maskMarginDb : -4.5,
      -6.0,
      -3.0
    );

    // STAGE 1: Real Full-Buffer ITU-R BS.1770-5 + 40-ERB / 24-Bark Scan
    const inputScan = Metering.analyzePcmStereo(chL, chR, fs);
    const feat = inputScan.features;
    const maxSpectralMoveDb = clamp(7.0 + maskMarginDb * 0.8, 1.8, 4.8);

    // STAGE 2 & 3: ZERODAY-Net v2 Neural Prediction (Primary) OR Feature Heuristic (Fallback)
    const neuralRes = runNeuralBrainInference(
      inputScan,
      venueIdx,
      maskMarginDb,
      targetLufs,
      genreKey === 'auto' ? null : genre
    );

    let candidate;
    let usedNeuralBrain = false;
    let aiArtifactScore = 0.0;

    if (neuralRes) {
      usedNeuralBrain = true;
      aiArtifactScore = neuralRes.artifactScore;
      candidate = Object.assign({
        inputGainDb: 0.0,
        masterTrimDb: 0.0,
        macroPushDb: 0.0,
        maskMarginDb,
        tpCeilingDb: targetTp,
        lookaheadMs: 2.0,
        bypass: false,
        abLoudnessMatch: false,
        monoCheck: false
      }, neuralRes.params);
    } else {
      // Deterministic Perceptual Heuristic Fallback
      const artifactSeverity =
        clamp(Math.max(0, feat.mudIndexDb) / 4.5, 0, 1) * 0.28 +
        clamp(Math.max(0, feat.harshIndexDb) / 5.0, 0, 1) * 0.28 +
        clamp(Math.max(0, feat.airDeficitDb) / 8.0, 0, 1) * 0.24 +
        clamp(Math.max(0, 0.75 - inputScan.corrLow), 0, 1) * 0.20;
      aiArtifactScore = artifactSeverity;
      const loudnessGapNorm = clamp(Math.abs(targetLufs - inputScan.integratedLufs) / 8.0, 0.0, 1.0);
      const computedSafetyQ = Math.round(clamp(0.60 + 0.22 * artifactSeverity + 0.12 * loudnessGapNorm, 0.58, 0.94) * 100) / 100;

      const monoCutoffHz = inputScan.corrLow < 0.45 ? Math.max(135, venue.monoHint) : venue.monoHint;
      const rawMudCut = -(0.8 + Math.max(0.0, feat.mudIndexDb) * 0.55) + genre.lowMidTilt * 0.5;
      const rawDeHarsh = -(0.9 + Math.max(0.0, feat.harshIndexDb) * 0.52);
      const rawAirExc = 0.6 + Math.max(0.0, feat.airDeficitDb) * 0.34 + genre.airTilt * 0.35;
      const crestDeficit = genre.targetCrest - inputScan.crestDb;
      const transientPct = genreKey === 'classical' ? 0 : Math.round(clamp(18.0 + crestDeficit * 4.5, -10.0, 65.0) / 5) * 5;

      const subDeficit = clamp(-2.0 - feat.subBalanceDb, -2.5, 2.5);
      const refLevel = clamp(inputScan.integratedLufs, -34.0, -7.0);

      candidate = {
        inputGainDb: 0.0,
        safetyQ: computedSafetyQ,
        stereoWidthPct: inputScan.corrWide < 0.30 ? 95 : genre.width,
        masterTrimDb: 0.0,
        macroPushDb: 0.0,
        monoCutoffHz,
        mudCutDb: Math.round(clamp(rawMudCut, -maxSpectralMoveDb - 0.8, 0.6) * 5) / 5,
        hpfHz: venue.id === 'podcast_voice' ? 76 : genre.hpf,
        deHarshDb: Math.round(clamp(rawDeHarsh, -maxSpectralMoveDb - 1.2, -0.3) * 10) / 10,
        airExciterDb: Math.round(clamp(rawAirExc, 0.2, maxSpectralMoveDb) * 5) / 5,
        transientPct,
        eqSubDb: Math.round(clamp(genre.subTilt * 0.7 + subDeficit * 0.45, -maxSpectralMoveDb, maxSpectralMoveDb) * 5) / 5,
        eqLowMidDb: Math.round(clamp(genre.lowMidTilt * 0.75 - Math.max(0, feat.mudIndexDb) * 0.2, -maxSpectralMoveDb, maxSpectralMoveDb) * 5) / 5,
        eqPresenceDb: Math.round(clamp(genre.presTilt * 0.8 - Math.max(0, feat.harshIndexDb - 2.0) * 0.2, -maxSpectralMoveDb, maxSpectralMoveDb) * 5) / 5,
        eqAirDb: Math.round(clamp(genre.airTilt * 0.75 + Math.max(0, feat.airDeficitDb) * 0.15, -maxSpectralMoveDb, maxSpectralMoveDb) * 5) / 5,
        saturationDb: genre.sat,
        maskMarginDb,
        mbLowThreshDb: Math.round(clamp(refLevel - 3.5, -45.0, -8.0)),
        mbMidThreshDb: Math.round(clamp(refLevel - 2.0, -40.0, -6.0)),
        mbHighThreshDb: Math.round(clamp(refLevel - 0.5, -38.0, -5.0)),
        busGlueRatio: genre.glue,
        tpCeilingDb: targetTp,
        lookaheadMs: 2.0,
        bypass: false,
        abLoudnessMatch: false,
        monoCheck: false
      };
    }

    // STAGE 4: Closed-Loop ITU-R BS.1770-5 Loudness & Limiter GR Budget Solver
    const { sliceL, sliceR } = extractRepresentativeSlice(chL, chR, fs);
    const grBudgetDb = Math.max(venue.grBudget || 2.2, targetLufs >= -9.5 ? 3.2 : genre.grBudgetDb);
    const effQ = Math.max(0.35, candidate.safetyQ);

    const PUSH_MIN = -18.0;
    const PUSH_MAX = 14.0;
    let pushDb = clamp((targetLufs - inputScan.integratedLufs) / effQ, PUSH_MIN, PUSH_MAX);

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
        budgetConstrained = true;
        lowestOverBudgetPush = Math.min(lowestOverBudgetPush, pushDb);
        if (highestSafePush > PUSH_MIN) {
          pushDb = 0.5 * (highestSafePush + lowestOverBudgetPush);
        } else {
          const excessGr = ev.p99GrDb - grBudgetDb;
          pushDb = clamp(pushDb - Math.max(0.8, excessGr * 1.15) / effQ, PUSH_MIN, PUSH_MAX);
        }
      } else {
        highestSafePush = Math.max(highestSafePush, pushDb);
        if (Math.abs(lufsErr) <= 0.14) break;
        const step = (lufsErr / effQ) * 0.92;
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

    candidate.macroPushDb = Math.round(clamp(pushDb, PUSH_MIN, PUSH_MAX) * 10) / 10;
    bestEval = evaluateCandidateDsp(sliceL, sliceR, fs, candidate);
    candidate.abCompensationDb = clamp(bestEval.integratedLufs - inputScan.integratedLufs, -18.0, 14.0);

    return {
      appliedParams: candidate,
      inputScan,
      outputEval: bestEval,
      venue,
      grBudgetDb,
      usedNeuralBrain,
      aiArtifactScore,
      budgetConstrained: bestEval.p99GrDb >= grBudgetDb - 0.15 && bestEval.integratedLufs < targetLufs - 0.35
    };
  }

  return {
    VENUE_TARGETS,
    VENUE_ALIASES,
    resolveVenue,
    GENRE_PROFILES,
    loadNeuralBrainWeights,
    getNeuralBrainInfo,
    build68FeatureVector,
    runNeuralBrainInference,
    extractRepresentativeSlice,
    evaluateCandidateDsp,
    solveClosedLoopMaster
  };
});
