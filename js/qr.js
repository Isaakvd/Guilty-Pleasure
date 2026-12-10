/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, EC Level M, Versions 1..10).
 * Generates crisp, real-camera-scannable SVG QR codes for Hitster-style Spotify links
 * and local Wi-Fi Club Room join URLs.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(function initGaloisField() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

// Version specs for EC Level M: [totalCodewords, ecPerBlock, blocksGroup1, dataGroup1, blocksGroup2, dataGroup2]
const VERSION_SPECS_M = [
  null,
  [26, 10, 1, 16, 0, 0],     // V1  (21x21)  max 14 bytes
  [44, 16, 1, 28, 0, 0],     // V2  (25x25)  max 26 bytes
  [70, 26, 1, 44, 0, 0],     // V3  (29x29)  max 42 bytes
  [100, 18, 2, 32, 0, 0],    // V4  (33x33)  max 62 bytes
  [134, 24, 2, 43, 0, 0],    // V5  (37x37)  max 84 bytes
  [172, 16, 4, 27, 0, 0],    // V6  (41x41)  max 106 bytes
  [196, 18, 4, 31, 0, 0],    // V7  (45x45)  max 122 bytes
  [242, 22, 2, 38, 2, 39],   // V8  (49x49)  max 152 bytes
  [292, 22, 3, 36, 2, 37],   // V9  (53x53)  max 180 bytes
  [346, 26, 4, 43, 1, 44],   // V10 (57x57)  max 213 bytes
];

const ALIGNMENT_POSITIONS = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// Precomputed 15-bit format info strings for EC Level M (00) + mask 0..7
const FORMAT_INFO_M = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b,
  0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

// 18-bit version info for versions 7..10
const VERSION_INFO = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

function selectVersion(byteLen) {
  for (let v = 1; v < VERSION_SPECS_M.length; v++) {
    const [, , b1, d1, b2, d2] = VERSION_SPECS_M[v];
    const totalDataBytes = b1 * d1 + b2 * d2;
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    const maxBytes = Math.floor((totalDataBytes * 8 - headerBits) / 8);
    if (byteLen <= maxBytes) return v;
  }
  return -1;
}

function buildCodewords(bytes, version) {
  const [, ecPerBlock, b1, d1, b2, d2] = VERSION_SPECS_M[version];
  const totalData = b1 * d1 + b2 * d2;
  const bits = [];

  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode indicator: Byte = 0100
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = totalData * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    data.push(val);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (data.length < totalData) {
    data.push(padBytes[padIdx % 2]);
    padIdx++;
  }

  // Split into RS blocks
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < b1; i++) {
    const slice = data.slice(offset, offset + d1);
    offset += d1;
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, ecPerBlock));
  }
  for (let i = 0; i < b2; i++) {
    const slice = data.slice(offset, offset + d2);
    offset += d2;
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, ecPerBlock));
  }

  // Interleave data codewords, then EC codewords
  const out = [];
  const maxDataLen = Math.max(d1, d2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      out.push(ec[i]);
    }
  }
  return out;
}

function createEmptyMatrix(size) {
  return Array.from({ length: size }, () => new Int8Array(size)); // 0=unset, 1=dark, -1=light
}

function createBoolMatrix(size) {
  return Array.from({ length: size }, () => new Uint8Array(size));
}

function setFunc(matrix, isFunc, r, c, dark) {
  if (r < 0 || c < 0 || r >= matrix.length || c >= matrix.length) return;
  matrix[r][c] = dark ? 1 : -1;
  isFunc[r][c] = 1;
}

function drawFinder(matrix, isFunc, row, col) {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || c < 0 || r >= matrix.length || c >= matrix.length) continue;
      const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const center = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setFunc(matrix, isFunc, r, c, inside && (border || center));
    }
  }
}

function drawAlignment(matrix, isFunc, row, col) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunc(matrix, isFunc, row + dr, col + dc, dist !== 1);
    }
  }
}

