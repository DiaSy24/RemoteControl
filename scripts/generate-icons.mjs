// Generates all desktop (.ico, .png, tray PNGs) and web/PWA (SVG, ICO, PNG,
// Apple Touch, Android maskable) icons from the single RemoteControl brand mark
// (royal blue #245fce rounded square + white monitor & smartphone "devices" glyph).
//
// Usage: node scripts/generate-icons.mjs

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const hostBuildDir = join(root, "packages", "host", "build");
const webPublicDir = join(root, "packages", "web", "public");

// Brand palette matching packages/shared/src/theme.css (--blue: #245fce)
const BRAND_BLUE = [0x24, 0x5f, 0xce];
const WHITE = [0xff, 0xff, 0xff];

// Exact "devices" icon path from packages/shared/src/ui.ts in 24x24 viewBox:
// M10 17H2V5h16v3 M6 20h4 M14 11h8v11h-8z
const DEVICES_SEGMENTS = [
  [10, 17, 2, 17],
  [2, 17, 2, 5],
  [2, 5, 18, 5],
  [18, 5, 18, 8],
  [6, 20, 10, 20],
  [14, 11, 22, 11],
  [22, 11, 22, 22],
  [22, 22, 14, 22],
  [14, 22, 14, 11],
];

// Visual center of the 24x24 glyph (x: 2..22 => 12, y: 5..22 => 13.5)
const GLYPH_CENTER_X = 12;
const GLYPH_CENTER_Y = 13.5;

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function distToGlyph(gx, gy) {
  let minD = Infinity;
  for (let i = 0; i < DEVICES_SEGMENTS.length; i++) {
    const s = DEVICES_SEGMENTS[i];
    const d = distToSegment(gx, gy, s[0], s[1], s[2], s[3]);
    if (d < minD) minD = d;
  }
  return minD;
}

// Signed distance to rounded rectangle centered at (cx, cy) with half-extents (hx, hy) and corner radius r.
function sdRoundedRect(px, py, cx, cy, hx, hy, r) {
  const qx = Math.abs(px - cx) - (hx - r);
  const qy = Math.abs(py - cy) - (hy - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * Renders the RemoteControl logo to an RGBA Uint8Array using analytical SDF + 4x4 supersampling.
 */
function renderLogoRgba(size, options = {}) {
  const {
    fullBleed = false,
    glyphScale = fullBleed ? 0.56 : size <= 32 ? 0.68 : 0.62,
    strokeWidth = size <= 16 ? 2.05 : size <= 24 ? 2.15 : size <= 32 ? 2.05 : 1.9,
    cornerRadiusRatio = 0.26,
  } = options;

  const rgba = new Uint8Array(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const half = size / 2;
  const radius = size * cornerRadiusRatio;
  const unitsPerPx = 24 / (size * glyphScale);
  const strokeHalf = strokeWidth / 2;

  // Use 4x4 supersampling for small/medium icons and 2x2 for 512px (fast + smooth)
  const ss = size <= 192 ? 4 : 2;
  const invSs = 1 / ss;
  const sampleCount = ss * ss;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < ss; sy++) {
        const py = y + (sy + 0.5) * invSs;
        const gy = (py - cy) * unitsPerPx + GLYPH_CENTER_Y;
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) * invSs;

          let bgAlpha = 1;
          if (!fullBleed) {
            const dBg = sdRoundedRect(px, py, cx, cy, half, half, radius);
            if (dBg >= 0.5) continue;
            bgAlpha = dBg <= -0.5 ? 1 : 0.5 - dBg;
          }

          const gx = (px - cx) * unitsPerPx + GLYPH_CENTER_X;
          const dGlyphPx = (distToGlyph(gx, gy) - strokeHalf) / unitsPerPx;
          let fgAlpha = 0;
          if (dGlyphPx <= -0.5) fgAlpha = 1;
          else if (dGlyphPx < 0.5) fgAlpha = 0.5 - dGlyphPx;

          // Premultiplied blend of white glyph over brand blue background
          const r = BRAND_BLUE[0] * (1 - fgAlpha) + WHITE[0] * fgAlpha;
          const g = BRAND_BLUE[1] * (1 - fgAlpha) + WHITE[1] * fgAlpha;
          const b = BRAND_BLUE[2] * (1 - fgAlpha) + WHITE[2] * fgAlpha;

          accR += r * bgAlpha;
          accG += g * bgAlpha;
          accB += b * bgAlpha;
          accA += bgAlpha;
        }
      }

      const idx = (y * size + x) * 4;
      if (accA > 0) {
        rgba[idx] = Math.round(accR / accA);
        rgba[idx + 1] = Math.round(accG / accA);
        rgba[idx + 2] = Math.round(accB / accA);
        rgba[idx + 3] = Math.round((accA / sampleCount) * 255);
      }
    }
  }
  return rgba;
}

// ---- Minimal IEEE CRC32 + PNG encoder ----

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

