import test from "node:test";
import assert from "node:assert/strict";
import {classifyLabel,evaluateLabel,displayLabel,onLabelAlarm} from "../src/labels.js";
import {partialLabelConsensus,collectLabelReads} from "../src/reports.js";
import {parseLabelHours} from "../src/label-policy.js";
const tz="Europe/Moscow",now=Date.parse("2026-12-02T07:00:00Z"),hours=parseLabelHours("09:00 23:00"),zone={kind:"working",key:"topping"};
const a={name:"Томаты",dateRows:["02.12.26, 09:00","02.12.26, 18:00"],unlabeledDates:true,state:"ok",issue:"",temperature:"+2 +6",visibleProduct:"Томаты",productMatch:"match",observedZone:"topping",measuredTemp:4,temperatureSource:"storage",expires:"",thawStart:"",thawReady:"",labelType:"unknown"};
test("неподтверждённый год и нечитаемые даты не создают списание",()=>{
 const r=evaluateLabel({...a,dateRows:["01.12 09:00","02.12 09:00"]},tz,now,zone,now,hours);
 assert.equal(r.inferred,true);assert.equal(r.expires,null);assert.equal(r.alarm,null);assert.equal(r.status,"review");
 assert.equal(displayLabel(r,tz,now).includes("СРОЧНО СПИСАТЬ"),false);
 assert.equal(classifyLabel({...a,unlabeledDates:false,state:"unclear",expires:"2026-12-02 09:00"},tz,now).expires,null);
 const packing={kind:"working",key:"packing"};
 assert.equal(evaluateLabel({...a,dateRows:["02.12.26, 06:00","02.12.26, 09:00","02.12.26, 18:00"],observedZone:"packing"},tz,now,packing,now,hours).alarm,null);
});
test("частичное согласие сохраняет подтверждённые позиции, одиночный ответ обезврежен",()=>{
 const b={...a,name:"Лук"},c={...b,dateRows:["02.12.26, 09:00","02.12.26, 19:00"]};
 const r=partialLabelConsensus([[a,b],[a,c]]);
 assert.equal(r.length,2);assert.equal(r[0].name,"Томаты");assert.equal(r[1].state,"unclear");assert.equal(r[1].expires,"");
 const one=partialLabelConsensus([[{...a,state:"violation",productMatch:"mismatch",measuredTemp:99}]])[0];
 assert.equal(one.state,"unclear");assert.equal(one.measuredTemp,null);assert.equal(one.productMatch,"unknown");
 assert.match(one.issue,/только от одной модели/);
 const none=partialLabelConsensus([])[0];assert.match(none.issue,/Не удалось получить чтение/);
});
test("при споре моделей сохраняет кандидаты дат и извлекает напечатанный температурный режим",()=>{
 const first={...a,name:"Торт Рикотта Глобус +2 +6",temperature:"",dateRows:["30.11.26, 18:38","01.12.26, 06:38","03.12.26, 18:38"]};
 const second={...first,dateRows:["30.11.26, 18:38","01.12.26, 06:38","04.12.26, 18:38"]};
 const [uncertain]=partialLabelConsensus([[first],[second]]);
 assert.equal(uncertain.state,"unclear");
 assert.equal(uncertain.name,"Торт Рикотта Глобус");
 assert.equal(uncertain.temperature,"+2 +6");
 assert.equal(uncertain.temperatureAgreed,true);
 assert.equal(uncertain.dateRowsAgreed,false);
 assert.equal(uncertain.expiryRowAgreed,false);
 assert.equal(uncertain.productMatch,"unknown");
 assert.equal(uncertain.measuredTemp,null);
});
test("быстрые два ответа не запускают третий",async()=>{
 let n=0;const r=await collectLabelReads([1,2,3],async()=>{n++;return [a];},{hedgeMs:50,deadlineMs:100});
 assert.equal(n,2);assert.equal(r[0].name,a.name);
});
test("медленный второй ответ заменяется третьим в рамках общего бюджета",async()=>{
 let n=0;const r=await collectLabelReads([1,2,3],async i=>{n++;return i===2?new Promise(()=>{}):[a];},{hedgeMs:1,deadlineMs:100});
 assert.equal(n,3);assert.equal(r[0].state,"ok");
});
test("общий таймаут возвращает непроверенный результат без нарушения",async()=>{
 const r=await collectLabelReads([1,2,3],async()=>new Promise(()=>{}),{hedgeMs:1,deadlineMs:5});
 assert.equal(r[0].state,"unclear");
});
test("ответ второго чтения в пределах повторной проверки не теряется",async()=>{
 const r=await collectLabelReads([1,2],async i=>{
  if(i===2)await new Promise(resolve=>setTimeout(resolve,30));
  return [a];
 },{deadlineMs:15,refineTimeoutMs:80,refine:async()=>new Promise(()=>{})});
 assert.equal(r[0].state,"ok");
 assert.equal(r[0].dateRowsAgreed,true);
 assert.equal(r[0].temperatureAgreed,true);
});
test("позднее чтение с другой датой сохраняет запрос пересъёмки",async()=>{
 const r=await collectLabelReads([1,2],async i=>{
  if(i===2)await new Promise(resolve=>setTimeout(resolve,30));
  return [{...a,dateRows:i===2?[a.dateRows[0],"03.12.26, 18:00"]:a.dateRows}];
 },{deadlineMs:15,refineTimeoutMs:80,refine:async()=>new Promise(()=>{})});
 assert.equal(r[0].state,"unclear");
 assert.equal(r[0].dateRowsAgreed,false);
});
test("после истечения срока нельзя отметить использовано до срока",async()=>{
 let changed=0,answer="";
 await onLabelAlarm({db:{one:async()=>({chat_id:1,thread_id:0,expires_at:"2020-01-01T00:00:00Z"}),run:async()=>{changed++;}},tg:{answer:async(id,t)=>{answer=t;}}},{id:"x",data:"lal:1:used",message:{chat:{id:1}},from:{id:2}});
 assert.equal(changed,0);assert.equal(answer.includes("Срок истёк"),true);
});
