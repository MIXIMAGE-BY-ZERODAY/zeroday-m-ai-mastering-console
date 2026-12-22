/**
 * Comprehensive End-to-End Verification Suite for ZERODAY-M (Phases 1–6 + HTML/DOM Integrity)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const Primitives = require('../dsp/primitives.js');
const Metering = require('../dsp/metering.js');
const Restoration = require('../dsp/restoration.js');
const Dynamics = require('../dsp/dynamics.js');
const Engine = require('../dsp/engine.js');
const Controller = require('../dsp/controller.js');
const Exporter = require('../dsp/exporter.js');

const { dbToLin } = Primitives;
let passed = 0;

function check(name, cond, detail) {
  if (!cond) {
    console.error(`❌ FAIL: ${name} — ${detail}`);
    process.exitCode = 1;
    throw new Error(`Test failed: ${name}`);
  }
  passed++;
  console.log(`✅ PASS [${String(passed).padStart(2, '0')}]: ${name} (${detail})`);
}

(async () => {
  // 1. ITU-R BS.1770-5 K-Weighting across 48 kHz and 44.1 kHz
  for (const fsRate of [48000, 44100]) {
    const n = fsRate * 3;
    const ch = new Float32Array(n);
    const amp = dbToLin(-18.0);
    for (let i = 0; i < n; i++) ch[i] = amp * Math.sin((2 * Math.PI * 997 * i) / fsRate);
    const rep = Metering.analyzePcmStereo(ch, ch, fsRate);
    check(
      `BS.1770-5 K-Weighting @ ${fsRate} Hz`,
      Math.abs(rep.integratedLufs - (-18.0)) <= 0.06,
      `Measured ${rep.integratedLufs.toFixed(3)} LUFS`
    );
  }

  // 2. Two-Stage BS.1770-5 Gating (-70 LUFS Absolute + -10 LU Relative Gate)
  {
    const fsRate = 48000;
    const n = fsRate * 6;
    const ch = new Float32Array(n);
    const ampLoud = dbToLin(-14.0);
    const ampQuiet = dbToLin(-38.0); // -24 LU below loud -> must be gated out by -10 LU relative gate!
    for (let i = 0; i < fsRate * 2; i++) ch[i] = ampLoud * Math.sin((2 * Math.PI * 997 * i) / fsRate);
    for (let i = fsRate * 2; i < fsRate * 4; i++) ch[i] = ampQuiet * Math.sin((2 * Math.PI * 997 * i) / fsRate);
    // Last 2 seconds are digital silence (0.0) -> gated out by -70 LUFS absolute gate!
    // Exact ITU-R BS.1770-5 analytical value: 17 full 400ms blocks (1.0*E) + 3 straddling 75%-overlap boundary blocks
    // (0.75*E, 0.50*E, 0.25*E) pass the -10 LU relative gate; all 17 quiet (-38 LUFS) & 20 silent blocks are gated out!
    // Mean gated energy = (17 + 0.75 + 0.50 + 0.25) / 20 = 18.5 / 20 -> -14.0 + 10*log10(18.5/20) = -14.3386 LUFS
    const exactAnalyticalBs1770 = -14.0 + 10 * Math.log10(18.5 / 20.0);
    const rep = Metering.analyzePcmStereo(ch, ch, fsRate);
    check(
      'BS.1770-5 Two-Stage Gating Rejection (Exact Analytical Match)',
      Math.abs(rep.integratedLufs - exactAnalyticalBs1770) <= 0.05,
      `Measured ${rep.integratedLufs.toFixed(3)} LUFS vs Exact ITU Analytical ${exactAnalyticalBs1770.toFixed(3)} LUFS (Ungated would be -19.11 LUFS)`
    );
  }

  // 3. EBU Tech 3342 Loudness Range (LRA)
  {
    const fsRate = 48000;
    const n = fsRate * 12;
    const ch = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const amp = i < fsRate * 6 ? dbToLin(-20.0) : dbToLin(-10.0);
      ch[i] = amp * Math.sin((2 * Math.PI * 997 * i) / fsRate);
    }
    const rep = Metering.analyzePcmStereo(ch, ch, fsRate);
    check(
      'EBU Tech 3342 LRA Measurement',
      rep.lra >= 7.5 && rep.lra <= 10.5,
      `Measured LRA = ${rep.lra.toFixed(2)} LU on 10 dB step program`
    );
  }

  // 4. 8x Polyphase FIR Inter-Sample Peak (+3.01 dB @ fs/4)
  {
    const isp = new Float32Array(512);
    for (let i = 0; i < 512; i++) isp[i] = Math.cos(0.5 * Math.PI * i + 0.25 * Math.PI);
    const rep = Metering.analyzePcmStereo(isp, isp, 48000);
    check(
      '8x Polyphase FIR True-Peak ISP Catch',
      rep.samplePeakDbfs < -2.95 && Math.abs(rep.truePeakDbtp - 0.0) <= 0.12,
      `SamplePeak ${rep.samplePeakDbfs.toFixed(2)} dBFS -> 8x TruePeak ${rep.truePeakDbtp.toFixed(2)} dBTP`
    );
  }

  // 5. True Independent 3-Band LR4 Multiband Compression (Not averaged single-band!)
  {
    const fsRate = 48000;
    const n = fsRate;
    const inSig = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // Composite: loud 55 Hz sub (-9 dBFS) + gentle 5000 Hz high tone (-20 dBFS)
      inSig[i] = 0.35 * Math.sin((2 * Math.PI * 55 * i) / fsRate) + 0.10 * Math.sin((2 * Math.PI * 5000 * i) / fsRate);
    }
    const k = new Engine.ZerodayMasterKernel(fsRate, 512);
    // Compress ONLY Sub/Low band heavily (-36 dB thresh), while High band threshold (-5 dB) is untouched
    k.updateParameters({
      safetyQ: 1.0,
      hpfHz: 18, mudCutDb: 0, deHarshDb: 0, airExciterDb: 0, transientPct: 0,
      eqSubDb: 0, eqLowMidDb: 0, eqPresenceDb: 0, eqAirDb: 0, saturationDb: 0,
      mbLowThreshDb: -36, mbMidThreshDb: -6, mbHighThreshDb: -5, busGlueRatio: 1.0,
      macroPushDb: 0, masterTrimDb: 0, stereoWidthPct: 100, tpCeilingDb: -0.1
    }, true);
    const outL = new Float32Array(n), outR = new Float32Array(n);
    for (let off = 0; off < n; off += 512) {
      k.processBlock(inSig.subarray(off, off + 512), inSig.subarray(off, off + 512), outL.subarray(off, off + 512), outR.subarray(off, off + 512), 512, false);
    }
    const fft = new Metering.FastFFT(2048);
    const pIn = new Float32Array(1024), pOut = new Float32Array(1024);
    fft.computePowerSpectrum(inSig, n - 4096, pIn);
    fft.computePowerSpectrum(outL, n - 4096, pOut);
    const b55 = Math.round((55 * 2048) / fsRate);
    const b5k = Math.round((5000 * 2048) / fsRate);
    const lowDeltaDb = 10 * Math.log10(pOut[b55] / pIn[b55]);
    const highDeltaDb = 10 * Math.log10(pOut[b5k] / pIn[b5k]);
    check(
      'True Independent 3-Band LR4 Multiband Compression',
      lowDeltaDb < -4.0 && Math.abs(highDeltaDb) < 0.35,
      `55 Hz Sub attenuated ${lowDeltaDb.toFixed(2)} dB while 5 kHz High changed only ${highDeltaDb.toFixed(2)} dB`
    );
  }

  // 6. Dynamic Sibilance De-Harsh (6.2 kHz burst attenuated significantly more than quiet non-sibilant signal)
  {
    const fsRate = 48000;
    const n = 8192;
    const harshSig = new Float32Array(n);
    for (let i = 0; i < n; i++) harshSig[i] = 0.35 * Math.sin((2 * Math.PI * 6200 * i) / fsRate);
    const rest = new Restoration.AiRestorationChain(fsRate, 512);
    rest.setParams({
      bypass: false, safetyQ: 1.0, hpfHz: 20, mudCutDb: 0, deHarshDb: -6.0,
      airExciterDb: 0, transientPct: 0, monoCutoffHz: 100, stereoWidthPct: 100, monoCheck: false
    }, true);
    const workL = new Float32Array(harshSig), workR = new Float32Array(harshSig);
    for (let off = 0; off < n; off += 512) {
      rest.processRepairStage(workL.subarray(off, off + 512), workR.subarray(off, off + 512), 512);
    }
    let rmsOut = 0;
    for (let i = 4096; i < n; i++) rmsOut += workL[i] * workL[i];
    rmsOut = Math.sqrt(rmsOut / 4096);
    const rmsIn = 0.35 * Math.SQRT1_2;
    const attenDb = 20 * Math.log10(rmsOut / rmsIn);
    check(
      'Dynamic Sibilance & Harshness Tamer (6.2 kHz)',
      attenDb <= -4.2,
      `6.2 kHz sibilant burst dynamically attenuated by ${attenDb.toFixed(2)} dB`
    );
  }

  // 7. Differential Transient Shaper Polarity Fix (+60% boosts drum attack peak vs -20% tames it)
  {
    const fsRate = 48000;
    const n = 4096;
    const drum = new Float32Array(n);
    for (let i = 200; i < n; i++) {
      const t = (i - 200) / fsRate;
      drum[i] = 0.35 * Math.sin(2 * Math.PI * 180 * t) * Math.exp(-t * 35);
    }
    function runTrans(pct) {
      const k = new Engine.ZerodayMasterKernel(fsRate, 512);
      k.updateParameters({
        safetyQ: 1.0, transientPct: pct, airExciterDb: 0, mudCutDb: 0, deHarshDb: 0,
        eqSubDb: 0, eqLowMidDb: 0, eqPresenceDb: 0, eqAirDb: 0, saturationDb: 0,
        mbLowThreshDb: -10, mbMidThreshDb: -10, mbHighThreshDb: -10, busGlueRatio: 2.5,
        macroPushDb: 0, tpCeilingDb: -0.1
      }, true);
      const oL = new Float32Array(n), oR = new Float32Array(n);
      for (let off = 0; off < n; off += 512) {
        k.processBlock(drum.subarray(off, off + 512), drum.subarray(off, off + 512), oL.subarray(off, off + 512), oR.subarray(off, off + 512), 512, false);
      }
      let pk = 0;
      for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(oL[i]));
      return pk;
    }
    const pkBoost = runTrans(65);
    const pkTame = runTrans(-20);
    check(
      'Differential Transient Shaper & Bus Attack Polarity',
      pkBoost > pkTame * 1.18,
      `+65% Transient Peak (${pkBoost.toFixed(3)}) > -20% Transient Peak (${pkTame.toFixed(3)})`
    );
  }

  // 8. Live 128-Sample AudioWorklet Quantum vs Offline Export Renderer Bit-Parity
  {
    const fsRate = 48000;
    const n = 8192;
    const sL = new Float32Array(n), sR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      sL[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / fsRate);
      sR[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / fsRate);
    }
    const p = Object.assign({}, Engine.DEFAULT_PARAMS);
    const offRes = await Exporter.renderOfflineMasterPcm(sL, sR, fsRate, fsRate, p, { ensureLeadInSilence: false });

    // Run live kernel in 128-sample AudioWorklet quantums and align by limiter delay
    const liveK = new Engine.ZerodayMasterKernel(fsRate, 128);
    liveK.updateParameters(p, true);
    const dly = liveK.dynamics.tpLimiter.audioDelaySamples;
    const liveOutL = new Float32Array(n + dly), liveOutR = new Float32Array(n + dly);
    const padInL = new Float32Array(n + dly), padInR = new Float32Array(n + dly);
    padInL.set(sL); padInR.set(sR);
    for (let off = 0; off < n + dly; off += 128) {
      const len = Math.min(128, n + dly - off);
      liveK.processBlock(padInL.subarray(off, off + len), padInR.subarray(off, off + len), liveOutL.subarray(off, off + len), liveOutR.subarray(off, off + len), len, false);
    }
    let maxDiff = 0;
    for (let i = 0; i < n; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(offRes.outL[i] - liveOutL[i + dly]));
    }
    check(
      'Live AudioWorklet (128-sample) vs Offline Renderer Bit-Parity',
      maxDiff < 1e-6,
      `Max sample difference = ${maxDiff.toExponential(2)} (< -120 dBFS)`
    );
  }

  // 9. Binary WAV (16/24/32-bit + RIFF LIST/INFO) & MP3 ID3v2.3 UTF-16 Thai Metadata Verification
  {
    const n = 2048;
    const cL = new Float32Array(n), cR = new Float32Array(n);
    for (let i = 0; i < n; i++) { cL[i] = 0.2 * Math.sin(0.1 * i); cR[i] = cL[i]; }
    const meta = { title: 'เพลงทดสอบ ZERODAY', artist: 'MIX NATTANONT', album: 'Vol.06', year: '2026', isrc: 'TH-ZDM-26-00001' };

    for (const bits of [16, 24, 32]) {
      const wavBuf = Exporter.encodeWavPcmBytes(cL, cR, 48000, bits, bits === 16 ? 'shaped' : 'none', meta);
      const dv = new DataView(wavBuf);
      const riff = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
      const actualBits = dv.getUint16(34, true);
      const fileStr = Buffer.from(wavBuf).toString('utf8');
      check(
        `RIFF WAVE ${bits}-bit PCM + LIST/INFO Metadata`,
        riff === 'RIFF' && actualBits === bits && dv.getUint32(4, true) === wavBuf.byteLength - 8 && fileStr.includes('TH-ZDM-26-00001'),
        `Size ${wavBuf.byteLength}B, bits=${actualBits}, ISRC embedded`
      );
    }

    const id3 = Exporter.buildId3v23HeaderBytes(meta);
    const id3Magic = String.fromCharCode(id3[0], id3[1], id3[2]);
    const syncSize = ((id3[6] & 0x7f) << 21) | ((id3[7] & 0x7f) << 14) | ((id3[8] & 0x7f) << 7) | (id3[9] & 0x7f);
    check(
      'ID3v2.3 UTF-16 BOM Thai & ISRC Header Integrity',
      id3Magic === 'ID3' && id3[3] === 3 && syncSize === id3.byteLength - 10,
      `Header ${id3.byteLength}B, Synchsafe payload ${syncSize}B`
    );
  }

  // 10. Built-in 7-Test Suite + Standalone index.html JS Syntax & DOM ID Integrity Audit
  {
    const selfReport = Exporter.runMathematicalSelfTest();
    check(
      'Built-In 7-Point Mathematical Self-Test Suite',
      selfReport.allPassed && selfReport.passCount === 7,
      `${selfReport.passCount}/${selfReport.total} internal tests passed`
    );

    const htmlPath = path.resolve(__dirname, '..', 'index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    const sStart = html.lastIndexOf('<script>') + '<script>'.length;
    const sEnd = html.lastIndexOf('</script>');
    const inlineJs = html.slice(sStart, sEnd);

    // Compile inline JS with Node V8 VM to guarantee 0 syntax errors
    new vm.Script(inlineJs, { filename: 'index.html' });

    // Extract every getElementById('...') call and verify the ID exists in index.html markup!
    const idRegex = /getElementById\(['"]([^'"]+)['"]\)/g;
    const missingIds = [];
    let m;
    while ((m = idRegex.exec(inlineJs)) !== null) {
      const id = m[1];
      if (!html.includes(`id="${id}"`)) {
        missingIds.push(id);
      }
    }
    check(
      'Standalone index.html V8 Script Compilation & DOM ID Integrity',
      missingIds.length === 0,
      `0 syntax errors, 0 missing DOM IDs across ${html.length} chars`
    );
  }

  // 11. Trained ZERODAY-Net v2 Neural Brain (166k params, 16 Venues, Dynamic Per-Song & Per-Venue Adaptation)
  {
    const brainPath = path.resolve(__dirname, '..', 'dsp', 'zeroday-brain-v2.json');
    const brainJson = JSON.parse(fs.readFileSync(brainPath, 'utf8'));
    const loaded = Controller.loadNeuralBrainWeights(brainJson);
    check(
      'ZERODAY-Net v2 Neural Brain Load & Base64 Unpack',
      loaded && Controller.getNeuralBrainInfo().venuesCount === 16,
      `Loaded ${brainJson.version} (Val Loss ${brainJson.best_val_loss}, 16 Venues)`
    );

    const fsRate = 48000;
    const n = fsRate * 2;
    const songL = new Float32Array(n), songR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / fsRate;
      songL[i] = 0.22 * Math.sin(2 * Math.PI * 70 * t) + 0.16 * Math.sin(2 * Math.PI * 320 * t) + 0.08 * Math.sin(2 * Math.PI * 6200 * t);
      songR[i] = 0.22 * Math.sin(2 * Math.PI * 70 * t + 1.1) + 0.14 * Math.sin(2 * Math.PI * 320 * t) + 0.08 * Math.cos(2 * Math.PI * 6200 * t);
    }

    const t0 = Date.now();
    const resSpotify = Controller.solveClosedLoopMaster(songL, songR, fsRate, { genreKey: 'auto', platformKey: 'spotify', maskMarginDb: -4.5 });
    const resPhone   = Controller.solveClosedLoopMaster(songL, songR, fsRate, { genreKey: 'auto', platformKey: 'tiktok_phone', maskMarginDb: -4.5 });
    const resCar     = Controller.solveClosedLoopMaster(songL, songR, fsRate, { genreKey: 'auto', platformKey: 'car_audio', maskMarginDb: -4.5 });
    const resPA      = Controller.solveClosedLoopMaster(songL, songR, fsRate, { genreKey: 'auto', platformKey: 'club_pa', maskMarginDb: -4.5 });
    const resPodcast = Controller.solveClosedLoopMaster(songL, songR, fsRate, { genreKey: 'auto', platformKey: 'podcast_voice', maskMarginDb: -4.5 });
    const msTotal = Date.now() - t0;

    // Verify neural model genuinely outputs DIFFERENT venue-tailored DSP settings across venues!
    const monoDiff = resPA.appliedParams.monoCutoffHz !== resSpotify.appliedParams.monoCutoffHz ||
                     resPodcast.appliedParams.eqSubDb !== resPA.appliedParams.eqSubDb ||
                     resPhone.appliedParams.eqPresenceDb !== resCar.appliedParams.eqPresenceDb;
    const lufsAccurate =
      Math.abs(resSpotify.outputEval.integratedLufs - (-14.0)) <= 0.35 &&
      Math.abs(resPhone.outputEval.integratedLufs - (-13.0)) <= 0.35 &&
      Math.abs(resCar.outputEval.integratedLufs - (-11.0)) <= 0.35 &&
      Math.abs(resPodcast.outputEval.integratedLufs - (-16.0)) <= 0.35;

    check(
      'ZERODAY-Net v2 Multi-Venue Dynamic Mastering & BS.1770-5 Compliance',
      resSpotify.usedNeuralBrain && monoDiff && lufsAccurate && resSpotify.outputEval.truePeakDbtp <= -0.95,
      `Spotify ${resSpotify.outputEval.integratedLufs.toFixed(1)}, Phone ${resPhone.outputEval.integratedLufs.toFixed(1)}, Car ${resCar.outputEval.integratedLufs.toFixed(1)}, PA ${resPA.outputEval.integratedLufs.toFixed(1)} LUFS | Artifact=${Math.round(resSpotify.aiArtifactScore*100)}% (${msTotal}ms for 5 venues)`
    );
  }

  console.log(`\n🎉 ALL ${passed} ENGINEERING & MATHEMATICAL VERIFICATION CHECKS PASSED!`);
})();
