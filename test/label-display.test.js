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
 assert.match(msg,/НЕ В НОРМЕ/);
 assert.equal(msg.includes("будильник"),false);
 assert.match(msg,/Срок до 02\.12\.2026 03:03 — истёк/);
 assert.match(msg,/Фактическую температуру проверьте термометром/);
});
test("до истечения сохраняется ночной риск даже при ручной проверке",()=>{
 const now=Date.parse("2026-12-01T22:38:00Z");
 const r=evaluateLabel(item,tz,now,zone,now,hours);
 assert.equal(r.status,"review");
 assert.equal(r.alarm.night,true);
 const msg=displayLabel(r,tz,now);
 assert.equal(msg.includes("ночной риск"),true);
 assert.match(msg.split("\n")[0], /ПРЕДВАРИТЕЛЬНО В НОРМЕ/);
 assert.match(msg, /Фактическую температуру проверьте термометром/);
 assert.match(msg,/2 строки дат, порядок верный/);
});

test("подтверждённая этикетка показывает все даты, режим и фактический замер",()=>{
 const now=Date.parse("2026-12-02T00:04:00Z");
 const confirmed={...item,name:"Томаты",state:"ok",issue:"",dateRows:["02.12.26, 01:00","03.12.26, 03:03"],dateRowsAgreed:true,expiryRowAgreed:true,temperatureAgreed:true,temperatureCandidates:["+2 +6"],productMatch:"match",visibleProduct:"Томаты",observedZone:"topping",measuredTemp:4,temperatureSource:"storage"};
 const result=evaluateLabel(confirmed,tz,now,zone,now,hours);
 const message=displayLabel(result,tz,now);
 assert.match(message,/МАРКИРОВКА В НОРМЕ/);
 assert.match(message,/Срок до 03\.12\.2026 03:03 — действует; 2 строки дат, порядок верный/);
 assert.match(message,/Температура этикетки \+2…\+6 °C — соответствует норме зоны/);
 assert.match(message,/Фактическая температура 4 °C — в норме/);
});

test("год срока уточняется перед списанием только при отсутствии года у самого срока", () => {
  const now = Date.parse("2026-12-02T00:04:00Z");
  const checkDates = (dateRows) => displayLabel(
    evaluateLabel({...item, dateRows}, tz, now, zone, now, hours), tz, now,
  );
  const inferred = checkDates(["01.12.26, 09:03", "02.12 03:03"]);
  assert.match(inferred, /год на этикетке не указан/);
  assert.doesNotMatch(inferred, /НЕ В НОРМЕ/);
  assert.match(checkDates(["01.12 09:03", "02.12.26, 03:03"]), /НЕ В НОРМЕ/);
});

test("причина проверки дефростации сохраняется при неизвестной зоне и ночном риске", () => {
  const now = Date.parse("2026-12-01T22:38:00Z");
  const defrost = {
    ...item, dateRows: ["01.12.26, 09:03", "02.12.26, 01:00", "02.12.26, 03:03"],
  };
  const result = evaluateLabel(defrost, tz, now, {kind: "defrost", key: "defrost"}, now, hours);
  const message = displayLabel(result, tz, now);
  assert.match(message, /Время окончания дефростации наступило/);
  assert.match(message, /Проверить: Время окончания дефростации наступило/);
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
  assert.match(message, /Температура этикетки не распознана/);
  assert.doesNotMatch(message, /проверьте термометром/);
});

test("нечитаемая маркировка показывает распознанные строки и просит исходный крупный снимок", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  const rows = [
    "01.12.26, 09:03", "01.12.26, 10:00",
    "02.12.26, 03:03", "02.12.26, 04:00",
  ];
  const result = evaluateLabel({...item, dateRows: rows}, tz, now, zone, now, hours);
  const message = displayLabel(result, tz, now);
  assert.match(message, /4 строки дат/);
  assert.match(message, /норма зоны — 2 или 3 строки дат/);
  assert.match(message, /переснимите этикетку крупно/);
  assert.doesNotMatch(message, /Проверить: .*продукт, зону, температуру/);
});

