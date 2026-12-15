import {checkInMember,checkedInToday} from '../../services/attendance.service.js';

function failure(res,e){
  return res.status(e.accessStatus||500).json({error:e.accessStatus?e.message:'Attendance unavailable'});
}
export async function createCheckin(req,res){
  try{
    const result=await checkInMember(req.body?.user_id,req.user,req.gymId,req.body?.branch_id);
    const duplicate=result.code==='DUPLICATE_ENTRY';
    const status=result.granted||duplicate?200:result.code==='MEMBER_NOT_FOUND'?404:403;
    res.status(status).json({ok:result.recorded,code:result.code,message:result.recorded?'Member checked in':duplicate?'Already checked in':result.code.toLowerCase().replaceAll('_',' ')});
  }catch(e){failure(res,e);}
}
export async function getCheckinStatus(req,res){
  try{
    const checked=await checkedInToday(req.params.user_id,req.user,req.gymId,req.query.branch_id);
    res.json({checked_in_today:checked});
  }catch(e){failure(res,e);}
}
