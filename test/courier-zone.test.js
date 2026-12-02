import test from "node:test";
import assert from "node:assert/strict";
import {LABEL_ZONE_RULES,parseLabelHours,labelZonePrompt,courierProductKnown} from "../src/label-policy.js";
import {evaluateLabel,doughFefoPriority,displayLabel,standaloneLabelZones} from "../src/labels.js";
const tz="Europe/Moscow",now=Date.parse("2026-12-02T07:00:00Z"),hours=parseLabelHours("09:00 23:00"),zone={kind:"storage",key:"courier_fridge",name:"Холодильник в зоне курьеров"};
const item={name:"Салат",dateRows:["02.12.26, 09:00","02.12.26, 18:00"],unlabeledDates:true,state:"ok",issue:"",temperature:"+2 +6",visibleProduct:"Салат",productMatch:"match",observedZone:"courier_fridge",measuredTemp:4,temperatureSource:"storage"};
const run=(patch={})=>evaluateLabel({...item,...patch},tz,now,zone,now,hours);
test("курьеры: нет неподтверждённой нормы, проверяется этикетка",()=>{
 assert.equal(LABEL_ZONE_RULES.courier_fridge.temperature,null);
 assert.equal(run().zoneTemp,null);
 assert.equal(run().expectedTemp.max,6);
 assert.equal(run().status,"review");
 assert.equal(run({measuredTemp:6.1}).status,"critical");
 assert.equal(run({measuredTemp:1.9}).status,"critical");
 assert.equal(run({temperature:"+7 +25",measuredTemp:10}).status,"review");
 assert.equal(run({temperature:"",measuredTemp:10}).status,"review");
 assert.equal(run({measuredTemp:null}).status,"review");
 assert.equal(labelZonePrompt(zone).includes("Температура зоны не задана"),true);
 assert.equal(labelZonePrompt(zone).includes("undefined"),false);
 assert.equal(displayLabel(run(),tz,now).includes("Норма зоны:"),false);
 for(const name of ["Десерт","Напиток","Салат","Чикен ролл","Соус"])assert.equal(courierProductKnown(name),true);
 assert.equal(run({name:"Неизвестный продукт",visibleProduct:"Неизвестный продукт"}).zoneProductUnknown,true);
 assert.equal(run().alarm.remind,"2026-12-02T14:45:00Z");
 assert.equal(run({dateRows:["01.12.26, 09:00","02.12.26, 09:00"]}).status,"critical");
 assert.equal(run({dateRows:["02.12.26, 09:00","03.12.26, 03:00"]}).alarm.night,true);
 assert.equal(run({dateRows:["02.12.26, 09:00"]}).alarm,null);
});
test("курьеры: FEFO и три даты",()=>{
 const a=run(),b=run({dateRows:["02.12.26, 09:00","02.12.26, 15:00"]});
 const c=run({name:"Чикен ролл",visibleProduct:"Чикен ролл"});
 const pending=run({dateRows:["02.12.26, 06:00","02.12.26, 12:00","02.12.26, 14:00"]});
 const ready=run({dateRows:["02.12.26, 06:00","02.12.26, 09:00","02.12.26, 16:00"]});
 assert.equal(pending.thawStatus,"pending");
 assert.equal(pending.thawNotice,null);
 assert.equal(ready.thawStatus,"completed");
 assert.equal(doughFefoPriority([a,b,c,pending,ready],tz,now,"courier_fridge")[0].first,b.expires);
 assert.equal(doughFefoPriority([a,pending],tz,now,"courier_fridge").length,0);
 assert.equal(doughFefoPriority([a,{...b,zoneProductUnknown:true}],tz,now,"courier_fridge").length,0);
});
test("все восемь зон имеют отдельные настройки и доступны в меню",()=>{
 assert.equal(Object.keys(LABEL_ZONE_RULES).length,8);
 assert.equal(standaloneLabelZones().length,8);
 for(const {zone:z} of standaloneLabelZones()){
 assert.equal(!!LABEL_ZONE_RULES[z.key],true);
 assert.equal(labelZonePrompt(z).length>0,true);
 }
});
