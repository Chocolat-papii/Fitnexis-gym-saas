import jwt from 'jsonwebtoken';
import {db} from '../config/db.js';
import {canonicalRole,requiresGymMfa} from '../security/roles.js';
export async function getGymSession(req) {
  let claims;
  try {claims=jwt.verify(req.cookies?.token||'',process.env.JWT_SECRET,{algorithms:['HS256'],audience:'fitnexis-gym',issuer:'fitnexis'});}
  catch {return {status:401,error:'Please sign in again.'};}
  if(!req.gymId||claims.gymId!==req.gymId)return {status:403,error:'Access denied: wrong gym context'};
  const {rows:[user]}=await db.query(`SELECT u.id,u.role,u.auth_version,u.gym_id,s.id AS session_id,s.mfa_verified,s.reauth_until,
      s.expires_at <= NOW() + INTERVAL '119 minutes'
        AND s.expires_at < s.created_at + INTERVAL '12 hours' AS renew_idle
    FROM users u JOIN gym_auth_sessions s ON s.user_id=u.id AND s.gym_id=u.gym_id
    WHERE u.id=$1 AND u.gym_id=$2 AND u.is_active=true AND s.id=$3 AND s.revoked_at IS NULL AND s.expires_at>NOW()
      AND s.created_at + INTERVAL '12 hours'>NOW()`,[claims.sub,req.gymId,claims.jti]);
  if(!user||Number(user.auth_version)!==Number(claims.version))return {status:401,error:'Session expired. Please sign in again.'};
  if(requiresGymMfa(user.role)&&!user.mfa_verified)return {status:401,error:'Email verification is required.'};
  const { renew_idle: renewIdle, ...identity } = user;
  return { user: { ...identity, sub: String(user.id), role: canonicalRole(user.role), gymId: user.gym_id }, renewIdle };
}

export async function requireAuth(req,res,next) {
  try {
    const { user, renewIdle, status, error } = await getGymSession(req);
    if (!user) return res.status(status).json({ error });
    const requestPath = req.originalUrl?.split('?', 1)[0];
    const notificationPoll = req.method === 'GET' && /\/notifications\/api\/?$/.test(requestPath);
    if (renewIdle && !notificationPoll) {
      await db.query(`UPDATE gym_auth_sessions
        SET expires_at=LEAST(created_at + INTERVAL '12 hours', NOW() + INTERVAL '2 hours')
        WHERE id=$1 AND user_id=$2 AND gym_id=$3 AND revoked_at IS NULL AND expires_at>NOW()
          AND expires_at <= NOW() + INTERVAL '119 minutes' AND expires_at < created_at + INTERVAL '12 hours'`,
      [user.session_id, user.id, user.gym_id]);
    }
    req.user = user;
    next();
  } catch(error){next(error);}
}
