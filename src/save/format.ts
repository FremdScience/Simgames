/**
 * .simbuilder file format: gzip-compressed JSON of a SaveFile.
 */
import { runMigrations } from './migrations';
import type { SaveFile } from './serialize';

export const FILE_EXTENSION = '.simbuilder';

export async function gzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function encodeSaveFile(save: SaveFile): Promise<Uint8Array> {
  const json = JSON.stringify(save);
  return gzip(new TextEncoder().encode(json));
}

/** Decode, validate and migrate a .simbuilder file to the current version. */
export async function decodeSaveFile(bytes: Uint8Array): Promise<SaveFile> {
  let json: string;
  try {
    const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzip(bytes) : bytes; // accept uncompressed JSON too
    json = new TextDecoder().decode(raw);
  } catch {
    throw new Error('Could not read this file. It may be damaged or not a SimBuilder save.');
  }
  let obj: unknown;
  try {
    obj = JSON.parse(json);
  } catch {
    throw new Error('This file is not a valid SimBuilder save (bad JSON).');
  }
  return runMigrations(obj) as SaveFile;
}

export function saveFileName(cityName: string, year: number): string {
  const safe = cityName.replace(/[^a-z0-9_\- ]/gi, '').trim().replace(/\s+/g, '_') || 'city';
  return `${safe}_${year}${FILE_EXTENSION}`;
}
