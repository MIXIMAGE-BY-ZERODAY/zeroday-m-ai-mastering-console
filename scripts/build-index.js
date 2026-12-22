/**
 * Builds standalone C:\Users\kmz\Dropbox\มิกมาสเตอร์ริ่ง\index.html
 * by combining the Hardware Console HTML/CSS with the modular, unit-tested DSP engine (dsp/*.js).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const INDEX_PATH = path.join(ROOT, 'index.html');

let html = fs.readFileSync(INDEX_PATH, 'utf8');

// Extract HTML/CSS head + markup everything before the inline application <script>
const scriptSplitToken = '\n<script>\n';
const normalizedHtml = html.replace(/\r\n/g, '\n');
const scriptPos = normalizedHtml.lastIndexOf('<script>');
if (scriptPos === -1) {
  throw new Error('Could not locate main <script> block in index.html');
}

let markup = normalizedHtml.slice(0, scriptPos);

// 1. Upgrade True-Peak card label from 4x OS to 8x FIR & BS.1770-5
markup = markup.replace('<span>TRUE PEAK (4x OS)</span>', '<span>TRUE PEAK (8x FIR)</span>');
markup = markup.replace('<span>BS.1770</span>', '<span>BS.1770-5</span>');

// 1B. Add SVG Favicon in <head> (idempotent)
if (!markup.includes('rel="icon"')) {
  const faviconTag = `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23141619' stroke='%23f59e0b' stroke-width='3'/%3E%3Crect x='12' y='28' width='6' height='18' rx='3' fill='%23f59e0b'/%3E%3Crect x='22' y='16' width='6' height='32' rx='3' fill='%23fbbf24'/%3E%3Crect x='32' y='22' width='6' height='26' rx='3' fill='%23fff3c4'/%3E%3Crect x='42' y='12' width='6' height='38' rx='3' fill='%23fbbf24'/%3E%3Crect x='52' y='26' width='4' height='18' rx='2' fill='%23d97706'/%3E%3C/svg%3E">`;
  markup = markup.replace('</title>', '</title>\n' + faviconTag);
}

// 1C. Inject CSS for new SVG Engine Icon, PIN Auth Gate & LINE Contact Button (idempotent)
if (!markup.includes('.auth-overlay')) {
  const extraCss = `
/* Custom SVG Engine Icon Housing */
.engine-icon-box {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  background: linear-gradient(180deg, #1b1f26 0%, #0d0f13 100%);
  border: 1.5px solid rgba(251, 191, 36, 0.55);
  box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.85), 0 0 14px rgba(245, 158, 11, 0.28);
}

/* LINE Contact Button */
.line-contact-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 7px 14px;
  border-radius: 999px;
  background: linear-gradient(180deg, #07d15a 0%, #05a847 100%);
  color: #ffffff;
  font-family: var(--font-head);
  font-size: 12px;
  font-weight: 700;
  text-decoration: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-bottom: 2px solid #047a34;
  box-shadow: 0 3px 10px rgba(6, 199, 85, 0.32);
  transition: transform 0.1s ease, filter 0.15s ease, box-shadow 0.15s ease;
  white-space: nowrap;
}
.line-contact-btn:hover {
  filter: brightness(1.07);
  box-shadow: 0 4px 14px rgba(6, 199, 85, 0.48);
}
.line-contact-btn:active {
  transform: translateY(1px);
}
.line-contact-btn svg {
  width: 17px;
  height: 17px;
  flex-shrink: 0;
}

