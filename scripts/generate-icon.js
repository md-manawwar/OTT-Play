const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Signed distance to a rounded box centered at (0,0) with half-extents (bx, by) and corner radius r
function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// Signed distance to a triangle
function sdTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const e0x = bx - ax, e0y = by - ay;
  const e1x = cx - bx, e1y = cy - by;
  const e2x = ax - cx, e2y = ay - cy;

  const v0x = px - ax, v0y = py - ay;
  const v1x = px - bx, v1y = py - by;
  const v2x = px - cx, v2y = py - cy;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const dot = (ux, uy, vx, vy) => ux * vx + uy * vy;

  const t0 = clamp(dot(v0x, v0y, e0x, e0y) / dot(e0x, e0y, e0x, e0y), 0, 1);
  const t1 = clamp(dot(v1x, v1y, e1x, e1y) / dot(e1x, e1y, e1x, e1y), 0, 1);
  const t2 = clamp(dot(v2x, v2y, e2x, e2y) / dot(e2x, e2y, e2x, e2y), 0, 1);

  const pq0x = v0x - e0x * t0, pq0y = v0y - e0y * t0;
  const pq1x = v1x - e1x * t1, pq1y = v1y - e1y * t1;
  const pq2x = v2x - e2x * t2, pq2y = v2y - e2y * t2;

  const s = Math.sign(e0x * e2y - e0y * e2x);
  const d0 = dot(pq0x, pq0y, pq0x, pq0y);
  const d1 = dot(pq1x, pq1y, pq1x, pq1y);
  const d2 = dot(pq2x, pq2y, pq2x, pq2y);

  const c0 = s * (v0x * e0y - v0y * e0x);
  const c1 = s * (v1x * e1y - v1y * e1x);
  const c2 = s * (v2x * e2y - v2y * e2x);

  const minD = Math.min(d0, d1, d2);
  const minC = Math.min(c0, c1, c2);
  return -Math.sqrt(minD) * Math.sign(minC);
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function renderIconRGBA(size) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = 3; // 3x3 supersampling for crisp edges
  const invSize = 1 / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) * invSize * 2 - 1; // [-1, 1]
          const v = (y + (sy + 0.5) / ss) * invSize * 2 - 1; // [-1, 1]

          // Outer squircle card
          const cardDist = sdRoundedBox(u, v, 0.88, 0.88, 0.34);
          const cardAlpha = 1 - smoothstep(-0.015, 0.015, cardDist);

          if (cardAlpha <= 0.001) {
            continue;
          }

          // Background gradient inside card (#18181b -> #0a0a0c) + subtle orange radial glow
          const rad = Math.hypot(u - 0.04, v);
          const glow = Math.exp(-rad * rad * 3.4);
          const diag = (u + v) * 0.5;

          let r = 14 + (1 - diag) * 6 + glow * 42;
          let g = 14 + (1 - diag) * 5 + glow * 19;
          let b = 17 + (1 - diag) * 6 + glow * 2;

          // Subtle orange accent border ring
          const ringDist = Math.abs(cardDist + 0.042);
          const ringMask = 1 - smoothstep(0.0, 0.022, ringDist);
          const ringGlow = (0.35 + 0.45 * Math.max(0, 1 - (u + 1) * 0.45));
          r = r * (1 - ringMask * 0.75) + (255 * ringGlow) * (ringMask * 0.75);
          g = g * (1 - ringMask * 0.75) + (140 * ringGlow) * (ringMask * 0.75);
          b = b * (1 - ringMask * 0.75) + (10 * ringGlow) * (ringMask * 0.75);

          // Inner circular pill halo behind play triangle
          const haloDist = Math.hypot(u, v) - 0.56;
          const haloRing = 1 - smoothstep(0.0, 0.025, Math.abs(haloDist));
          r = r * (1 - haloRing * 0.25) + 255 * (haloRing * 0.25);
          g = g * (1 - haloRing * 0.25) + 140 * (haloRing * 0.25);
          b = b * (1 - haloRing * 0.25) + 0 * (haloRing * 0.25);

          // Rounded play triangle shifted slightly right for optical centering
          const triDist = sdTriangle(u, v, -0.20, -0.34, 0.42, 0.0, -0.20, 0.34) - 0.055;
          // Soft drop shadow for triangle
          const shadowDist = sdTriangle(u, v - 0.03, -0.20, -0.34, 0.42, 0.0, -0.20, 0.34) - 0.055;
          const shadowMask = (1 - smoothstep(-0.04, 0.08, shadowDist)) * 0.55;
          r *= (1 - shadowMask);
          g *= (1 - shadowMask);
          b *= (1 - shadowMask);

          const triMask = 1 - smoothstep(-0.015, 0.015, triDist);
          if (triMask > 0) {
            // Vibrant OTT Play orange gradient (#ffae2b -> #ff7300 -> #e85500)
            const tGrad = Math.max(0, Math.min(1, (v + 0.38) / 0.76));
            const tr = 255;
            const tg = 168 - tGrad * 68; // 168 -> 100
            const tb = 36 - tGrad * 36;  // 36 -> 0
            r = r * (1 - triMask) + tr * triMask;
            g = g * (1 - triMask) + tg * triMask;
            b = b * (1 - triMask) + tb * triMask;
          }

          rAcc += r * cardAlpha;
          gAcc += g * cardAlpha;
          bAcc += b * cardAlpha;
          aAcc += cardAlpha;
        }
      }

      const samples = ss * ss;
      const a = Math.min(1, aAcc / samples);
      const idx = (y * size + x) * 4;
      if (a > 0.001) {
        buf[idx] = Math.round(Math.min(255, (rAcc / samples) / a));
        buf[idx + 1] = Math.round(Math.min(255, (gAcc / samples) / a));
        buf[idx + 2] = Math.round(Math.min(255, (bAcc / samples) / a));
        buf[idx + 3] = Math.round(a * 255);
      }
    }
  }
  return buf;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(size, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// Encode a 32-bit BGRA DIB ICO image entry (best compatibility with Windows & NSIS/rcedit)
function encodeBMPFrame(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);          // biSize
  header.writeInt32LE(size, 4);         // biWidth
  header.writeInt32LE(size * 2, 8);     // biHeight (XOR + AND)
  header.writeUInt16LE(1, 12);          // biPlanes
  header.writeUInt16LE(32, 14);         // biBitCount
  header.writeUInt32LE(0, 16);          // biCompression (BI_RGB)
  const xorSize = size * size * 4;
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andSize = andRowBytes * size;
  header.writeUInt32LE(xorSize + andSize, 20);

  const xorBuf = Buffer.alloc(xorSize);
  const andBuf = Buffer.alloc(andSize);

  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y; // bottom-up DIB
    for (let x = 0; x < size; x++) {
      const s = (srcY * size + x) * 4;
      const d = (y * size + x) * 4;
      xorBuf[d] = rgba[s + 2];     // B
      xorBuf[d + 1] = rgba[s + 1]; // G
      xorBuf[d + 2] = rgba[s];     // R
      xorBuf[d + 3] = rgba[s + 3]; // A
      if (rgba[s + 3] < 128) {
        andBuf[y * andRowBytes + (x >> 3)] |= (0x80 >> (x & 7));
      }
    }
  }
  return Buffer.concat([header, xorBuf, andBuf]);
}

