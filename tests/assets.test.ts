import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Repository root (this file lives in <root>/tests/).
const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Directories that are never scanned.
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'screenshots']);

// Binary media / asset extensions that must not be committed (see ASSETS.md).
const FORBIDDEN_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tga', '.dds',
  '.ktx', '.ktx2', '.exr', '.hdr',
  '.glb', '.gltf', '.obj', '.fbx', '.dae', '.blend',
  '.mp3', '.wav', '.ogg', '.flac', '.mp4', '.webm',
  '.woff', '.woff2', '.ttf', '.otf',
]);

// SVG is permitted only under tools/.
const SVG_EXTENSION = '.svg';
const SVG_ALLOWED_PREFIX = 'tools/';

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function toRepoPath(full: string): string {
  return relative(ROOT, full).split(sep).join('/');
}

describe('asset policy', () => {
  const files = walk(ROOT).map(toRepoPath);

  it('contains no forbidden binary media files', () => {
    const offenders = files.filter((p) => {
      const ext = extname(p).toLowerCase();
      if (FORBIDDEN_EXTENSIONS.has(ext)) return true;
      if (ext === SVG_EXTENSION && !p.startsWith(SVG_ALLOWED_PREFIX)) return true;
      return false;
    });
    expect(offenders, `binary media files found:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('runtime dependencies are exactly ["three"]', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(['three']);
  });
});