/* PIN Authentication Gate Overlay */
.auth-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: radial-gradient(circle at 50% 25%, rgba(30, 34, 42, 0.96) 0%, rgba(9, 11, 14, 0.99) 75%);
  backdrop-filter: blur(10px);
  transition: opacity 0.25s ease, visibility 0.25s ease;
}
.auth-overlay.unlocked {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
}
.auth-card {
  width: 100%;
  max-width: 400px;
  border-radius: 16px;
  padding: 24px 22px 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  text-align: center;
}
.auth-card.shake {
  animation: authShake 0.34s ease;
}
@keyframes authShake {
  0%, 100% { transform: translateX(0); }
  20% { transform: translateX(-8px); }
  40% { transform: translateX(8px); }
  60% { transform: translateX(-6px); }
  80% { transform: translateX(6px); }
}
.auth-emblem {
  width: 56px;
  height: 56px;
  border-radius: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(180deg, #1b1f26 0%, #0b0d11 100%);
  border: 2px solid rgba(251, 191, 36, 0.65);
  box-shadow: 0 0 22px rgba(245, 158, 11, 0.35), inset 0 2px 8px rgba(0, 0, 0, 0.85);
}
.auth-title {
  margin: 0;
  font-family: var(--font-head);
  font-size: 18px;
  font-weight: 700;
  color: #101216;
  text-shadow: 0 1px 0 rgba(255, 255, 255, 0.35);
}
.auth-sub {
  margin: -6px 0 0;
  font-size: 12.5px;
  font-weight: 600;
  color: #1f242c;
}
.pin-dots-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 12px 16px;
  border-radius: 10px;
  width: 100%;
}
.pin-dot {
  width: 34px;
  height: 38px;
  border-radius: 8px;
  background: #0c0e12;
  border: 1.5px solid rgba(255, 255, 255, 0.14);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.14s ease;
}
.pin-dot.filled {
  border-color: var(--amber-bright);
  box-shadow: 0 0 10px rgba(245, 158, 11, 0.35);
}
.pin-dot.filled::after {
  content: "";
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, #fffbeb 0%, #fbbf24 55%, #d97706 100%);
  box-shadow: 0 0 8px var(--amber);
}
.pin-input-hidden {
  width: 100%;
  text-align: center;
  letter-spacing: 8px;
  font-family: var(--font-mono);
  font-size: 16px;
  font-weight: 700;
  color: var(--amber-bright);
  background: #0d1015;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 8px;
  padding: 8px 12px;
}
.pin-input-hidden:focus-visible {
  outline: 2px solid var(--amber-bright);
}
.pin-keypad {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  width: 100%;
}
.pin-key {
  font-family: var(--font-mono);
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
  background: linear-gradient(180deg, #373c45 0%, #1f2329 100%);
  border-top: 1px solid rgba(255, 255, 255, 0.22);
  border-left: 1px solid rgba(255, 255, 255, 0.12);
  border-right: 1px solid rgba(0, 0, 0, 0.85);
  border-bottom: 2px solid rgba(0, 0, 0, 0.95);
  border-radius: 9px;
  padding: 10px 0;
  cursor: pointer;
  box-shadow: 0 3px 6px rgba(0, 0, 0, 0.45);
  transition: transform 0.08s ease, filter 0.12s ease;
  user-select: none;
}
.pin-key:hover { filter: brightness(1.12); }
.pin-key:active { transform: translateY(1px); }
.pin-key.fn-key {
  font-family: var(--font-head);
  font-size: 12.5px;
  color: #cbd5e1;
}
.auth-error {
  min-height: 18px;
  font-family: var(--font-head);
  font-size: 12px;
  font-weight: 700;
  color: #b91c1c;
}
.auth-divider {
  width: 100%;
  height: 1px;
  background: rgba(0, 0, 0, 0.25);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.25);
}
`;
  markup = markup.replace('</style>', extraCss + '\n</style>');
}

// 1D. Replace broken wrapped "1-CLK" text icon with crisp Studio Waveform + Bolt SVG
const svgStudioIcon = `<svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
                <rect x="3" y="14" width="3.5" height="10" rx="1.75" fill="#d97706"/>
                <rect x="8.5" y="9" width="3.5" height="16" rx="1.75" fill="#f59e0b"/>
                <rect x="14" y="4" width="4" height="24" rx="2" fill="#fde68a"/>
                <rect x="20" y="10" width="3.5" height="14" rx="1.75" fill="#fbbf24"/>
                <rect x="25.5" y="13" width="3.5" height="9" rx="1.75" fill="#d97706"/>
                <path d="M18.5 5.5L13 15.5H17L14.5 26.5L21 15H17L18.5 5.5Z" fill="#111317" stroke="#fffbeb" stroke-width="0.9" stroke-linejoin="round"/>
              </svg>`;

markup = markup.replace(
  /<div class="engine-icon-box brushed-metal">[\s\S]*?<\/div>/,
  `<div class="engine-icon-box" title="ZERODAY-M Perceptual Mastering Engine">${svgStudioIcon}</div>`
);

// 1E. Add Lock button + LINE Developer Contact link in Header/Footer & PIN Login Overlay
const lineSvg = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.365 9.863c.349 0 .63.285.63.631 0 .345-.281.63-.63.63H17.61v1.125h1.755c.349 0 .63.283.63.63 0 .344-.281.629-.63.629h-2.386c-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.627-.63h2.386c.349 0 .63.285.63.63 0 .349-.281.63-.63.63H17.61v1.125h1.755zm-3.855 3.016c0 .27-.174.51-.432.596-.064.021-.133.031-.199.031-.211 0-.391-.09-.51-.25l-2.443-3.317v2.94c0 .344-.279.629-.631.629-.346 0-.626-.285-.626-.629V8.108c0-.27.173-.51.43-.595.06-.023.136-.033.194-.033.195 0 .375.104.495.254l2.462 3.33V8.108c0-.345.282-.63.63-.63.345 0 .63.285.63.63v4.771zm-5.741 0c0 .344-.282.629-.631.629-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.627-.63.349 0 .631.285.631.63v4.771zm-2.466.629H4.917c-.345 0-.63-.285-.63-.629V8.108c0-.345.285-.63.63-.63.348 0 .63.285.63.63v4.141h1.756c.348 0 .629.283.629.63 0 .344-.282.629-.629.629M24 10.314C24 4.943 18.615.572 12 .572S0 4.943 0 10.314c0 4.811 4.27 8.842 10.035 9.608.391.082.923.258 1.058.59.12.301.079.766.038 1.08l-.164 1.02c-.045.301-.24 1.186 1.049.645 1.291-.539 6.916-4.078 9.436-6.975C23.176 14.393 24 12.458 24 10.314"/></svg>`;

