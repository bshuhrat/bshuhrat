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
 assert.match(msg,/Предварительный срок годности: истёк 02\.12\.2026 03:03/);
 assert.match(msg,/Фактическая температура: показание термометра на фото не подтверждено/);
});
test("до истечения сохраняется ночной риск даже при ручной проверке",()=>{
 const now=Date.parse("2026-12-01T22:38:00Z");
 const r=evaluateLabel(item,tz,now,zone,now,hours);
 assert.equal(r.status,"review");
 assert.equal(r.alarm.night,true);
 const msg=displayLabel(r,tz,now);
 assert.equal(msg.includes("ночной риск"),true);
 assert.match(msg.split("\n")[0], /проверить вручную/);
 assert.match(msg, /Фактическая температура: показание термометра на фото не подтверждено/);
 assert.equal(msg.includes("Строки дат"),true);
});

test("подтверждённая этикетка показывает все даты, режим и фактический замер",()=>{
 const now=Date.parse("2026-12-02T00:04:00Z");
 const confirmed={...item,name:"Томаты",state:"ok",issue:"",dateRows:["02.12.26, 01:00","03.12.26, 03:03"],dateRowsAgreed:true,expiryRowAgreed:true,temperatureAgreed:true,temperatureCandidates:["+2 +6"],productMatch:"match",visibleProduct:"Томаты",observedZone:"topping",measuredTemp:4,temperatureSource:"storage"};
 const result=evaluateLabel(confirmed,tz,now,zone,now,hours);
 const message=displayLabel(result,tz,now);
 assert.match(message,/Строки дат \(модели согласны\)/);
 assert.match(message,/Срок годности: действует до 03\.12\.2026 03:03/);
 assert.match(message,/Температура на этикетке: \+2…\+6 °C/);
 assert.match(message,/Фактическая температура: 4 °C; по режиму этикетки в норме; по зоне в норме/);
 assert.match(message,/Соответствие продукта этикетке: подтверждено/);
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
  assert.match(message, /Температура на этикетке не распознана или не подтверждена/);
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
  assert.match(message, /Кандидаты строк дат/);
  assert.match(message, /02\.12\.26, 04:00/);
  assert.match(message, /отправьте JPG\/PNG как файл без сжатия/);
  assert.doesNotMatch(message, /Проверить: .*продукт, зону, температуру/);
});

test("при расхождении моделей объясняет, что именно переснять", () => {
  const message = displayLabel({
    name: "Фото", status: "review", issue: "Даты не подтверждены двумя моделями. Переснимите.",
    dateRows: [],
  }, tz);
  assert.match(message, /Модели не согласовали чтение этого фото/);
  assert.match(message, /Снимите одну этикетку крупно/);
});

test("не угадывает норму количества дат, когда зона неизвестна",()=>{
  const now=Date.parse("2026-12-01T10:00:00Z");
  const result=evaluateLabel({...item,state:"unclear",dateRows:["30.11.26, 18:38","01.12.26, 06:38"],issue:"Даты не подтверждены двумя моделями."},tz,now,{kind:"unknown",key:"unknown"},now,hours);
  const message=displayLabel(result,tz,now);
  assert.match(message,/норма количества для зоны не задана/);
  assert.doesNotMatch(message,/норма зоны — 2 или 3/);
});

test("предположенные даты при расхождении моделей видны только для ручной сверки", () => {
  const now=Date.parse("2026-12-02T00:04:00Z");
  const uncertain={...item,state:"unclear",issue:"Даты не подтверждены двумя моделями. Переснимите."};
  const result=evaluateLabel(uncertain,tz,now,zone,now,hours);
  const message=displayLabel(result,tz,now);
  assert.equal(result.status,"review");
  assert.equal(result.expires,null);
  assert.equal(result.alarm,null);
  assert.match(message,/Кандидаты строк дат/);
  assert.match(message,/02\.12\.26, 03:03/);
  assert.doesNotMatch(message,/СРОЧНО СПИСАТЬ/);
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
 assert.match(message,/Предварительный срок годности: действует до 15\.12\.2026 00:38/);
  assert.match(message,/1\. Начало дефростации: 30\.11\.26, 18:38/);
  assert.match(message,/3\. Срок годности: 15\.12\.26, 00:38/);
  assert.match(message,/Предварительный порядок дат: хронологически верный/);
  assert.match(message,/Предварительный режим на этикетке: \+2…\+6 °C/);
  assert.match(message,/Сверка режима с нормой зоны: соответствует норме зоны/);
  assert.match(message,/Фактическая температура: показание термометра на фото не подтверждено/);
 assert.doesNotMatch(message,/СРОЧНО СПИСАТЬ/);

 const expired=evaluateLabel({...uncertain,dateRows:["29.11.26, 18:38","30.11.26, 00:38","01.12.26, 00:38"]},tz,now,zone,now,hours);
 assert.match(displayLabel(expired,tz,now),/срок годности: истёк/);
});
