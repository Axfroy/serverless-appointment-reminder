import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

describe('Pages Functions architecture contract', () => {
  it('keeps Turnstile verification behind the shared HTTP boundary', () => {
    for (const file of ['api/contact.ts', 'api/intake/submit.ts']) {
      const source = readFileSync(resolve('functions', file), 'utf8');

      assert.match(source, /\bverifyTurnstileToken\b/);
      assert.doesNotMatch(source, /challenges\.cloudflare\.com\/turnstile/);
    }
  });

  it('protects static admin pages and APIs from one narrow root middleware', () => {
    const middleware = readFileSync(resolve('functions/_middleware.ts'), 'utf8');
    const routes = JSON.parse(readFileSync(resolve('public/_routes.json'), 'utf8')) as {
      exclude: string[];
      include: string[];
      version: number;
    };

    assert.match(middleware, /\brequireAdminAccess\b/);
    assert.match(middleware, /pathname === '\/admin'/);
    assert.match(middleware, /pathname\.startsWith\('\/admin\/'\)/);
    assert.match(middleware, /pathname === '\/api\/admin'/);
    assert.match(middleware, /pathname\.startsWith\('\/api\/admin\/'\)/);
    assert.equal(existsSync(resolve('functions/admin/_middleware.ts')), false);
    assert.equal(existsSync(resolve('functions/api/admin/_middleware.ts')), false);
    assert.deepEqual(routes, {
      version: 1,
      include: ['/admin', '/admin/*', '/api/admin', '/api/admin/*', '/api/contact', '/api/intake/*'],
      exclude: [],
    });
  });
});
