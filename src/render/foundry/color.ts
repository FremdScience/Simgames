/** Small color helpers for the sprite foundry. Colors are [r, g, b] in 0..255. */
export type RGB = [number, number, number];

export function hex(h: string): RGB {
  const v = parseInt(h.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function scale(c: RGB, k: number): RGB {
  return [c[0] * k, c[1] * k, c[2] * k];
}

export function jitter(c: RGB, amount: number, r: number): RGB {
  const k = 1 + (r - 0.5) * amount;
  return [c[0] * k, c[1] * k, c[2] * k];
}

/** Shift hue-ish by mixing toward a target, used to vary palettes. */
export function tint(c: RGB, t: RGB, k: number): RGB {
  return mix(c, t, k);
}

export const PAL = {
  // Walls
  siding: ['#e8e1cf', '#d9cdb0', '#c9d6d8', '#d8c6a8', '#b9c9b0', '#e6d3b8', '#cdbfa8', '#f0ead8', '#c4cfe0', '#e0c9c0', '#a9bccb', '#d6d2b2'].map(hex),
  brick: ['#a0523d', '#8e4a3a', '#b0634a', '#7f4536', '#9c6a52', '#b07a5c', '#8a5a48'].map(hex),
  stucco: ['#e2d3b5', '#d8c3a0', '#efe2c8', '#cfc0a8', '#e8d8c0', '#d4b896', '#c9b8a0'].map(hex),
  concrete: ['#bfbab0', '#a8a49c', '#cac6bc', '#9e9b94', '#b5b0a6', '#d2cec4'].map(hex),
  metal: ['#9aa3a8', '#8c969c', '#a8aeb0', '#b4b0a0', '#7f8b8f', '#a09a8a', '#8fa0a0', '#b8bcb8'].map(hex),
  // Roofs
  shingle: ['#5a5550', '#4a4642', '#6b5a4a', '#4f5660', '#5e4a40', '#3f4448', '#6a6258', '#556070'].map(hex),
  terracotta: ['#b0583a', '#a04a32', '#c06a48'].map(hex),
  flatRoof: ['#8a8680', '#7c7872', '#94908a', '#6e6c68', '#a09c94'].map(hex),
  // Accents
  trim: ['#f4f1e8', '#ffffff', '#e8e0cc', '#3c3a38', '#5a4a3c'].map(hex),
  door: ['#6a3a2a', '#2f4a5a', '#7a2a2a', '#3a5a3a', '#4a3a2a', '#d8d0c0'].map(hex),
  awning: ['#c0392b', '#2e7d4f', '#2a5d9f', '#d68a1a', '#7a3a8a', '#1f8a8a', '#b8b020'].map(hex),
  sign: ['#d33a2c', '#f2b01e', '#2c6fd3', '#28a060', '#e8e8e8', '#e05a9a', '#ff7a1a'].map(hex),
  car: ['#c0392b', '#2a5d9f', '#e8e8e8', '#222222', '#7f8c8d', '#d4ac0d', '#1e8449', '#6c3483', '#a04000'].map(hex),
  glassDay: ['#5f7d95', '#4f6f86', '#6b8aa0', '#577a7e', '#6a7f9a', '#4a6a7a'].map(hex),
  curtain: ['#5a86a8', '#3f6e8c', '#6e98b0', '#4a7a78', '#7a8ea8', '#2f5a78', '#8aa8b8', '#5a7088'].map(hex),
  grass: hex('#6a9a3c'),
  pavement: hex('#a8a59e'),
  asphalt: hex('#4a4b4d'),
};
