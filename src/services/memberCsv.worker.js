import {parentPort,workerData} from 'node:worker_threads';
import {readCsv} from './memberCsv.js';

try{
  parentPort.postMessage({data:readCsv(workerData.bytes,workerData.name)});
}catch(e){
  parentPort.postMessage({error:e.importError?e.message:'Unable to parse CSV.'});
}
