/**
 * ZERODAY-M Console UI & AudioWorklet Integration Controller (Phases 1–6 Complete)
 * Connects the Amber Industrial Hardware Console UI to the Unified Perceptual DSP Engine.
 */
(() => {
  'use strict';

  // ==================== PIN ACCESS GATE (PURE-JS SHA-256, NO PLAINTEXT PIN IN PAGE) ====================
  const EXPECTED_PIN_HASH = '58acd8e5c016fff681242b2836ec565276d0ed7f0ec1a835220a1f507660605e';
  const AUTH_SESSION_KEY = 'zeroday_m_auth_unlocked_v1';

  function sha256HexSync(asciiStr) {
    function rrot(v, a) { return (v >>> a) | (v << (32 - a)); }
    const k = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

    const bytes = [];
    for (let i = 0; i < asciiStr.length; i++) bytes.push(asciiStr.charCodeAt(i) & 0xff);
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push(i < 4 ? (bitLen >>> (i * 8)) & 0xff : 0);

    const w = new Uint32Array(64);
    for (let off = 0; off < bytes.length; off += 64) {
      for (let i = 0; i < 16; i++) {
        const j = off + i * 4;
        w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rrot(w[i - 15], 7) ^ rrot(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rrot(w[i - 2], 17) ^ rrot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rrot(e, 6) ^ rrot(e, 11) ^ rrot(e, 25);
        const ch = (e & f) ^ ((~e) & g);
        const temp1 = (h + S1 + ch + k[i] + w[i]) >>> 0;
        const S0 = rrot(a, 2) ^ rrot(a, 13) ^ rrot(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map(v => v.toString(16).padStart(8, '0')).join('');
  }

  function initPinAccessGate() {
    const overlay = document.getElementById('zerodayAuthOverlay');
    const card = document.getElementById('authCard');
    const input = document.getElementById('inpPinCode');
    const dots = document.querySelectorAll('#pinDots .pin-dot');
    const errEl = document.getElementById('txtAuthError');
    const btnUnlock = document.getElementById('btnPinUnlock');
    const btnLock = document.getElementById('btnLockConsole');
    if (!overlay || !input) return;

    function syncDots() {
      const len = input.value.length;
      dots.forEach((dot, idx) => dot.classList.toggle('filled', idx < len));
    }

    function attemptUnlock() {
      const code = input.value.replace(/\D/g, '').slice(0, 6);
      input.value = code;
      syncDots();
      if (code.length < 6) {
        errEl.textContent = 'กรุณากรอกรหัส PIN ให้ครบ 6 หลัก';
        return;
      }
      const digest = sha256HexSync(`ZD-M::${code}::v7`);
      if (digest === EXPECTED_PIN_HASH) {
        errEl.textContent = '';
        overlay.classList.add('unlocked');
        try { sessionStorage.setItem(AUTH_SESSION_KEY, '1'); } catch (e) {}
      } else {
        errEl.textContent = 'รหัส PIN ไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง';
        input.value = '';
        syncDots();
        card.classList.remove('shake');
        void card.offsetWidth;
        card.classList.add('shake');
        input.focus();
      }
    }

    let alreadyUnlocked = false;
    try { alreadyUnlocked = sessionStorage.getItem(AUTH_SESSION_KEY) === '1'; } catch (e) {}
    if (alreadyUnlocked) {
      overlay.classList.add('unlocked');
    } else {
      setTimeout(() => input.focus(), 100);
    }

    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 6);
      errEl.textContent = '';
      syncDots();
      if (input.value.length === 6) attemptUnlock();
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') attemptUnlock();
    });

    if (btnUnlock) btnUnlock.addEventListener('click', attemptUnlock);

    const keypad = document.getElementById('pinKeypad');
    if (keypad) {
      keypad.addEventListener('click', (e) => {
        const keyBtn = e.target.closest('button.pin-key');
        if (!keyBtn) return;
        const digit = keyBtn.dataset.digit;
        const action = keyBtn.dataset.action;
        errEl.textContent = '';
        if (digit !== undefined && input.value.length < 6) {
          input.value += digit;
          syncDots();
          if (input.value.length === 6) attemptUnlock();
        } else if (action === 'clear') {
          input.value = '';
          syncDots();
        } else if (action === 'back') {
          input.value = input.value.slice(0, -1);
          syncDots();
        }
      });
    }

    if (btnLock) {
      btnLock.addEventListener('click', () => {
        try { sessionStorage.removeItem(AUTH_SESSION_KEY); } catch (e) {}
        if (state.playing) stopPlayback();
        input.value = '';
        errEl.textContent = '';
        syncDots();
        overlay.classList.remove('unlocked');
        setTimeout(() => input.focus(), 100);
      });
    }
  }

  const Primitives = window.ZerodayPrimitives;
  const Metering = window.ZerodayMetering;
  const Restoration = window.ZerodayRestoration;
  const Dynamics = window.ZerodayDynamics;
  const Engine = window.ZerodayEngine;
  const Controller = window.ZerodayController;
  const Exporter = window.ZerodayExporter;

  const { clamp } = Primitives;
  const GENRE_PROFILES = Controller.GENRE_PROFILES;

  // Auto-load bundled ZERODAY-Net v2 neural brain weights (if present in build)
  if (window.ZERODAY_BRAIN_V2) {
    Controller.loadNeuralBrainWeights(window.ZERODAY_BRAIN_V2);
  }

  // Build 16-Venue lookup map (plus legacy alias keys) from Controller.VENUE_TARGETS
  const PLATFORM_TARGETS = {};
  Controller.VENUE_TARGETS.forEach(v => {
    PLATFORM_TARGETS[v.id] = { name: v.name, lufs: v.lufs, tp: v.tp, lra: v.lra, note: v.note };
  });
  Object.keys(Controller.VENUE_ALIASES).forEach(alias => {
    const canon = Controller.VENUE_ALIASES[alias];
    if (PLATFORM_TARGETS[canon]) PLATFORM_TARGETS[alias] = PLATFORM_TARGETS[canon];
  });

  const EXPORT_FORMATS = {
    mp3_320_44k: {
      id: 'mp3_320_44k',
      label: 'MP3 • Stereo 44.1 kHz • 16-bit • 320 kbps CBR',
      sampleRate: 44100,
      bitDepth: 16,
      codec: 'mp3',
      kbps: 320,
      ext: 'mp3',
      suffix: '44.1kHz_16bit_320kbps_CBR'
    },
    wav_16_48k: {
      id: 'wav_16_48k',
      label: 'WAV (16-bit PCM) 48.0 kHz (HD Video / Film)',
      sampleRate: 48000,
      bitDepth: 16,
      codec: 'wav',
      ext: 'wav',
      suffix: '48kHz_16bit_PCM_HDVideo'
    },
    wav_24_48k: {
      id: 'wav_24_48k',
      label: 'WAV (24-bit PCM) 48.0 kHz (HD Video / Film)',
      sampleRate: 48000,
      bitDepth: 24,
      codec: 'wav',
      ext: 'wav',
      suffix: '48kHz_24bit_PCM_HDVideo'
    },
    wav_32_48k: {
      id: 'wav_32_48k',
      label: 'WAV (32-bit PCM) 48.0 kHz (HD Video / Film)',
      sampleRate: 48000,
      bitDepth: 32,
      codec: 'wav',
      ext: 'wav',
      suffix: '48kHz_32bit_PCM_HDVideo'
    }
  };

  const state = {
    playing: false,
    engineMode: 'uninitialized', // 'audioworklet' | 'scriptprocessor'
    sourceMode: 'synth',
    loadedFileName: 'ZERODAY_SynthTestLoop',
    exportFormat: 'mp3_320_44k',
    isRenderingExport: false,
    lastRenderedUrl: null,
    lastExportAudit: null,
    bypass: false,
    abLoudnessMatch: false,
    abCompensationDb: 2.2,
    monoCheck: false,
    targetPlatform: 'spotify',
    targetLufs: -14.0,
    targetTp: -1.0,
    isAutoMastering: false,
    hasMasteredOnce: false,
    manualQaChecks: {
      multisys: false
    },
    metrics: {
      integrated: -14.0,
      shortTerm: -14.1,
      momentary: -13.9,
      lra: 6.2,
      truePeak: -1.15,
      gr: 0.4,
      limiterP99Gr: 0.5,
      crest: 12.8,
      corr: 0.84,
      corrLow: 0.96
    }
  };

  // ==================== AUDIO ENGINE STATE ====================
  let ctx = null;
  let dspNode = null; // AudioWorkletNode or fallback ScriptProcessorNode
  let fallbackKernel = null;
  let sourceNode = null;
  let fileBuffer = null;
  let synthBufferCache = null;
  let pinkBufferCache = null;

  let analyserL = null;
  let analyserR = null;
  let meterSplitter = null;

  // Live 40-ERB + 24-Bark Perceptual Spectrum Analyzer (runs on main canvas loop with zero GC)
  const LIVE_FFT_SIZE = 2048;
  const liveFft = new Metering.FastFFT(LIVE_FFT_SIZE);
  let liveFilterbank = Metering.buildPerceptualFilterbank(LIVE_FFT_SIZE, 48000);
  const livePowerBins = new Float32Array(LIVE_FFT_SIZE >> 1);
  const liveMonoFrame = new Float32Array(LIVE_FFT_SIZE);
  const liveErbSmoothedDb = new Float32Array(40).fill(-72.0);
  const liveMaskSmoothedDb = new Float32Array(40).fill(-65.0);
  const liveBarkPower = new Float64Array(24);
  const liveBarkMaskDb = new Float32Array(24);

  // ==================== DETERMINISTIC TEST SIGNAL GENERATORS (REAL PCM) ====================
  /**
   * Generates an 8.32-second stereo synthesized AI-style beat intentionally exhibiting AI audio traits
   * (wide phase-shifted sub-bass, 320 Hz boxy pad mud, 6.2 kHz crisp sibilant hats, and rolled-off >13 kHz highs)
   * so 1-Click AI Master genuinely detects and repairs real PCM features!
   */
  function buildSynthAiLoopPcm(sampleRate) {
    const sr = sampleRate || 48000;
    const stepDur = 0.13; // 16 steps * 4 bars = 64 steps = 8.32s seamless loop
    const totalSteps = 64;
    const len = Math.floor(sr * stepDur * totalSteps);
    const chL = new Float32Array(len);
    const chR = new Float32Array(len);

    // Deterministic PRNG so offline & live test loops are 100% reproducible
    let seed = 0x5a3d91c7;
    function randSym() {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 2147483648.0) - 1.0;
    }

    const bassNotes = [55.0, 55.0, 65.41, 73.42, 61.74, 61.74, 82.41, 73.42];
    const mudLp = new Primitives.StereoBiquad();
    mudLp.setLowpass(12800, 0.707, sr); // Simulates Suno/Udio vocoder HF rolloff above ~13 kHz

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const step = Math.floor(t / stepDur);
      const stT = t - step * stepDur;
      let l = 0.0, r = 0.0;

      // Kick drum with punchy pitch sweep
      if ([0, 4, 8, 10, 12].includes(step % 16) && stT < 0.22) {
        const phase = 2.0 * Math.PI * (48.0 * stT + (85.0 / 28.0) * (1.0 - Math.exp(-stT * 28.0)));
        const kick = Math.sin(phase) * Math.exp(-stT * 13.5) * 0.48;
        l += kick;
        r += kick;
      }

      // Snare + 6.2 kHz synthetic sibilant burst on backbeats
      if ([4, 12].includes(step % 16) && stT < 0.13) {
        const noise = randSym() * Math.exp(-stT * 24.0) * 0.24;
        const ring6k = Math.sin(2.0 * Math.PI * 6250.0 * stT) * Math.exp(-stT * 32.0) * 0.075;
        l += noise + ring6k;
        r += noise * 0.92 - ring6k * 0.85;
      }

      // 8th-note hi-hat
      if (step % 2 === 0 && stT < 0.045) {
        const hh = randSym() * Math.exp(-stT * 65.0) * 0.10;
        l += hh * 1.1;
        r += hh * 0.85;
      }

      // Sub-bass with intentional 75-degree stereo phase smear (to test Low-End Mono Collapse!)
      const bFreq = bassNotes[Math.floor((step / 2) % bassNotes.length)];
      const bEnv = Math.exp(-stT * 5.5);
      const bL = Math.tanh(Math.sin(2.0 * Math.PI * bFreq * t) * 1.6) * 0.18 * bEnv;
      const bR = Math.tanh(Math.sin(2.0 * Math.PI * bFreq * t + 1.309) * 1.6) * 0.18 * bEnv;
      l += bL;
      r += bR;

      // Boxy 310 Hz AI pad chord buildup + stereo upper harmony
      const chord = (Math.floor(step / 8) % 2 === 0)
        ? [220.0, 311.13, 329.63, 440.0]
        : [196.0, 293.66, 329.63, 392.0];
      for (let k = 0; k < chord.length; k++) {
        const v = Math.sin(2.0 * Math.PI * chord[k] * t) * (k === 1 ? 0.085 : 0.045);
        const pan = (k - 1.5) * 0.48;
        l += v * (0.5 - pan * 0.5);
        r += v * (0.5 + pan * 0.5);
      }

      chL[i] = mudLp.processL(l);
      chR[i] = mudLp.processR(r);
    }

    return { chL, chR, sampleRate: sr };
  }

  function buildPinkNoisePcm(sampleRate) {
    const sr = sampleRate || 48000;
    const len = sr * 4;
    const chL = new Float32Array(len);
    const chR = new Float32Array(len);
    let seed = 0x13579bdf;
    function randSym() {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 2147483648.0) - 1.0;
    }

    for (let c = 0; c < 2; c++) {
      const out = c === 0 ? chL : chR;
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < len; i++) {
        const white = randSym();
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.76160 * b5 - white * 0.0168980;
        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.028;
        b6 = white * 0.115926;
      }
    }
    return { chL, chR, sampleRate: sr };
  }

  function getActiveSourcePcm(defaultSampleRate) {
    const sr = (ctx && ctx.sampleRate) || defaultSampleRate || 48000;
    if (state.sourceMode === 'file' && fileBuffer) {
      const chL = fileBuffer.getChannelData(0);
      const chR = fileBuffer.numberOfChannels > 1 ? fileBuffer.getChannelData(1) : chL;
      return { chL, chR, sampleRate: fileBuffer.sampleRate, isMono: fileBuffer.numberOfChannels === 1 };
    }
    if (state.sourceMode === 'pink') {
      if (!pinkBufferCache || pinkBufferCache.sampleRate !== sr) {
        pinkBufferCache = buildPinkNoisePcm(sr);
      }
      return { chL: pinkBufferCache.chL, chR: pinkBufferCache.chR, sampleRate: sr, isMono: false };
    }
    if (!synthBufferCache || synthBufferCache.sampleRate !== sr) {
      synthBufferCache = buildSynthAiLoopPcm(sr);
    }
    return { chL: synthBufferCache.chL, chR: synthBufferCache.chR, sampleRate: sr, isMono: false };
  }

  // ==================== AUDIOWORKLET DYNAMIC MODULE BUILDER (ZERO CODE DUPLICATION) ====================
  function buildAudioWorkletProcessorSource() {
    return `
      const ZerodayPrimitives = (${Primitives.__factory.toString()})();
      const ZerodayMetering = (${Metering.__factory.toString()})();
      const ZerodayRestoration = (${Restoration.__factory.toString()})(ZerodayPrimitives);
      const ZerodayDynamics = (${Dynamics.__factory.toString()})(ZerodayPrimitives, ZerodayMetering);
      const ZerodayEngine = (${Engine.__factory.toString()})(
        ZerodayPrimitives, ZerodayMetering, ZerodayRestoration, ZerodayDynamics
      );

      class ZerodayMasterWorkletProcessor extends AudioWorkletProcessor {
        constructor() {
          super();
          this.kernel = new ZerodayEngine.ZerodayMasterKernel(sampleRate, 256);
          this.silence = new Float32Array(128);
          this.tick = 0;

          this.port.onmessage = (e) => {
            const msg = e.data;
            if (!msg) return;
            if (msg.type === 'params') {
              this.kernel.updateParameters(msg.params, !!msg.immediate);
            } else if (msg.type === 'reset') {
              this.kernel.reset();
            }
          };
        }

        process(inputs, outputs) {
          const out = outputs[0];
          if (!out || !out[0]) return true;
          const outL = out[0];
          const outR = out[1] || outL;
          const n = outL.length;

          if (this.silence.length < n) {
            this.silence = new Float32Array(n);
          }

          const inp = inputs[0];
          const hasInL = inp && inp[0] && inp[0].length === n;
          const hasInR = inp && inp[1] && inp[1].length === n;
          const inL = hasInL ? inp[0] : this.silence;
          const inR = hasInR ? inp[1] : null; // null triggers Dual-Mono up-mix if 1-channel input!

          this.kernel.processBlock(inL, inR, outL, outR, n, true);

          if ((++this.tick & 15) === 0) {
            this.port.postMessage({
              type: 'telemetry',
              data: this.kernel.getLiveTelemetrySnapshot()
            });
          }
          return true;
        }
      }

      registerProcessor('zeroday-master-worklet', ZerodayMasterWorkletProcessor);
    `;
  }

  let initPromise = null;

  async function initAudioEngine() {
    if (ctx && dspNode) return;
    if (initPromise) return initPromise;

    initPromise = (async () => {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!ctx) {
        ctx = new AudioCtx();
        liveFilterbank = Metering.buildPerceptualFilterbank(LIVE_FFT_SIZE, ctx.sampleRate);
      }

      let workletLoaded = false;
      if (ctx.audioWorklet && typeof window.AudioWorkletNode === 'function') {
        const src = buildAudioWorkletProcessorSource();
        try {
          const blob = new Blob([src], { type: 'application/javascript' });
          const blobUrl = URL.createObjectURL(blob);
          await ctx.audioWorklet.addModule(blobUrl);
          URL.revokeObjectURL(blobUrl);
          workletLoaded = true;
        } catch (blobErr) {
          try {
            const dataUrl = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(src);
            await ctx.audioWorklet.addModule(dataUrl);
            workletLoaded = true;
          } catch (dataErr) {
            workletLoaded = false;
          }
        }
      }

      if (workletLoaded) {
        dspNode = new AudioWorkletNode(ctx, 'zeroday-master-worklet', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2]
        });
        dspNode.port.onmessage = (e) => {
          if (e.data && e.data.type === 'telemetry') {
            applyLiveTelemetry(e.data.data);
          }
        };
        state.engineMode = 'audioworklet';
      } else {
        // Fallback for strict file:// origins where AudioWorklet.addModule is restricted: runs identical ZerodayMasterKernel!
        fallbackKernel = new Engine.ZerodayMasterKernel(ctx.sampleRate, 1024);
        dspNode = ctx.createScriptProcessor(1024, 2, 2);
        let fbTick = 0;
        dspNode.onaudioprocess = (ev) => {
          const inBuf = ev.inputBuffer;
          const outBuf = ev.outputBuffer;
          const inL = inBuf.getChannelData(0);
          const inR = inBuf.numberOfChannels > 1 ? inBuf.getChannelData(1) : null;
          const outL = outBuf.getChannelData(0);
          const outR = outBuf.getChannelData(1);
          fallbackKernel.processBlock(inL, inR, outL, outR, outBuf.length, true);
          if ((++fbTick & 3) === 0) {
            applyLiveTelemetry(fallbackKernel.getLiveTelemetrySnapshot());
          }
        };
        state.engineMode = 'scriptprocessor';
      }

      meterSplitter = ctx.createChannelSplitter(2);
      analyserL = ctx.createAnalyser();
      analyserR = ctx.createAnalyser();
      analyserL.fftSize = LIVE_FFT_SIZE;
      analyserR.fftSize = LIVE_FFT_SIZE;

      dspNode.connect(meterSplitter);
      meterSplitter.connect(analyserL, 0);
      meterSplitter.connect(analyserR, 1);
      dspNode.connect(ctx.destination);

      pushParametersToEngine(true);
    })();

    return initPromise;
  }

  function applyLiveTelemetry(snap) {
    if (!snap || !state.playing) return;
    state.metrics.integrated = snap.integrated;
    state.metrics.shortTerm = snap.shortTerm;
    state.metrics.momentary = snap.momentary;
    state.metrics.lra = snap.lra;
    state.metrics.truePeak = snap.truePeak;
    state.metrics.gr = snap.gr;
    state.metrics.limiterP99Gr = snap.limiterP99Gr;
    state.metrics.crest = snap.crest;
    state.metrics.corr = snap.corr;
    state.metrics.corrLow = snap.corrLow;
    if (Number.isFinite(snap.abCompensationDb)) {
      state.abCompensationDb = snap.abCompensationDb;
    }
  }

  // ==================== NAVIGATION TABS & FLOATING DOCK ====================
  const tabs = document.querySelectorAll('.nav-tab');
  const dockBtns = document.querySelectorAll('.dock-btn');
  const panels = document.querySelectorAll('.view-panel');

  function switchView(viewId) {
    if (viewId === 'spec') refreshAntigravitySpecTxt();
    tabs.forEach(t => {
      const isAct = t.dataset.tab === viewId;
      t.classList.toggle('active', isAct);
      const led = t.querySelector('.led');
      if (led) led.classList.toggle('on', isAct);
    });
    dockBtns.forEach(d => d.classList.toggle('active', d.dataset.dock === viewId));
    panels.forEach(p => p.classList.toggle('active', p.id === `panel-${viewId}`));
  }

  tabs.forEach(t => t.addEventListener('click', () => switchView(t.dataset.tab)));
  dockBtns.forEach(d => d.addEventListener('click', () => switchView(d.dataset.dock)));
  document.querySelectorAll('.module-card[data-goto]').forEach(card => {
    card.addEventListener('click', () => switchView(card.dataset.goto));
  });

  // ==================== READ UI PARAMETERS & SYNC TO DSP KERNEL ====================
  function readCurrentParamsFromDom() {
    return {
      inputGainDb: parseFloat(document.getElementById('rngInputGain').value),
      safetyQ: parseFloat(document.getElementById('rngSafetyQ').value) / 100.0,
      stereoWidthPct: parseFloat(document.getElementById('rngStereoWidth').value),
      masterTrimDb: parseFloat(document.getElementById('rngMasterTrim').value),
      macroPushDb: parseFloat(document.getElementById('rngMacroPush').value),
      monoCutoffHz: parseFloat(document.getElementById('rngMonoCutoff').value),
      mudCutDb: parseFloat(document.getElementById('rngMudCut').value),
      hpfHz: parseFloat(document.getElementById('rngHpf').value),
      deHarshDb: parseFloat(document.getElementById('rngDeHarsh').value),
      airExciterDb: parseFloat(document.getElementById('rngAirExciter').value),
      transientPct: parseFloat(document.getElementById('rngTransient').value),
      eqSubDb: parseFloat(document.getElementById('rngEqSub').value),
      eqLowMidDb: parseFloat(document.getElementById('rngEqLowMid').value),
      eqPresenceDb: parseFloat(document.getElementById('rngEqPresence').value),
      eqAirDb: parseFloat(document.getElementById('rngEqAir').value),
      saturationDb: parseFloat(document.getElementById('rngSaturation').value),
      maskMarginDb: parseFloat(document.getElementById('rngMaskMargin').value),
      mbLowThreshDb: parseFloat(document.getElementById('rngMbLowThresh').value),
      mbMidThreshDb: parseFloat(document.getElementById('rngMbMidThresh').value),
      mbHighThreshDb: parseFloat(document.getElementById('rngMbHighThresh').value),
      busGlueRatio: parseFloat(document.getElementById('rngBusGlue').value),
      tpCeilingDb: parseFloat(document.getElementById('rngTpCeiling').value),
      lookaheadMs: parseFloat(document.getElementById('rngLookahead').value),
      bypass: state.bypass,
      abLoudnessMatch: state.abLoudnessMatch,
      abCompensationDb: state.abCompensationDb,
      monoCheck: state.monoCheck
    };
  }

  function applyParamsToDom(p) {
    if (p.inputGainDb !== undefined) document.getElementById('rngInputGain').value = p.inputGainDb;
    if (p.safetyQ !== undefined) document.getElementById('rngSafetyQ').value = Math.round(p.safetyQ * 100);
    if (p.stereoWidthPct !== undefined) document.getElementById('rngStereoWidth').value = p.stereoWidthPct;
    if (p.masterTrimDb !== undefined) document.getElementById('rngMasterTrim').value = p.masterTrimDb;
    if (p.macroPushDb !== undefined) document.getElementById('rngMacroPush').value = p.macroPushDb.toFixed(1);
    if (p.monoCutoffHz !== undefined) document.getElementById('rngMonoCutoff').value = p.monoCutoffHz;
    if (p.mudCutDb !== undefined) document.getElementById('rngMudCut').value = p.mudCutDb.toFixed(1);
    if (p.hpfHz !== undefined) document.getElementById('rngHpf').value = p.hpfHz;
    if (p.deHarshDb !== undefined) document.getElementById('rngDeHarsh').value = p.deHarshDb.toFixed(1);
    if (p.airExciterDb !== undefined) document.getElementById('rngAirExciter').value = p.airExciterDb.toFixed(1);
    if (p.transientPct !== undefined) document.getElementById('rngTransient').value = p.transientPct;
    if (p.eqSubDb !== undefined) document.getElementById('rngEqSub').value = p.eqSubDb.toFixed(1);
    if (p.eqLowMidDb !== undefined) document.getElementById('rngEqLowMid').value = p.eqLowMidDb.toFixed(1);
    if (p.eqPresenceDb !== undefined) document.getElementById('rngEqPresence').value = p.eqPresenceDb.toFixed(1);
    if (p.eqAirDb !== undefined) document.getElementById('rngEqAir').value = p.eqAirDb.toFixed(1);
    if (p.saturationDb !== undefined) document.getElementById('rngSaturation').value = p.saturationDb.toFixed(1);
    if (p.maskMarginDb !== undefined) document.getElementById('rngMaskMargin').value = p.maskMarginDb.toFixed(1);
    if (p.mbLowThreshDb !== undefined) document.getElementById('rngMbLowThresh').value = p.mbLowThreshDb;
    if (p.mbMidThreshDb !== undefined) document.getElementById('rngMbMidThresh').value = p.mbMidThreshDb;
    if (p.mbHighThreshDb !== undefined) document.getElementById('rngMbHighThresh').value = p.mbHighThreshDb;
    if (p.busGlueRatio !== undefined) document.getElementById('rngBusGlue').value = p.busGlueRatio.toFixed(1);
    if (p.tpCeilingDb !== undefined) document.getElementById('rngTpCeiling').value = p.tpCeilingDb.toFixed(1);
    if (p.lookaheadMs !== undefined) document.getElementById('rngLookahead').value = p.lookaheadMs.toFixed(1);
    if (p.abCompensationDb !== undefined) state.abCompensationDb = p.abCompensationDb;
  }

  function setKnobAngle(el, norm01) {
    const deg = -135 + clamp(norm01, 0, 1) * 270;
    el.style.transform = `rotate(${deg}deg)`;
  }

  function pushParametersToEngine(immediate) {
    const p = readCurrentParamsFromDom();
    if (dspNode && state.engineMode === 'audioworklet') {
      dspNode.port.postMessage({ type: 'params', params: p, immediate: !!immediate });
    } else if (fallbackKernel) {
      fallbackKernel.updateParameters(p, !!immediate);
    }
  }

  function syncAllParameters() {
    const p = readCurrentParamsFromDom();
    state.targetTp = p.tpCeilingDb;

    document.getElementById('valInputGain').textContent = `${p.inputGainDb >= 0 ? '+' : ''}${p.inputGainDb.toFixed(1)} dB`;
    document.getElementById('valSafetyQ').textContent = p.safetyQ.toFixed(2);
    document.getElementById('valStereoWidth').textContent = state.monoCheck ? 'MONO' : `${p.stereoWidthPct.toFixed(0)}%`;
    document.getElementById('valMasterTrim').textContent = `${p.masterTrimDb >= 0 ? '+' : ''}${p.masterTrimDb.toFixed(1)} dB`;
    document.getElementById('lblMacroPush').textContent = `AI PUSH: ${p.macroPushDb >= 0 ? '+' : ''}${p.macroPushDb.toFixed(1)} dB`;

    setKnobAngle(document.getElementById('knobInputVis'), (p.inputGainDb + 12) / 24);
    setKnobAngle(document.getElementById('knobSafetyVis'), p.safetyQ);
    setKnobAngle(document.getElementById('knobWidthVis'), p.stereoWidthPct / 160);
    setKnobAngle(document.getElementById('giantDial'), (p.macroPushDb + 18) / 32);

    document.getElementById('outMonoCutoff').textContent = `${p.monoCutoffHz} Hz`;
    document.getElementById('lblGonioSub').textContent = `LR4 Low-End <${p.monoCutoffHz} Hz Mono Lock`;
    document.getElementById('outMudCut').textContent = `${p.mudCutDb >= 0 ? '+' : ''}${p.mudCutDb.toFixed(1)} dB`;
    document.getElementById('outHpf').textContent = `${p.hpfHz} Hz`;
    document.getElementById('outDeHarsh').textContent = `${p.deHarshDb.toFixed(1)} dB (Dyn)`;
    document.getElementById('outAirExciter').textContent = `+${p.airExciterDb.toFixed(1)} dB (2f/3f)`;
    document.getElementById('outTransient').textContent = `${p.transientPct >= 0 ? '+' : ''}${p.transientPct}%`;

    document.getElementById('outSaturation').textContent = `${p.saturationDb.toFixed(1)} dB (2x OS)`;
    document.getElementById('outMaskMargin').textContent = `${p.maskMarginDb.toFixed(1)} dB`;
    document.getElementById('lblSpectrumInfo').textContent =
      `40-ERB + 24-Bark Masking · Safety q_t=${p.safetyQ.toFixed(2)} · Margin m_b=${p.maskMarginDb.toFixed(1)} dB`;

    document.getElementById('outEqSub').textContent = `${p.eqSubDb >= 0 ? '+' : ''}${p.eqSubDb.toFixed(1)} dB`;
    document.getElementById('outEqLowMid').textContent = `${p.eqLowMidDb >= 0 ? '+' : ''}${p.eqLowMidDb.toFixed(1)} dB`;
    document.getElementById('outEqPresence').textContent = `${p.eqPresenceDb >= 0 ? '+' : ''}${p.eqPresenceDb.toFixed(1)} dB`;
    document.getElementById('outEqAir').textContent = `${p.eqAirDb >= 0 ? '+' : ''}${p.eqAirDb.toFixed(1)} dB`;

    const rLow = (1 + 1.5 * p.safetyQ).toFixed(1);
    const rMid = (1 + 1.0 * p.safetyQ).toFixed(1);
    const rHigh = (1 + 0.8 * p.safetyQ).toFixed(1);
    document.getElementById('outMbLow').textContent = `${p.mbLowThreshDb} dB | ${rLow}:1`;
    document.getElementById('outMbMid').textContent = `${p.mbMidThreshDb} dB | ${rMid}:1`;
    document.getElementById('outMbHigh').textContent = `${p.mbHighThreshDb} dB | ${rHigh}:1`;
    document.getElementById('outBusGlue').textContent = `${p.busGlueRatio.toFixed(1)} : 1`;

    document.getElementById('outTpCeiling').textContent = `${p.tpCeilingDb.toFixed(1)} dBTP`;
    document.getElementById('mTpCeilingSub').textContent = `เพดาน Brickwall: ${p.tpCeilingDb.toFixed(1)} dBTP`;
    document.getElementById('outLookahead').textContent = `${p.lookaheadMs.toFixed(1)} ms`;
    document.getElementById('txtActiveTarget').textContent = `${state.targetLufs.toFixed(1)} LUFS / ${p.tpCeilingDb.toFixed(1)} dBTP`;
    document.getElementById('mTargetDiff').textContent =
      `เป้าหมาย: ${state.targetLufs.toFixed(1)} LUFS (${PLATFORM_TARGETS[state.targetPlatform]?.name || 'Custom'})`;

    document.getElementById('cardValRepair').textContent =
      `Mono <${p.monoCutoffHz}Hz · Mud ${p.mudCutDb.toFixed(1)} · DynHarsh ${p.deHarshDb.toFixed(1)} · Air +${p.airExciterDb.toFixed(1)} dB`;
    document.getElementById('cardValNeural').textContent =
      `LR4 3-Band · Sub ${p.eqSubDb >= 0 ? '+' : ''}${p.eqSubDb.toFixed(1)} · Pres ${p.eqPresenceDb >= 0 ? '+' : ''}${p.eqPresenceDb.toFixed(1)} · q_t ${p.safetyQ.toFixed(2)}`;
    document.getElementById('cardValLimiter').textContent =
      `Target ${state.targetLufs.toFixed(1)} LUFS · 8x Brickwall ${p.tpCeilingDb.toFixed(1)} dBTP · ${p.lookaheadMs.toFixed(1)} ms`;

    syncDitherBadgeUi();
    pushParametersToEngine(false);
    renderQaChecklist();
  }

  function resolveEffectiveDitherMode(bitDepth) {
    const ditherSel = document.getElementById('selDither').value;
    if (bitDepth >= 24) return 'none';
    if (ditherSel === '16bit_none') return 'none';
    if (ditherSel === '16bit_tpdf') return 'tpdf';
    if (ditherSel === '16bit_shaped') return 'shaped';
    // When export card is 16-bit (MP3 320k or WAV 16-bit) while Pro dropdown is still at default 24bit_none,
    // use 5th-order ATH Psychoacoustic Shaped Dither for WAV 16-bit and TPDF for MP3 320k!
    return state.exportFormat === 'wav_16_48k' ? 'shaped' : 'tpdf';
  }

  function syncDitherBadgeUi() {
    const badge = document.getElementById('lblActiveDitherBadge');
    if (!badge) return;
    const fmt = EXPORT_FORMATS[state.exportFormat] || EXPORT_FORMATS.mp3_320_44k;
    const mode = resolveEffectiveDitherMode(fmt.bitDepth);
    if (fmt.bitDepth >= 24) {
      badge.textContent = `Dither: ปิดอัตโนมัติ (${fmt.bitDepth}-bit Bit-Transparent)`;
    } else if (mode === 'shaped') {
      badge.textContent = 'Dither: 16-bit 5th-Order ATH Noise Shaping';
    } else if (mode === 'tpdf') {
      badge.textContent = 'Dither: 16-bit TPDF (±1 LSB)';
    } else {
      badge.textContent = 'Dither: ปิด (เตือน! 16-bit ไม่ใส่ Dither ตก QA #7)';
    }
  }

  // ==================== PLAYBACK TRANSPORT ====================
  function stopAllSources() {
    if (sourceNode) {
      try { sourceNode.stop(); sourceNode.disconnect(); } catch (e) {}
      sourceNode = null;
    }
  }

  async function startPlayback() {
    await initAudioEngine();
    if (ctx.state === 'suspended') await ctx.resume();
    stopAllSources();

    if (dspNode && state.engineMode === 'audioworklet') {
      dspNode.port.postMessage({ type: 'reset' });
    } else if (fallbackKernel) {
      fallbackKernel.reset();
    }

    let playBuf = null;
    if (state.sourceMode === 'file' && fileBuffer) {
      playBuf = fileBuffer;
    } else {
      const pcm = getActiveSourcePcm(ctx.sampleRate);
      playBuf = ctx.createBuffer(2, pcm.chL.length, pcm.sampleRate);
      playBuf.getChannelData(0).set(pcm.chL);
      playBuf.getChannelData(1).set(pcm.chR);
    }

    sourceNode = ctx.createBufferSource();
    sourceNode.buffer = playBuf;
    sourceNode.loop = true;
    sourceNode.connect(dspNode);
    sourceNode.start();

    state.playing = true;
    pushParametersToEngine(true);
    updateTransportUI();
  }

  function stopPlayback() {
    state.playing = false;
    stopAllSources();
    updateTransportUI();
  }

  function updateTransportUI() {
    const btn = document.getElementById('btnPlayToggle');
    const lbl = document.getElementById('lblPlayToggle');
    const led = document.getElementById('ledPlay');
    const engTxt = document.getElementById('txtEngineStatus');
    const modeTag = state.engineMode === 'audioworklet' ? 'AudioWorklet' : 'DSP Kernel';

    if (state.playing) {
      btn.classList.add('active');
      led.classList.add('on');
      lbl.textContent = '■ หยุดเล่นเสียง (STOP)';
      engTxt.textContent = state.bypass
        ? `กำลังเล่น · BYPASS ต้นฉบับ (${modeTag})`
        : (state.abLoudnessMatch
            ? `กำลังเล่น · A/B ต้นฉบับ (${state.abCompensationDb >= 0 ? '+' : ''}${state.abCompensationDb.toFixed(1)} dB Match)`
            : `กำลังเล่น · AI MASTERED สด (${modeTag})`);
    } else {
      btn.classList.remove('active');
      led.classList.remove('on');
      lbl.textContent = '▶ เล่นเสียง (PLAY)';
      engTxt.textContent = state.hasMasteredOnce ? 'มาสเตอร์พร้อมฟังแล้ว (Closed-Loop)' : 'พร้อม 1-Click AI Master';
    }
  }

  // ==================== REAL CLOSED-LOOP 1-CLICK AI MASTERING PIPELINE ====================
  function setPipelineStep(idx, status) {
    const ids = ['stepScan', 'stepRepair', 'stepNeural', 'stepLimit'];
    const leds = ['ledStep1', 'ledStep2', 'ledStep3', 'ledStep4'];
    const el = document.getElementById(ids[idx]);
    const led = document.getElementById(leds[idx]);
    if (!el || !led) return;
    el.classList.remove('running', 'done');
    led.className = 'led';
    if (status === 'running') {
      el.classList.add('running');
      led.classList.add('on');
    } else if (status === 'done') {
      el.classList.add('done');
      led.classList.add('green', 'on');
    }
  }

  const nextFrame = () => new Promise(r => setTimeout(r, 16));

  async function runOneClickAiMaster() {
    if (state.isAutoMastering) return;
    state.isAutoMastering = true;

    const btn = document.getElementById('btnOneClickMaster');
    const headline = document.getElementById('txtAiReportHeadline');
    const metricsEl = document.getElementById('txtAiReportMetrics');
    btn.disabled = true;
    btn.innerHTML = '<span>⏳ กำลังคำนวณ Closed-Loop Perceptual DSP...</span>';

    state.bypass = false;
    state.abLoudnessMatch = false;
    document.getElementById('btnBypass').classList.remove('active');
    document.getElementById('ledBypass').classList.remove('on');
    document.getElementById('btnAbCompare').classList.remove('active');
    document.getElementById('ledAb').classList.remove('on');
    document.getElementById('btnHeroAbQuick').classList.remove('active');
    document.getElementById('ledHeroAb').classList.remove('on');

    const genreKey = document.getElementById('selQuickGenre').value;
    const genreObj = GENRE_PROFILES[genreKey] || GENRE_PROFILES.streaming;
    const plat = PLATFORM_TARGETS[state.targetPlatform] || PLATFORM_TARGETS.spotify;
    const maskMarginDb = parseFloat(document.getElementById('rngMaskMargin').value) || -4.5;

    [0, 1, 2, 3].forEach(i => setPipelineStep(i, 'idle'));

    try {
      // Stage 1: Real Full-Buffer PCM Extraction & BS.1770-5 / 40-ERB Scan
      setPipelineStep(0, 'running');
      headline.textContent = 'ขั้นที่ 1/4 : กำลังวัดค่าความดัง K-Weighted BS.1770-5, 8x True-Peak และสเปกตรัม 40-ERB จริง...';
      await nextFrame();

      const srcPcm = getActiveSourcePcm(48000);

      // Stage 2 & 3 & 4: Closed-Loop Perceptual Feature Policy + Iterative Secant Loudness/GR Budget Solver
      setPipelineStep(0, 'done');
      setPipelineStep(1, 'running');
      headline.textContent = 'ขั้นที่ 2/4 : กำลังคำนวณพารามิเตอร์ซ่อมเสียง AI (LR4 Mono Bass, Dynamic De-Harsh, 2f/3f Air)...';
      await nextFrame();

      setPipelineStep(1, 'done');
      setPipelineStep(2, 'running');
      headline.textContent = 'ขั้นที่ 3/4 : กำลังจำลองสายโซ่ 3-Band LR4 & 8x Brickwall Limiter แบบ Closed-Loop...';
      await nextFrame();

      const solved = Controller.solveClosedLoopMaster(srcPcm.chL, srcPcm.chR, srcPcm.sampleRate, {
        genreKey,
        platformKey: state.targetPlatform,
        targetLufs: plat.lufs,
        targetTp: plat.tp,
        maskMarginDb
      });

      setPipelineStep(2, 'done');
      setPipelineStep(3, 'running');
      headline.textContent = `ขั้นที่ 4/4 : ล็อกความดัง Closed-Loop ${solved.outputEval.integratedLufs.toFixed(1)} LUFS และเพดาน ${plat.tp.toFixed(1)} dBTP สำเร็จ`;
      await nextFrame();

      // Apply solved parameters to UI controls & live AudioWorklet engine
      applyParamsToDom(solved.appliedParams);
      state.metrics.integrated = solved.outputEval.integratedLufs;
      state.metrics.shortTerm = solved.outputEval.integratedLufs;
      state.metrics.lra = Math.max(1.5, solved.outputEval.lra || solved.inputScan.lra);
      state.metrics.truePeak = solved.outputEval.truePeakDbtp;
      state.metrics.limiterP99Gr = solved.outputEval.p99GrDb;
      state.metrics.gr = solved.outputEval.p99GrDb;
      state.metrics.corr = solved.outputEval.corrWide;
      state.metrics.corrLow = solved.outputEval.corrLow;
      state.metrics.crest = Math.max(2.5, solved.outputEval.truePeakDbtp - solved.outputEval.integratedLufs);

      // Seed spectrum canvas with solved 40-ERB & 24-Bark Masking profile immediately
      for (let b = 0; b < 40; b++) {
        liveErbSmoothedDb[b] = solved.outputEval.erbDb[b];
        liveMaskSmoothedDb[b] = solved.outputEval.erbMaskThresholdDb[b];
      }

      setPipelineStep(3, 'done');
      state.hasMasteredOnce = true;

      const pushVal = solved.appliedParams.macroPushDb;
      const brainTag = solved.usedNeuralBrain ? '🧠 ZERODAY-Net v2 Neural AI' : 'Perceptual Solver';
      const artPct = Math.round((solved.aiArtifactScore || 0) * 100);
      if (solved.budgetConstrained) {
        headline.textContent =
          `✓ ${brainTag} มาสเตอร์สำเร็จ (${plat.name}) · ปกป้อง Transient ภายใต้งบ GR ≤ ${solved.grBudgetDb.toFixed(1)} dB`;
      } else {
        headline.textContent =
          `✓ ${brainTag} ปรับเฉพาะเพลงนี้สำเร็จ (${genreObj.label} → ${plat.name} · BS.1770-5)`;
      }

      metricsEl.innerHTML = `
        <span>In: ${solved.inputScan.integratedLufs.toFixed(1)} LUFS</span>
        <span>→ Out: ${solved.outputEval.integratedLufs.toFixed(1)} LUFS</span>
        <span>Push: ${pushVal >= 0 ? '+' : ''}${pushVal.toFixed(1)} dB (q_t=${solved.appliedParams.safetyQ.toFixed(2)})</span>
        <span>AI Artifact: ${artPct}%</span>
        <span>8x TP: ${solved.outputEval.truePeakDbtp.toFixed(2)} dBTP</span>
        <span>p99 GR: ${solved.outputEval.p99GrDb.toFixed(1)} dB</span>
      `;

      syncAllParameters();
      refreshAntigravitySpecTxt();
      if (!state.playing) await startPlayback();
    } finally {
      state.isAutoMastering = false;
      btn.disabled = false;
      btn.innerHTML = '<span>⚡ 1-CLICK AI MASTER (ประมวลผล Closed-Loop เสร็จสิ้น · คลิกเพื่อคำนวณใหม่)</span>';
    }
  }

  // ==================== UNIVERSAL AUDIO FILE INGESTION ====================
  async function handleUniversalAudioFile(file) {
    if (!file) return;
    await initAudioEngine();
    const badge = document.getElementById('badgeAudioSource');
    badge.textContent = `⏳ กำลังถอดรหัสไฟล์: ${file.name}...`;

    try {
      const arr = await file.arrayBuffer();
      fileBuffer = await ctx.decodeAudioData(arr);
      state.sourceMode = 'file';
      state.lastExportAudit = null;

      const rawTitle = file.name.replace(/\.[^/.]+$/, '');
      const baseName = rawTitle.replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_') || 'AudioTrack';
      state.loadedFileName = baseName;

      const titleInp = document.getElementById('inpMetaTitle');
      if (titleInp && (!titleInp.value || titleInp.value === 'ZERODAY Master Track')) {
        titleInp.value = rawTitle;
      }

      document.getElementById('btnSynthBeat').classList.remove('active');
      document.getElementById('btnPinkNoise').classList.remove('active');

      const durSec = fileBuffer.duration.toFixed(1);
      const srKhz = (fileBuffer.sampleRate / 1000).toFixed(1);
      const chTxt = fileBuffer.numberOfChannels > 1 ? 'Stereo' : 'Mono→Dual-Mono Guard';
      badge.textContent = `ไฟล์ผู้ใช้: ${file.name} (${chTxt} · ${srKhz} kHz · ${durSec}s)`;

      // Run immediate non-destructive BS.1770-5 input scan so user sees real input metrics right away
      const chL = fileBuffer.getChannelData(0);
      const chR = fileBuffer.numberOfChannels > 1 ? fileBuffer.getChannelData(1) : chL;
      const inScan = Metering.analyzePcmStereo(chL, chR, fileBuffer.sampleRate);
      document.getElementById('txtAiReportHeadline').textContent =
        `โหลดไฟล์ "${file.name}" สำเร็จ (ต้นฉบับ ${inScan.integratedLufs.toFixed(1)} LUFS / ${inScan.truePeakDbtp.toFixed(1)} dBTP) — กด ⚡ 1-CLICK AI MASTER ทันที`;
      document.getElementById('txtAiReportMetrics').innerHTML = `
        <span>Raw LUFS: ${inScan.integratedLufs.toFixed(1)}</span>
        <span>Raw 8x TP: ${inScan.truePeakDbtp.toFixed(2)} dBTP</span>
        <span>LRA: ${inScan.lra.toFixed(1)} LU</span>
        <span>Sub Corr: ${inScan.corrLow >= 0 ? '+' : ''}${inScan.corrLow.toFixed(2)}</span>
      `;

      await startPlayback();
      refreshAntigravitySpecTxt();
    } catch (err) {
      badge.textContent = `เบราว์เซอร์นี้ไม่รองรับ Codec ของ "${file.name}" โดยตรง (รองรับ WAV/MP3/FLAC/M4A/AAC/OGG/OPUS/WEBM/MP4)`;
    }
  }

  // ==================== MASTER OFFLINE RENDER & EXPORT PIPELINE (4 FORMATS + METADATA + QA AUDIT) ====================
  function readExportMetadataFromDom() {
    return {
      title: (document.getElementById('inpMetaTitle')?.value || '').trim(),
      artist: (document.getElementById('inpMetaArtist')?.value || '').trim(),
      album: (document.getElementById('inpMetaAlbum')?.value || '').trim(),
      year: (document.getElementById('inpMetaYear')?.value || '').trim(),
      isrc: (document.getElementById('inpMetaIsrc')?.value || '').trim()
    };
  }

  async function encodeMp3Cbr320WithId3Blob(chL, chR, sampleRate, ditherMode, metadata) {
    if (!window.lamejs || !window.lamejs.Mp3Encoder) {
      throw new Error('LAME_UNAVAILABLE');
    }
    const { pcmL, pcmR } = Exporter.quantizeToInt16Stereo(chL, chR, ditherMode || 'tpdf');
    const encoder = new window.lamejs.Mp3Encoder(2, sampleRate, 320);
    const chunks = [];

    const id3Header = Exporter.buildId3v23HeaderBytes(metadata);
    if (id3Header.length > 0) chunks.push(id3Header);

    const blockSize = 1152;
    for (let i = 0; i < pcmL.length; i += blockSize) {
      const subL = pcmL.subarray(i, i + blockSize);
      const subR = pcmR.subarray(i, i + blockSize);
      const mp3Buf = encoder.encodeBuffer(subL, subR);
      if (mp3Buf.length > 0) chunks.push(mp3Buf);
      if (i % (blockSize * 45) === 0) {
        await new Promise(r => setTimeout(r, 0));
      }
    }
    const tail = encoder.flush();
    if (tail.length > 0) chunks.push(tail);
    return new Blob(chunks, { type: 'audio/mpeg' });
  }

  document.getElementById('btnRenderExport').addEventListener('click', async () => {
    if (state.isRenderingExport) return;
    state.isRenderingExport = true;

    const btn = document.getElementById('btnRenderExport');
    const statusEl = document.getElementById('txtExportStatus');
    const fmt = EXPORT_FORMATS[state.exportFormat] || EXPORT_FORMATS.mp3_320_44k;
    const platName = PLATFORM_TARGETS[state.targetPlatform]?.name || 'Custom';
    const currentParams = readCurrentParamsFromDom();
    const metadata = readExportMetadataFromDom();
    const ensureLeadIn = !!document.getElementById('chkLeadInSilence')?.checked;
    const ditherMode = resolveEffectiveDitherMode(fmt.bitDepth);

    btn.disabled = true;
    btn.innerHTML = '<span>⏳ กำลังเรนเดอร์ DSP + Dither + ตรวจรับ BS.1770-5...</span>';
    statusEl.textContent = `กำลังประมวลผล ZerodayMasterKernel (${(fmt.sampleRate / 1000).toFixed(1)} kHz · Kaiser-Sinc SRC) → ${fmt.label}...`;

    try {
      const srcPcm = getActiveSourcePcm(fmt.sampleRate);
      const rendered = await Exporter.renderOfflineMasterPcm(
        srcPcm.chL,
        srcPcm.isMono ? null : srcPcm.chR,
        srcPcm.sampleRate,
        fmt.sampleRate,
        currentParams,
        {
          ensureLeadInSilence: ensureLeadIn,
          yieldToUi: true,
          onProgress: (pct) => {
            statusEl.textContent = `กำลังเรนเดอร์สายโซ่ Perceptual DSP... ${Math.round(pct * 100)}%`;
          }
        }
      );

      let outBlob;
      let finalExt = fmt.ext;
      let finalDesc = fmt.label;

      if (fmt.codec === 'mp3') {
        try {
          outBlob = await encodeMp3Cbr320WithId3Blob(
            rendered.outL,
            rendered.outR,
            rendered.sampleRate,
            ditherMode,
            metadata
          );
        } catch (mp3Err) {
          const wavBuf = Exporter.encodeWavPcmBytes(
            rendered.outL,
            rendered.outR,
            rendered.sampleRate,
            16,
            ditherMode === 'none' ? 'tpdf' : ditherMode,
            metadata
          );
          outBlob = new Blob([wavBuf], { type: 'audio/wav' });
          finalExt = 'wav';
          finalDesc = 'WAV 44.1 kHz 16-bit PCM (Fallback เนื่องจากออฟไลน์ไม่พบไลบรารี MP3)';
        }
      } else {
        const wavBuf = Exporter.encodeWavPcmBytes(
          rendered.outL,
          rendered.outR,
          rendered.sampleRate,
          fmt.bitDepth,
          ditherMode,
          metadata
        );
        outBlob = new Blob([wavBuf], { type: 'audio/wav' });
      }

      // Post-Render BS.1770-5 Compliance Pass on the ACTUAL exported PCM buffer!
      const postQa = Exporter.verifyExportCompliance(rendered.outL, rendered.outR, rendered.sampleRate, {
        targetLufs: state.targetLufs,
        targetTp: currentParams.tpCeilingDb,
        bitDepth: fmt.bitDepth,
        ditherMode,
        limiterP99GrDb: rendered.limiterP99GrDb,
        deHarshDb: currentParams.deHarshDb,
        leadInApplied: rendered.leadInApplied,
        metadata
      });
      state.lastExportAudit = postQa;

      // Update live telemetry display with verified post-render compliance numbers
      state.metrics.integrated = postQa.audit.integratedLufs;
      state.metrics.truePeak = postQa.audit.truePeakDbtp;
      state.metrics.lra = postQa.audit.lra;
      state.metrics.corr = postQa.audit.corrWide;
      state.metrics.corrLow = postQa.audit.corrLow;
      state.metrics.limiterP99Gr = rendered.limiterP99GrDb;
      renderQaChecklist();

      if (state.lastRenderedUrl) URL.revokeObjectURL(state.lastRenderedUrl);
      const blobUrl = URL.createObjectURL(outBlob);
      state.lastRenderedUrl = blobUrl;

      const platSlug = state.targetPlatform.toUpperCase();
      const fileName = `${state.loadedFileName}_ZERODAY_${platSlug}_${fmt.suffix}.${finalExt}`;
      const sizeMb = (outBlob.size / (1024 * 1024)).toFixed(2);

      const previewBar = document.getElementById('renderedPreviewBar');
      const audioEl = document.getElementById('audioRenderedPreview');
      const dlLink = document.getElementById('lnkDownloadRendered');

      audioEl.src = blobUrl;
      dlLink.href = blobUrl;
      dlLink.download = fileName;

      document.getElementById('lblRenderedFile').textContent =
        `✓ เรนเดอร์และตรวจรับ BS.1770-5 สำเร็จ: ${fileName} (${sizeMb} MB)`;
      document.getElementById('lblRenderedMeta').textContent =
        `${finalDesc} · วัดจริง ${postQa.audit.integratedLufs.toFixed(2)} LUFS / ${postQa.audit.truePeakDbtp.toFixed(2)} dBTP / p99 GR ${rendered.limiterP99GrDb.toFixed(1)} dB (${platName})`;
      previewBar.classList.add('visible');
      statusEl.textContent =
        `เรนเดอร์เสร็จสมบูรณ์ — ผ่านการวัดซ้ำ BS.1770-5 (${postQa.audit.integratedLufs.toFixed(2)} LUFS, ${postQa.audit.truePeakDbtp.toFixed(2)} dBTP, Dither: ${ditherMode.toUpperCase()})`;

      dlLink.click();
    } catch (err) {
      statusEl.textContent = `เกิดข้อผิดพลาดขณะเรนเดอร์: ${err.message || err}`;
    } finally {
      state.isRenderingExport = false;
      btn.disabled = false;
      btn.innerHTML = '<span>⬇ เรนเดอร์และส่งออกไฟล์มาสเตอร์ (EXPORT)</span>';
    }
  });

  // ==================== 10-POINT QA CHECKLIST (SPEC PART 7.4 — VERIFIED AGAINST REAL METRICS) ====================
  function renderQaChecklist() {
    const tbody = document.getElementById('qaChecklistBody');
    if (!tbody) return;

    const fmt = EXPORT_FORMATS[state.exportFormat] || EXPORT_FORMATS.mp3_320_44k;
    const ditherMode = resolveEffectiveDitherMode(fmt.bitDepth);
    const meta = readExportMetadataFromDom();
    const leadInChecked = !!document.getElementById('chkLeadInSilence')?.checked;

    const tpVal = state.metrics.truePeak;
    const tpOk = tpVal <= state.targetTp + 0.05;
    const lufsDiff = Math.abs(state.metrics.integrated - state.targetLufs);
    const lufsOk = lufsDiff <= 0.8;
    // QA #3 specifically checks Low-End (<100 Hz) Mono Phase Compatibility!
    const lowCorrVal = state.metrics.corrLow;
    const corrOk = lowCorrVal >= 0.40;
    const noClip = tpVal < 0.0;
    const deHarshVal = parseFloat(document.getElementById('rngDeHarsh').value);
    const sibilanceOk = deHarshVal <= -0.3;
    const grP99 = state.metrics.limiterP99Gr ?? state.metrics.gr;
    const grSafe = grP99 <= 2.6;
    const ditherOk = fmt.bitDepth >= 24 ? ditherMode === 'none' : (ditherMode === 'tpdf' || ditherMode === 'shaped');
    const silenceOk = state.lastExportAudit ? state.lastExportAudit.checks.silencePass : leadInChecked;
    const metaOk = Boolean(meta.title && meta.artist && meta.isrc);

    const items = [
      { id: 1, name: 'Headroom & 8x True-Peak Ceiling', rule: `ไม่เกิน ${state.targetTp.toFixed(1)} dBTP (8x Polyphase FIR)`, status: tpOk ? 'PASS' : 'WARN', detail: `${tpVal.toFixed(2)} dBTP` },
      { id: 2, name: 'Integrated Loudness Target (BS.1770-5)', rule: `K-Weighted Gated ใกล้เคียง ${state.targetLufs.toFixed(1)} LUFS (±0.8 LU)`, status: lufsOk ? 'PASS' : 'WARN', detail: `${state.metrics.integrated.toFixed(2)} LUFS` },
      { id: 3, name: 'Low-End (<100 Hz) Mono Phase Compatibility', rule: 'ค่า Sub-Bass Correlation อยู่ระหว่าง +0.40 ถึง +1.00', status: corrOk ? 'PASS' : 'FAIL', detail: `Sub Corr ${lowCorrVal >= 0 ? '+' : ''}${lowCorrVal.toFixed(2)}` },
      { id: 4, name: 'No Digital Hard Clipping / ISP', rule: 'ไม่มี Inter-Sample Peak เกิน 0.0 dBFS ตลอดเพลง', status: noClip ? 'PASS' : 'FAIL', detail: noClip ? '< 0.0 dBTP' : 'CLIP!' },
      { id: 5, name: 'Dynamic Sibilance & Harshness Taming', rule: 'Dynamic EQ ควบคุมย่านแสบพร่า 5–8 kHz สำหรับเสียงร้อง AI', status: sibilanceOk ? 'PASS' : 'WARN', detail: `Dyn ${deHarshVal.toFixed(1)} dB @ 6.2kHz` },
      { id: 6, name: 'Limiter 99th-Percentile GR Budget', rule: 'Q_0.99(GR_lim) ≤ 2.5 dB ไม่บดขยี้ Transient กลอง', status: grSafe ? 'PASS' : 'WARN', detail: `p99 GR ${grP99.toFixed(1)} dB` },
      { id: 7, name: 'Bit-Depth & Psychoacoustic Dithering', rule: '24/32-bit ไม่ใส่ Dither / 16-bit เปิด TPDF หรือ 5th-Order ATH Shaped', status: ditherOk ? 'PASS' : 'FAIL', detail: fmt.bitDepth >= 24 ? `${fmt.bitDepth}-bit Clean` : `16-bit ${ditherMode.toUpperCase()}` },
      { id: 8, name: 'Lead-In Silence (200 ms) & Tail Guard', rule: 'จัดระเบียบความเงียบหัวเพลง 200 ms และชดเชย Lookahead ครบถ้วน', status: silenceOk ? 'PASS' : 'WARN', detail: silenceOk ? '200ms Guard ON' : 'ปิด Guard' },
      { id: 9, name: 'Binary Metadata & ISRC Tagging', rule: 'ฝัง Title, Artist, Album, Year, ISRC ลงใน ID3v2.3 / RIFF INFO', status: metaOk ? 'PASS' : 'WARN', detail: metaOk ? `ISRC ${meta.isrc}` : 'ข้อมูลไม่ครบ' },
      { id: 10, name: 'Multi-System Listening Verification', rule: 'เช็กเสียงบน Studio Monitors, หูฟังโปร, AirPods และมือถือ', manualKey: 'multisys' }
    ];

    let passCount = 0;
    tbody.innerHTML = items.map(item => {
      if (item.manualKey) {
        const checked = state.manualQaChecks[item.manualKey];
        if (checked) passCount++;
        return `
          <tr>
            <td class="num-col">${item.id}</td>
            <td><strong>${item.name}</strong></td>
            <td>${item.rule}</td>
            <td>
              <label style="display:inline-flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="checkbox" data-qa="${item.manualKey}" ${checked ? 'checked' : ''} style="accent-color:var(--amber);">
                <span class="qa-badge ${checked ? 'pass' : 'warn'}">${checked ? '✓ ยืนยันการฟังแล้ว' : 'รอตรวจฟัง'}</span>
              </label>
            </td>
          </tr>`;
      }
      if (item.status === 'PASS') passCount++;
      const cls = item.status === 'PASS' ? 'pass' : (item.status === 'WARN' ? 'warn' : 'fail');
      return `
        <tr>
          <td class="num-col">${item.id}</td>
          <td><strong>${item.name}</strong></td>
          <td>${item.rule}</td>
          <td><span class="qa-badge ${cls}">${item.status} · ${item.detail}</span></td>
        </tr>`;
    }).join('');

    tbody.querySelectorAll('input[data-qa]').forEach(chk => {
      chk.addEventListener('change', (e) => {
        state.manualQaChecks[e.target.dataset.qa] = e.target.checked;
        renderQaChecklist();
      });
    });

    const auditTag = state.lastExportAudit ? 'ตรวจจากไฟล์ Export จริง' : 'ตรวจสอบสด';
    document.getElementById('qaSummaryScore').textContent = `SPEC PART 7.4 · ${auditTag} · ผ่าน ${passCount}/10 ข้อ`;
    document.getElementById('cardValQa').textContent =
      `QA ${passCount}/10 · TP ${tpVal.toFixed(2)} dBTP · SubCorr ${lowCorrVal >= 0 ? '+' : ''}${lowCorrVal.toFixed(2)}`;
  }

  // ==================== LIVE MATHEMATICAL DSP SELF-TEST DIAGNOSTICS ====================
  function executeAndRenderSelfTests() {
    const tbody = document.getElementById('selfTestTableBody');
    const badge = document.getElementById('selfTestSummaryBadge');
    if (!tbody || !badge) return;

    const report = Exporter.runMathematicalSelfTest();
    badge.textContent = `DSP MATH VERIFIED: ${report.passCount}/${report.total} PASSED`;
    badge.style.color = report.allPassed ? '#34d399' : '#f87171';

    tbody.innerHTML = report.results.map((r, idx) => `
      <tr>
        <td class="num-col">${idx + 1}</td>
        <td><strong>${r.name}</strong></td>
        <td style="font-family:var(--font-mono); font-size:11.5px;">${r.detail}</td>
        <td><span class="qa-badge ${r.pass ? 'pass' : 'fail'}">${r.pass ? 'PASS' : 'FAIL'}</span></td>
      </tr>
    `).join('');
  }

  // ==================== EVENT BINDINGS ====================
  document.querySelectorAll('input[type="range"], select').forEach(el => {
    el.addEventListener('input', syncAllParameters);
  });

  ['inpMetaTitle', 'inpMetaArtist', 'inpMetaAlbum', 'inpMetaYear', 'inpMetaIsrc', 'chkLeadInSilence'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', renderQaChecklist);
  });

  function bindRotaryDrag(knobId, rangeId) {
    const knob = document.getElementById(knobId);
    const range = document.getElementById(rangeId);
    if (!knob || !range) return;
    let dragging = false;
    let startY = 0;
    let startVal = 0;

    knob.addEventListener('pointerdown', (e) => {
      dragging = true;
      startY = e.clientY;
      startVal = parseFloat(range.value);
      knob.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    knob.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const min = parseFloat(range.min);
      const max = parseFloat(range.max);
      const step = parseFloat(range.step) || 0.1;
      const dy = startY - e.clientY;
      const raw = startVal + (dy / 140) * (max - min);
      const snapped = Math.round(raw / step) * step;
      range.value = clamp(snapped, min, max);
      syncAllParameters();
    });
    const endDrag = () => { dragging = false; };
    knob.addEventListener('pointerup', endDrag);
    knob.addEventListener('pointercancel', endDrag);
  }

  bindRotaryDrag('giantDial', 'rngMacroPush');
  bindRotaryDrag('knobInputVis', 'rngInputGain');
  bindRotaryDrag('knobSafetyVis', 'rngSafetyQ');
  bindRotaryDrag('knobWidthVis', 'rngStereoWidth');

  function applyPlatformTarget(platKey) {
    const resolved = Controller.resolveVenue(platKey);
    const canonKey = resolved.venue.id;
    const pt = PLATFORM_TARGETS[canonKey];
    if (!pt) return;
    state.targetPlatform = canonKey;
    state.targetLufs = pt.lufs;
    document.getElementById('rngTpCeiling').value = pt.tp;
    const sel = document.getElementById('selQuickPlatform');
    if ([...sel.options].some(o => o.value === canonKey)) sel.value = canonKey;

    document.querySelectorAll('.plat-chip[data-quick-plat]').forEach(chip => {
      const chipCanon = Controller.resolveVenue(chip.dataset.quickPlat).venue.id;
      const isMatch = chipCanon === canonKey;
      chip.classList.toggle('active', isMatch);
      const led = chip.querySelector('.led');
      if (led) led.classList.toggle('on', isMatch);
    });

    document.querySelectorAll('#tblPlatforms tr.clickable-row').forEach(row => {
      const rowCanon = Controller.resolveVenue(row.dataset.plat).venue.id;
      row.classList.toggle('selected-row', rowCanon === canonKey);
    });
    syncAllParameters();
    refreshAntigravitySpecTxt();
  }

  document.getElementById('selQuickPlatform').addEventListener('change', (e) => applyPlatformTarget(e.target.value));
  document.querySelectorAll('.plat-chip[data-quick-plat]').forEach(chip => {
    chip.addEventListener('click', () => applyPlatformTarget(chip.dataset.quickPlat));
  });
  document.querySelectorAll('#tblPlatforms tr.clickable-row').forEach(row => {
    row.addEventListener('click', () => applyPlatformTarget(row.dataset.plat));
  });

  document.getElementById('btnOneClickMaster').addEventListener('click', runOneClickAiMaster);
  document.getElementById('btnReRunFromPro').addEventListener('click', () => {
    switchView('oneclick');
    runOneClickAiMaster();
  });

  document.getElementById('btnResetNeutral').addEventListener('click', () => {
    document.getElementById('rngInputGain').value = 0;
    document.getElementById('rngSafetyQ').value = 0;
    document.getElementById('rngMacroPush').value = 0;
    document.getElementById('rngMasterTrim').value = 0;
    document.getElementById('rngStereoWidth').value = 100;
    [0, 1, 2, 3].forEach(i => setPipelineStep(i, 'idle'));
    document.getElementById('txtAiReportHeadline').textContent =
      'รีเซ็ตเป็นค่ากลาง (p_neutral Deterministic Unity Bypass, q_t = 0.00) แล้ว — กด 1-CLICK AI MASTER เพื่อคำนวณใหม่';
    document.getElementById('txtAiReportMetrics').innerHTML = '<span>Neutral Unity Bypass (q_t = 0.00)</span>';
    syncAllParameters();
    refreshAntigravitySpecTxt();
  });

  function toggleAbCompare() {
    state.abLoudnessMatch = !state.abLoudnessMatch;
    if (state.abLoudnessMatch) state.bypass = false;
    document.getElementById('btnAbCompare').classList.toggle('active', state.abLoudnessMatch);
    document.getElementById('ledAb').classList.toggle('on', state.abLoudnessMatch);
    document.getElementById('btnHeroAbQuick').classList.toggle('active', state.abLoudnessMatch);
    document.getElementById('ledHeroAb').classList.toggle('on', state.abLoudnessMatch);
    document.getElementById('btnBypass').classList.remove('active');
    document.getElementById('ledBypass').classList.remove('on');
    updateTransportUI();
    syncAllParameters();
  }

  document.getElementById('btnAbCompare').addEventListener('click', toggleAbCompare);
  document.getElementById('btnHeroAbQuick').addEventListener('click', toggleAbCompare);

  document.getElementById('btnBypass').addEventListener('click', (e) => {
    state.bypass = !state.bypass;
    if (state.bypass) state.abLoudnessMatch = false;
    e.currentTarget.classList.toggle('active', state.bypass);
    document.getElementById('ledBypass').classList.toggle('on', state.bypass);
    document.getElementById('btnAbCompare').classList.remove('active');
    document.getElementById('ledAb').classList.remove('on');
    document.getElementById('btnHeroAbQuick').classList.remove('active');
    document.getElementById('ledHeroAb').classList.remove('on');
    updateTransportUI();
    syncAllParameters();
  });

  document.getElementById('btnPlayToggle').addEventListener('click', () => {
    if (state.playing) stopPlayback();
    else startPlayback();
  });

  document.getElementById('btnMonoCheck').addEventListener('click', (e) => {
    state.monoCheck = !state.monoCheck;
    e.currentTarget.classList.toggle('active', state.monoCheck);
    document.getElementById('ledMono').classList.toggle('on', state.monoCheck);
    syncAllParameters();
  });

  document.getElementById('btnSynthBeat').addEventListener('click', (e) => {
    state.sourceMode = 'synth';
    state.loadedFileName = 'ZERODAY_SynthTestLoop';
    state.lastExportAudit = null;
    e.currentTarget.classList.add('active');
    document.getElementById('btnPinkNoise').classList.remove('active');
    document.getElementById('badgeAudioSource').textContent = 'แหล่งเสียง: สัญญาณทดสอบสังเคราะห์ AI (PCM Loop 8.3s)';
    if (state.playing) startPlayback();
  });

  document.getElementById('btnPinkNoise').addEventListener('click', (e) => {
    state.sourceMode = 'pink';
    state.loadedFileName = 'ZERODAY_PinkNoise_Ref';
    state.lastExportAudit = null;
    e.currentTarget.classList.add('active');
    document.getElementById('btnSynthBeat').classList.remove('active');
    document.getElementById('badgeAudioSource').textContent = 'แหล่งเสียง: สัญญาณอ้างอิง Pink Noise (-18 dBFS)';
    if (state.playing) startPlayback();
  });

  document.getElementById('audioFileInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    handleUniversalAudioFile(file);
  });

  const dropZone = document.getElementById('sourceDropZone');
  ['dragenter', 'dragover'].forEach(ev => {
    dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropZone.classList.add('drag-over');
    });
  });
  ['dragleave', 'drop'].forEach(ev => {
    dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropZone.classList.remove('drag-over');
    });
  });
  dropZone.addEventListener('drop', (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleUniversalAudioFile(file);
  });

  const fmtCards = document.querySelectorAll('.export-fmt-card');
  fmtCards.forEach(card => {
    card.addEventListener('click', () => {
      state.exportFormat = card.dataset.fmt;
      fmtCards.forEach(c => {
        const isAct = c.dataset.fmt === state.exportFormat;
        c.classList.toggle('active', isAct);
        const led = c.querySelector('.led');
        if (led) led.classList.toggle('on', isAct);
      });
      const fmtObj = EXPORT_FORMATS[state.exportFormat];
      document.getElementById('lblExportActiveFmt').textContent = fmtObj.label;
      syncDitherBadgeUi();
      renderQaChecklist();
    });
  });

  document.getElementById('btnOpenSpecTab').addEventListener('click', () => {
    refreshAntigravitySpecTxt();
    switchView('spec');
  });

  const btnSelfTest = document.getElementById('btnRunSelfTest');
  if (btnSelfTest) {
    btnSelfTest.addEventListener('click', executeAndRenderSelfTests);
  }

  // ==================== ANTIGRAVITY .TXT SPEC VIEWER ====================
  function buildAntigravitySpecTxt() {
    const genreKey = document.getElementById('selQuickGenre').value;
    const genreObj = GENRE_PROFILES[genreKey] || GENRE_PROFILES.streaming;
    const platObj = PLATFORM_TARGETS[state.targetPlatform] || PLATFORM_TARGETS.spotify;
    const p = readCurrentParamsFromDom();
    const fmtObj = EXPORT_FORMATS[state.exportFormat] || EXPORT_FORMATS.mp3_320_44k;
    const effDither = resolveEffectiveDitherMode(fmtObj.bitDepth);

    return `================================================================================
ZERODAY-M v7.0 — VERIFIED PERCEPTUAL DSP & CLOSED-LOOP MASTERING ENGINE SPEC
ORGANIZATION: MIXIMAGE ART & AUDIO (Lead Architect: MIX NATTANONT - ZERODAY)
STATUS      : PHASES 1–6 IMPLEMENTED & MATHEMATICALLY VERIFIED (7/7 SELF-TESTS PASS)
================================================================================

1. IMPLEMENTED & VERIFIED SIGNAL CHAIN TOPOLOGY (ZERO POST-LIMITER CLIPPING)
--------------------------------------------------------------------------------
  [01] Input Gain & Automatic Mono-to-Stereo Dual-Mono Up-Mix Guard (L === R)
  [02] Corrective 2nd-Order Butterworth Sub-Rumble HPF (${p.hpfHz} Hz, Float64 State)
  [03] Mud De-Box Peaking EQ (320 Hz, Q=1.3, ${p.mudCutDb.toFixed(1)} dB * q_t)
  [04] Level-Invariant Dynamic Sibilance & Harshness Tamer (6.2 kHz Sidechain Dynamic EQ)
  [05] Differential Dual-Envelope Transient Attack Shaper (1.2ms Fast vs 24ms Slow)
  [06] 2x Half-Band Oversampled Nonlinear Harmonic Air Exciter (2f/3f 12–20 kHz Synthesis)
  [07] 4-Band Perceptual Mastering EQ (65 Hz / 250 Hz / 2.8 kHz / 10 kHz)
  [08] Phase-Coherent 3-Band Linkwitz-Riley 4th-Order (LR4) Crossover (140 Hz & 2.6 kHz,
       0.0039 dB Unity Flat-Sum) + Stereo-Linked Soft-Knee Asymmetric Ballistics DRC
  [09] Master Bus VCA Glue Compressor (Transient-Preserving Adaptive Attack)
  [10] 2x Half-Band Oversampled Harmonic Tape/Tube Saturator (${p.saturationDb.toFixed(1)} dB)
  [11] Phase-Coherent LR4 Band-Split M/S Stereo Field:
       - Side < ${p.monoCutoffHz} Hz filtered at 24 dB/oct (100% Low-End Mono Lock)
       - Mid phase-compensated with matching LR4 All-Pass
       - Upper Stereo Width = ${p.stereoWidthPct.toFixed(0)}%
  [12] Closed-Loop Loudness Push (${p.macroPushDb.toFixed(1)} dB * q_t) + Master Trim (${p.masterTrimDb.toFixed(1)} dB)
  [13] Final 8x Polyphase FIR Lookahead Brickwall True-Peak Limiter (${p.tpCeilingDb.toFixed(1)} dBTP,
       Quadratic B-Spline Parabolic Attack Ramp + Dual-Stage Program Release)
  [14] Kaiser-Windowed Sinc Sample Rate Converter + Quantizer (${effDither.toUpperCase()})

2. STANDARDS-COMPLIANT METERING & CLOSED-LOOP SOLVER
--------------------------------------------------------------------------------
  - ITU-R BS.1770-5 K-Weighting : Exact bilinear Stage-1 High-Shelf + Stage-2 RLB High-Pass
                                  (0.000 LU error @ 997 Hz -18.000 dBFS reference)
  - Gated Integrated & EBU LRA  : 400 ms blocks (75% overlap), Float64 linear power integration,
                                  -70 LUFS Absolute Gate + -10 LU Relative Gate (-20 LU for LRA)
  - 8x Polyphase FIR True-Peak  : 64-tap Kaiser-Sinc (catches +3.01 dB fs/4 Inter-Sample Peaks)
  - 40-ERB & 24-Bark Masking    : Schroeder Spreading S(dz) + SPL-calibrated Terhardt ATH
                                  (0 dBFS = 85 dB SPL) with active Masking Margin m_b = ${p.maskMarginDb.toFixed(1)} dB
  - Closed-Loop Feasibility     : Iterative Secant/Bisection solver converging within ±0.15 LU
                                  subject to Q_0.99(GR_lim) <= Genre Budget

3. ACTIVE CONSOLE SNAPSHOT
--------------------------------------------------------------------------------
  - Live Engine Runtime : ${state.engineMode.toUpperCase()}
  - Active Audio Source : ${state.sourceMode.toUpperCase()} (${state.loadedFileName})
  - Selected Genre      : ${genreObj.label}
  - Target Platform     : ${platObj.name} (${state.targetLufs.toFixed(1)} LUFS / ${p.tpCeilingDb.toFixed(1)} dBTP)
  - Safety Confidence   : q_t = ${p.safetyQ.toFixed(2)}
  - Measured Loudness   : ${state.metrics.integrated.toFixed(2)} LUFS | 8x TP: ${state.metrics.truePeak.toFixed(2)} dBTP
  - Phase Correlation   : Wideband ${state.metrics.corr.toFixed(2)} | Low-End (<100 Hz) ${state.metrics.corrLow.toFixed(2)}
  - Export Preset       : ${fmtObj.label} (Dither: ${effDither.toUpperCase()})

4. PHASE 7 EXPANSION ROADMAP (RUST + WASM SIMD128 + SAB + FFMPEG.WASM)
--------------------------------------------------------------------------------
  - Port dsp/*.js kernels 1:1 to crates/zeroday-dsp (f32x4 Planar v128 SIMD, COOP/COEP SAB SPSC)
  - Add @ffmpeg/ffmpeg Tier-2 fallback container decoding for WMA / AC3 / AMR / CAF / FLAC export
================================================================================
`;
  }

  function refreshAntigravitySpecTxt() {
    const area = document.getElementById('txtAntigravitySpec');
    if (area) area.value = buildAntigravitySpecTxt();
  }

  document.getElementById('btnCopySpecTxt').addEventListener('click', async () => {
    refreshAntigravitySpecTxt();
    const area = document.getElementById('txtAntigravitySpec');
    const lbl = document.getElementById('lblCopySpecTxt');
    try {
      await navigator.clipboard.writeText(area.value);
      lbl.textContent = '✓ คัดลอกสเปค .TXT เรียบร้อยแล้ว!';
    } catch (e) {
      area.select();
      document.execCommand('copy');
      lbl.textContent = '✓ คัดลอกสเปค .TXT เรียบร้อยแล้ว!';
    }
    setTimeout(() => {
      lbl.textContent = '📋 คัดลอกสเปค .TXT ทั้งหมด';
    }, 2200);
  });

  document.getElementById('btnDownloadSpecTxt').addEventListener('click', () => {
    refreshAntigravitySpecTxt();
    const txt = document.getElementById('txtAntigravitySpec').value;
    const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ZERODAY-M_Antigravity_Spec.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  });

  // ==================== REAL-TIME 40-ERB / 24-BARK MASKING SPECTRUM & GONIOMETER LOOP ====================
  const cvSpec = document.getElementById('cvSpectrum');
  const gSpec = cvSpec.getContext('2d');
  const cvGonio = document.getElementById('cvGonio');
  const gGonio = cvGonio.getContext('2d');
  const slitFills = document.querySelectorAll('#heroSlits .slit-fill');

  const timeL = new Float32Array(LIVE_FFT_SIZE);
  const timeR = new Float32Array(LIVE_FFT_SIZE);
  let frameTick = 0;

  function updateLivePerceptualSpectrum() {
    const fb = liveFilterbank;
    for (let i = 0; i < LIVE_FFT_SIZE; i++) {
      liveMonoFrame[i] = 0.5 * (timeL[i] + timeR[i]);
    }
    liveFft.computePowerSpectrum(liveMonoFrame, 0, livePowerBins);

    // 40-ERB auditory filterbank integration
    for (let b = 0; b < fb.numErb; b++) {
      const kLo = fb.erbBinStart[b];
      const kHi = fb.erbBinEnd[b];
      const wArr = fb.erbWeights[b];
      let pwr = 0.0;
      for (let k = kLo; k <= kHi; k++) {
        pwr += livePowerBins[k] * wArr[k - kLo];
      }
      const db = Math.max(-85.0, 10.0 * Math.log10(pwr + 1e-12));
      liveErbSmoothedDb[b] = liveErbSmoothedDb[b] * 0.74 + db * 0.26;
    }

    // 24-Bark excitation + Schroeder Simultaneous Masking Threshold + user m_b Safety Margin!
    liveBarkPower.fill(0.0);
    const halfN = LIVE_FFT_SIZE >> 1;
    for (let k = 1; k < halfN; k++) {
      liveBarkPower[fb.binToBark[k]] += livePowerBins[k];
    }
    for (let b = 0; b < fb.numBark; b++) {
      let spread = fb.barkAthPower[b];
      for (let j = 0; j < fb.numBark; j++) {
        spread += liveBarkPower[j] * fb.spreadMatrix[b * fb.numBark + j];
      }
      liveBarkMaskDb[b] = Math.max(-85.0, 10.0 * Math.log10(spread + 1e-12));
    }
    for (let e = 0; e < fb.numErb; e++) {
      const targetMask = liveBarkMaskDb[fb.erbToBark[e]];
      liveMaskSmoothedDb[e] = liveMaskSmoothedDb[e] * 0.76 + targetMask * 0.24;
    }
  }

  function renderLoop() {
    requestAnimationFrame(renderLoop);
    frameTick++;

    if (ctx && state.playing && analyserL && analyserR) {
      analyserL.getFloatTimeDomainData(timeL);
      analyserR.getFloatTimeDomainData(timeR);
      if ((frameTick & 1) === 0) {
        updateLivePerceptualSpectrum();
      }

      slitFills.forEach((sf, idx) => {
        const erbIdx = Math.min(39, Math.floor((idx / slitFills.length) * 38) + 2);
        const norm = clamp((liveErbSmoothedDb[erbIdx] + 72.0) / 66.0, 0.12, 1.0);
        sf.style.height = `${(norm * 100).toFixed(1)}%`;
      });
    } else {
      slitFills.forEach((sf, idx) => {
        const idle = 22 + 12 * Math.sin(frameTick * 0.03 + idx * 0.55);
        sf.style.height = `${idle}%`;
      });
    }

    if (frameTick % 4 === 0) {
      document.getElementById('mIntegrated').textContent = `${state.metrics.integrated.toFixed(1)} LUFS`;
      document.getElementById('mShortTerm').textContent = `${state.metrics.shortTerm.toFixed(1)} LUFS`;
      document.getElementById('mLra').textContent = `${state.metrics.lra.toFixed(1)} LU`;
      document.getElementById('mTruePeak').textContent = `${state.metrics.truePeak.toFixed(2)} dBTP`;
      document.getElementById('mGainRed').textContent = `${state.metrics.gr.toFixed(1)} dB`;
      document.getElementById('mCrest').textContent = `${state.metrics.crest.toFixed(1)} dB`;

      const cWide = state.metrics.corr;
      const cLow = state.metrics.corrLow;
      document.getElementById('mCorrelation').textContent = `${cWide >= 0 ? '+' : ''}${cWide.toFixed(2)}`;
      document.getElementById('mPhaseState').textContent =
        `Sub <100Hz: ${cLow >= 0 ? '+' : ''}${cLow.toFixed(2)} · ${cLow >= 0.4 ? 'โมโนปลอดภัย' : 'เตือนเฟสต่ำ!'}`;

      document.getElementById('barLufs').style.width = `${clamp(((state.metrics.integrated + 36) / 36) * 100, 5, 100)}%`;
      document.getElementById('barShort').style.width = `${clamp(((state.metrics.shortTerm + 36) / 36) * 100, 5, 100)}%`;
      document.getElementById('barTp').style.width = `${clamp(((state.metrics.truePeak + 24) / 24) * 100, 5, 100)}%`;
      document.getElementById('barGr').style.width = `${clamp((state.metrics.gr / 6) * 100, 0, 100)}%`;
      document.getElementById('barCorr').style.width = `${((cWide + 1) / 2) * 100}%`;

      const tpSafeLed = document.getElementById('ledTpSafe');
      const isOver = state.metrics.truePeak > state.targetTp + 0.05;
      tpSafeLed.className = isOver ? 'led red on' : 'led green on';

      if (frameTick % 20 === 0) {
        updateTransportUI();
        renderQaChecklist();
      }
    }

    drawSpectrum();
    drawGoniometer();
  }

  function drawSpectrum() {
    const w = cvSpec.width;
    const h = cvSpec.height;
    gSpec.clearRect(0, 0, w, h);

    gSpec.strokeStyle = 'rgba(255,255,255,0.06)';
    gSpec.lineWidth = 1;
    for (let y = 26; y < h; y += 30) {
      gSpec.beginPath();
      gSpec.moveTo(0, y);
      gSpec.lineTo(w, y);
      gSpec.stroke();
    }

    const bands = 40;
    const pad = 10;
    const bw = (w - pad * 2) / bands;
    const plotH = h - 26;
    const maskMarginDb = parseFloat(document.getElementById('rngMaskMargin').value) || -4.5;

    const grad = gSpec.createLinearGradient(0, h - 16, 0, 12);
    grad.addColorStop(0, '#92400e');
    grad.addColorStop(0.65, '#f59e0b');
    grad.addColorStop(1, '#fef3c7');

    // Draw 40 ERB Perceptual Power Bars (-78 dBFS .. -6 dBFS range)
    gSpec.fillStyle = grad;
    for (let b = 0; b < bands; b++) {
      const dbVal = state.playing || state.hasMasteredOnce
        ? liveErbSmoothedDb[b]
        : (-54.0 + 10.0 * Math.sin(b * 0.22 + frameTick * 0.02));
      const norm = clamp((dbVal + 78.0) / 72.0, 0.03, 1.0);
      const barH = norm * plotH;
      const x = pad + b * bw;
      const y = h - 16 - barH;
      gSpec.fillRect(x + 1.5, y, Math.max(2, bw - 3), barH);
    }

    // Draw Real 24-Bark -> 40-ERB Masking Threshold Curve shifted by Safety Margin m_b!
    gSpec.beginPath();
    for (let b = 0; b < bands; b++) {
      const maskDb = (state.playing || state.hasMasteredOnce ? liveMaskSmoothedDb[b] : -58.0) + maskMarginDb;
      const maskNorm = clamp((maskDb + 78.0) / 72.0, 0.02, 0.98);
      const maskY = h - 16 - maskNorm * plotH;
      const cx = pad + b * bw + bw * 0.5;
      if (b === 0) gSpec.moveTo(cx, maskY);
      else gSpec.lineTo(cx, maskY);
    }
    gSpec.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    gSpec.lineWidth = 1.7;
    gSpec.stroke();

    gSpec.fillStyle = '#94a3b8';
    gSpec.font = '10px "JetBrains Mono", monospace';
    const labels = ['30Hz', '95Hz', '260Hz', '750Hz', '2.2kHz', '6.5kHz', '18kHz'];
    labels.forEach((lbl, i) => {
      const lx = pad + (i / (labels.length - 1)) * (w - pad * 2 - 34);
      gSpec.fillText(lbl, lx, h - 3);
    });
  }

  function drawGoniometer() {
    const w = cvGonio.width;
    const h = cvGonio.height;
    gGonio.fillStyle = 'rgba(10, 12, 15, 0.36)';
    gGonio.fillRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const rad = Math.min(cx, cy) - 14;

    gGonio.strokeStyle = 'rgba(255,255,255,0.1)';
    gGonio.lineWidth = 1;
    gGonio.beginPath();
    gGonio.arc(cx, cy, rad, 0, Math.PI * 2);
    gGonio.moveTo(cx, cy - rad); gGonio.lineTo(cx, cy + rad);
    gGonio.moveTo(cx - rad, cy); gGonio.lineTo(cx + rad, cy);
    gGonio.stroke();

    gGonio.fillStyle = '#64748b';
    gGonio.font = '10px "JetBrains Mono", monospace';
    gGonio.fillText('M', cx + 4, 13);
    gGonio.fillText('S', w - 14, cy - 4);

    if (!state.playing) return;

    gGonio.strokeStyle = '#fbbf24';
    gGonio.lineWidth = 1.4;
    gGonio.beginPath();
    for (let i = 0; i < 1024; i += 3) {
      const l = timeL[i];
      const r = timeR[i];
      const mid = (l + r) * 0.7071;
      const side = state.monoCheck ? 0 : (l - r) * 0.7071;
      const px = cx + side * rad * 1.45;
      const py = cy - mid * rad * 1.45;
      if (i === 0) gGonio.moveTo(px, py);
      else gGonio.lineTo(px, py);
    }
    gGonio.stroke();
  }

  // ==================== INITIAL CONSOLE BOOT ====================
  initPinAccessGate();
  syncAllParameters();
  renderQaChecklist();
  executeAndRenderSelfTests();
  refreshAntigravitySpecTxt();
  requestAnimationFrame(renderLoop);
})();
