# ZERODAY-M · 1-Click AI Perceptual Mastering Console

**MIXIMAGE ART & AUDIO** — Browser-based Perceptual Audio Mastering Engine & Closed-Loop Loudness Console.

## Key Engineering Highlights
- **ITU-R BS.1770-5 & EBU R128 / Tech 3342 Metering:** Exact Bilinear K-Weighting (44.1 / 48 / 96 kHz), 2-Stage Gating (`-70 LUFS` / `-10 LU`), `LRA`, and 64-tap 8x Polyphase Kaiser-Sinc True-Peak (`dBTP`).
- **Unified Zero-GC `AudioWorklet` & Offline Engine:** Exact bit-parity between live monitoring and offline export, automatic Mono-to-Stereo Dual-Mono guard, and Closed-Loop A/B Loudness Matching.
- **AI Audio Restoration Suite:** Phase-coherent LR4 Low-End Mono Collapse (`60–160 Hz`), Level-Invariant Dynamic Sibilance De-Harsh (`6.2 kHz`), 2x-Oversampled Nonlinear Harmonic Air Synthesis (`2f/3f 12–20 kHz`), and Differential Dual-Envelope Transient Shaper.
- **3-Band Phase-Coherent LR4 Multiband Dynamics & 8x Brickwall Lookahead True-Peak Limiter:** Quadratic B-Spline parabolic attack ramp (click-free, zero post-limiter clipping).
- **Closed-Loop 1-Click Perceptual Auto-Mastering Solver:** 40-ERB & 24-Bark Masking Margin (`m_b`) enforcement with iterative BS.1770-5 loudness & `Q_0.99(GR_lim)` budget solver.
- **Studio Export Pipeline:** Kaiser-Sinc Resampler, 16-bit 5th-Order Wannamaker F-Weighted ATH Noise-Shaped Dither, RIFF WAVE `LIST/INFO` (16/24/32-bit PCM) & MP3 320 kbps CBR with `ID3v2.3` UTF-16 Thai/ISRC metadata.

## Build & Verify
```bash
node ./scripts/build-index.js
node ./tests/verify-dsp.js
```

---
ติดต่อผู้พัฒนา: [LINE ID: miximage](https://line.me/ti/p/~miximage)