if (!markup.includes('id="zerodayAuthOverlay"')) {
  const authOverlayHtml = `
<!-- PIN ACCESS CONTROL OVERLAY (NO PIN DISPLAYED ON PAGE) -->
<div class="auth-overlay" id="zerodayAuthOverlay" role="dialog" aria-modal="true" aria-labelledby="authHeading">
  <div class="auth-card brushed-metal screw-box" id="authCard">
    <span class="screw tl"></span><span class="screw tr"></span>
    <span class="screw bl"></span><span class="screw br"></span>

    <div class="auth-emblem" aria-hidden="true">${svgStudioIcon}</div>
    <div>
      <h1 class="auth-title" id="authHeading">ZERODAY-M · ACCESS GATE</h1>
      <p class="auth-sub">กรุณากรอกรหัส PIN 6 หลักเพื่อเข้าสู่ระบบมาสเตอริงเสียง</p>
    </div>

    <div class="pin-dots-row recessed-well" id="pinDots" aria-hidden="true">
      <div class="pin-dot"></div>
      <div class="pin-dot"></div>
      <div class="pin-dot"></div>
      <div class="pin-dot"></div>
      <div class="pin-dot"></div>
      <div class="pin-dot"></div>
    </div>

    <input
      type="password"
      id="inpPinCode"
      class="pin-input-hidden"
      inputmode="numeric"
      pattern="[0-9]*"
      maxlength="6"
      autocomplete="off"
      placeholder="กรอกรหัส PIN 6 หลัก"
      aria-label="กรอกรหัส PIN 6 หลัก"
    >

    <div class="pin-keypad" id="pinKeypad">
      <button type="button" class="pin-key" data-digit="1">1</button>
      <button type="button" class="pin-key" data-digit="2">2</button>
      <button type="button" class="pin-key" data-digit="3">3</button>
      <button type="button" class="pin-key" data-digit="4">4</button>
      <button type="button" class="pin-key" data-digit="5">5</button>
      <button type="button" class="pin-key" data-digit="6">6</button>
      <button type="button" class="pin-key" data-digit="7">7</button>
      <button type="button" class="pin-key" data-digit="8">8</button>
      <button type="button" class="pin-key" data-digit="9">9</button>
      <button type="button" class="pin-key fn-key" data-action="clear">ล้าง</button>
      <button type="button" class="pin-key" data-digit="0">0</button>
      <button type="button" class="pin-key fn-key" data-action="back">⌫ ลบ</button>
    </div>

    <button type="button" class="one-click-cta" id="btnPinUnlock" style="width:100%; justify-content:center; padding:10px 16px; font-size:14px;">
      <span>🔓 เข้าสู่ระบบคอนโซล</span>
    </button>

    <div class="auth-error" id="txtAuthError" role="alert"></div>

    <div class="auth-divider"></div>

    <a href="https://line.me/ti/p/~miximage" target="_blank" rel="noopener noreferrer" class="line-contact-btn" style="width:100%;">
      ${lineSvg}
      <span>ติดต่อผู้พัฒนา lineid miximage</span>
    </a>
  </div>
</div>
`;
  markup = markup.replace('<body>', '<body>\n' + authOverlayHtml);
}

