import test from "node:test";
import assert from "node:assert/strict";
import {handleLabelPhoto, retakeLabelSession, duplicateLabelStarts, processLabelJobs} from "../src/labels.js";
import {handleLabelUpload, handleLabelUploadStatus, handleLabelUploadUndo, labelUploadPage} from "../src/label-upload.js";

const session={id:7,user_id:12,chat_id:-100,thread_id:88,status:"active",prompt_id:201};
const message=extra=>({message_id:301,date:0,chat:{id:-100},from:{id:12},message_thread_id:88,
  photo:[{file_id:"small"},{file_id:"large"}],...extra});

test("сотрудник отправляет обычное фото или файл в активную тему без ответа на бота",async()=>{
 const saved=[],replies=[];
 const ctx={db:{all:async()=>[session],run:async(_,...args)=>{saved.push(args);return {changes:1};}},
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
 let telegramCalls=0,aiStarted=0;
 const jobs=[];
 const ctx={cfg:{labelMiniApp:true,groupId:-100,aiModels:["first","second"]},db:{
  one:async sql=>sql.includes("COUNT(*)")?{n:2}:sql.includes("SELECT id,status,result_summary")?{id:4,status:"done",result_summary:JSON.stringify({status:"ok",items:[{name:"Маффин",verdict:"ПРОХОДИТ"}]})}:{...session,
   created_at:new Date().toISOString(),items:JSON.stringify([{text:"Маркировка на линии начинения"}]),item_index:0},
  run:async()=>({changes:1,lastId:8}),all:async()=>[],
 },ai:{run:async()=>{aiStarted++;return JSON.stringify({items:[{name:"Маффин",state:"ok",dateRows:["01.12.26, 09:00","02.12.26, 09:00"]}]});}},
 deferLabelJob:job=>jobs.push(job),
 tg:{safe:async()=>{telegramCalls++;throw Error("Зелёный снимок не должен попадать в Telegram до проверки");}}};
 const response=await handleLabelUploadStatus(ctx,new Request("https://bot.example/label-upload/status",{
  method:"POST",body:JSON.stringify({initData})}),token);
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,zone:"Линия начинения",count:2,limit:30,mode:"camera",latest:{id:4,status:"done",result:{status:"ok",items:[{name:"Маффин",verdict:"ПРОХОДИТ"}]}}});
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
 assert.deepEqual(await uploaded.json(),{ok:true,count:3});
 assert.equal(aiStarted,2);
 assert.equal(telegramCalls,0);
 assert.equal(ctx.cfg.labelMiniApp,true);
 const html=await labelUploadPage().text();
 assert.match(html,/Снять маркировку/);assert.match(html,/Выбрать фото из альбома/);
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