function reserveFormatAndVersion(matrix, isFunc, version) {
  const size = matrix.length;
  // Format areas
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(matrix, isFunc, 8, i, false);
      setFunc(matrix, isFunc, i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(matrix, isFunc, 8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i++) {
    setFunc(matrix, isFunc, size - 1 - i, 8, false);
  }
  // Dark module
  setFunc(matrix, isFunc, size - 8, 8, true);

  // Version info (V7+)
  if (version >= 7 && VERSION_INFO[version]) {
    const bits = VERSION_INFO[version];
    for (let i = 0; i < 18; i++) {
      const dark = Boolean((bits >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(matrix, isFunc, a, b, dark);
      setFunc(matrix, isFunc, b, a, dark);
    }
  }
}

function drawFormatBits(matrix, mask) {
  const size = matrix.length;
  const bits = FORMAT_INFO_M[mask];
  const bitAt = (i) => ((bits >>> i) & 1) === 1;

  // Around top-left finder
  const topLeftCoords = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  for (let i = 0; i < 15; i++) {
    const [r, c] = topLeftCoords[i];
    matrix[r][c] = bitAt(14 - i) ? 1 : -1;
  }

  // Bottom-left & top-right
  for (let i = 0; i < 7; i++) {
    matrix[size - 1 - i][8] = bitAt(14 - i) ? 1 : -1;
  }
  for (let i = 0; i < 8; i++) {
    matrix[8][size - 8 + i] = bitAt(7 - i) ? 1 : -1;
  }
}

function placeDataBits(matrix, isFunc, codewords) {
  const size = matrix.length;
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  let upward = true;

  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let i = 0; i < size; i++) {
      const row = upward ? size - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (isFunc[row][c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const byteVal = codewords[bitIndex >>> 3];
          dark = ((byteVal >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
        matrix[row][c] = dark ? 1 : -1;
      }
    }
    upward = !upward;
  }
}

function maskPredicate(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function evaluatePenalty(matrix) {
  const n = matrix.length;
  let penalty = 0;

  // Rule 1: adjacent modules in row/col
  for (let r = 0; r < n; r++) {
    let runColor = matrix[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c++) {
      if (matrix[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = matrix[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  for (let c = 0; c < n; c++) {
    let runColor = matrix[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r++) {
      if (matrix[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = matrix[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = matrix[r][c];
      if (v === matrix[r][c + 1] && v === matrix[r + 1][c] && v === matrix[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark ratio balance
  let darkCount = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c] === 1) darkCount++;
    }
  }
  const ratio = (darkCount * 100) / (n * n);
  const k = Math.floor(Math.abs(ratio - 50) / 5);
  penalty += k * 10;

  return penalty;
}

export function encodeQRMatrix(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  const version = selectVersion(bytes.length);
  if (version < 1) {
    throw new Error("QR payload too long (max 213 bytes)");
  }

  const size = version * 4 + 17;
  const codewords = buildCodewords(bytes, version);
  const baseMatrix = createEmptyMatrix(size);
  const isFunc = createBoolMatrix(size);

  // Finder patterns
  drawFinder(baseMatrix, isFunc, 0, 0);
  drawFinder(baseMatrix, isFunc, 0, size - 7);
  drawFinder(baseMatrix, isFunc, size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(baseMatrix, isFunc, 6, i, i % 2 === 0);
    setFunc(baseMatrix, isFunc, i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const pos = ALIGNMENT_POSITIONS[version];
  for (const r of pos) {
    for (const c of pos) {
      if (isFunc[r][c]) continue;
      drawAlignment(baseMatrix, isFunc, r, c);
    }
  }

  reserveFormatAndVersion(baseMatrix, isFunc, version);
  placeDataBits(baseMatrix, isFunc, codewords);

  // Evaluate all 8 masks and pick lowest penalty
  let bestMask = 0;
  let bestScore = Infinity;
  let bestMatrix = null;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseMatrix.map((row) => new Int8Array(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskPredicate(mask, r, c)) {
          candidate[r][c] = candidate[r][c] === 1 ? -1 : 1;
        }
      }
    }
    drawFormatBits(candidate, mask);
    const score = evaluatePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMatrix = candidate;
      bestMask = mask;
    }
  }

  return { matrix: bestMatrix, size, version, mask: bestMask };
}

export function renderQRSvg(text, { fg = "#121614", bg = "#F5F2E9", quietZone = 3, ariaLabel = "QR code" } = {}) {
  try {
    const { matrix, size } = encodeQRMatrix(text);
    const total = size + quietZone * 2;
    const paths = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (matrix[r][c] === 1) {
          paths.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
        }
      }
    }
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="${escapeAttr(ariaLabel)}" shape-rendering="crispEdges">`,
      `<rect width="${total}" height="${total}" fill="${bg}" />`,
      `<path d="${paths.join("")}" fill="${fg}" />`,
      `</svg>`,
    ].join("");
  } catch {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" role="img" aria-label="QR unavailable"><rect width="100" height="100" fill="${bg}"/><text x="50" y="54" text-anchor="middle" font-size="11" fill="${fg}">QR too long</text></svg>`;
  }
}

function escapeAttr(str) {
  return String(str).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