// Add Lock Console button & Developer LINE Contact link in Top Header Actions
if (!markup.includes('id="btnLockConsole"')) {
  const headerExtra = `
        <a href="https://line.me/ti/p/~miximage" target="_blank" rel="noopener noreferrer" class="line-contact-btn" title="คลิกเพื่อแอดไลน์ติดต่อผู้พัฒนา (LINE ID: miximage)">
          ${lineSvg}
          <span>ติดต่อผู้พัฒนา lineid miximage</span>
        </a>
        <button type="button" class="hw-btn" id="btnLockConsole" title="ล็อกหน้าจอเข้าสู่ระบบ">
          <span>🔒 ล็อก</span>
        </button>`;
  markup = markup.replace('</header>', '');
  // Insert inside .header-actions before its closing </div>
  markup = markup.replace(
    /(<span id="lblPlayToggle">[^<]*<\/span>\s*<\/button>)/,
    `$1${headerExtra}`
  );
  // Restore </header> right before <!-- MAIN BODY
  markup = markup.replace('<!-- MAIN BODY:', '</header>\n\n    <!-- MAIN BODY:');
}

// 2. Widen #rngMacroPush range to [-18, +14] dB (0.1 dB precision) for full EBU R128 -23 LUFS .. Club -7 LUFS range
markup = markup.replace(
  /<input type="range" class="hw-slider" id="rngMacroPush"[^>]*>/,
  '<input type="range" class="hw-slider" id="rngMacroPush" min="-18" max="14" step="0.1" value="2.5" style="width:140px;" aria-label="Master Loudness Push dB">'
);

// 3. Inject Metadata (ID3v2.3 / RIFF INFO) + Lead-In 200ms Guard strip into .export-deck (idempotent)
if (!markup.includes('id="inpMetaTitle"')) {
  const metaBlock = `
            <div class="recessed-well" style="padding:10px 12px; border-radius:8px; display:flex; flex-direction:column; gap:8px;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
                <strong style="font-family:var(--font-head); font-size:12px; color:#f8fafc;">
                  🏷️ ข้อมูลเพลงฝังในไฟล์ไบนารี (ID3v2.3 UTF-16 &amp; RIFF WAVE LIST/INFO — QA #8 &amp; #9)
                </strong>
                <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
                  <span class="spec-ref" id="lblActiveDitherBadge">Dither: 16-bit TPDF (±1 LSB)</span>
                  <label style="display:inline-flex; align-items:center; gap:6px; font-size:11.5px; color:#fde68a; cursor:pointer;">
                    <input type="checkbox" id="chkLeadInSilence" checked style="accent-color:var(--amber);">
                    <span>เว้นความเงียบหัวเพลง Lead-In 200 ms อัตโนมัติ</span>
                  </label>
                </div>
              </div>
              <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap:8px;">
                <input type="text" id="inpMetaTitle" value="ZERODAY Master Track" placeholder="Title (ชื่อเพลง)" aria-label="Track Title" style="background:#0d1015; color:#f8fafc; border:1px solid rgba(255,255,255,0.16); border-radius:6px; padding:6px 9px; font-family:var(--font-body); font-size:12px;">
                <input type="text" id="inpMetaArtist" value="MIXIMAGE ART & AUDIO" placeholder="Artist (ศิลปิน)" aria-label="Track Artist" style="background:#0d1015; color:#f8fafc; border:1px solid rgba(255,255,255,0.16); border-radius:6px; padding:6px 9px; font-family:var(--font-body); font-size:12px;">
                <input type="text" id="inpMetaAlbum" value="ZERODAY-M Master" placeholder="Album (อัลบั้ม)" aria-label="Album Name" style="background:#0d1015; color:#f8fafc; border:1px solid rgba(255,255,255,0.16); border-radius:6px; padding:6px 9px; font-family:var(--font-body); font-size:12px;">
                <input type="text" id="inpMetaYear" value="2026" placeholder="Year (ปี)" aria-label="Release Year" style="background:#0d1015; color:#f8fafc; border:1px solid rgba(255,255,255,0.16); border-radius:6px; padding:6px 9px; font-family:var(--font-mono); font-size:12px;">
                <input type="text" id="inpMetaIsrc" value="TH-ZDM-26-00001" placeholder="ISRC Code" aria-label="ISRC Code" style="background:#0d1015; color:#fbbf24; border:1px solid rgba(245,158,11,0.35); border-radius:6px; padding:6px 9px; font-family:var(--font-mono); font-size:12px;">
              </div>
            </div>
`;
  markup = markup.replace('<div class="export-actions-row">', metaBlock + '\n            <div class="export-actions-row">');
}