function buildICO(sizes) {
  const images = sizes.map((size) => {
    const rgba = renderIconRGBA(size);
    const data = size >= 256 ? encodePNG(size, rgba) : encodeBMPFrame(size, rgba);
    return { size, data };
  });

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(images.length, 4);

  const entries = Buffer.alloc(images.length * 16);
  let offset = 6 + entries.length;

  images.forEach((img, i) => {
    const e = i * 16;
    entries[e] = img.size >= 256 ? 0 : img.size;
    entries[e + 1] = img.size >= 256 ? 0 : img.size;
    entries[e + 2] = 0; // palette
    entries[e + 3] = 0; // reserved
    entries.writeUInt16LE(1, e + 4);  // planes
    entries.writeUInt16LE(32, e + 6); // bpp
    entries.writeUInt32LE(img.data.length, e + 8);
    entries.writeUInt32LE(offset, e + 12);
    offset += img.data.length;
  });

  return Buffer.concat([header, entries, ...images.map((i) => i.data)]);
}

const rootDir = path.resolve(__dirname, '..');
const buildDir = path.join(rootDir, 'build');
fs.mkdirSync(buildDir, { recursive: true });

const png512 = encodePNG(512, renderIconRGBA(512));
fs.writeFileSync(path.join(rootDir, 'icon.png'), png512);
fs.writeFileSync(path.join(buildDir, 'icon.png'), png512);

const ico = buildICO([16, 24, 32, 48, 64, 128, 256]);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico);

console.log('Generated icon.png (512x512) and build/icon.ico (16..256)');
