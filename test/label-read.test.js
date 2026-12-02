import test from "node:test";
import assert from "node:assert/strict";
import {collectLabelReads, readLabelImage, reconcileLabelReads} from "../src/reports.js";
import {evaluateLabel, displayLabel, sessionButtons} from "../src/labels.js";
const a={name:"Томаты",state:"ok",unlabeledDates:true,dateRows:["01.12.26, 09:03","02.12.26, 03:03"],expires:"",thawStart:"",thawReady:"",temperature:"+2 +6",productMatch:"match",visibleProduct:"Томаты",observedZone:"topping",measuredTemp:5,temperatureSource:"storage"};
test("independent reads agree on literal dates or reject",()=>{
 assert.equal(reconcileLabelReads([a],[{...a,dateRows:["2026-12-01 09:03","2026-12-02 03:03"]}]).length,1);
 assert.equal(reconcileLabelReads([a],[{...a,dateRows:["01.12.26, 09:03","02.12.26, 08:03"]}]),null);
 assert.equal(reconcileLabelReads([a],[a,a]),null);
 assert.equal(reconcileLabelReads([a],[{...a,observedZone:"defrost"}])[0].observedZone,"unknown");
 assert.equal(reconcileLabelReads([a],[{...a,measuredTemp:7}])[0].measuredTemp,null);
 assert.equal(reconcileLabelReads([a],null),null);
});
test("общие даты сохраняются при разном написании одного продукта", () => {
 const first = {...a, name:"Чизкейк Нью-Йорк", visibleProduct:"Чизкейк"};
 const second = {...first, name:"Чизкейк Нью-Йорк Чизберри"};
 const [result] = reconcileLabelReads([first], [second]);
 assert.equal(result.name, "Чизкейк Нью-Йорк");
 assert.deepEqual(result.dateRows, first.dateRows);
 assert.equal(result.productMatch, "unknown");
 assert.equal(result.visibleProduct, "");
 assert.equal(result.dateRowsAgreed,true);
 assert.equal(result.expiryRowAgreed,true);
 assert.equal(result.temperatureAgreed,true);
 assert.equal(reconcileLabelReads([first], [{...second, name:"Чикен ролл"}]), null);
 assert.equal(reconcileLabelReads([{...first, name:"Чизкейк"}], [second]), null);
});
test("температурный диапазон в конце названия не мешает сопоставить продукт",()=>{
 const first={...a,name:"Томаты +2 +6",temperature:""},second={...a,name:"Томаты +7 +25",temperature:""};
 const [result]=reconcileLabelReads([first],[second]);
 assert.equal(result.name,"Томаты");
 assert.equal(result.dateRowsAgreed,true);
 assert.equal(result.temperatureAgreed,false);
 assert.deepEqual(result.temperatureCandidates,["+2 +6","+7 +25"]);
});

