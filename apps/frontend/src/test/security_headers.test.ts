import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

interface HeaderBlock {
  path: string;
  headers: Record<string, string>;
}

function parseCloudflareHeaders(content: string): HeaderBlock[] {
  const blocks: HeaderBlock[] = [];
  let current: HeaderBlock | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) {
      continue;
    }

    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
      current = { path: line.trim(), headers: {} };
      blocks.push(current);
    } else if (current) {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        const name = line.slice(0, colonIdx).trim();
        const value = line.slice(colonIdx + 1).trim();
        current.headers[name.toLowerCase()] = value;
      }
    }
  }

  return blocks;
}

describe('Phase 5: Cloudflare Pages Security Headers (public/_headers)', () => {
  const headersPath = path.resolve(__dirname, '../../public/_headers');

  it('1. exists and defines global defense-in-depth security headers without breaking Google Fonts, assets, APIs, or clipboard', () => {
    expect(fs.existsSync(headersPath)).toBe(true);
    const content = fs.readFileSync(headersPath, 'utf-8');
    const blocks = parseCloudflareHeaders(content);

    const globalBlock = blocks.find((b) => b.path === '/*');
    expect(globalBlock).toBeDefined();
    const h = globalBlock!.headers;

    expect(h['x-frame-options']).toBe('DENY');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');

    // Clipboard writeText must NOT be disabled by Permissions-Policy
    expect(h['permissions-policy'] || '').not.toContain('clipboard-write=()');

    const csp = h['content-security-policy'];
    expect(csp).toBeDefined();

    // Script policy must stay strict (no unsafe-inline / unsafe-eval)
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);

    // Style & Font policies allow React inline styles and Google Fonts
    expect(csp).toContain("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com");
    expect(csp).toContain("font-src 'self' https://fonts.gstatic.com data:");

    // QR previews, same-origin API requests, and anti-clickjacking frame-ancestors
    expect(csp).toContain("img-src 'self' data: blob:");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
  });

  it('2. applies noindex X-Robots-Tag and no-store caching across /operator*, and /q/* paths', () => {
    const content = fs.readFileSync(headersPath, 'utf-8');
    const blocks = parseCloudflareHeaders(content);

    for (const protectedPath of ['/operator', '/operator/*', '/q/*']) {
      const block = blocks.find((b) => b.path === protectedPath);
      expect(block, `Missing _headers rule for ${protectedPath}`).toBeDefined();
      expect(block!.headers['x-robots-tag']).toContain('noindex');
      expect(block!.headers['x-robots-tag']).toContain('nofollow');
      expect(block!.headers['cache-control']).toContain('no-store');
    }
  });
});
