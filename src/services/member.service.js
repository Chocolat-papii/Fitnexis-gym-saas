import {expect} from './accessPolicy.js';
import { db } from "../config/db.js";
import { profilePhotoUrl } from './profilePhoto.service.js';

export async function getMemberWithProfile(userId, gymId) {
 const { rows } = await db.query(
  `
  SELECT
    u.id, u.firstname, u.lastname, u.email, u.phone, u.tier, u.joindate, u.role, u.status,

    mp.profile_picture, 
    mp.display_name, 
    mp.bio, 
    mp.mail_note, 
    mp.sms_note, 
    mp.wa_note, 
    mp.updated_at AS mp_updated_at,

    mcd.whatsapp_number, 
    mcd.alt_phone, 
    mcd.street_address, 
    mcd.city, 
    mcd.province, 
    mcd.postal_code, 
    mcd.notes,
    mcd.birthdate,
    mcd.gender,
    
    mec.ecname, 
    mec.relationship, 
    mec.phone AS emergency_phone,
    mec.priority, 
    mec.ems_notes, 
    mec.updated_at AS ems_updated_at, 

    mhr.medical_conditions, 
    mhr.injuries, 
    mhr.health_notes, 
    mhr.consent_share_trainer, 
    mhr.medication, 
    mhr.updated_at AS health_updated_at

  FROM public.users u
  
  LEFT JOIN public.member_profile mp
    ON mp.user_id = u.id
   AND mp.gym_id = u.gym_id

  LEFT JOIN public.member_contact_details mcd
    ON mcd.user_id = u.id
   AND mcd.gym_id = u.gym_id

  LEFT JOIN public.member_emergency_contacts mec
    ON mec.user_id = u.id 
   AND mec.gym_id = u.gym_id

  LEFT JOIN public.member_health_records mhr
    ON mhr.user_id = u.id 
   AND mhr.gym_id = u.gym_id
      
  WHERE u.id = $1
    AND u.gym_id = $2
  LIMIT 1
  `,
  [userId, gymId]
);
  if (rows[0]) rows[0].profile_picture = profilePhotoUrl(rows[0].profile_picture, rows[0].id);
  return rows[0];
}


// search member for kiosk check-in service

export async function searchMembers(c,ctx,data){
  const q=String(data.q||'').trim();
  expect(q.length>0&&q.length<=100,'Search by name, number or email');
  const {rows}=await c.query(`SELECT u.id,u.firstname,u.lastname,u.status,u.is_active,p.display_name,p.profile_picture,m.name AS plan,m.end_date,m.status AS membership_status,
    a.id AS visit,a.check_in_time,coalesce(s.allowed,u.home_branch_id IS NOT DISTINCT FROM $2 OR (u.home_branch_id IS NULL AND $4)) AS eligible
    FROM users u LEFT JOIN member_profile p ON p.gym_id=u.gym_id AND p.user_id=u.id
    LEFT JOIN access_assignments s ON s.gym_id=u.gym_id AND s.user_id=u.id AND s.branch_id=$2
    LEFT JOIN attendance a ON a.gym_id=u.gym_id AND a.user_id=u.id AND a.branch_id IS NOT DISTINCT FROM $2 AND a.visit_state='open'
    LEFT JOIN LATERAL(SELECT pl.name,x.status,x.end_date::text FROM memberships x JOIN plans pl ON pl.id=x.plan_id AND pl.gym_id=x.gym_id
      WHERE x.gym_id=u.gym_id AND x.user_id=u.id ORDER BY x.id DESC LIMIT 1)m ON true
    WHERE u.gym_id=$1 AND u.role='member' AND ($5 OR u.home_branch_id=$2 OR (u.home_branch_id IS NULL AND $4) OR s.allowed OR a.id IS NOT NULL)
      AND (u.id::text=$3 OR position(lower($3) in lower(concat_ws(' ',u.firstname,u.lastname,u.email,u.phone,u.external_member_ref,p.display_name)))>0)
    ORDER BY (u.id::text=$3) DESC,u.lastname LIMIT 20`,[ctx.g,ctx.b,q,ctx.single,ctx.owner]);
  return rows.map(u=>({...u,profile_picture:u.profile_picture?profilePhotoUrl(u.profile_picture,u.id):null}));
}
