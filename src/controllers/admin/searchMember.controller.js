// controllers/admin/searchMembers.js
import {searchMembers} from '../../services/member.service.js';
import {transaction} from '../../services/audit.service.js';
import {context} from '../../services/accessPolicy.js';

export const viewKiosk = async (req, res) => {
    res.render("admin/admin-kiosk", {
        activePage: 'kiosk',
        gym: req.gym
        });
}

export async function searchMembersController(req,res){
  res.set('Cache-Control','no-store');
  if(!req.query.q)return res.json([]);
  try{
    const rows=await transaction(async c=>{
      const ctx=await context(c,req.gymId,req.user,req.query.branch_id);
      return searchMembers(c,ctx,req.query);
    });
    res.json(rows);
  }catch(e){res.status(e.accessStatus||500).json({error:e.accessStatus?e.message:'Search failed'});}
}