// 4. Add 16bit_none option to #selDither so QA Item #7 genuinely tests dither violations too
if (!markup.includes('value="16bit_none"')) {
  markup = markup.replace(
    '<option value="16bit_shaped">16-bit / 44.1 kHz Shaped Noise (Psychoacoustic ATH Noise Shaping)</option>',
    '<option value="16bit_shaped">16-bit / 48 kHz 5th-Order ATH Noise Shaping (Wannamaker F-Weighted)</option>\n                  <option value="16bit_none">16-bit Truncated (ปิด Dither — สำหรับทดสอบการตกเกณฑ์ QA ข้อ 7)</option>'
  );
}

// 5. Inject Live 7-Point Mathematical DSP Self-Test Diagnostics panel into #panel-qa (idempotent)
if (!markup.includes('id="selfTestTableBody"')) {
  const selfTestSection = `
          <section class="rack-unit brushed-dark">
            <div class="rack-unit-header">
              <h3><span class="led green on"></span> ชุดทดสอบความถูกต้องทางคณิตศาสตร์ DSP 7 ระบบอัตโนมัติ (Automated Mathematical Self-Test)</h3>
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <span class="spec-ref" id="selfTestSummaryBadge">DSP MATH VERIFIED</span>
                <button type="button" class="hw-btn active" id="btnRunSelfTest">
                  <span class="led on"></span>
                  <span>🔬 รันชุดทดสอบคณิตศาสตร์ DSP ใหม่</span>
                </button>
              </div>
            </div>
            <div class="table-scroll">
              <table class="console-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>หัวข้อพิสูจน์ทางคณิตศาสตร์ / มาตรฐาน DSP</th>
                    <th>ค่าที่วัดได้จริงจากเอนจิน (Measured Output)</th>
                    <th>ผลลัพธ์</th>
                  </tr>
                </thead>
                <tbody id="selfTestTableBody"></tbody>
              </table>
            </div>
          </section>
`;
  const blueprintMarker = '<section class="rack-unit recessed-well">';
  markup = markup.replace(blueprintMarker, selfTestSection + '\n          ' + blueprintMarker);
}

// 5B. Upgrade Genre selector (add AI Auto-Detect), Quick Platform/Venue Chips (8 popular venues),
//     Full 16-Venue Dropdown (#selQuickPlatform), Hero Neural Brain Badge, and 16-Row Platform Table!
markup = markup.replace(
  /<select id="selQuickGenre" class="hw-select">[\s\S]*?<\/select>/,
  `<select id="selQuickGenre" class="hw-select">
                    <option value="auto" selected>🧠 AI Auto-Detect (ให้สมอง AI วิเคราะห์เฉพาะเพลงนี้อัตโนมัติ)</option>
                    <option value="streaming">มาสเตอร์ปลอดภัยต่อสตรีมมิ่ง (-14 ถึง -12 LUFS)</option>
                    <option value="pop">ป๊อปกระแสหลัก (-11 ถึง -9 LUFS / LRA 4–8 LU)</option>
                    <option value="hiphop">ฮิปฮอป / แทรป (-10 ถึง -8 LUFS / ปกป้อง Sub &amp; Vocal)</option>
                    <option value="edm">อิเล็กทรอนิกส์แข่งขัน (-9 ถึง -8 LUFS / LRA 3–6 LU)</option>
                    <option value="acoustic">อะคูสติก / โฟล์ก / แจ๊ส (-16 ถึง -13 LUFS)</option>
                    <option value="classical">คลาสสิกไดนามิกกว้าง (-20 ถึง -16 LUFS / -2.0 dBTP)</option>
                  </select>`
);