test("при расхождении моделей объясняет, что именно переснять", () => {
  const message = displayLabel({
    name: "Фото", status: "review", issue: "Даты не подтверждены двумя моделями. Переснимите.",
    dateRows: [],
  }, tz);
  assert.match(message, /Модели расходятся; переснимите этикетку крупно/);
});

test("не угадывает норму количества дат, когда зона неизвестна",()=>{
  const now=Date.parse("2026-12-01T10:00:00Z");
  const result=evaluateLabel({...item,state:"unclear",dateRows:["30.11.26, 18:38","01.12.26, 06:38"],issue:"Даты не подтверждены двумя моделями."},tz,now,{kind:"unknown",key:"unknown"},now,hours);
  const message=displayLabel(result,tz,now);
 assert.match(message,/ПРЕДВАРИТЕЛЬНО НЕ В НОРМЕ/);
  assert.match(message,/норма зоны не задана/);
});

test("предположенные даты при расхождении моделей видны только для ручной сверки", () => {
  const now=Date.parse("2026-12-02T00:04:00Z");
  const uncertain={...item,state:"unclear",issue:"Даты не подтверждены двумя моделями. Переснимите."};
  const result=evaluateLabel(uncertain,tz,now,zone,now,hours);
  const message=displayLabel(result,tz,now);
  assert.equal(result.status,"review");
  assert.equal(result.expires,null);
  assert.equal(result.alarm,null);
  assert.match(message,/ПРЕДВАРИТЕЛЬНО НЕ В НОРМЕ/);
  assert.match(message,/Срок до 02\.12\.2026 03:03 — истёк/);
});

test("одно чтение с подходящими датами даёт короткий предварительный вердикт",()=>{
 const now=Date.parse("2026-12-02T18:18:00Z");
 const photo={...item,name:"Маффин ТР4 шоколада",state:"unclear",issue:"Чтение этикетки получено только от одной модели и не подтверждено.",dateRows:["27.11.26 15:33","27.11.26 21:33","11.12.26 21:33"],temperature:"+2 +6",temperatureCandidates:["+2 +6"],temperatureAgreed:false,dateRowsAgreed:false,expiryRowAgreed:false};
 const result=evaluateLabel(photo,tz,now,{kind:"storage",key:"display"},now,hours);
 const message=displayLabel(result,tz,now);
 assert.match(message,/ПРЕДВАРИТЕЛЬНО В НОРМЕ/);
 assert.match(message,/Срок до 11\.12\.2026 21:33 — действует; 3 строки дат, порядок верный/);
 assert.match(message,/Температура этикетки \+2…\+6 °C — соответствует норме зоны/);
 assert.match(message,/Одно чтение ИИ/);
 assert.doesNotMatch(message,/Начало дефростации|Окончание дефростации|Зона на фото/);
});

test("при разногласии моделей бот всё же сообщает предварительно истёк срок или нет",()=>{
 const now=Date.parse("2026-12-02T18:01:00Z"); // 21:01 по Москве
 const uncertain={...item,state:"unclear",issue:"Даты не подтверждены двумя моделями. Переснимите.",
  dateRows:["30.11.26, 18:38","01.12.26, 00:38","15.12.26, 00:38"]};
 const result=evaluateLabel(uncertain,tz,now,zone,now,hours);
 const message=displayLabel(result,tz,now);
 assert.equal(result.status,"review");
 assert.equal(result.expires,null,"ambiguous OCR never enables alarms or a confirmed expiry");
 assert.equal(result.alarm,null);
 assert.match(message,/ПРЕДВАРИТЕЛЬНО В НОРМЕ/);
 assert.match(message,/Срок до 15\.12\.2026 00:38 — действует; 3 строки дат, порядок верный/);
 assert.match(message,/Предварительно: Температура этикетки \+2…\+6 °C — соответствует норме зоны/);
 assert.match(message,/Фактическую температуру проверьте термометром/);

 const expired=evaluateLabel({...uncertain,dateRows:["29.11.26, 18:38","30.11.26, 00:38","01.12.26, 00:38"]},tz,now,zone,now,hours);
 assert.match(displayLabel(expired,tz,now),/Срок до 01\.12\.2026 00:38 — истёк/);
});
