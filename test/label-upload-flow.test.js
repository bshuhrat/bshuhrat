import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {handleLabelPhoto, retakeLabelSession, duplicateLabelStarts, processLabelJobs} from "../src/labels.js";
import {handleLabelUpload, handleLabelUploadStatus, handleLabelUploadUndo, handleLabelUploadZone, labelUploadPage} from "../src/label-upload.js";

const session={id:7,user_id:12,chat_id:-100,thread_id:88,status:"active",prompt_id:201};
const message=extra=>({message_id:301,date:0,chat:{id:-100},from:{id:12},message_thread_id:88,
  photo:[{file_id:"small"},{file_id:"large"}],...extra});

test("сотрудник отправляет обычное фото или файл в активную тему без ответа на бота",async()=>{
 const saved=[],replies=[];
 const ctx={db:{all:async()=>[session],run:async(_,...args)=>{saved.push(args);return {changes:1,lastId:saved.length};}},
  tg:{reply:async(_,text)=>replies.push(text)}};
 assert.equal(await handleLabelPhoto(ctx,message()),true);
 assert.equal(saved[0][1],"large");
 assert.equal(await handleLabelPhoto(ctx,message({message_id:302,photo:undefined,
   document:{file_id:"original",mime_type:"image/jpeg",file_size:1000}})),true);
 assert.equal(saved[1][1],"original");
 assert.deepEqual(replies,[]);
});

test("несколько проверок требуют ответа на сообщение нужной зоны",async()=>{
 const replies=[];
 const ctx={db:{all:async()=>[session,{...session,id:8,prompt_id:202}]},tg:{reply:async(_,text)=>replies.push(text)}};
 assert.equal(await handleLabelPhoto(ctx,message()),true);
 assert.match(replies[0],/несколько проверок/);
});

test("фото в другой теме или ответ на постороннее сообщение не захватывается",async()=>{
 const ctx={db:{all:async()=>[],one:async()=>null},tg:{reply:async()=>{throw Error("unexpected reply");}}};
 assert.equal(await handleLabelPhoto(ctx,message({message_thread_id:99})),false);
 assert.equal(await handleLabelPhoto(ctx,message({reply_to_message:{message_id:999}})),false);
});

test("пересъёмка сразу открывает новую проверку и исключает прежние фото",async()=>{
 let active=true;const deleted=[],sends=[];
 const ctx={cfg:{botUsername:"MyBot",labelMiniApp:true},ai:{},db:{
  one:async()=>active?session:null,
  all:async()=>[{id:3,message_id:301,result_message_ids:"[302]"}],
  run:async sql=>{
   if(sql.includes("status='cancelled'"))active=false;
   return {changes:1,lastId:8};
  },
 },tg:{del:async(_,id)=>deleted.push(id),send:async(...args)=>{sends.push(args);return {message_id:401};},answer:async()=>{}}};
 const run={id:1,chat_id:-100,thread_id:88,message_id:100};
 const call={id:"cb",from:{id:12,first_name:"Ali"},message:{message_id:201,chat:{id:-100}}};
 await retakeLabelSession(ctx,run,0,{text:"Маркировка на линии начинения"},call);
 assert.deepEqual(deleted,[301,302,201]);
 assert.match(sends[0][1],/несколько маркировок подряд/);
 assert.equal(sends[0][2].silent,true);
 assert.equal(sends[0][2].markup.inline_keyboard.length,2);
 assert.deepEqual(sends[0][2].markup.inline_keyboard[0].map(button=>button.url),
  ["https://t.me/MyBot?startapp=label_8_camera","https://t.me/MyBot?startapp=label_8_gallery"]);
});

