import test from 'node:test';
import assert from 'node:assert/strict';
import {readCsv,normalize,template,csv,maxBytes,phone,parseUpload} from '../src/services/memberCsv.js';
import {hasPermission} from '../src/security/roles.js';

const parse=text=>readCsv(Buffer.from(text),'source.CSV');
test('large files use the CSV worker and enforce the row cap',async()=>{
  const input=n=>Buffer.from('A,B\n'+'sample,value\n'.repeat(n));
  assert.equal((await parseUpload(input(10000),'members.csv')).rows.length,10000);
  await assert.rejects(parseUpload(input(10001),'members.csv'),/Too many/);
});
test('CSV accepts BOM, quoted headings, escaped multiline text, empty cells and aliases',()=>{
  const data=parse('\ufeff"First Name";"Surname";Cellphone;Package;DateJoined;Location;Custom\r\n"Ann; ""A""";Smith;0825551234;;2020-03-04;East;"hello\nworld"\r\n\r\n');
  assert.deepEqual(data.mapping,['firstname','lastname','phone','plan','joindate','branch','']);
  assert.equal(data.rows[0][0],'Ann; "A"');
  assert.equal(data.rows[0][6],'hello\nworld');
  assert.equal(parse(template).rows.length,2);
  assert.equal(parse('A,B\n1,"a,b"').rows[0][1],'a,b');
});
test('rejects binary, malformed, ambiguous or oversized uploads',()=>{
  for(const data of ['',Buffer.from([255]),'a,b\n\0,x','a,b\n1','a,b\n"x,y','a, A\n1,2','a,,b\n1,2,3','a,b\n','only\nx',Buffer.alloc(maxBytes+1)])assert.throws(()=>parse(data));
  assert.throws(()=>readCsv(Buffer.from('a,b\n1,2'),'source.xls'));
});
test('dates require explicit formats and status consistency',()=>{
  const row={firstname:'  Zoë ',lastname:' Smith',phone:'082 123-4567',email:' A@B.co ',joindate:'04/05/2020'};
  assert.ok(normalize(row).errors.length);
  const {v,errors}=normalize(row,'DMY');
  assert.deepEqual(errors,[]);
  assert.equal(v.firstname,'Zoë');assert.equal(v.email,'a@b.co');assert.equal(v.phone,'+27821234567');
  assert.equal(phone('0027821234567'),v.phone);
  assert.equal(v.joindate,'2020-05-04');
  assert.equal(normalize(row,'MDY').v.joindate,'2020-04-05');
  for(const invalid of [{email:'a'},{phone:'abc'},{joindate:'2023-02-29'},{end_date:'2020-01-01'},{status:'expired'},{firstname:''}])assert.ok(normalize({...v,...invalid}).errors.length);
  for(const status of ['cancelled','paused','suspended'])assert.deepEqual(normalize({...v,status}).errors,[]);
});
test('exports quote cells and neutralize spreadsheet formulas',()=>{
  for(const s of ['=A1','+a','@x','-3',' \t=cmd'])assert.ok(csv([[s]]).includes('"\''));
});
test('only authorised roles have import privileges',()=>{
  for(const role of ['member','gym_receptionist','gym_manager','gym_admin','gym_super_admin']){
    for(const key of ['read','create','confirm','resolve','reverse'])assert.equal(hasPermission('gym',role,'imports.'+key),role.endsWith('admin'));
  }
});
