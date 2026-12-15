import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { db } from '../src/config/db.js';
import { requireAuth } from '../src/middleware/requireAuth.js';
import { redirectLoggedIn } from '../src/middleware/requireAdmin.js';
import { loginMember } from '../src/controllers/login/auth.login.controller.js';
import { isTrustedGymDevice, rememberGymDevice } from '../src/services/authSessions.service.js';
import { GYM_ROLES, gymHomeForRole } from '../src/security/roles.js';

test('gym staff sign in to Overview and members sign in to their portal', () => {
  for (const role of GYM_ROLES) {
    assert.equal(gymHomeForRole(role), role === 'member' ? '/member/portal' : '/admin/overview');
  }
  assert.equal(gymHomeForRole('admin'), '/admin/overview');
});

test('member sign-in and session activity preserve the idle and absolute expiry boundaries', async () => {
  const original = db.query;
  const secret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'gym-session-test-only';
  const user = {
    id: 7, gym_id: 'gym-a', email: 'member@example.invalid', role: 'member', auth_version: 1,
    password: await bcrypt.hash('a-test-password', 4),
    session_id: 'session-a', mfa_verified: false, renew_idle: true
  };
  const cookies = {};
  const queries = [];
  let session = user;
  db.query = async (sql, params) => {
    queries.push([sql, params]);
    if (sql.includes('FROM public.users')) return { rows: [user] };
    if (sql.includes('INSERT INTO gym_auth_sessions')) return { rows: [{ id: 'session-a' }] };
    if (sql.includes('JOIN gym_auth_sessions')) return { rows: session ? [session] : [] };
    return { rows: [] };
  };
  let body, status;
  const res = {
    status(value) { status = value; return this; },
    json(value) { body = value; },
    cookie(name, value, options) { cookies[name] = value; assert.equal(options.httpOnly, true); }
  };
  const req = { gymId: user.gym_id, body: { email: user.email, password: 'a-test-password' }, cookies, method: 'GET' };
  try {
    await loginMember(req, res);
    assert.equal(body.redirect, '/member/portal');
    const claims = jwt.verify(cookies.token, process.env.JWT_SECRET);
    assert.equal(claims.exp - claims.iat, 12 * 3600);
    assert.match(queries[1][0], /INTERVAL '2 hours'/);
    assert.equal(queries[1][1][2], false);

    req.originalUrl = '/member/notifications/api?page=1';
    await requireAuth(req, res, error => assert.ifError(error));
    assert.equal(queries.length, 3);
    req.originalUrl = '/member/portal';
    await requireAuth(req, res, error => assert.ifError(error));
    assert.equal(queries.length, 5);
    assert.match(queries[4][0], /LEAST\(created_at \+ INTERVAL '12 hours', NOW\(\) \+ INTERVAL '2 hours'\)/);
    assert.match(queries[4][0], /revoked_at IS NULL AND expires_at>NOW\(\)/);

    session = { ...user, role: 'gym_manager' };
    await requireAuth(req, res, () => assert.fail('Staff sessions require MFA'));
    assert.equal(status, 401);
    assert.match(body.error, /verification/);
    rememberGymDevice(res, session);
    assert.equal(isTrustedGymDevice(req, session), true);
    assert.equal(isTrustedGymDevice(req, { ...session, auth_version: 2 }), false);
    assert.equal(isTrustedGymDevice(req, { ...session, gym_id: 'gym-b' }), false);

    session = null;
    await requireAuth(req, res, () => assert.fail('An expired session must be rejected'));
    assert.equal(status, 401);
    let showedLogin = false;
    await redirectLoggedIn(req, res, error => { assert.ifError(error); showedLogin = true; });
    assert.equal(showedLogin, true);
  } finally {
    db.query = original;
    if (secret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secret;
  }
});
