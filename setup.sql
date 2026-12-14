-- DailyMark 5 • Supabase SQL Editor. Change the ONE URL near the bottom.
-- Re-running this script keeps existing calendars and devices.
begin;
create extension if not exists pg_cron;
create extension if not exists pg_net;
create schema if not exists dm_private;
revoke all on schema dm_private from public,anon,authenticated;
create table if not exists dm_private.planners(
 owner uuid primary key references auth.users(id) on delete cascade,
 revision bigint not null default 0, calendar jsonb, updated timestamptz default now());
create table if not exists dm_private.devices(
 id uuid primary key default gen_random_uuid(), owner uuid not null references auth.users(id) on delete cascade,
 endpoint text unique not null, subscription jsonb not null, added timestamptz default now());
create index if not exists dm_owner on dm_private.devices(owner);
create table if not exists dm_private.jobs(
 owner uuid references auth.users(id) on delete cascade, key text, due timestamptz not null, payload jsonb not null, primary key(owner,key));
create index if not exists dm_due on dm_private.jobs(due);
create table if not exists dm_private.receipts(
 device uuid references dm_private.devices(id) on delete cascade, key text, retry timestamptz, attempts int not null default 1,
 created timestamptz default now(), primary key(device,key));
create table if not exists dm_private.tickets(ticket uuid primary key default gen_random_uuid(), expires timestamptz default now()+interval '4 minutes');
create table if not exists dm_private.config(singleton boolean primary key default true check(singleton), origin text not null);
revoke all on all tables in schema dm_private from public,anon,authenticated;
-- Only the server secret can call this function. owner comes from a verified Auth user.
create or replace function public.dm_api(op text, uid uuid, body jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,dm_private as $$
declare rev bigint; answer jsonb; dev uuid;
begin
 if op='claim' then
   delete from tickets where ticket=(body->>'ticket')::uuid and expires>now();
   if not found then return null; end if;
   with candidates as (
     select d.id,j.key,j.payload,d.subscription from jobs j join devices d on j.owner=d.owner
     left join receipts r on r.device=d.id and r.key=j.key
     where j.due between now()-interval '24 hours' and now()
     and (r.key is null or (r.retry<=now() and r.attempts<5))
     order by j.due limit 40 for update of j skip locked
   ), claimed as (
     insert into receipts as r(device,key,retry)
     select id,key,now()+interval '3 minutes' from candidates
     on conflict(device,key) do update set retry=now()+interval '3 minutes',attempts=r.attempts+1
     where r.retry<=now() and r.attempts<5 returning device,key
   ) select coalesce(jsonb_agg(to_jsonb(c)),'[]'::jsonb) into answer from candidates c join claimed a on a.device=c.id and a.key=c.key;
   return answer;
 elsif op='settle' then
   update receipts r set retry=null from jsonb_to_recordset(body->'sent') as ok(id uuid,key text) where r.device=ok.id and r.key=ok.key;
   delete from devices where id in (select value::uuid from jsonb_array_elements_text(body->'gone'));
   return 'true'::jsonb;
 end if;
 if uid is null then raise exception 'Authentication required'; end if;
 if op='read' then
   select jsonb_build_object('revision',revision,'calendar',calendar) into answer from planners where owner=uid;
   return coalesce(answer,'{"revision":0,"calendar":null}'::jsonb);
 elsif op='save' then
   insert into planners(owner) values(uid) on conflict do nothing;
   update planners set calendar=body->'calendar',revision=revision+1,updated=now()
     where owner=uid and revision=(body->>'revision')::bigint returning revision into rev;
   if not found then return '{"conflict":true}'::jsonb; end if;
   delete from jobs where owner=uid;
   insert into jobs(owner,key,due,payload)
   select uid,j->>'id',to_timestamp((j->>'at')::double precision/1000),j from jsonb_array_elements(body->'jobs') j
   where to_timestamp((j->>'at')::double precision/1000)>now()-interval '24 hours' on conflict do nothing;
   return jsonb_build_object('revision',rev);
 elsif op='subscribe' then
   perform pg_advisory_xact_lock(hashtext(uid::text));
   delete from devices where endpoint=body->>'endpoint' and owner<>uid;
   if (select count(*) from devices where owner=uid)>=10 and not exists(select 1 from devices where endpoint=body->>'endpoint') then return '{"limit":true}'::jsonb; end if;
   insert into devices(owner,endpoint,subscription) values(uid,body->>'endpoint',body)
     on conflict(endpoint) do update set subscription=excluded.subscription where devices.owner=uid returning id into dev;
   return jsonb_build_object('device',dev);
 elsif op='unsubscribe' then
   delete from devices where owner=uid and id=(body->>'device')::uuid;
   return 'true'::jsonb;
 end if;
 raise exception 'Unknown operation';
end $$;
revoke all on function public.dm_api(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.dm_api(text,uuid,jsonb) to service_role;
create or replace function dm_private.tick() returns void language plpgsql security definer
set search_path=pg_catalog,dm_private as $$
declare token uuid; target text;
begin
 delete from tickets where expires<now();
 delete from jobs where due<now()-interval '24 hours';
 delete from receipts where created<now()-interval '3 days';
 if exists(select 1 from tickets) then return; end if;
 if not exists(select 1 from jobs j join devices d on j.owner=d.owner
 left join receipts r on r.device=d.id and r.key=j.key
 where j.due<=now() and (r.key is null or (r.retry<=now() and r.attempts<5))) then return; end if;
 select origin into target from config where singleton;
 if target is null or target like '%YOUR-API%' then return; end if;
 insert into tickets default values returning ticket into token;
 perform net.http_post(url:=target||'/dispatch',body:=jsonb_build_object('ticket',token),
 headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=105000);
end $$;
revoke all on function dm_private.tick() from public,anon,authenticated;
-- Replace the address below with your Render Web Service address. No trailing slash.
insert into dm_private.config(singleton,origin) values(true,'https://YOUR-API.onrender.com')
on conflict(singleton) do update set origin=excluded.origin;
select cron.schedule('dailymark-due','* * * * *','select dm_private.tick()');
commit;
select origin as reminder_server, (origin not like '%YOUR-API%') as configured from dm_private.config;