test("мини-приложение показывает зону и число отправленных фото",async()=>{
 const token="test-token",timestamp=Math.floor(Date.now()/1000);
 const fields={auth_date:String(timestamp),start_param:"label_7_camera",user:JSON.stringify({id:12})};
 const sign=async(key,data)=>{
  const k=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC",k,new TextEncoder().encode(data)));
 };
 const secret=await sign(new TextEncoder().encode("WebAppData"),token);
 const check=Object.entries(fields).sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>key+"="+value).join("\n");
 const hash=[...await sign(secret,check)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
 const initData=new URLSearchParams({...fields,hash}).toString();
 let telegramCalls=0,aiStarted=0;const photoQueries=[];
 const jobs=[];
 const ctx={cfg:{labelMiniApp:true,groupId:-100,aiModels:["first","second"]},db:{
  one:async(sql,...args)=>{if(sql.includes("SELECT id,status,result_summary")){photoQueries.push({sql,args});return args.length>1&&args[1]!==4?null:{id:4,status:"done",result_summary:JSON.stringify({status:"ok",items:[{name:"Маффин",verdict:"ПРОХОДИТ"}]})};}return sql.includes("COUNT(*)")?{n:2}:{...session,
   created_at:new Date().toISOString(),items:JSON.stringify([{text:"Маркировка на линии начинения"}]),item_index:0};
  },
  run:async()=>({changes:1,lastId:8}),all:async()=>[],
 },ai:{run:async()=>{aiStarted++;return JSON.stringify({items:[{name:"Маффин",state:"ok",dateRows:["01.12.26, 09:00","02.12.26, 09:00"]}]});}},
 deferLabelJob:job=>jobs.push(job),
 tg:{safe:async()=>{telegramCalls++;throw Error("Зелёный снимок не должен попадать в Telegram до проверки");}}};
 const response=await handleLabelUploadStatus(ctx,new Request("https://bot.example/label-upload/status",{
  method:"POST",body:JSON.stringify({initData})}),token);
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,zone:"Линия начинения",zones:[],recentZoneKeys:[],selectedZoneKey:"topping",count:2,limit:30,mode:"camera",latest:{id:4,status:"done",result:{status:"ok",items:[{name:"Маффин",verdict:"ПРОХОДИТ"}]}}});
 const statusFor=photoId=>handleLabelUploadStatus(ctx,new Request("https://bot.example/label-upload/status",{method:"POST",body:JSON.stringify({initData,photoId})}),token);
 assert.equal((await (await statusFor(4)).json()).latest.id,4);
 assert.match(photoQueries.at(-1).sql,/session_id=\? AND id=\?/);
 assert.deepEqual(photoQueries.at(-1).args,[7,4]);
 assert.equal((await statusFor(99)).status,404,"чужой или удалённый снимок не заменяется последним результатом");
 assert.equal((await statusFor(-1)).status,400);
 const galleryFields={...fields,start_param:"label_7_gallery"};
 const galleryCheck=Object.entries(galleryFields).sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>key+"="+value).join("\n");
 const galleryHash=[...await sign(secret,galleryCheck)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
 const galleryStatus=await handleLabelUploadStatus(ctx,new Request("https://bot.example/label-upload/status",{
  method:"POST",body:JSON.stringify({initData:new URLSearchParams({...galleryFields,hash:galleryHash}).toString()})}),token);
 assert.equal((await galleryStatus.json()).mode,"gallery");
 const tampered=await handleLabelUploadStatus(ctx,new Request("https://bot.example/label-upload/status",{
  method:"POST",body:JSON.stringify({initData:initData.replace("_camera","_gallery")})}),token);
 assert.equal(tampered.status,403);
 const form=new FormData();form.append("initData",initData);form.append("photo",new File([new Uint8Array([0xff,0xd8,0xff])],"label.jpg",{type:"image/jpeg"}));
 const uploaded=await handleLabelUpload(ctx,new Request("https://bot.example/label-upload",{method:"POST",body:form}),token);
 await Promise.all(jobs);
 assert.deepEqual(await uploaded.json(),{ok:true,count:3,photoId:8});
 assert.equal(aiStarted,2);
 assert.equal(telegramCalls,0);
 assert.equal(ctx.cfg.labelMiniApp,true);
 const html=await labelUploadPage().text();
 const cameraPane=html.split('<section id="cameraPane" hidden>')[1].split('</section>')[0];
 assert.match(cameraPane,/<button id="shutter"[^>]*>📷 Снять маркировку<\/button>/);
 assert.doesNotMatch(cameraPane,/galleryAction|galleryFallback|id="gallery"/);
 assert.match(html,/<\/section>\s*<section id="galleryPane" hidden>/);
 assert.match(html,/Загрузить из альбома/);
 assert.match(html,/Наклейка целиком внутри рамки/);
 assert.match(html,/getUserMedia/);assert.match(html,/gallery\.showPicker/);
 assert.match(html,/Проверяю фото/);
 assert.match(html,/autoScan/);assert.match(html,/Маркировка в норме/);
 new Function(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
});

