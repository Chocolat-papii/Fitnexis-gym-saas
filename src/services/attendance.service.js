import {db} from '../config/db.js';
import {transaction} from './audit.service.js';
import {context,subject,expect,requireRight} from './accessPolicy.js';
import {processAccess} from './accessEvents.js';

export function checkInMember(userId,user,g,branch){
  return transaction(async c=>{
    const ctx=await context(c,g,user,branch);
    return processAccess(c,ctx,{user_id:userId,action:'entry'});
  });
}

export function checkedInToday(userId,user,g,branch){
  return transaction(async c=>{
    const ctx=await context(c,g,user,branch);
    requireRight(ctx,'checkins.write');
    expect((await subject(c,ctx,userId,false))?.eligible,'Member unavailable',404);
    const {rowCount}=await c.query(`SELECT 1 FROM attendance WHERE gym_id=$1 AND user_id=$2
      AND branch_id IS NOT DISTINCT FROM $3 AND visit_state<>'void'
      AND (check_in_time AT TIME ZONE 'Africa/Johannesburg')::date=(now() AT TIME ZONE 'Africa/Johannesburg')::date LIMIT 1`,[g,userId,ctx.b]);
    return rowCount>0;
  });
}

export const getMemberStats = async (user_id, gymId) => {

  const result = await db.query(`
    SELECT
      COUNT(*) AS total_visits,
      COUNT(*) FILTER (
        WHERE date_trunc('month', check_in_time) = date_trunc('month', NOW())
      ) AS visits_this_month,
      MAX(check_in_time) AS last_visit
    FROM attendance
    WHERE visit_state<>'void' AND user_id = $1
      AND gym_id = $2
  `,[user_id, gymId]);

  return result.rows[0];

};
