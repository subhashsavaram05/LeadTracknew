import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Pure-JS PNG generator using zlib deflate + CRC32 (no native deps required).
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function insideRoundedRect(x, y, rx, ry, rw, rh, rad) {
  if (x < rx || x > rx + rw || y < ry || y > ry + rh) return false;
  const cx = Math.max(rx + rad, Math.min(x, rx + rw - rad));
  const cy = Math.max(ry + rad, Math.min(y, ry + rh - rad));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= rad * rad;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function renderIcon(size, maskable) {
  const rgba = Buffer.alloc(size * size * 4);
  // Maskable keeps artwork strictly within the central 70% safe zone (15% padding per side)
  const scale = maskable ? 0.72 : 1.0;
  const offset = (1 - scale) * 0.5;

  const sample = (sx, sy) => {
    // Background navy gradient (#0B1F3A -> #102B52)
    const t = (sx + sy) * 0.5;
    let r = Math.round(11 + 6 * t);
    let g = Math.round(31 + 14 * t);
    let b = Math.round(58 + 26 * t);
    let a = 255;

    if (!maskable) {
      if (!insideRoundedRect(sx * 512, sy * 512, 0, 0, 512, 512, 108)) {
        return [0, 0, 0, 0];
      }
    }

    const u = ((sx - offset) / scale) * 512;
    const v = ((sy - offset) / scale) * 512;

    // Subtle inner frame for non-maskable
    if (!maskable) {
      const inOuter = insideRoundedRect(u, v, 32, 32, 448, 448, 86);
      const inInner = insideRoundedRect(u, v, 36, 36, 440, 440, 82);
      if (inOuter && !inInner) {
        r = Math.round(r * 0.5 + 30 * 0.5);
        g = Math.round(g * 0.5 + 58 * 0.5);
        b = Math.round(b * 0.5 + 110 * 0.5);
      }
    }

    // Three rising track bars
    if (insideRoundedRect(u, v, 128, 296, 56, 96, 12)) {
      return [59, 130, 246, 255]; // #3B82F6
    }
    if (insideRoundedRect(u, v, 228, 232, 56, 160, 12)) {
      return [96, 165, 250, 255]; // #60A5FA
    }
    if (insideRoundedRect(u, v, 328, 168, 56, 224, 12)) {
      return [255, 255, 255, 255]; // #FFFFFF
    }

    // Upward trend line
    const d1 = distToSegment(u, v, 132, 232, 242, 152);
    const d2 = distToSegment(u, v, 242, 152, 302, 192);
    const d3 = distToSegment(u, v, 302, 192, 382, 120);
    const d4 = distToSegment(u, v, 336, 118, 386, 118);
    const d5 = distToSegment(u, v, 386, 118, 386, 168);
    if (Math.min(d1, d2, d3, d4, d5) <= 9.5) {
      return [147, 197, 253, 255]; // #93C5FD
    }

    return [r, g, b, a];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 2x2 supersampling for crisp edges
      let rr = 0, gg = 0, bb = 0, aa = 0;
      const offs = [0.25, 0.75];
      for (const ox of offs) {
        for (const oy of offs) {
          const [r, g, b, a] = sample((x + ox) / size, (y + oy) / size);
          rr += r * a;
          gg += g * a;
          bb += b * a;
          aa += a;
        }
      }
      const idx = (y * size + x) * 4;
      if (aa === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        rgba[idx] = Math.round(rr / aa);
        rgba[idx + 1] = Math.round(gg / aa);
        rgba[idx + 2] = Math.round(bb / aa);
        rgba[idx + 3] = Math.round(aa / 4);
      }
    }
  }

  return encodePng(size, size, rgba);
}

const outDir = path.resolve('public');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'pwa-192x192.png'), renderIcon(192, false));
fs.writeFileSync(path.join(outDir, 'pwa-512x512.png'), renderIcon(512, false));
fs.writeFileSync(path.join(outDir, 'pwa-maskable-512x512.png'), renderIcon(512, true));
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), renderIcon(180, false));
console.log('Generated PWA PNG icons in public/.');
