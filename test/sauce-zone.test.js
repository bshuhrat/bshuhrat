import test from "node:test";
import assert from "node:assert/strict";
import {parseLabelHours,isPizzaSauce} from "../src/label-policy.js";
import {evaluateLabel,displayLabel} from "../src/labels.js";
import {reconcileLabelReads} from "../src/reports.js";
const tz="Europe/Moscow",now=Date.parse("2026-12-02T07:00:00Z"),hours=parseLabelHours("09:00 23:00"),zone={kind:"working",key:"dough"};
const cold={role:"cold",dateRows:["01.12.26, 08:00","03.12.26, 18:00"],temperature:"+2 +6"};
const work={role:"working",dateRows:["02.12.26, 09:00","02.12.26, 18:00"],temperature:"+2 +27"};
const item={name:"Пицца-соус",state:"ok",issue:"",dateRows:[],unlabeledDates:true,temperature:"",visibleProduct:"Пицца-соус",productMatch:"match",observedZone:"dough",measuredTemp:20,temperatureSource:"storage",sauceLabels:[cold,work]};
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
 assert.equal(run({sauceLabels:[{...cold,dateRows:["01.12.26, 08:00","02.12.26, 09:00"]},work]}).status,"review");
 assert.equal(run({sauceLabels:[cold,{...work,dateRows:["02.12.26, 07:00","02.12.26, 09:00"]}]}).status,"critical");
 assert.equal(run({sauceLabels:[cold,{...work,temperature:"+2 +6"}]}).status,"critical");
});
test("две модели должны согласиться о ролях и датах обеих этикеток",()=>{
 assert.equal(reconcileLabelReads([item],[{...item,sauceLabels:[work,cold]}]).length,1);
 assert.equal(reconcileLabelReads([item],[{...item,sauceLabels:[cold,{...work,role:"unknown"}]}]),null);
 assert.equal(reconcileLabelReads([item],[{...item,sauceLabels:[cold]}]),null);
});
