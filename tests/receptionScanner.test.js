import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

test('scanner suppresses a held QR, handles the next arrival, and stops the camera on close',async()=>{
  const nodes=new Map(),callbacks=new Map();
  function element(){
    return {dataset:{},children:[],parentElement:{},selectedOptions:[{text:'Check eligibility'}],
      append(n){this.children.push(n);},replaceChildren(){this.children=[];},focus(){},
      showModal(){this.open=true;},close(){this.open=false;},async play(){}};
  }
  function get(id){if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);}
  let value='first',stopped=false,now=0;
  const track={stop(){stopped=true;}};
  const window={addEventListener(){},BarcodeDetector:class{
    async detect(){return value?[{rawValue:value}]:[];}
  }};
  vm.runInNewContext(readFileSync('src/views/assets/dashboard/js/receptionScanner.js','utf8'),{
    window,BarcodeDetector:window.BarcodeDetector,performance:{now:()=>now},
    document:{documentElement:{},getElementById:get,createElement:element,addEventListener(){}},
    navigator:{mediaDevices:{async getUserMedia(){return {getTracks:()=>[track]};}}},
    setTimeout(fn,delay){callbacks.set(delay,fn);return delay;},clearTimeout(id){callbacks.delete(id);}
  });
  const calls=[];
  window.openReceptionScanner({branch:'Main',action:'entry',async scan(code,action){
    calls.push([code,action]);
    return code==='first'?{recorded:true,code:'ENTRY_CONFIRMED',member:{firstname:'Jo',lastname:'Test',id:4,plan:'Flex',profile_picture:'/photo'}}:
      {recorded:false,code:'CREDENTIAL_REVOKED'};
  }});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('stationResult').dataset.state,'success');
  assert.equal(get('stationResult').children[0].src,'/photo');
  now=4000;await callbacks.get(200)();
  assert.equal(calls.length,1);
  value='second';await callbacks.get(200)();
  assert.equal(get('stationResult').dataset.state,'denied');
  assert.deepEqual(calls,[['first','entry'],['second','entry']]);
  get('stationClose').onclick();
  assert.equal(stopped,true);
  assert.equal(callbacks.size,0);
  assert.equal(get('stationResult').children.length,0);
});
