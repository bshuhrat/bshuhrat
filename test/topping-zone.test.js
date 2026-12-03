import test from "node:test";
import assert from "node:assert/strict";
import {labelZonePrompt,LABEL_ZONE_RULES,parseLabelHours} from "../src/label-policy.js";
import {evaluateLabel,displayLabel} from "../src/labels.js";
const tz="Europe/Moscow",now=Date.parse("2026-12-02T07:00:00Z"),hours=parseLabelHours("09:00 23:00"),zone={kind:"working",key:"topping",name:"Линия начинения"};
const item={name:"Цыплёнок",dateRows:["02.12.26, 06:00","02.12.26, 09:00","02.12.26, 18:00"],unlabeledDates:true,state:"ok",issue:"",temperature:"+2 +6",visibleProduct:"Цыплёнок",productMatch:"match",observedZone:"topping",measuredTemp:4,temperatureSource:"storage"};
const run=(patch={},observed=now)=>evaluateLabel({...item,...patch},tz,now,zone,observed,hours);
test("линия: завершение дефростации фиксируется по времени фото",()=>{
 const r=run();assert.equal(r.thawStatus,"completed");
 assert.equal(r.status,"soon");
 assert.match(displayLabel(r,tz,now),/ПРОВЕРИТЬ/);
 assert.doesNotMatch(displayLabel(r,tz,now),/Дефростация завершена по маркировке|фактическая температура/i);
 assert.equal(r.alarm.remind,"2026-12-02T14:45:00Z");
 const pending=run({dateRows:["02.12.26, 06:00","02.12.26, 12:00","02.12.26, 18:00"]});
 assert.equal(pending.status,"critical");assert.equal(pending.thawStatus,"pending");assert.equal(pending.alarm,null);
 const early=run({},Date.parse("2026-12-02T05:30:00Z"));assert.equal(early.thawStatus,"pending");assert.equal(early.status,"critical");
 assert.equal(run({},Date.parse("2026-12-02T06:00:00Z")).thawStatus,"completed");
 assert.equal(run({dateRows:["02.12.26, 09:00","02.12.26, 18:00"]}).thawStatus,null);
 assert.equal(run({dateRows:["02.12.26, 06:00","","02.12.26, 18:00"]}).thawStatus,"unknown");
 assert.equal(run({dateRows:["02.12.26, 09:00","02.12.26, 08:00","02.12.26, 18:00"]}).thawStatus,"unknown");
 assert.equal(run({state:"unclear"}).thawStatus,"unknown");
 assert.equal(run({dateRows:["01.12.26, 06:00","01.12.26, 09:00","02.12.26, 09:00"]}).status,"critical");
});
test("линия: температура, ассортимент и ночной риск",()=>{
 assert.equal(LABEL_ZONE_RULES.topping.temperature.max,6);
 assert.equal(run({measuredTemp:2}).status,"soon");
 assert.equal(run({measuredTemp:6}).status,"soon");
 assert.equal(run({measuredTemp:6.1}).status,"critical");
 assert.equal(run({measuredTemp:1.9}).status,"critical");
 assert.equal(run({temperature:"+7 +25",measuredTemp:null}).status,"critical");
 assert.equal(run({measuredTemp:null}).status,"review");
 assert.equal(run({measuredTemp:null}).thawStatus,"completed");
 assert.equal(run({name:"Другой ингредиент",visibleProduct:"Другой ингредиент"}).status,"soon");
 assert.equal(run({dateRows:["02.12.26, 06:00","02.12.26, 09:00","03.12.26, 03:00"]}).alarm.night,true);
 assert.equal(labelZonePrompt(zone).includes("морепродукты"),true);
 assert.equal(LABEL_ZONE_RULES.cash_back.temperature.max,27);
 assert.equal(LABEL_ZONE_RULES.display.dateCounts.length,2);
});

test("на линии начинения огурцы и халапеньо должны быть маркированы «без рассола»",()=>{
 for(const name of ["Огурцы маринованные", "Халапеньо", "Халопенье", "Jalapeño"]){
  const result=run({name});
  assert.equal(result.status,"critical",name);
  assert.match(result.issue,/нет надписи «без рассола»/,name);
  assert.match(displayLabel(result,tz,now),/НЕ ПРОХОДИТ/,name);
  assert.match(displayLabel(result,tz,now),/нет надписи «без рассола»/,name);
 }
 for(const name of ["Огурцы маринованные без рассола", "Халапеньо без рассола", "Jalapeno БЕЗ РАССОЛА"]){
  const result=run({name});
  assert.notEqual(result.status,"critical",name);
  assert.doesNotMatch(result.issue,/без рассола/,name);
 }
 assert.equal(run({name:"Цыплёнок"}).status,"soon");
 assert.match(labelZonePrompt(zone),/огурцов и халапеньо.*«без рассола»/);
});
test("непрочитанная надпись не объявляется отсутствующей",()=>{
 const result=run({name:"Огурцы",state:"unclear",dateRows:["02.12.26, 06:00",""]});
 assert.equal(result.status,"review");
 assert.doesNotMatch(result.issue,/нет надписи/);
 const otherZone=evaluateLabel({...item,name:"Огурцы",observedZone:"display"},tz,now,{kind:"working",key:"display",name:"Витрина и десертница"},now,hours);
 assert.notEqual(otherZone.status,"critical");
 assert.doesNotMatch(otherZone.issue,/без рассола/);
});
test("разногласие чтений о словах «без рассола» не становится нарушением",async()=>{
 const {reconcileLabelReads}=await import("../src/reports.js");
 const marked={name:"Огурцы маринованные без рассола",state:"ok",dateRows:["01.12.26, 10:00","04.12.26, 10:00"],unlabeledDates:true,temperature:"+2 +6"};
 const [read]=reconcileLabelReads([marked],[{...marked,name:"Огурцы маринованные"}]);
 assert.equal(read.state,"unclear");
 const result=evaluateLabel(read,tz,now,zone,now,null);
 assert.notEqual(result.status,"critical");
 assert.doesNotMatch(displayLabel(result,tz,now),/🔴/);
});
