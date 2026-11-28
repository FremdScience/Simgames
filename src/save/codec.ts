/** Typed array <-> base64 encoding used inside save files. */
type TAName = 'u8' | 'u32' | 'i32' | 'f32';
export interface EncodedArray {
  $ta: TAName;
  b64: string;
}

export function encodeTA(arr: Uint8Array | Uint32Array | Int32Array | Float32Array): EncodedArray {
  const name: TAName = arr instanceof Uint8Array ? 'u8' : arr instanceof Uint32Array ? 'u32' : arr instanceof Int32Array ? 'i32' : 'f32';
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  return { $ta: name, b64: bytesToBase64(bytes) };
}

export function decodeTA(e: EncodedArray): Uint8Array | Uint32Array | Int32Array | Float32Array {
  const bytes = base64ToBytes(e.b64);
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  switch (e.$ta) {
    case 'u8': return new Uint8Array(buf);
    case 'u32': return new Uint32Array(buf);
    case 'i32': return new Int32Array(buf);
    case 'f32': return new Float32Array(buf);
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
