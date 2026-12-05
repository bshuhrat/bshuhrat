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
test("фото маркировки сверяется с Workers AI после исчерпания квоты основной Gemini", async () => {
 const originalFetch = globalThis.fetch;
 const requests = [];
 const settings = new Map();
 try {
  globalThis.fetch = async url => {
   requests.push(url);
   if(url.includes("/gemini-2.5-flash:"))
    return new Response(JSON.stringify({error:{message:"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}}),{status:429});
   return new Response(JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify({items:[a]})}]}}]}));
  };
  const ctx={
   cfg:{geminiKey:"test-key",geminiModels:["gemini-2.5-flash","gemini-2.5-flash-lite"],aiModels:["cf"]},
   db:{getSetting:async key=>settings.get(key),setSetting:async(key,value)=>{settings.set(key,value);}},
   tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},
   ai:{run:async()=>JSON.stringify({items:[a]})},
  };
  const [item]=await readLabelImage(ctx,"photo","","",{zoneKey:"topping"});
  assert.equal(item.dateRowsAgreed,true);
  assert.equal(item.expiryRowAgreed,true);
  assert.equal(requests.filter(url=>url.includes("/gemini-2.5-flash:")).length,1);
  assert.equal(requests.filter(url=>url.includes("/gemini-2.5-flash-lite:")).length,1);
 } finally {globalThis.fetch=originalFetch;}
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
   if(focused){
    assert.match(messages[1].content[0].text,/Заново прочитай оригинальное фото/);
    assert.doesNotMatch(messages[1].content[0].text,/Кандидаты|01\.12\.26|02\.12\.26/);
   }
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
 assert.deepEqual(sessionButtons({cfg:{labelMiniApp:true,botUsername:"MyBot"}},1,0,5).inline_keyboard[0].map(button=>button.url),
  ["https://t.me/MyBot?startapp=label_5_camera","https://t.me/MyBot?startapp=label_5_gallery"]);
 assert.equal(sessionButtons({cfg:{}},1,0,5).inline_keyboard[0][0].callback_data,"lu:5");
 assert.match(sessionButtons({cfg:{}},1,0,5).inline_keyboard[0][0].text,/Как отправить/);
});