markup = markup.replace(
  /<div class="quick-plat-pills"[\s\S]*?<\/div>/,
  `<div class="quick-plat-pills" role="group" aria-label="ปุ่มลัดเลือกสถานที่เปิดใช้งานและแพลตฟอร์มยอดนิยม">
                <button type="button" class="plat-chip active" data-quick-plat="spotify">
                  <span class="led on"></span> Spotify <code>-14</code>
                </button>
                <button type="button" class="plat-chip" data-quick-plat="youtube">
                  <span class="led"></span> YouTube <code>-14</code>
                </button>
                <button type="button" class="plat-chip" data-quick-plat="tiktok_phone">
                  <span class="led"></span> 📱 TikTok / มือถือ <code>-13</code>
                </button>
                <button type="button" class="plat-chip" data-quick-plat="facebook_reels">
                  <span class="led"></span> FB / Reels <code>-14</code>
                </button>
                <button type="button" class="plat-chip" data-quick-plat="car_audio">
                  <span class="led"></span> 🚗 รถยนต์ <code>-11</code>
                </button>
                <button type="button" class="plat-chip" data-quick-plat="club_pa">
                  <span class="led"></span> 🔊 ผับ / PA / รถแห่ <code>-8</code>
                </button>
                <button type="button" class="plat-chip" data-quick-plat="bluetooth_tws">
                  <span class="led"></span> 🎧 TWS / AirPods <code>-14</code>
                </button>
                <button type="button" class="plat-chip" data-quick-plat="podcast_voice">
                  <span class="led"></span> 🎙️ พอดแคสต์ / สปอต <code>-16</code>
                </button>
              </div>`
);

markup = markup.replace(
  /<select id="selQuickPlatform" class="hw-select">[\s\S]*?<\/select>/,
  `<select id="selQuickPlatform" class="hw-select">
                    <option value="spotify" selected>Spotify (-14.0 LUFS, -1.0 dBTP)</option>
                    <option value="youtube">YouTube Music / Video (-14.0 LUFS, -1.0 dBTP)</option>
                    <option value="facebook_reels">Facebook / Reels (-14.0 LUFS, -1.0 dBTP)</option>
                    <option value="tiktok_phone">📱 TikTok / ลำโพงมือถือ (-13.0 LUFS, -1.0 dBTP)</option>
                    <option value="apple_music">Apple Music / ADM (-16.0 LUFS, -1.0 dBTP)</option>
                    <option value="tidal_amazon">Tidal / Amazon Music (-14.0 LUFS, -1.0 dBTP)</option>
                    <option value="car_audio">🚗 เครื่องเสียงรถยนต์ (-11.0 LUFS, -1.0 dBTP)</option>
                    <option value="club_pa">🔊 ผับ / เครื่องเสียง PA / รถแห่ (-8.0 LUFS, -0.5 dBTP)</option>
                    <option value="bluetooth_tws">🎧 หูฟังไร้สาย TWS / AirPods (-14.0 LUFS, -1.5 dBTP)</option>
                    <option value="podcast_voice">🎙️ พอดแคสต์ / สปอต / ไลฟ์สด (-16.0 LUFS, -1.0 dBTP)</option>
                    <option value="cinema_bgm">🎬 ภาพยนตร์ / เกม / BGM (-18.0 LUFS, -1.5 dBTP)</option>
                    <option value="ebu_r128">Broadcast EBU R128 (-23.0 LUFS, -1.0 dBTP)</option>
                    <option value="atsc_a85">Broadcast ATSC A/85 (-24.0 LUFS, -2.0 dBTP)</option>
                    <option value="cd_master">CD / Direct Sale (-9.0 LUFS, -0.3 dBTP)</option>
                    <option value="cafe_ambient">☕ ร้านกาแฟ / เปิดคลอ Ambient (-16.0 LUFS, -1.0 dBTP)</option>
                    <option value="vinyl_warm">💿 แผ่นเสียง Vinyl Warm (-13.0 LUFS, -1.5 dBTP)</option>
                  </select>`
);

