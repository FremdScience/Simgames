import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('architecture boundaries', () => {
  it('simulation and shared code never touch the DOM, Pixi or UI', () => {
    const root = new URL('../src/', import.meta.url).pathname;
    const bad: string[] = [];
    for (const dir of ['sim', 'shared', 'save/serialize.ts', 'save/migrations.ts', 'config']) {
      const p = join(root, dir);
      const list = statSync(p).isDirectory() ? files(p) : [p];
      for (const f of list) {
        const src = readFileSync(f, 'utf8');
        if (/from ['"](pixi\.js|preact|@preact)/.test(src) || /from ['"]\.\.\/(render|ui|audio)\//.test(src)
          || /\b(document|window)\.[A-Za-z_]/.test(src) || /Math\.random\(/.test(src)) bad.push(f);
      }
    }
    expect(bad).toEqual([]);
  });
});