test("один доступный провайдер перепроверяет исходное фото без своего ответа в подсказке",async()=>{
 let calls=0;
 const label={...a,productMatch:"unknown",visibleProduct:"",observedZone:"unknown",measuredTemp:null};
 const ctx={cfg:{aiModels:["only"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async(model,{messages})=>{
  calls++;
  if(calls===2)assert.doesNotMatch(messages[1].content[0].text,/01\.12\.26|02\.12\.26|Кандидаты/);
  return JSON.stringify({items:[label]});
 }}};
 const [read]=await readLabelImage(ctx,"photo","","Фото этикетки");
 const at=Date.parse("2026-12-01T10:00:00Z"),result=evaluateLabel(read,"Europe/Moscow",at,{kind:"working",key:"topping"},at,null);
 assert.equal(calls,2);
 assert.equal(read.state,"ok");
 assert.equal(read.dateRowsAgreed,true);
 assert.equal(read.temperatureAgreed,true);
 assert.match(displayLabel(result,"Europe/Moscow",at),/🟢.*ПРОХОДИТ/);
});
test("камера завершает ожидание зависших моделей в пределах десяти секунд",async()=>{
 const ctx={cfg:{aiModels:["first","second"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async()=>new Promise(()=>{})}};
 const began=Date.now();
 const [read]=await readLabelImage(ctx,"photo","","",{zoneKey:"topping",fast:true});
 assert.ok(Date.now()-began<10000);
 assert.equal(read.state,"unclear");
 assert.equal(read.dateRowsAgreed,false);
});
test("мини-приложение проверяет загруженные байты без скачивания фото из Telegram",async()=>{
 const imageBytes=new Uint8Array([0xff,0xd8,0xff]);
 const ctx={cfg:{aiModels:["first","second"]},tg:{download:async()=>{throw Error("Unexpected Telegram download");}},ai:{run:async()=>JSON.stringify({items:[a]})}};
 const [read]=await readLabelImage(ctx,"uploaded","","",{zoneKey:"topping",fast:true,imageBytes});
 assert.equal(read.dateRowsAgreed,true);
 assert.equal(read.expiryRowAgreed,true);
});
test("камера перепроверяет сомнительную этикетку без задержки на повторную обрезку",async()=>{
 let calls=0;
 const ctx={cfg:{aiModels:["only"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},
  images:{info:async()=>{throw Error("Камера уже обрезала кадр");}},
  ai:{run:async()=>{calls++;return JSON.stringify({items:[a]});}}};
 const [read]=await readLabelImage(ctx,"photo","","",{zoneKey:"topping",fast:true});
 assert.equal(calls,2);
 assert.equal(read.dateRowsAgreed,true);
});
test("ошибка первого провайдера не мешает перепроверить ответ доступного",async()=>{
 const calls=[];
 const ctx={cfg:{aiModels:["broken","available"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async model=>{
  calls.push(model);
  return model==="broken"?"not JSON":JSON.stringify({items:[a]});
 }}};
 const [read]=await readLabelImage(ctx,"photo","","");
 assert.deepEqual(calls,["broken","available","available"]);
 assert.equal(read.dateRowsAgreed,true);
});
test("разные ответы одного провайдера не становятся подтверждением",async()=>{
 let calls=0;
 const ctx={cfg:{aiModels:["only"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async()=>{
  const item=++calls===1?a:{...a,dateRows:[a.dateRows[0],"03.12.26, 03:03"]};
  return JSON.stringify({items:[item]});
 }}};
 const [read]=await readLabelImage(ctx,"photo","","");
 assert.equal(calls,2);
 assert.equal(read.state,"unclear");
 assert.equal(read.expiryRowAgreed,false);
});
test("отказ перепроверки не подтверждает единственное чтение",async()=>{
 const result=await collectLabelReads([1],async()=>[a],{deadlineMs:100,refineTimeoutMs:5,refine:async()=>new Promise(()=>{})});
 assert.equal(result[0].state,"unclear");
 assert.equal(result[0].dateRowsAgreed,false);
});
test("совпавшие даты с разными эквивалентными служебными полями принимаются",()=>{
 const labeled={...a,unlabeledDates:false,labelType:"working",expires:"2026-12-02 03:03"};
 const [result]=reconcileLabelReads([a],[labeled]);
 assert.equal(result.dateRowsAgreed,true);
 assert.equal(result.expiryRowAgreed,true);
 assert.equal(reconcileLabelReads([a],[{...labeled,expires:"2026-12-01 09:03"}]),null);
});
test("спорный температурный режим получает автоматическую перепроверку",async()=>{
 let firstCalls=0;
 const ctx={cfg:{aiModels:["first","second"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async model=>{
  const item=model==="first"&&++firstCalls===1?{...a,temperature:"+7 +25"}:a;
  return JSON.stringify({items:[item]});
 }}};
 const [read]=await readLabelImage(ctx,"photo","","");
 assert.equal(firstCalls,2);
 assert.equal(read.temperatureAgreed,true);
 assert.equal(read.temperature,"+2 +6");
});
test("согласие по датам не скрывает разногласие о продукте или нечитаемость",()=>{
 const [conflict]=reconcileLabelReads([a],[{...a,productMatch:"mismatch",visibleProduct:"Сыр"}]);
 assert.equal(conflict.state,"unclear");
 const [mismatch]=reconcileLabelReads([{...a,name:"Томаты свежие",productMatch:"mismatch"}],[{...a,productMatch:"mismatch",name:"Томаты свежие поставщик"}]);
 assert.equal(mismatch.productMatch,"mismatch");
 const at=Date.parse("2026-12-01T10:00:00Z"),result=evaluateLabel(conflict,"Europe/Moscow",at,{kind:"working",key:"topping"},at,null);
 assert.doesNotMatch(displayLabel(result,"Europe/Moscow",at),/🟢/);
});
test("эквивалентные метаданные сохраняют вычисленный срок и будильник",()=>{
 const labeled={...a,unlabeledDates:false,labelType:"working",expires:"2026-12-02 03:03"};
 const missing={...a,unlabeledDates:false,labelType:"unknown",expires:""};
 const [read]=reconcileLabelReads([missing],[labeled]);
 const at=Date.parse("2026-12-01T22:00:00Z"),result=evaluateLabel(read,"Europe/Moscow",at,{kind:"working",key:"topping"},at,null);
 assert.equal(result.expires,"2026-12-02T00:03:00Z");
 assert.ok(result.alarm);
 assert.match(displayLabel(result,"Europe/Moscow",at),/🟢.*ПРОХОДИТ/);
});
test("повтор одинаковой нечитаемой этикетки не даёт разрешения",async()=>{
 const unclear={...a,state:"unclear",dateRows:["01.12.26, 09:03",""]};
 const ctx={cfg:{aiModels:["only"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async()=>JSON.stringify({items:[unclear]})}};
 const [read]=await readLabelImage(ctx,"photo","","");
 assert.equal(read.state,"unclear");
 assert.equal(read.dateRowsAgreed,false);
});
test("разные полные идентификаторы моделей с одинаковым коротким именем не сливаются",async()=>{
 const calls=[];
 const ctx={cfg:{aiModels:["vendor-a/vision","vendor-b/vision"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async model=>{calls.push(model);return JSON.stringify({items:[a]});}}};
 await readLabelImage(ctx,"photo","","");
 assert.deepEqual(calls,["vendor-a/vision","vendor-b/vision"]);
});
test("повторное совпадение не отменяет проверку календарной корректности даты",async()=>{
 const invalid={...a,dateRows:["01.11.26, 09:03","31.11.26, 03:03"]};
 const ctx={cfg:{aiModels:["only"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async()=>JSON.stringify({items:[invalid]})}};
 const [read]=await readLabelImage(ctx,"photo","","");
 const at=Date.parse("2026-11-02T10:00:00Z"),result=evaluateLabel(read,"Europe/Moscow",at,{kind:"working",key:"topping"},at,null);
 assert.equal(result.expires,null);
 assert.equal(result.alarm,null);
 assert.doesNotMatch(displayLabel(result,"Europe/Moscow",at),/🟢/);
});
test("перепроверка одного сервиса сохраняет читаемую этикетку рядом со спорной",async()=>{
 let calls=0;
 const second={...a,name:"Лук",visibleProduct:"Лук"};
 const ctx={cfg:{aiModels:["only"]},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async()=>{
  const other=++calls===1?second:{...second,dateRows:[a.dateRows[0],"03.12.26, 03:03"]};
  return JSON.stringify({items:[a,other]});
 }}};
 const reads=await readLabelImage(ctx,"photo","","");
 assert.equal(reads.length,2);
 assert.equal(reads[0].name,a.name);
 assert.equal(reads[0].dateRowsAgreed,true);
 assert.equal(reads[1].state,"unclear");
 assert.match(reads[1].name,/Остальные маркировки \(1\)/);
});