markup = markup.replace(
  /<table class="console-table" id="tblPlatforms">[\s\S]*?<\/table>/,
  `<table class="console-table" id="tblPlatforms">
                <thead>
                  <tr>
                    <th>สถานที่เปิดใช้งาน / แพลตฟอร์ม (16 เป้าหมาย)</th>
                    <th class="num-col">Integrated LUFS</th>
                    <th class="num-col">Max True-Peak</th>
                    <th class="num-col">LRA</th>
                    <th>การปรับแต่งทางอะคูสติกโดย ZERODAY-Net v2</th>
                  </tr>
                </thead>
                <tbody>
                  <tr class="clickable-row selected-row" data-plat="spotify"><td><strong>Spotify</strong></td><td class="num-col">-14.0 LUFS</td><td class="num-col">-1.0 dBTP</td><td class="num-col">6–10 LU</td><td>มาตรฐานสตรีมมิ่งหลัก (Loudness Normalization)</td></tr>
                  <tr class="clickable-row" data-plat="youtube"><td><strong>YouTube Music / Video</strong></td><td class="num-col">-14.0 LUFS</td><td class="num-col">-1.0 dBTP</td><td class="num-col">6–10 LU</td><td>ลดเสียงเพลงดังเกิน -14 LUFS แนะนำส่งออก 48 kHz</td></tr>
                  <tr class="clickable-row" data-plat="facebook_reels"><td><strong>Facebook / Reels</strong></td><td class="num-col">-14.0 LUFS</td><td class="num-col">-1.0 dBTP</td><td class="num-col">5–9 LU</td><td>เน้นเสียงร้องชัดพุ่งบนฟีดวิดีโอสั้นโซเชียล</td></tr>
                  <tr class="clickable-row" data-plat="tiktok_phone"><td><strong>📱 TikTok / ลำโพงมือถือ</strong></td><td class="num-col">-13.0 LUFS</td><td class="num-col">-1.0 dBTP</td><td class="num-col">4–8 LU</td><td>เสริม Harmonic Bass + Presence 2.8 kHz พุ่งชัดบนลำโพงเล็ก</td></tr>
                  <tr class="clickable-row" data-plat="apple_music"><td><strong>Apple Music (ADM)</strong></td><td class="num-col">-16.0 LUFS</td><td class="num-col">-1.0 dBTP</td><td class="num-col">7–12 LU</td><td>Sound Check + รองรับ Apple Digital Masters ไดนามิกโปร่ง</td></tr>
                  <tr class="clickable-row" data-plat="tidal_amazon"><td><strong>Tidal / Amazon Music</strong></td><td class="num-col">-14.0 LUFS</td><td class="num-col">-1.0 dBTP</td><td class="num-col">6–12 LU</td><td>สตรีมมิ่ง Lossless ตามมาตรฐาน ITU-R BS.1770</td></tr>
                  <tr class="clickable-row" data-plat="car_audio"><td><strong>🚗 เครื่องเสียงรถยนต์</strong></td><td class="num-col">-11.0 LUFS</td><td class="num-col">-1.0 dBTP</td><td class="num-col">5–8 LU</td><td>คุม Cabin Gain บวม 60–90 Hz + ลดเสียงสะท้อนกระจก 6 kHz</td></tr>
                  <tr class="clickable-row" data-plat="club_pa"><td><strong>🔊 ผับ / PA / รถแห่ / กลางแจ้ง</strong></td><td class="num-col">-8.0 LUFS</td><td class="num-col">-0.5 dBTP</td><td class="num-col">3–6 LU</td><td>ล็อกเบสโมโน &lt;140 Hz + รักษาหัวกลอง + เผื่อเพดาน PA DSP</td></tr>
                  <tr class="clickable-row" data-plat="bluetooth_tws"><td><strong>🎧 หูฟังไร้สาย TWS / AirPods</strong></td><td class="num-col">-14.0 LUFS</td><td class="num-col">-1.5 dBTP</td><td class="num-col">6–10 LU</td><td>เผื่อเพดาน -1.5 dBTP กันเสียงแตกจาก Bluetooth AAC/SBC</td></tr>
                  <tr class="clickable-row" data-plat="podcast_voice"><td><strong>🎙️ พอดแคสต์ / สปอต / ไลฟ์สด</strong></td><td class="num-col">-16.0 LUFS</td><td class="num-col">-1.0 dBTP</td><td class="num-col">4–7 LU</td><td>ตัดลมไมค์ HPF สูง + ดันคำพูดชัด + กดเสียงพยัญชนะซิบ</td></tr>
                  <tr class="clickable-row" data-plat="cinema_bgm"><td><strong>🎬 ภาพยนตร์ / เกม / BGM</strong></td><td class="num-col">-18.0 LUFS</td><td class="num-col">-1.5 dBTP</td><td class="num-col">8–14 LU</td><td>ไดนามิกกว้าง 48 kHz/24-bit ไม่กลบเสียงสนทนา</td></tr>
                  <tr class="clickable-row" data-plat="ebu_r128"><td><strong>Broadcast EBU R128</strong></td><td class="num-col">-23.0 LUFS</td><td class="num-col">-1.0 dBTP</td><td class="num-col">8–15 LU</td><td>มาตรฐานโทรทัศน์และวิทยุยุโรป บังคับใช้ตามกฎหมาย</td></tr>
                  <tr class="clickable-row" data-plat="atsc_a85"><td><strong>Broadcast ATSC A/85</strong></td><td class="num-col">-24.0 LUFS</td><td class="num-col">-2.0 dBTP</td><td class="num-col">10–18 LU</td><td>มาตรฐานโทรทัศน์ดิจิทัลสหรัฐอเมริกา</td></tr>
                  <tr class="clickable-row" data-plat="cd_master"><td><strong>CD / Direct Sale</strong></td><td class="num-col">-9.0 LUFS</td><td class="num-col">-0.3 dBTP</td><td class="num-col">5–8 LU</td><td>มาสเตอร์เชิงพาณิชย์สำหรับแผ่นซีดี / ดาวน์โหลดตรง</td></tr>
                  <tr class="clickable-row" data-plat="cafe_ambient"><td><strong>☕ ร้านกาแฟ / เปิดคลอ Ambient</strong></td><td class="num-col">-16.0 LUFS</td><td class="num-col">-1.0 dBTP</td><td class="num-col">7–12 LU</td><td>โทนอุ่นฟังสบายต่อเนื่องไม่ล้าหู ลดย่านกลางสูงจัดจ้าน</td></tr>
                  <tr class="clickable-row" data-plat="vinyl_warm"><td><strong>💿 แผ่นเสียง Vinyl Warm</strong></td><td class="num-col">-13.0 LUFS</td><td class="num-col">-1.5 dBTP</td><td class="num-col">7–12 LU</td><td>บังคับเบสโมโนเข้ม &lt;150 Hz + คุมปลายแหลมกันเข็มกระโดด</td></tr>
                </tbody>
              </table>`
);