test("совпадение начальной даты у того же продукта даёт подозрение",()=>{
 const row={name:"Маффин шоколадный",state:"ok",dateRowsAgreed:true,dateRows:["03.12.26, 12:45","05.12.26, 12:45"]};
 assert.deepEqual(duplicateLabelStarts([row],[ [ {...row,name:"МАФФИН  ШОКОЛАДНЫЙ"} ] ]),[true]);
 assert.deepEqual(duplicateLabelStarts([row,{...row}]),[false,true]);
 assert.deepEqual(duplicateLabelStarts([row],[ [ {...row,name:"Другой продукт"} ] ]),[false]);
 assert.deepEqual(duplicateLabelStarts([{...row,dateRowsAgreed:false}],[[row]]),[false]);
});
test("экран ждёт свой снимок и показывает причину вместо ошибки другого фото",async()=>{
 const html=await labelUploadPage().text(),elements=new Map(),requests=[];
 const element=id=>{if(!elements.has(id))elements.set(id,{textContent:"",hidden:false,disabled:false,classList:{add(){},remove(){},toggle(){}},addEventListener(){},setAttribute(){}});return elements.get(id);};
 let polls=0;
 const context=vm.createContext({window:{Telegram:{WebApp:{ready(){},expand(){},initData:""}},addEventListener(){}},document:{getElementById:element},setTimeout:fn=>{queueMicrotask(fn);return 1;},clearTimeout(){},FormData,Blob,File,URL,fetch:async(url,options)=>{
  requests.push(JSON.parse(options.body));polls++;
  return Response.json({ok:true,count:2,latest:polls===1?{id:7,status:"done",result:{status:"bad",items:[{name:"Другое фото"}]}}:{id:8,status:"done",result:{status:"ok",zone:"Линия начинения",items:[{name:"Томаты",details:["Годен до 13.12.2026 12:00."]}]}}});
 }});
 vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],context);
 await vm.runInContext("waitResult(8)",context);
 assert.equal(polls,2);
 assert.ok(requests.every(body=>body.photoId===8));
 assert.match(element("status").textContent,/Маркировка в норме.*Томаты/);
 assert.doesNotMatch(element("status").textContent,/Другое фото/);
 vm.runInContext('showResult({id:9,result:{status:"review",items:[{name:"Томаты",requiresRetake:false,details:["Совпадает начальная дата и время — проверьте повторную маркировку."]}]}})',context);
 assert.match(element("status").textContent,/Совпадает начальная дата и время/);
 assert.doesNotMatch(element("status").textContent,/Переснимите/);
 assert.equal(element("rescan").hidden,true);
});
test("выбранная зона сохраняется для каждого снимка и восстанавливается в камере",async()=>{
 const token="test-token",fields={auth_date:String(Math.floor(Date.now()/1000)),start_param:"label_7_camera",user:JSON.stringify({id:12})};
 const sign=async(key,value)=>{const k=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign"]);return new Uint8Array(await crypto.subtle.sign("HMAC",k,new TextEncoder().encode(value)));};
 const secret=await sign(new TextEncoder().encode("WebAppData"),token);
 const check=Object.entries(fields).sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>key+"="+value).join("\n");
 const hash=[...await sign(secret,check)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
 const initData=new URLSearchParams({...fields,hash}).toString(),preferences=new Map(),inserts=[],jobs=[];
 const ctx={cfg:{labelMiniApp:true,groupId:-100,aiModels:["first","second"]},db:{
  one:async sql=>sql.includes("COUNT(*)")?{n:0}:sql.includes("SELECT id,status,result_summary")?null:{...session,created_at:new Date().toISOString(),items:JSON.stringify([{text:"Проверка маркировки"}]),item_index:0,run_kind:"label_standalone"},
  getSetting:async key=>preferences.get(key),setSetting:async(key,value)=>preferences.set(key,value),
  run:async(_,...args)=>{inserts.push(args);return {changes:1,lastId:8};},all:async()=>[],
 },ai:{run:async()=>JSON.stringify({items:[]})},deferLabelJob:job=>jobs.push(job),tg:{safe:async()=>{throw Error("Зелёный снимок не отправляется до проверки");}}};
 const post=(path,body)=>new Request("https://bot.example"+path,{method:"POST",body:JSON.stringify(body)});
 const first=await (await handleLabelUploadStatus(ctx,post("/label-upload/status",{initData}),token)).json();
 assert.equal(first.selectedZoneKey,null);
 assert.equal(first.zones.length,8);
 assert.equal((await handleLabelUploadZone(ctx,post("/label-upload/zone",{initData,zoneKey:"missing"}),token)).status,400);
 const chosen=await (await handleLabelUploadZone(ctx,post("/label-upload/zone",{initData,zoneKey:"dough"}),token)).json();
 assert.deepEqual(chosen.recentZoneKeys,["dough"]);
 const restored=await (await handleLabelUploadStatus(ctx,post("/label-upload/status",{initData}),token)).json();
 assert.equal(restored.selectedZoneKey,"dough");
 const form=new FormData();form.append("initData",initData);form.append("zoneKey","dough");form.append("photo",new File([new Uint8Array([0xff,0xd8,0xff])],"label.jpg",{type:"image/jpeg"}));
 assert.equal((await handleLabelUpload(ctx,new Request("https://bot.example/label-upload",{method:"POST",body:form}),token)).status,200);
 await Promise.all(jobs);
 assert.ok(inserts.some(args=>args[4]==="dough"));
});

test("каждый снимок проверяется по правилам выбранной для него зоны",async()=>{
 const image={name:"Сироп",state:"ok",dateRows:["06.12.26, 09:00","07.12.26, 09:00"],unlabeledDates:true,dateRowsAgreed:true,expiryRowAgreed:true,temperature:"+2 +27",temperatureAgreed:true,productMatch:"unknown",observedZone:"unknown"};
 async function scan(zoneKey){
  let summary;
  const job={id:9,session_id:7,chat_id:-100,thread_id:88,item_index:0,run_items:JSON.stringify([{text:"Проверка маркировки"}]),zone_key:zoneKey,source:"mini_camera",message_id:-200,file_id:"",submitted_at:new Date().toISOString()};
  const ctx={cfg:{labelTimezone:"Europe/Moscow",labelHours:"24/7"},db:{
   all:async sql=>sql.includes("WHERE s.status='active'")?[job]:[],
   one:async()=>({status:"cancelled",prompt_id:201}),
   getSetting:async()=>null,
   run:async(sql,...args)=>{if(sql.includes("SET status='done'"))summary=JSON.parse(args[1]);return {changes:1};},
  }};
  await processLabelJobs(ctx,9,new Uint8Array([0xff,0xd8,0xff]),Promise.resolve([image]));
  return summary;
 }
 const cash=await scan("cash_back"),display=await scan("display");
 assert.equal(cash.zone,"Задняя линия кассы");
 assert.equal(display.zone,"Витрина и десертница");
 assert.equal(display.status,"bad","+2…+27 °C не подходит витрине +2…+6 °C");
});

test("камера не отправляет зелёную маркировку в Telegram, а сомнительную отправляет с фото",async()=>{
 const tz="Europe/Moscow",stamp=offset=>{
  const parts=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:tz,day:"2-digit",month:"2-digit",year:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(Date.now()+offset)).map(p=>[p.type,p.value]));
  return `${parts.day}.${parts.month}.${parts.year}, ${parts.hour}:${parts.minute}`;
 };
 async function check(expiryOffset,source="mini_camera"){
  const sent=[],updates=[];
  const item={name:"Томаты",state:"ok",unlabeledDates:true,dateRows:[stamp(-3600000),stamp(expiryOffset)],temperature:"+2 +6",productMatch:"unknown",observedZone:"unknown"};
  const job={id:9,session_id:7,chat_id:-100,thread_id:88,item_index:0,run_items:JSON.stringify([{text:"Маркировка на линии начинения"}]),source,message_id:-200, file_id:"",submitted_at:new Date().toISOString()};
  const ctx={cfg:{aiModels:["first","second"],labelTimezone:tz,labelHours:"24/7"},db:{
   all:async sql=>sql.includes("WHERE s.status='active'")?[job]:[],
   one:async sql=>sql.includes("FROM label_sessions")?{status:"active",prompt_id:201}:{status:"done",result_message_ids:"[]"},
   getSetting:async()=>null,
   run:async(sql,...args)=>{updates.push({sql,args});return {changes:1};},
  },tg:{download:async()=>{throw Error("Фото уже в памяти");},safe:async(method,form)=>{sent.push({method,form});return {message_id:501,document:{file_id:"uploaded"}};},send:async()=>{sent.push({method:"sendMessage"});return {message_id:502};},del:async()=>{sent.push({method:"deleteMessage"});}},
  ai:{run:async()=>JSON.stringify({items:[item]})}};
  await processLabelJobs(ctx,9,new Uint8Array([0xff,0xd8,0xff]));
  const saved=updates.find(update=>update.sql.includes("SET status='done'"));
  assert.ok(saved);
  return {status:JSON.parse(saved.args[1]).status,sent,updates};
 }
 const green=await check(24*3600000);
 assert.equal(green.status,"ok");
 assert.deepEqual(green.sent,[]);
 const galleryGreen=await check(24*3600000,"mini_gallery");
 assert.equal(galleryGreen.status,"ok");
 assert.deepEqual(galleryGreen.sent,[]);
 const bad=await check(-2*3600000);
 assert.notEqual(bad.status,"ok");
 assert.deepEqual(bad.sent.map(entry=>entry.method),["sendDocument","sendMessage"]);
 assert.equal(bad.sent[0].form.get("document").type,"image/jpeg");
});

