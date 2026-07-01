import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { shouldIncludeInSitemap } from '../../src/utils/sitemap.mjs';

describe('public sitemap contract', () => {
  it('excludes every private admin route and utility flow', () => {
    assert.equal(shouldIncludeInSitemap('https://example.com/admin/'), false);
    assert.equal(shouldIncludeInSitemap('https://example.com/admin/turnos/'), false);
    assert.equal(shouldIncludeInSitemap('https://example.com/admin/admisiones/'), false);
    assert.equal(shouldIncludeInSitemap('https://example.com/inicio-terapia/'), false);
    assert.equal(shouldIncludeInSitemap('https://example.com/blog/private-draft/'), false);
  });

  it('keeps public landing pages discoverable', () => {
    assert.equal(shouldIncludeInSitemap('https://example.com/'), true);
    assert.equal(shouldIncludeInSitemap('https://example.com/psicologia-infantojuvenil/'), true);
  });
});
