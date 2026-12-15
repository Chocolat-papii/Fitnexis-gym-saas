import { Router } from "express";
import { randomBytes } from 'node:crypto';
import { getSignUpForm, signUp} from "../controllers/auth.controller.js";
import { logoutMember } from "../controllers/logout/auth.logout.controller.js";
import { loginMember, loginForm } from "../controllers/login/auth.login.controller.js";
import { redirectLoggedIn } from "../middleware/requireAdmin.js";
import { requireGym } from "../middleware/gym.middleware.js";
import { rateLimit } from '../middleware/rateLimit.js';
import {sameOrigin} from '../middleware/sameOrigin.js';
import { db } from '../config/db.js';
import { beginMfa, resetMemberPassword } from '../services/mfa.service.js';
import { gymCookieOptions, mfaCookieName } from '../services/authSessions.service.js';


const router = Router();

router.get("/signup",requireGym, getSignUpForm);  
router.post("/signup",sameOrigin,rateLimit('member-signup',10,60),requireGym, signUp);


router.get("/login",requireGym, redirectLoggedIn, loginForm);        
router.post("/logged-in",sameOrigin,rateLimit('gym-login'),requireGym, loginMember);

const resetCookie = mfaCookieName('gym-reset');
const resetCookieOptions = { ...gymCookieOptions, sameSite: 'strict' };
function renderReset(res, step, error = null, status = 200) {
  return res.set('Cache-Control', 'no-store').status(status).render('security/reset-password', { step, error });
}
const requireResetGym = (req, res, next) => req.gymId ? next() : res.redirect('/find-gym');

router.get('/forgot-password', requireGym, requireResetGym, (_req, res) => renderReset(res, 'request'));
router.post('/forgot-password', sameOrigin, rateLimit('gym-password-reset-request', 5), requireGym, requireResetGym, async (req, res, next) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  if (!email || email.length > 255 || !/^\S+@\S+\.\S+$/.test(email)) {
    return renderReset(res, 'request', 'Enter a valid email address.', 400);
  }
  try {
    const { rows: [member] } = await db.query(
      "SELECT id, gym_id FROM users WHERE email=$1 AND gym_id=$2 AND role='member' AND is_active=true",
      [email, req.gymId]
    );
    let token = randomBytes(32).toString('hex');
    if (member) {
      try {
        token = await beginMfa('gym', member, 'reset');
      } catch (error) {
        // Keep the response identical for missing accounts, throttled sends and delivery failures.
        if (![401, 429, 503].includes(error.status)) throw error;
        if (error.status === 429 && req.cookies?.[resetCookie]) token = req.cookies[resetCookie];
      }
    }
    res.cookie(resetCookie, token, { ...resetCookieOptions, maxAge: 300000 });
    return res.redirect(303, '/reset-password');
  } catch (error) {
    return next(error);
  }
});

router.get('/reset-password', requireGym, requireResetGym, (_req, res) => renderReset(res, 'verify'));
router.post('/reset-password', sameOrigin, rateLimit('gym-password-reset-verify', 15), requireGym, requireResetGym, async (req, res, next) => {
  try {
    await resetMemberPassword({
      token: req.cookies?.[resetCookie], gymId: req.gymId, code: req.body?.code,
      password: req.body?.password, confirmation: req.body?.confirmation
    });
    res.clearCookie(resetCookie, resetCookieOptions);
    res.clearCookie('token', gymCookieOptions);
    return renderReset(res, 'complete');
  } catch (error) {
    if (!error.status) return next(error);
    return renderReset(res, 'verify',
      error.status === 401 ? 'The code is invalid or expired. Try again or request a new code.' : error.message, error.status);
  }
});

router.get("/logout",requireGym, logoutMember)

export default router;