test("удаление последнего фото исключает его из проверки и удаляет ответ",async()=>{
 const token="test-token",auth_date=String(Math.floor(Date.now()/1000)),user=JSON.stringify({id:12});
 const values={auth_date,start_param:"label_7_camera",user};
 const sign=async(key,data)=>{const k=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign"]);return new Uint8Array(await crypto.subtle.sign("HMAC",k,new TextEncoder().encode(data)));};
 const secret=await sign(new TextEncoder().encode("WebAppData"),token);
 const check=Object.entries(values).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+"="+v).join("\n");
 const hash=[...await sign(secret,check)].map(x=>x.toString(16).padStart(2,"0")).join("");
 const initData=new URLSearchParams({...values,hash}).toString();
 const deleted=[],queries=[];
 const ctx={cfg:{labelMiniApp:true,groupId:-100},db:{
  one:async sql=>sql.includes("COUNT(*)")?{n:1}:sql.includes("FROM label_photos")?{id:5,message_id:601,result_message_ids:"[602]"}:{...session,created_at:new Date().toISOString(),items:JSON.stringify([{text:"Маркировка на линии начинения"}]),item_index:0},
  run:async(sql)=>{queries.push(sql);return {changes:1};},
 },tg:{del:async(_,id)=>{deleted.push(id);return true;}}};
 const stale=await handleLabelUploadUndo(ctx,new Request("https://bot.example/label-upload/undo",{method:"POST",body:JSON.stringify({initData,expectedPhotoId:4})}),token);
 assert.equal(stale.status,409);
 assert.deepEqual(deleted,[]);
 assert.deepEqual(queries,[]);
 const response=await handleLabelUploadUndo(ctx,new Request("https://bot.example/label-upload/undo",{method:"POST",body:JSON.stringify({initData})}),token);
 assert.deepEqual(await response.json(),{ok:true,count:1,removed:true});
 assert.deepEqual(deleted,[601,602]);
 assert.ok(queries.some(sql=>sql.includes("status='discarded'")));
});
