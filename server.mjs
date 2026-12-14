import http from 'node:http';
import {createECDH,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
export function keys(seed){
 const curve=createECDH('prime256v1');
 curve.setPrivateKey(createHash('sha256').update('DailyMark Web Push v1/'+seed).digest());
 return {publicKey:curve.getPublicKey().toString('base64url'),privateKey:curve.getPrivateKey().toString('base64url')}
}
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);
export function subscription(body){
 const {endpoint,keys}=body||{};
 let u;try{u=new URL(endpoint)}catch{fail(400,'Check the push subscription.')}
 if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash||endpoint.length>2048||
 !/^(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*push\.microsoft\.com)$/i.test(u.hostname))fail(400,'Unsupported notification service.');
 for(const [key,n] of [['auth',16],['p256dh',65]]){
  const v=keys?.[key];if(typeof v!=='string'||!/^[a-z0-9_-]{20,92}={0,2}$/i.test(v)||Buffer.from(v,'base64url').length!==n)fail(400,'Invalid notification key.')
 }
 return {endpoint:u.href,keys:{auth:keys.auth,p256dh:keys.p256dh}}
}
export function calendar(body){
 const {revision,calendar:c,jobs}=body||{};
 if(!Number.isSafeInteger(revision)||revision<0||c?.version!==3||!c.days||Array.isArray(c.days)||typeof c.days!=='object'||!Array.isArray(jobs)||jobs.length>10000)fail(400,'Check calendar format and reminder count.');
 const list=jobs.map(j=>{
  if(!/^[0-9a-f]{24}-[0-9]{12,15}$/.test(j?.id)||!Number.isSafeInteger(j.at)||!j.id.endsWith('-'+j.at)||typeof j.title!=='string'||!/^\d{4}-\d\d-\d\d$/.test(j.day))fail(400,'Invalid reminder.');
  return {id:j.id,day:j.day,at:j.at,title:j.title.slice(0,145)}
 });
 return {revision,calendar:c,jobs:list}
}
async function read(req){
 let n=0,chunks=[];for await(const b of req){n+=b.length;if(n>6*1024*1024)fail(413,'Calendar exceeds 6 MB. Export a backup.');chunks.push(b)}
 try{return JSON.parse(Buffer.concat(chunks).toString())}catch{fail(400,'Expected JSON.')}
}
export function api(env,push,request=fetch){
 const origin=env.SITE_URL?.replace(/\/+$/,''),host=env.SUPABASE_URL?.replace(/\/+$/,''),pub=env.SUPABASE_PUBLISHABLE_KEY,secret=env.SUPABASE_SECRET_KEY;
 if(!/^https:\/\/[a-z0-9.-]+$/i.test(origin)||!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(host)||!pub?.startsWith('sb_publishable_')||!secret?.startsWith('sb_secret_')||!(env.PUSH_SEED?.length>=32))throw Error('Check the five Render environment variables in README.');
 const pair=keys(env.PUSH_SEED);
 push.setVapidDetails(origin,pair.publicKey,pair.privateKey);
 async function rpc(op,uid,body={}){
  const r=await request(host+'/rest/v1/rpc/dm_api',{method:'POST',headers:{apikey:secret,'Content-Type':'application/json'},body:JSON.stringify({op,uid,body}),signal:AbortSignal.timeout(15000)});
  if(!r.ok){console.error('Database operation failed',op,r.status);fail(503,'Database unavailable. Check setup.sql and the server key.')}
  return r.json()
 }
 async function user(token){
  if(!/^Bearer [a-zA-Z0-9_.-]{20,5000}$/.test(token))fail(401,'Sign in again.');
  const r=await request(host+'/auth/v1/user',{headers:{apikey:pub,authorization:token},signal:AbortSignal.timeout(12000)});
  if(!r.ok)fail(r.status>=500?503:401,'Could not verify sign-in.');
  const u=await r.json();if(!uuid(u.id))fail(401,'Invalid account.');return u.id
 }
 async function deliver(sub,payload){
  return push.sendNotification(subscription(sub),JSON.stringify(payload),{TTL:86400,urgency:'high',timeout:9000})
 }
 async function dispatch(ticket){
  if(!uuid(ticket))fail(403,'Invalid request.');
  const jobs=await rpc('claim',null,{ticket});if(!Array.isArray(jobs))fail(403,'Expired request.');
  const sent=[],gone=[];
  for(let i=0;i<jobs.length;i+=10)await Promise.all(jobs.slice(i,i+10).map(async j=>{
   try{await deliver(j.subscription,j.payload);sent.push({id:j.id,key:j.key})}
   catch(e){if([404,410].includes(e.statusCode))gone.push(j.id);else console.warn('Push deferred',Number(e.statusCode)||0)}
  }));
  await rpc('settle',null,{sent,gone});return {delivered:sent.length}
 }
 const rates=new Map();
 function limit(key,max){
  const minute=Math.floor(Date.now()/60000),old=rates.get(key);
  if(rates.size>8000)rates.clear();
  if(!old||old.minute!==minute)rates.set(key,{minute,count:1});else if(++old.count>max)fail(429,'Wait a minute before retrying.')
 }
 return async(req,res)=>{
  const send=(status,b)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Vary':'Origin'});res.end(JSON.stringify(b))};
  try{
   const route=req.method+' '+req.url;
   if(req.headers.origin&&req.headers.origin!==origin)fail(403,'This site is not allowed.');
   res.setHeader('Access-Control-Allow-Origin',origin);
   res.setHeader('Access-Control-Allow-Methods','GET,POST,PUT,DELETE,OPTIONS');
   res.setHeader('Access-Control-Allow-Headers','Authorization,Content-Type');
   res.setHeader('Access-Control-Max-Age','3600');
   if(req.method==='OPTIONS')return send(204,null);
   if(route==='GET /health'||route==='GET /')return send(200,{ok:true,app:'DailyMark'});
   if(route==='GET /config')return send(200,{url:host,key:pub,pushKey:pair.publicKey});
   if(!['POST /dispatch','GET /state','PUT /state','POST /push','DELETE /push','POST /test'].includes(route))fail(404,'Unknown route.');
   if(req.method!=='GET'&&!/^application\/json\b/i.test(req.headers['content-type']||''))fail(415,'Use JSON.');
   if(route==='POST /dispatch')return send(200,await dispatch((await read(req))?.ticket));
   const uid=await user(req.headers.authorization);limit(uid,120);
   if(route==='GET /state')return send(200,await rpc('read',uid));
   const body=await read(req);
   if(route==='PUT /state'){
    const result=await rpc('save',uid,calendar(body));return send(result.conflict?409:200,result)
   }
   if(route==='DELETE /push'){
    if(!uuid(body?.device))fail(400,'Unknown device.');await rpc('unsubscribe',uid,{device:body.device});return send(200,{ok:true})
   }
   const sub=subscription(body);
   if(route==='POST /test'){
    limit('test:'+uid,4);await deliver(sub,{id:'preview',title:'Reminders are ready.',day:''});return send(200,{ok:true})
   }
   const device=await rpc('subscribe',uid,sub);if(!device?.device)fail(409,'Remove an old device and try again.');
   return send(200,device)
  }catch(e){send(e.status||503,{error:e.status?e.message:'Service unavailable. Try again soon.'})}
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const {default:push}=await import('web-push');
 const server=http.createServer(api(process.env,push));
 server.requestTimeout=30000;server.listen(Number(process.env.PORT)||10000,'0.0.0.0',()=>console.log('DailyMark ready'))
}

