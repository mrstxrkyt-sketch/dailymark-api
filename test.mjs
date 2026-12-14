// Offline service tests with fake Supabase and Web Push transports.
import assert from 'node:assert/strict';
import {api,keys,subscription} from './server.mjs';
import {randomUUID} from 'node:crypto';
const uid=randomUUID(),ticket=randomUUID(),device=randomUUID(),env={PUSH_SEED:'x'.repeat(40),SUPABASE_URL:'https://example.supabase.co',SITE_URL:'https://dm.example',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_mock',SUPABASE_SECRET_KEY:'sb_secret_mock'};
const pair=keys(env.PUSH_SEED);
assert.equal(pair.publicKey.length,87);
const sub={endpoint:'https://fcm.googleapis.com/fcm/send/example',keys:{auth:Buffer.alloc(16).toString('base64url'),p256dh:pair.publicKey}};
assert.throws(()=>subscription({...sub,endpoint:'https://invalid.test/'}));
let state={revision:0,calendar:null},used=false,sent=[],settled=[],removed=false;
const json=value=>new Response(JSON.stringify(value));
const worker=api(env,{setVapidDetails(url,key){assert.equal(key,pair.publicKey)},async sendNotification(s,p){sent.push(JSON.parse(p));return {statusCode:201}}},async (url,opt)=>{
 if(url.endsWith('/auth/v1/user')){assert.equal(opt.headers.apikey,env.SUPABASE_PUBLISHABLE_KEY);return json({id:uid})}
 assert.equal(opt.headers.apikey,env.SUPABASE_SECRET_KEY);const b=JSON.parse(opt.body);
 if(b.op==='claim'){if(used||b.body.ticket!==ticket)return json(null);used=true;return json([{id:device,key:'key',payload:state.jobs[0],subscription:sub}])}
 if(b.op==='settle'){settled=b.body.sent;return json(true)}
 assert.equal(b.uid,uid);
 if(b.op==='read')return json(state);
 if(b.op==='save'){if(state.revision!==b.body.revision)return json({conflict:true});state={...b.body,revision:state.revision+1};return json({revision:state.revision})}
 if(b.op==='subscribe')return json({device});
 if(b.op==='unsubscribe'){removed=b.body.device===device;return json(true)}
 throw Error('Unknown RPC')
});
async function call(route,body,status=200,headers={}){
 const [method,url]=route.split(' ');let value,code;
 const req={method,url,headers:{origin:env.SITE_URL,authorization:'Bearer '+'.'.repeat(50),'content-type':'application/json',...headers},async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(body))}};
 await worker(req,{setHeader(){},writeHead(n){code=n},end(b){value=JSON.parse(b)}});
 assert.equal(status,code,route+' '+JSON.stringify(value));return value
}
const cfg=await call('GET /config');assert(!JSON.stringify(cfg).includes('sb_secret_'));assert(!JSON.stringify(cfg).includes(pair.privateKey));
await call('GET /state',null,401,{authorization:''});await call('GET /state',null,403,{origin:'https://other.example'});
assert.equal((await call('GET /state')).revision,0);
await call('PUT /state',{},400);
const now=Date.now(),data={uid:randomUUID(),revision:0,calendar:{version:3,days:{}},jobs:[{id:'a'.repeat(24)+'-'+now,at:now,day:'2026-12-14',title:'Pack a bag'}]};
assert.equal((await call('PUT /state',data)).revision,1);
await call('PUT /state',data,409);
assert.equal((await call('POST /push',sub)).device,device);
await call('POST /test',sub);await call('POST /dispatch',{ticket:randomUUID()},403);
assert.equal((await call('POST /dispatch',{ticket})).delivered,1);await call('POST /dispatch',{ticket},403);
assert.equal(sent.at(-1).title,'Pack a bag');assert.equal(settled.length,1);
await call('DELETE /push',{device});assert(removed);
console.log('Passed: config, authorization, origin, owner isolation, calendar, conflict, subscriptions, test push, dispatch, replay, sign-out.')

