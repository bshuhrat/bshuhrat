import test from "node:test";
import assert from "node:assert/strict";
import {parseLabelHours,labelAlarmPlan,labelTemperature,checkLabelEvidence,storageGuidance} from "../src/label-policy.js";
import {evaluateLabel} from "../src/labels.js";
const tz="Europe/Moscow", at=Date.parse("2026-12-02T07:00:00Z");
const h=parseLabelHours("09:00 23:00");
const ts=s=>new Date(s+"+03:00").toISOString().slice(0,19)+"Z";
test("daily and nightly alarms",()=>{
 assert.equal(parseLabelHours("25:00 23:00"),null);
 assert.equal(parseLabelHours("09:00 09:00"),null);
 assert.equal(labelAlarmPlan(ts("2026-12-02T18:00:00"),at,tz,h).remind,ts("2026-12-02T17:45:00"));
 const night=labelAlarmPlan(ts("2026-12-03T03:00:00"),at,tz,h);
 assert.equal(night.night,true);
 assert.equal(night.remind,ts("2026-12-02T22:45:00"));
 assert.equal(night.reopen,ts("2026-12-03T09:00:00"));
 assert.equal(labelAlarmPlan(ts("2026-12-03T09:00:00"),at,tz,h).night,true);
 assert.equal(labelAlarmPlan(ts("2026-12-03T09:01:00"),at,tz,h),null);
 assert.equal(labelAlarmPlan(ts("2026-12-03T11:00:00"),at,tz,null).unknown,true);
 assert.equal(labelAlarmPlan(ts("2026-12-03T11:00:00"),at,tz,parseLabelHours("24/7")).night,false);
});
test("shift crosses midnight",()=>{
 const h2=parseLabelHours("09:00 02:00"),now=Date.parse(ts("2026-12-03T00:30:00"));
 assert.equal(labelAlarmPlan(ts("2026-12-03T01:00:00"),now,tz,h2).night,false);
 const n=labelAlarmPlan(ts("2026-12-03T06:00:00"),now,tz,h2);
 assert.equal(n.night,true);assert.equal(n.remind,ts("2026-12-03T01:45:00"));
 assert.equal(n.reopen,ts("2026-12-03T09:00:00"));
 assert.equal(labelAlarmPlan(ts("2026-12-03T06:00:00"),Date.parse(ts("2026-12-03T03:00:00")),tz,h2).night,true);
});
test("temperature and evidence",()=>{
 assert.equal(labelTemperature("+2 +6").min,2);
 assert.equal(labelTemperature("+7+25").max,25);
 assert.equal(labelTemperature("-18").min,-18);
 assert.equal(labelTemperature("-18").max,-18);
 assert.equal(labelTemperature("+2…+6").max,6);
 assert.equal(labelTemperature("25").min,25);
 assert.equal(labelTemperature("bad"),null);
 const z={kind:"working",key:"topping"};
 const item={name:"Томаты",state:"ok",issue:"",dateRows:["02.12.26, 09:00","03.12.26, 03:00"],unlabeledDates:true,temperature:"+2 +6",visibleProduct:"Томаты",productMatch:"match",observedZone:"topping",measuredTemp:5,temperatureSource:"storage"};
 assert.equal(evaluateLabel(item,tz,at,z,at,h).status,"soon");
 assert.equal(evaluateLabel(item,tz,at,z,at,h).alarm.night,true);
 assert.equal(evaluateLabel({...item,measuredTemp:7},tz,at,z,at,h).status,"critical");
 assert.equal(evaluateLabel({...item,productMatch:"mismatch",visibleProduct:"Корж"},tz,at,z,at,h).status,"critical");
 assert.equal(evaluateLabel({...item,observedZone:"defrost"},tz,at,z,at,h).status,"critical");
 const r=evaluateLabel({...item,measuredTemp:null,productMatch:"unknown"},tz,at,z,at,h);
 assert.equal(r.status,"review");assert.equal(r.alarm.night,true);
 assert.equal(evaluateLabel({...item,state:"unclear"},tz,at,z,at,h).alarm,null);
});

test("storage regime is derived without inventing exact equipment",()=>{
 assert.equal(storageGuidance(labelTemperature("+2 +6")).startsWith("Охлаждаемая зона"),true);
 assert.equal(storageGuidance(labelTemperature("+7+25")).startsWith("Зона с контролируемой температурой"),true);
 assert.equal(storageGuidance(labelTemperature("-18")).startsWith("Место хранения с отрицательной температурой"),true);
 assert.equal(storageGuidance(null),"");
});

test("повторная оценка сохранённого спорного чтения остаётся ручной проверкой", () => {
  const saved = {name:"Томаты", state:"unclear", unlabeledDates:true, dateRows:[],
    issue:"Даты не подтверждены двумя моделями. Переснимите.", observedZone:"defrost"};
  const result = evaluateLabel(saved,tz,at,{kind:"working",key:"topping"},at,h);
  assert.equal(result.status,"review");
  assert.equal(result.alarm,null);
});
