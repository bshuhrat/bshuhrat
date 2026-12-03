import test from "node:test";
import assert from "node:assert/strict";
import {parseLabelHours,isPizzaSauce,checkPizzaSaucePair,labelZonePrompt} from "../src/label-policy.js";
import {evaluateLabel,displayLabel} from "../src/labels.js";
import {reconcileLabelReads} from "../src/reports.js";
const tz="Europe/Moscow",now=Date.parse("2026-12-02T07:00:00Z"),hours=parseLabelHours("09:00 23:00"),zone={kind:"working",key:"dough"};
const cold={role:"cold",dateRows:["01.12.26, 08:00","03.12.26, 18:00"],temperature:"+2 +6"};
const work={role:"working",dateRows:["02.12.26, 09:00","02.12.26, 18:00"],temperature:"+2 +27"};
const item={name:"Пицца-соус",state:"ok",issue:"",dateRows:[],unlabeledDates:true,temperature:"",visibleProduct:"Пицца-соус",productMatch:"match",observedZone:"dough",measuredTemp:20,temperatureSource:"storage",dateRowsAgreed:true,expiryRowAgreed:true,temperatureAgreed:true,sauceLabels:[cold,work]};
const run=(patch={})=>evaluateLabel({...item,...patch},tz,now,zone,now,hours);
test("соус: две этикетки отдельно, температура рабочей этикетки",()=>{
 assert.equal(isPizzaSauce("Соус для пиццы"),true);
 const r=run();assert.equal(r.status,"soon");assert.equal(r.sauceColdExpires,"2026-12-03T15:00:00Z");assert.equal(r.expires,"2026-12-02T15:00:00Z");
 assert.equal(r.alarm.remind,"2026-12-02T14:45:00Z");
 assert.equal(r.fefoManual,false);assert.equal(r.withdrawalManual,false);
 assert.match(displayLabel(r,tz,now),/срок до 02\.12\.2026 18:00/);
 assert.doesNotMatch(displayLabel(r,tz,now),/холодильник|температура этикетки/i);
 assert.equal(run({sauceLabels:[work]}).status,"review");
 assert.equal(run({sauceLabels:[cold]}).expires,null);
 assert.equal(run({sauceLabels:[cold,{...work,role:"unknown"}]}).alarm,null);
 assert.equal(run({sauceLabels:[{...cold,dateRows:["01.12.26, 08:00","02.12.26, 09:00"]},work]}).status,"critical");
 assert.equal(run({sauceLabels:[cold,{...work,dateRows:["02.12.26, 07:00","02.12.26, 09:00"]}]}).status,"critical");
 assert.equal(run({sauceLabels:[cold,{...work,temperature:"+2 +6"}]}).status,"critical");
});
test("две модели должны согласиться о ролях и датах обеих этикеток",()=>{
 assert.equal(reconcileLabelReads([item],[{...item,sauceLabels:[work,cold]}]).length,1);
 assert.equal(reconcileLabelReads([item],[{...item,sauceLabels:[cold,{...work,role:"unknown"}]}]),null);
 assert.equal(reconcileLabelReads([item],[{...item,sauceLabels:[cold]}]),null);
});
test("подсказка раскатки различает две маркировки одного соуса без привязки к расположению",()=>{
 const prompt=labelZonePrompt({key:"dough",name:"Раскатка"});
 assert.match(prompt,/холодильную \+2…\+6/);
 assert.match(prompt,/раскатке \+2…\+27/);
 assert.match(prompt,/независимо от расположения слева или справа/);
});
test("две маркировки Меркурия с фото дают один рабочий срок",()=>{
 const refrigerated={role:"cold",dateRows:["01.12.26, 10:07","06.12.26, 10:07"],temperature:"+2 +6"};
 const onLine={role:"working",dateRows:["02.12.26, 09:48","03.12.26, 09:48"],temperature:"+2 +27"};
 const result=run({name:"Пицца-соус Меркурий",sauceLabels:[onLine,refrigerated]});
 assert.equal(result.expires,"2026-12-03T06:48:00Z");
 assert.equal(result.sauceColdExpires,"2026-12-06T07:07:00Z");
 assert.match(displayLabel(result,tz,now),/ПРОХОДИТ/);
 assert.match(displayLabel(result,tz,now),/03\.12\.2026 09:48/);
});
test("срок рабочей маркировки ограничен холодильным сроком",()=>{
 const cold={starts:"2026-12-01T07:07:00Z",expires:"2026-12-06T07:07:00Z",temperature:"+2 +6"};
 const working={starts:"2026-12-02T06:48:00Z",expires:"2026-12-03T06:48:00Z",temperature:"+2 +27"};
 assert.deepEqual(checkPizzaSaucePair(cold,working,Date.parse("2026-12-02T07:00:00Z")),{critical:[],review:[]});
 assert.match(checkPizzaSaucePair({...cold,expires:"2026-12-02T10:00:00Z"},{...working,expires:"2026-12-02T11:00:00Z"},Date.parse("2026-12-02T07:00:00Z")).critical.join("; "),/Срок на раскатке позже холодильного/);
 assert.match(checkPizzaSaucePair(cold,{...working,starts:"2026-11-30T06:48:00Z"},Date.parse("2026-12-02T07:00:00Z")).critical.join("; "),/началась раньше холодильной/);
 assert.match(checkPizzaSaucePair({...cold,expires:"2026-12-02T06:00:00Z"},working,Date.parse("2026-12-02T07:00:00Z")).critical.join("; "),/Холодильный срок.*истёк/);
 assert.match(checkPizzaSaucePair(cold,{...working,starts:"2026-12-06T07:07:00Z",expires:"2026-12-06T08:07:00Z"},Date.parse("2026-12-02T07:00:00Z")).critical.join("; "),/началась после окончания холодильного срока/);
});
test("неверный или нечитаемый режим одной из двух этикеток не проходит",()=>{
 const cold={starts:"2026-12-01T07:07:00Z",expires:"2026-12-06T07:07:00Z",temperature:"+2 +6"};
 const working={starts:"2026-12-02T06:48:00Z",expires:"2026-12-03T06:48:00Z",temperature:"+2 +27"};
 assert.match(checkPizzaSaucePair({...cold,temperature:"+2 +27"},working,0).critical.join("; "),/Неверный режим холодильной/);
 assert.match(checkPizzaSaucePair(cold,{...working,temperature:"+2 +6"},0).critical.join("; "),/Неверный режим раскаточной/);
 assert.match(checkPizzaSaucePair(cold,{...working,temperature:""},0).review.join("; "),/Не прочитан режим/);
 assert.match(checkPizzaSaucePair(cold,null,0).review.join("; "),/Нужны обе маркировки/);
});
