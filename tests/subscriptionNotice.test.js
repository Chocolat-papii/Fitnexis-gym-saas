import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import ejs from 'ejs';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { fileURLToPath } from 'node:url';
import { db } from '../src/config/db.js';
import { requireFeature } from '../src/services/saasBilling.service.js';
import securityRoutes from '../src/routes/security.routes.js';
import { requireAuth } from '../src/middleware/requireAuth.js';
import { browserErrorPage, handleBrowserError } from '../src/middleware/browserErrorPage.js';

test('subscription errors redirect page requests and preserve the JSON response for API callers', async () => {
  const originalQuery = db.query;
  const originalSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'subscription-notice-test-only';
  let features;
  let role = 'gym_super_admin';
  db.query = async sql => {
    if (sql.includes('FROM gym_subscriptions')) return { rows: features ? [{
      status: 'active', period_end: new Date(Date.now() + 3600000), features, grace_days: 0
    }] : [] };
    assert.match(sql, /JOIN gym_auth_sessions/);
    return { rows: [{ id: 7, role, gym_id: 'gym-a', auth_version: 1, mfa_verified: true }] };
  };
  const app = express();
  app.engine('html', ejs.renderFile);
  app.set('view engine', 'html');
  app.set('views', fileURLToPath(new URL('../src/views', import.meta.url)));
  app.use(browserErrorPage);
  app.use(cookieParser(), (req, _res, next) => {
    req.gymId = 'gym-a';
    req.gym = { name: 'Gym & Studio' };
    next();
  });
  app.use('/security', securityRoutes);
  app.all('/feature', requireFeature('classes'), (_req, res) => res.sendStatus(204));
  app.get('/member/portal', requireAuth, (_req, res) => res.sendStatus(204));
  app.get('/private', (_req, res) => res.status(403).send('Only gym owners can do this.'));
  app.get('/existing-page', (_req, res) => res.status(400).send('<!doctype html><html>Existing form error</html>'));
  app.get('/failed', () => { throw new Error('internal details'); });
  app.use((_req, res) => res.sendStatus(404));
  app.use(handleBrowserError);

  const token = jwt.sign({ sub: '7', gymId: 'gym-a', version: 1 }, process.env.JWT_SECRET, {
    issuer: 'fitnexis', audience: 'fitnexis-gym', jwtid: 'session-a'
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, accept, method = 'GET') => fetch(base + path, {
    method, redirect: 'manual', headers: { Accept: accept, Cookie: `token=${token}` }
  });
  try {
    const page = await request('/feature', 'text/html');
    assert.equal(page.status, 303);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    const notice = page.headers.get('location');
    assert.equal(notice, '/security/subscription-required?reason=inactive&feature=classes');
    const owner = await request(notice, 'text/html');
    assert.equal(owner.status, 402);
    const ownerHtml = await owner.text();
    assert.match(ownerHtml, /Gym &amp; Studio/);
    assert.match(ownerHtml, /href="\/admin\/settings#subscription"/);
    assert.match(ownerHtml, /href="\/admin\/overview"/);

    role = 'member';
    const memberHtml = await (await request(notice, 'text/html')).text();
    assert.match(memberHtml, /Contact your gym team/);
    assert.match(memberHtml, /href="\/member\/portal"/);
    assert.doesNotMatch(memberHtml, /\/admin\/settings/);

    const api = await request('/feature', '*/*', 'POST');
    assert.equal(api.status, 402);
    assert.deepEqual(await api.json(), {
      error: 'subscription_required',
      message: 'This feature requires an active Fitnexis subscription.',
      manage_url: '/admin/settings#subscription'
    });

    features = [];
    const form = await request('/feature', 'text/html', 'POST');
    assert.equal(form.status, 303);
    const planHtml = await (await request(form.headers.get('location'), 'text/html')).text();
    assert.match(planHtml, /current Fitnexis plan/);

    features = ['classes'];
    assert.equal((await request('/feature', 'text/html')).status, 204);

    const expired = await fetch(base + '/member/portal', { headers: { Accept: 'text/html' } });
    assert.equal(expired.status, 401);
    assert.match(expired.headers.get('content-type'), /text\/html/);
    const expiredHtml = await expired.text();
    assert.match(expiredHtml, /Please sign in again\./);
    assert.match(expiredHtml, /href="\/login"/);
    const expiredApi = await fetch(base + '/member/portal', { headers: { Accept: 'application/json' } });
    assert.equal(expiredApi.status, 401);
    assert.deepEqual(await expiredApi.json(), { error: 'Please sign in again.' });
    assert.match(await (await request('/private', 'text/html')).text(), /Only gym owners can do this\./);
    assert.match(await (await request('/missing', 'text/html')).text(), /Page not found/);
    assert.equal(await (await request('/existing-page', 'text/html')).text(), '<!doctype html><html>Existing form error</html>');
    const failed = await request('/failed', 'text/html');
    assert.equal(failed.status, 500);
    const failedHtml = await failed.text();
    assert.match(failedHtml, /Something went wrong/);
    assert.doesNotMatch(failedHtml, /internal details/);
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    db.query = originalQuery;
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  }
});
