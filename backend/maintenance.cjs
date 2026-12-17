// Cooperative drain. Coverage starts at process startup, never retroactively.
// No signals, child termination, retry, account access or public control endpoint.
const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');const net=require('node:net');const {spawn}=require('node:child_process');
function createMaintenance({directory,sourceHash,control=true,startPaused=false,requirePredecessorReview=false,spawnChild=spawn}={}){
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const info=fs.lstatSync(directory);if(!info.isDirectory()||info.isSymbolicLink()||(info.mode&0o077))throw Error('Private maintenance directory required');
 const marker=path.join(directory,'pause-requested');const journal=path.join(directory,'actions.json');
 const predecessorFile=path.join(directory,'predecessor-unverified');
 if(requirePredecessorReview&&!fs.existsSync(predecessorFile))fs.writeFileSync(predecessorFile,'Uninstrumented predecessor requires independent review; zero new counters are not retroactive proof.\n',{flag:'wx',mode:0o600});
 let paused=startPaused||fs.existsSync(marker)||fs.existsSync(predecessorFile),failures=0;const counts={requests:0,cycles:0,writes:0,startup:0,actions:0,observations:0};const children=new Set();const timers=new Set();
 let attempts=fs.existsSync(journal)?JSON.parse(fs.readFileSync(journal,'utf8')):[];
 if(!Array.isArray(attempts))throw Error('Invalid maintenance journal');
 // Any unfinished or non-successful attempt survives a process restart as unknown.
 for(const attempt of attempts)if(attempt.status!=='completed')attempt.status='unknown';
 if(attempts.some(attempt=>attempt.status==='unknown'))paused=true;
 let writes=Promise.resolve();let server;
 const startedAt=new Date().toISOString();
 function saveJournal(){
  const temporary=journal+'.new';const fd=fs.openSync(temporary,'w',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(attempts));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temporary,journal);
 }
 function uncertainty(){return attempts.filter(a=>a.status==='unknown').length;}
 function state(){
  const active={...counts};const predecessorUnverified=fs.existsSync(predecessorFile);return {protocol:'mcp-legacy-drain-v1',pid:process.pid,startedAt,sourceHash,coverage:'from_this_process_start_only',predecessorUnverified,paused,active,children:children.size,unknownActions:uncertainty(),persistenceFailures:failures,
   drained:paused&&!predecessorUnverified&&Object.values(active).every(n=>n===0)&&children.size===0&&uncertainty()===0&&failures===0};
 }
 function pause(){
  paused=true;
  for(const timer of timers){clearInterval(timer);clearTimeout(timer);}timers.clear();
  try{const fd=fs.openSync(marker,'w',0o600);try{fs.writeFileSync(fd,'paused\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
  catch{failures++;throw Error('Could not persist pause; process admission remains closed');}
  return state();
 }
 function admissionError(){const error=Error('Manutenção: nova operação não iniciada.');error.code='MCP_MAINTENANCE';return error;}
 async function track(kind,work){counts[kind]++;try{return await work();}finally{counts[kind]--;}}
 async function cycle(work){if(paused)return false;return track('cycles',work);}
 function schedule(work,interval,initialDelay){
  if(paused)return;
  const run=()=>{cycle(work).catch(()=>{failures++;});};
  timers.add(setInterval(run,interval));timers.add(setTimeout(run,initialDelay));
 }
 function wrapHandler(handler){
  return function maintenanceHandler(req,res,next){
   if(paused)return res.status(503).json({error:'MCP em manutenção; nenhuma nova operação foi iniciada.'});
   return track('requests',()=>handler(req,res,next)).catch(next);
  };
 }
 function instrumentApp(app){
  app.use((req,res,next)=>paused?res.status(503).json({error:'MCP em manutenção; nenhuma nova operação foi iniciada.'}):next());
  for(const method of ['get','post','put','patch','delete','options','head']){
   const register=app[method].bind(app);
   app[method]=(route,...handlers)=>handlers.length?register(route,...handlers.map(wrapHandler)):register(route);
  }
 }
 function write(work){
  counts.writes++;
  const task=writes.then(work).catch(error=>{failures++;try{pause();}catch{}throw error;}).finally(()=>{counts.writes--;});
  writes=task.catch(()=>{});return task;
 }
 function observeExec(execAsync){
  return (...args)=>track('observations',async()=>{
   const promise=execAsync(...args);const child=promise.child;
   if(child){children.add(child);child.once('close',()=>children.delete(child));}
   return promise;
  });
 }
 async function action(command,{maxBuffer=1024*1024,actionKey='unspecified'}={}){
  if(paused)throw admissionError();
  if(attempts.length>=10000){pause();throw Error('Maintenance action journal needs review');}
  return track('actions',async()=>{
   const key=/^[a-z_]{1,64}$/.test(actionKey)?actionKey:'unspecified';
   const attempt={id:crypto.randomUUID(),actionKey:key,status:'pending',startedAt:new Date().toISOString()};attempts.push(attempt);
   try{saveJournal();}catch{failures++;paused=true;attempt.status='unknown';throw Error('Could not record action intent; no child started');}
   return new Promise((resolve,reject)=>{
    let child;let out=[],err=[],outSize=0,errSize=0,truncated=false,spawnFailed=false;
    const retain=(parts,chunk,current)=>{const bytes=Buffer.from(chunk);const keep=Math.max(0,maxBuffer-current);if(bytes.length>keep)truncated=true;if(keep)parts.push(bytes.subarray(0,keep));return Math.min(maxBuffer,current+bytes.length);};
    const fail=()=>{attempt.status='unknown';attempt.finishedAt=new Date().toISOString();try{saveJournal();pause();}catch{failures++;}reject(Error('Ação sem confirmação de sucesso; resultado requer revisão, sem repetição automática.'));};
    try{child=spawnChild(command,{shell:true,stdio:['ignore','pipe','pipe']});}catch{fail();return;}
    children.add(child);attempt.childPid=child.pid||null;
    child.stdout.on('data',chunk=>{outSize=retain(out,chunk,outSize);});
    child.stderr.on('data',chunk=>{errSize=retain(err,chunk,errSize);});
    child.once('error',()=>{spawnFailed=true;});
    child.once('close',(code,signal)=>{
     children.delete(child);
     if(spawnFailed||code!==0||signal){fail();return;}
     attempt.status='completed';attempt.finishedAt=new Date().toISOString();
     try{saveJournal();}catch{attempt.status='unknown';failures++;reject(Error('Resultado da ação não persistido; revisão necessária.'));return;}
     resolve({stdout:Buffer.concat(out).toString(),stderr:Buffer.concat(err).toString(),outputTruncated:truncated});
    });
    // Deliberately no execution timeout, maxBuffer kill or child.kill(). Output
    // is drained continuously; retention is bounded independently of execution.
   });
  });
 }
 if(control){
  const socketFile=path.join(directory,'control.sock');
  if(fs.existsSync(socketFile))throw Error('Existing control socket requires process review; never unlink a live socket');
  server=net.createServer(socket=>{
   let input='';socket.setTimeout(3000,()=>socket.destroy());
   socket.on('data',bytes=>{
    input+=bytes.toString();if(input.length>1024){socket.destroy();return;}if(!input.includes('\n'))return;
    try{const request=JSON.parse(input.split('\n')[0]);if(request.command==='drain')pause();else if(request.command!=='status')throw Error('Unknown command');socket.end(JSON.stringify(state())+'\n');}
    catch{socket.end(JSON.stringify({error:'Maintenance control failed; do not stop backend'})+'\n');}
   });
  });
  server.on('error',()=>{paused=true;failures++;for(const timer of timers){clearInterval(timer);clearTimeout(timer);}timers.clear();});
  server.listen(socketFile,()=>{fs.chmodSync(socketFile,0o600);});
 }
 return {state,pause,cycle,schedule,instrumentApp,write,observeExec,action,isPaused:()=>paused,isAdmissionError:error=>error?.code==='MCP_MAINTENANCE',track,persistenceFailure:()=>{failures++;},closeControl:()=>new Promise(resolve=>server?server.close(resolve):resolve())};
}
module.exports={createMaintenance};
