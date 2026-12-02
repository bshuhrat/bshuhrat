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
 assert.equal(msg.includes("СРОЧНО СПИСАТЬ"),true);
 assert.equal(msg.includes("будильник"),false);
 assert.equal(msg.split("\n").length,3);
});
test("до истечения сохраняется ночной риск даже при ручной проверке",()=>{
 const now=Date.parse("2026-12-01T22:38:00Z");
 const r=evaluateLabel(item,tz,now,zone,now,hours);
 assert.equal(r.status,"review");
 assert.equal(r.alarm.night,true);
 const msg=displayLabel(r,tz,now);
 assert.equal(msg.includes("ночной риск"),true);
 assert.match(msg.split("\n")[0], /проверить вручную/);
 assert.match(msg, /Фактическую температуру проверьте термометром/);
 assert.equal(msg.includes("Строки дат"),false);
});

test("год срока уточняется перед списанием только при отсутствии года у самого срока", () => {
  const now = Date.parse("2026-12-02T00:04:00Z");
  const checkDates = (dateRows) => displayLabel(
    evaluateLabel({...item, dateRows}, tz, now, zone, now, hours), tz, now,
  );
  const inferred = checkDates(["01.12.26, 09:03", "02.12 03:03"]);
  assert.match(inferred, /Уточните год срока годности перед списанием/);
  assert.doesNotMatch(inferred, /СРОЧНО СПИСАТЬ/);
  assert.match(checkDates(["01.12 09:03", "02.12.26, 03:03"]), /СРОЧНО СПИСАТЬ/);
});

test("причина проверки дефростации сохраняется при неизвестной зоне и ночном риске", () => {
  const now = Date.parse("2026-12-01T22:38:00Z");
  const defrost = {
    ...item, dateRows: ["01.12.26, 09:03", "02.12.26, 01:00", "02.12.26, 03:03"],
  };
  const result = evaluateLabel(defrost, tz, now, {kind: "defrost", key: "defrost"}, now, hours);
  const message = displayLabel(result, tz, now);
  assert.match(message, /Время окончания дефростации наступило/);
  assert.match(message, /Фактическую зону подтвердите вручную/);
  assert.match(message, /ночной риск/);
});

test("при видимом термометре бот уточняет, что нужно прочитать режим хранения", () => {
  const now = Date.parse("2026-12-01T14:00:00Z");
  const photo = {
    ...item, temperature: "", measuredTemp: 4, temperatureSource: "storage",
    productMatch: "match", visibleProduct: "Томаты", observedZone: "topping",
  };
  const result = evaluateLabel(photo, tz, now, zone, now, hours);
  const message = displayLabel(result, tz, now);
  assert.match(message, /Температурный режим на этикетке не распознан/);
  assert.doesNotMatch(message, /проверьте термометром/);
});