test("совпадение дат у двух этикеток не используется для неясной привязки", () => {
 const first = [{...a, name:"Соус"}, {...a, name:"Соус чесночный"}];
 const second = [{...a, name:"Соус с чесноком"}, {...a, name:"Соус сливочный"}];
 assert.equal(reconcileLabelReads(first, second), null);
});
test("расхождение в датах требует сверки даже при нарушениях по версии одной модели", async () => {
 const first = {...a, labelType:"working", issue:"", productMatch:"mismatch", visibleProduct:"Сыр",
   measuredTemp:15, observedZone:"courier_fridge"};
 const second = {...a, labelType:"working", issue:"", dateRows:["01.12.26, 09:03","02.12.26, 08:03"]};
 const ctx = {
   cfg:{aiModels:["first","second"]},
   tg:{download:async () => new Uint8Array([0xff,0xd8,0xff])},
   ai:{run:async model => JSON.stringify({items:[model === "first" ? first : second]})},
 };
 const [item] = await readLabelImage(ctx, "photo", "", "");
 const now = Date.parse("2026-12-01T10:00:00Z");
 const result = evaluateLabel(item, "Europe/Moscow", now, {kind:"working", key:"topping"}, now, null);
 assert.equal(result.status, "review");
 assert.equal(result.productMatch, "unknown");
 assert.equal(result.observedZone, "unknown");
 assert.equal(result.measuredTemp, null);
 assert.deepEqual(result.expectedTemp, {min:2,max:6}, "candidate label temperature is retained for a clearly qualified manual check");
 assert.equal(result.expires, null);
 assert.equal(result.alarm, null);
 assert.deepEqual(item.dateRows, first.dateRows);
});
test("спорный температурный режим показывает оба варианта, но не оценивает их как подтверждённые",async()=>{
 const first={...a,temperature:"+2 +6"},second={...a,temperature:"+7 +25"};
 const ctx={cfg:{aiModels:["first","second"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async model=>JSON.stringify({items:[model==="first"?first:second]})}};
 const [item]=await readLabelImage(ctx,"photo","","");
 assert.deepEqual(item.temperatureCandidates,["+2 +6","+7 +25"]);
 assert.equal(item.temperatureAgreed,false);
 assert.equal(item.temperature,"");
 const result=evaluateLabel(item,"Europe/Moscow",Date.parse("2026-12-01T10:00:00Z"),{kind:"working",key:"topping"},Date.parse("2026-12-01T10:00:00Z"),null);
 assert.equal(result.status,"review");
 assert.equal(result.expectedTemp,null);
 const message=displayLabel(result,"Europe/Moscow",Date.parse("2026-12-01T10:00:00Z"));
 assert.match(message,/ПРОВЕРИТЬ/);
 assert.match(message,/Температурный режим на этикетке не подтверждён/);
 assert.doesNotMatch(message,/ИИ|модел/i);
});
test("пропущенные необязательные поля не скрывают прочитанные даты", async () => {
 const minimal = {
   name: "Чизкейк Нью-Йорк", state: "ok", unlabeledDates: true,
   dateRows: ["01.12.26, 09:00", "02.12.26, 18:00"],
 };
 const ctx = {
   cfg: {aiModels: ["first", "second"]},
   tg: {download: async () => new Uint8Array([0xff, 0xd8, 0xff])},
   ai: {run: async () => JSON.stringify({items: [minimal]})},
 };
 const [read] = await readLabelImage(ctx, "photo", "", "");
 assert.equal(read.name, minimal.name);
 assert.deepEqual(read.dateRows, minimal.dateRows);
 assert.equal(read.productMatch, "unknown");
 assert.equal(read.measuredTemp, null);
 assert.equal(read.state, "ok");
});

test("пропущенный флаг типа дат не обнуляет читаемые строки", async () => {
 const partial = {name: "Чизкейк Нью-Йорк", state: "ok", dateRows: a.dateRows};
 const ctx = {
   cfg: {aiModels: ["first", "second"]},
   tg: {download: async () => new Uint8Array([0xff, 0xd8, 0xff])},
   ai: {run: async () => JSON.stringify({items: [partial]})},
 };
 const [read] = await readLabelImage(ctx, "photo", "", "");
 const now = Date.parse("2026-12-01T10:00:00Z");
 const result = evaluateLabel(read, "Europe/Moscow", now,
   {kind: "working", key: "topping"}, now, null);
 assert.equal(read.name, partial.name);
 assert.deepEqual(read.dateRows, partial.dateRows);
 assert.equal(read.state, "ok");
 assert.equal(read.unlabeledDates, true);
 assert.equal(result.status, "review");
 assert.equal(result.expires, "2026-12-02T00:03:00Z");
});

test("спорные даты получают OCR-перепроверку, подтверждаемую другим чтением", async () => {
 const first = {...a, dateRows:["01.12.26, 09:03", "02.12.26, 03:03"]};
 const second = {...a, dateRows:["01.12.26, 09:03", "02.12.26, 08:03"]};
 const calls = new Map();
 const ctx = {
  cfg:{aiModels:["first","second"]},
  tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},
  ai:{run:async(model,{messages})=>{
   const count=(calls.get(model)||0)+1;calls.set(model,count);
   const focused=messages[0].content.includes("только этикетки");
   if(focused)assert.match(messages[1].content[0].text,/Кандидаты независимых чтений/);
   const item=model==="first"&&count===1?first:second;
   return JSON.stringify({items:[item]});
  }},
 };
 const [read]=await readLabelImage(ctx,"photo","Исходная инструкция","Фото одной этикетки");
 assert.deepEqual(read.dateRows,second.dateRows);
 assert.equal(calls.get("first"),2);
 assert.equal(calls.get("second"),1);
});

test("согласованные независимые чтения не запускают повторный OCR", async()=>{
 let retries=0;
 const r=await collectLabelReads([1,2],async()=>[a],{
  hedgeMs:1,deadlineMs:100,refine:async()=>{retries++;return [a];},
 });
 assert.equal(r[0].name,a.name);
 assert.equal(retries,0);
});
test("upload button is optional secure mini app or chat fallback",()=>{
 assert.equal(sessionButtons({cfg:{labelMiniApp:true,botUsername:"MyBot"}},1,0,5).inline_keyboard[0][0].url,"https://t.me/MyBot?startapp=label_5");
 assert.equal(sessionButtons({cfg:{}},1,0,5).inline_keyboard[0][0].callback_data,"lu:5");
});
