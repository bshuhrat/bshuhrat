import test from "node:test";
import assert from "node:assert/strict";
import {isStandaloneLabelTrigger, standaloneLabelZones, isLabelItem,handleStandaloneLabelTrigger,onStandaloneLabelZone} from "../src/labels.js";
test("самостоятельный запуск и восемь зон",()=>{
 assert.equal(isStandaloneLabelTrigger("Проверка маркировки"),true);
 assert.equal(isStandaloneLabelTrigger("  ПРОВЕРКА маркировки! "),true);
 assert.equal(isStandaloneLabelTrigger("Когда проверка маркировки?"),false);
 assert.equal(standaloneLabelZones().length,8);
 assert.equal(new Set(standaloneLabelZones().map(x=>x.zone.key)).size,8);
 assert.equal(isLabelItem({kind:"label_standalone"},standaloneLabelZones()[0].item),true);
 assert.equal(isLabelItem({kind:"closing"},standaloneLabelZones()[0].item),false);
});
test("меню самостоятельной проверки привязано к сотруднику",async()=>{
 let sent;
 const ctx={ai:{},cfg:{},tg:{send:async (...args)=>{sent=args;}}};
 const msg={text:"проверка маркировки",from:{id:123},chat:{id:-100},message_id:7,message_thread_id:8};
 assert.equal(await handleStandaloneLabelTrigger(ctx,msg),true);
 assert.equal(sent[2].markup.inline_keyboard.length,8);
 assert.equal(sent[2].markup.inline_keyboard.every(r=>r[0].callback_data.startsWith("lz:123:")),true);
 let answered=false;
 await onStandaloneLabelZone({cfg:{},tg:{answer:async()=>{answered=true;}}},{data:"lz:123:topping",from:{id:999},id:"c"});
 assert.equal(answered,true);
});
test("с Mini App самостоятельная проверка сразу открывает кнопки камеры и загрузки",async()=>{
 let active=false,runArgs,sent;
 const ctx={ai:{},cfg:{labelMiniApp:true,botUsername:"MyBot"},db:{
  run:async(sql,...args)=>{
   if(sql.includes("INSERT OR IGNORE INTO checklist_runs")){runArgs=args;return {changes:1,lastId:11};}
   if(sql.includes("INSERT OR IGNORE INTO label_sessions")){active=true;return {changes:1,lastId:22};}
   return {changes:1};
  },getChecklistRun:async()=>({id:11,kind:"label_standalone",chat_id:-100,thread_id:8,message_id:7}),
  one:async()=>active?{id:22}:null,
  cancelChecklistRun:async()=>{throw Error("Сессия должна остаться открытой");},
 },tg:{send:async(...args)=>{sent=args;return {message_id:201};},answer:async()=>{throw Error("Для сообщения нет callback id");}}};
 const msg={text:"Проверка маркировки",from:{id:123,first_name:"Ali"},chat:{id:-100},message_id:7,message_thread_id:8};
 assert.equal(await handleStandaloneLabelTrigger(ctx,msg),true);
 assert.equal(JSON.parse(runArgs[3])[0].text,"Проверка маркировки");
 assert.deepEqual(sent[2].markup.inline_keyboard[0].map(button=>button.text),["📷 Камера","🖼 Загрузить"]);
 assert.deepEqual(sent[2].markup.inline_keyboard[0].map(button=>button.url),[
  "https://t.me/MyBot?startapp=label_22_camera","https://t.me/MyBot?startapp=label_22_gallery"
 ]);
});
