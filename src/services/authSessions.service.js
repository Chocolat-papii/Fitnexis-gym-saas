import jwt from 'jsonwebtoken';
import { createHash } from 'node:crypto';
import {db} from '../config/db.js';
import {canonicalRole,gymHomeForRole,requiresGymMfa} from '../security/roles.js';
export const gymCookieOptions={httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'lax',path:'/'};
export const platformCookieName=process.env.NODE_ENV==='production'?'__Host-fitnexis_platform':'fitnexis_platform';
export const mfaCookieName=scope=>process.env.NODE_ENV==='production'?`__Host-fitnexis_mfa_${scope}`:`fitnexis_mfa_${scope}`;
const trustedDeviceCookie = process.env.NODE_ENV === 'production' ? '__Host-fitnexis_gym_device' : 'fitnexis_gym_device';
const trustedDeviceOptions = { ...gymCookieOptions, sameSite: 'strict' };
const deviceClaims = { algorithm: 'HS256', audience: 'fitnexis-gym-device', issuer: 'fitnexis' };
const sessionHours = 12;
const emailFingerprint = email => createHash('sha256').update(email).digest('hex');

export function rememberGymDevice(res, user) {
  if (!requiresGymMfa(user.role)) return;
  const token = jwt.sign({
    sub: String(user.id), gymId: user.gym_id, version: user.auth_version, email: emailFingerprint(user.email)
  }, process.env.JWT_SECRET, { ...deviceClaims, expiresIn: '30d' });
  res.cookie(trustedDeviceCookie, token, { ...trustedDeviceOptions, maxAge: 30 * 86400000 });
}

export function isTrustedGymDevice(req, user) {
  try {
    const claims = jwt.verify(req.cookies?.[trustedDeviceCookie] || '', process.env.JWT_SECRET, {
      algorithms: [deviceClaims.algorithm], audience: deviceClaims.audience, issuer: deviceClaims.issuer
    });
    return claims.sub === String(user.id) && claims.gymId === user.gym_id
      && claims.version === user.auth_version && claims.email === emailFingerprint(user.email);
  } catch {
    return false;
  }
}

export async function issueGymSession(res,user,mfaVerified=false) {
  const {rows:[session]}=await db.query(`INSERT INTO gym_auth_sessions(user_id,gym_id,mfa_verified,expires_at)
    VALUES($1,$2,$3,NOW()+INTERVAL '2 hours') RETURNING id`,[user.id,user.gym_id,mfaVerified]);
  const token=jwt.sign({sub:String(user.id),role:canonicalRole(user.role),gymId:user.gym_id,version:user.auth_version},process.env.JWT_SECRET,
    {algorithm:'HS256',jwtid:session.id,audience:'fitnexis-gym',issuer:'fitnexis',expiresIn:`${sessionHours}h`});
  res.cookie('token',token,{...gymCookieOptions,maxAge:sessionHours * 3600000});
  return gymHomeForRole(user.role);
}
export async function issuePlatformSession(res,admin) {
  const {rows:[session]}=await db.query(`INSERT INTO platform_sessions(admin_id,expires_at,mfa_verified)
    VALUES($1,NOW()+INTERVAL '2 hours',true) RETURNING id`,[admin.id]);
  const token=jwt.sign({},process.env.JWT_SECRET,{algorithm:'HS256',subject:String(admin.id),jwtid:session.id,audience:'fitnexis-platform',issuer:'fitnexis',expiresIn:'2h'});
  res.cookie(platformCookieName,token,{...gymCookieOptions,sameSite:'strict',maxAge:7200000});
}
