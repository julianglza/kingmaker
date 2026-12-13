import { describe, expect, it } from 'vitest';
import { safeNext } from '../src/lib/redirects';

const ORIGIN = 'https://app.example';

describe('safeNext', () => {
  it('keeps a path on this site, with its query', () => {
    expect(safeNext('/research?day=2026-12-01', ORIGIN)).toBe('/research?day=2026-12-01');
    expect(safeNext('/', ORIGIN)).toBe('/');
  });

  it('sends anything that leads to another site home instead', () => {
    for (const next of ['//evil.example', '/\\evil.example', '/\\/evil.example', 'https://evil.example', 'javascript:alert(1)', '/\t/evil.example', '', null]) {
      expect(safeNext(next, ORIGIN)).toBe('/');
    }
  });
});
