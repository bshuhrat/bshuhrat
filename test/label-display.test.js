import test from "node:test";
import assert from "node:assert/strict";
import { evaluateLabel, displayLabel } from "../src/labels.js";
import { parseLabelHours } from "../src/label-policy.js";
const tz="Europe/Moscow",hours=parseLabelHours("09:00 23:00"),zone={kind:"working",key:"topping"};
const item={name:"Томаты свежие Локальный",dateRows:["01.12.26, 09:03","02.12.26, 03:03"],unlabeledDates:true,state:"ok",issue:"",temperature:"+2 +6",productMatch:"unknown",observedZone:"unknown",measuredTemp:null};
test("просрочка приоритетнее неизвестных данных: 03:04 МСК",()=>{
 const now=Date.parse("2026-12-02T00:04:00Z");
 const r=evaluateLabel(item,tz,now,zone,now,hours);
 assert.equal(r.status,"critical");
 assert.equal(r.alarm,null);
 const msg=displayLabel(r,tz,now);
 assert.equal(msg.includes("просрочено. Списать."),true);
 assert.equal(msg.includes("будильник"),false);
 assert.equal(msg.split("\n").length,2);
});
test("до истечения сохраняется ночной риск даже при ручной проверке",()=>{
 const now=Date.parse("2026-12-01T22:38:00Z");
 const r=evaluateLabel(item,tz,now,zone,now,hours);
 assert.equal(r.status,"review");
 assert.equal(r.alarm.night,true);
 const msg=displayLabel(r,tz,now);
 assert.equal(msg.includes("ночной риск"),true);
 assert.equal(msg.includes("Проверить:"),true);
 assert.equal(msg.includes("Строки дат"),false);
});