// 6. Bundle trained ZERODAY-Net v2 weights (if dsp/zeroday-brain-v2.json exists!) + modular DSP + UI controller
const brainJsonPath = path.join(ROOT, 'dsp', 'zeroday-brain-v2.json');
let brainScriptChunk = '';
if (fs.existsSync(brainJsonPath)) {
  const brainRaw = fs.readFileSync(brainJsonPath, 'utf8').trim();
  const parsedBrain = JSON.parse(brainRaw);
  brainScriptChunk = `/* ==================== TRAINED NEURAL WEIGHTS: ${parsedBrain.version || 'ZERODAY-Net-v2'} ==================== */\nwindow.ZERODAY_BRAIN_V2 = ${brainRaw};\n\n`;
  markup = markup.replace(
    /⚡ ZERODAY-M One-Click Perceptual Auto-Mastering v[\d.]+[^<]*/,
    `🧠 ZERODAY-M v7.2 · Neural Brain Embedded (${parsedBrain.version || 'ZERODAY-Net v2'} · 16 Venues · $0 API)`
  );
  console.log('Embedded trained ZERODAY-Net v2 neural brain:', (Buffer.byteLength(brainRaw, 'utf8') / 1024).toFixed(1), 'KB');
}

const moduleFiles = [
  'dsp/primitives.js',
  'dsp/metering.js',
  'dsp/restoration.js',
  'dsp/dynamics.js',
  'dsp/engine.js',
  'dsp/controller.js',
  'dsp/exporter.js',
  'dsp/ui-app.js'
];

const bundledJs = brainScriptChunk + moduleFiles.map(rel => {
  const full = path.join(ROOT, rel);
  const code = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
  return `/* ==================== MODULE: ${rel} ==================== */\n${code}`;
}).join('\n\n');

const finalHtml = `${markup}<script>\n${bundledJs}\n</script>\n</body>\n</html>\n`;
fs.writeFileSync(INDEX_PATH, finalHtml, 'utf8');
console.log('Built standalone index.html successfully:', Buffer.byteLength(finalHtml, 'utf8'), 'bytes');