// ---- Windows / NSIS compatible multi-resolution ICO encoder ----
// Encodes <=48px frames as 32-bit BGRA BMP/DIB + AND mask (100% compatible with
// makensis, rcedit, Win32 Shell, browsers) and >48px frames as embedded PNGs.

function encodeDibEntry(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(size, 4); // biWidth
  header.writeInt32LE(size * 2, 8); // biHeight (XOR + AND)
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // BI_RGB
  header.writeUInt32LE(size * size * 4, 20); // biSizeImage

  const xorMask = Buffer.alloc(size * size * 4);
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andMask = Buffer.alloc(andRowBytes * size);

  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y; // BMP is bottom-up
    for (let x = 0; x < size; x++) {
      const srcIdx = (srcY * size + x) * 4;
      const dstIdx = (y * size + x) * 4;
      xorMask[dstIdx] = rgba[srcIdx + 2]; // B
      xorMask[dstIdx + 1] = rgba[srcIdx + 1]; // G
      xorMask[dstIdx + 2] = rgba[srcIdx]; // R
      xorMask[dstIdx + 3] = rgba[srcIdx + 3]; // A

      if (rgba[srcIdx + 3] < 128) {
        andMask[y * andRowBytes + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return Buffer.concat([header, xorMask, andMask]);
}

function encodeIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICON
  header.writeUInt16LE(frames.length, 4);

  const dirEntries = [];
  const payloads = [];
  let offset = 6 + frames.length * 16;

  for (const { size, rgba } of frames) {
    const payload = size <= 48 ? encodeDibEntry(size, rgba) : encodePng(size, size, rgba);
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bit count
    entry.writeUInt32LE(payload.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    payloads.push(payload);
    offset += payload.length;
  }

  return Buffer.concat([header, ...dirEntries, ...payloads]);
}

function buildBrandSvg() {
  // 512x512 crisp vector matching the exact brand mark (#245fce rounded square + white devices glyph)
  // Scale 24-unit glyph to 0.62 * 512 = 317.44 (factor = 13.2267), optically centered on (256, 256)
  const scale = (512 * 0.62) / 24;
  const tx = (256 - GLYPH_CENTER_X * scale).toFixed(2);
  const ty = (256 - GLYPH_CENTER_Y * scale).toFixed(2);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="133" fill="#245fce"/>
  <g transform="translate(${tx} ${ty}) scale(${scale.toFixed(4)})" fill="none" stroke="#ffffff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
    <path d="M10 17H2V5h16v3 M6 20h4 M14 11h8v11h-8z"/>
  </g>
</svg>
`;
}

// ---- Generate all assets ----

mkdirSync(hostBuildDir, { recursive: true });
mkdirSync(webPublicDir, { recursive: true });

// Desktop / Windows ICO (multi-DPI: 16, 24, 32, 48, 64, 128, 256)
const winSizes = [16, 24, 32, 48, 64, 128, 256];
const winFrames = winSizes.map((size) => ({ size, rgba: renderLogoRgba(size) }));
writeFileSync(join(hostBuildDir, "icon.ico"), encodeIco(winFrames));

// Desktop PNG + System Tray PNGs (1x and 2x DPI)
writeFileSync(join(hostBuildDir, "icon.png"), encodePng(512, 512, renderLogoRgba(512)));
writeFileSync(join(hostBuildDir, "tray-16.png"), encodePng(16, 16, renderLogoRgba(16)));
writeFileSync(join(hostBuildDir, "tray-32.png"), encodePng(32, 32, renderLogoRgba(32)));

// Web / PWA / Mobile Home Screen icons
writeFileSync(join(webPublicDir, "icon.svg"), buildBrandSvg(), "utf-8");
writeFileSync(
  join(webPublicDir, "favicon.ico"),
  encodeIco([16, 32, 48].map((size) => ({ size, rgba: renderLogoRgba(size) }))),
);
writeFileSync(join(webPublicDir, "favicon-32x32.png"), encodePng(32, 32, renderLogoRgba(32)));
writeFileSync(
  join(webPublicDir, "apple-touch-icon.png"),
  encodePng(180, 180, renderLogoRgba(180, { fullBleed: true, glyphScale: 0.62 })),
);
writeFileSync(join(webPublicDir, "pwa-192x192.png"), encodePng(192, 192, renderLogoRgba(192)));
writeFileSync(join(webPublicDir, "pwa-512x512.png"), encodePng(512, 512, renderLogoRgba(512)));
writeFileSync(
  join(webPublicDir, "pwa-maskable-192x192.png"),
  encodePng(192, 192, renderLogoRgba(192, { fullBleed: true, glyphScale: 0.56 })),
);
writeFileSync(
  join(webPublicDir, "pwa-maskable-512x512.png"),
  encodePng(512, 512, renderLogoRgba(512, { fullBleed: true, glyphScale: 0.56 })),
);

console.log("Generated RemoteControl icons in packages/host/build and packages/web/public.");
