import test from "node:test";
import assert from "node:assert/strict";
import {evaluateLabel,displayLabel} from "../src/labels.js";
import {parseLabelHours} from "../src/label-policy.js";
const tz="Europe/Moscow",hours=parseLabelHours("09:00 23:00"),zone={kind:"working",key:"topping"};
const item={name:"Томаты свежие Локальный",dateRows:["01.12.26, 09:03","02.12.26, 03:03"],unlabeledDates:true,state:"ok",issue:"",temperature:"+2 +6",productMatch:"unknown",observedZone:"unknown",measuredTemp:null};
const confirmed={...item,name:"Томаты",state:"ok",issue:"",dateRows:["02.12.26, 01:00","03.12.26, 03:03"],dateRowsAgreed:true,expiryRowAgreed:true,temperatureAgreed:true,temperatureCandidates:["+2 +6"],productMatch:"match",visibleProduct:"Томаты",observedZone:"topping",measuredTemp:4,temperatureSource:"storage"};
const check=(photo,at=Date.parse("2026-12-02T00:04:00Z"),z=zone,observed=at)=>displayLabel(evaluateLabel(photo,tz,at,z,observed,hours),tz,at);

test("просроченная маркировка показывает только вердикт и истёкший срок",()=>{
 const at=Date.parse("2026-12-02T00:04:00Z"),message=check(item,at);
 assert.match(message,/НЕ ПРОХОДИТ/);
 assert.match(message,/Срок годности истёк 02\.12\.2026 03:03/);
 assert.doesNotMatch(message,/ИИ|модел|фактическая температура/i);
});
test("нормальный срок без подтверждённых полей требует проверки без технических подробностей",()=>{
 const at=Date.parse("2026-12-01T22:38:00Z"),result=evaluateLabel(item,tz,at,zone,at,hours),message=displayLabel(result,tz,at);
 assert.equal(result.alarm.night,true);
 assert.match(message,/ПРОВЕРИТЬ/);
 assert.match(message,/Срок до 02\.12\.2026 03:03 — сверьте по этикетке/);
 assert.doesNotMatch(message,/ночной риск|ИИ|модел|температура продукта/i);
});
test("подтверждённая нормальная маркировка — одна зелёная строка и срок годности",()=>{
 const message=check(confirmed);
 assert.match(message,/ПРОХОДИТ/);
 assert.match(message,/срок до 03\.12\.2026 03:03/);
 assert.doesNotMatch(message,/режим|температур|°C|замер|дефрост/i);
 assert.equal(message.split("\n").length,1);
});
test("совпавшее начальное время показывает оранжевое подозрение",()=>{
 const at=Date.parse("2026-12-02T00:04:00Z"),result=evaluateLabel(confirmed,tz,at,zone,at,hours);
 const message=displayLabel({...result,status:"review",duplicateStart:true,issue:"Совпадает начальная дата и время у того же продукта — проверьте повторную маркировку"},tz,at);
 assert.match(message,/ПРОВЕРИТЬ/);
 assert.match(message,/Совпадает начальная дата и время/);
 assert.doesNotMatch(message,/ПРОХОДИТ/);
});
test("отсутствующий год требует проверки, но не красного нарушения",()=>{
 const message=check({...item,dateRows:["01.12.26, 09:03","02.12 03:03"]});
 assert.match(message,/ПРОВЕРИТЬ/);
 assert.match(message,/год не указан/);
 assert.doesNotMatch(message,/НЕ ПРОХОДИТ/);
});
test("завершение дефростации в своей зоне не засоряет зелёный ответ",()=>{
 const photo={...confirmed,observedZone:"defrost",dateRows:["02.12.26, 01:00","02.12.26, 12:00","03.12.26, 03:03"],unlabeledDates:true};
 const message=check(photo,Date.parse("2026-12-02T00:04:00Z"),{kind:"defrost",key:"defrost"});
 assert.match(message,/ПРОХОДИТ/);
 assert.doesNotMatch(message,/дефрост/i);
});
test("неподтверждённый режим маркировки запрашивает проверку без показаний термометра",()=>{
 const photo={...confirmed,temperature:"",temperatureCandidates:[],temperatureAgreed:false,measuredTemp:4};
 const message=check(photo,Date.parse("2026-12-02T00:04:00Z"));
 assert.match(message,/ПРОВЕРИТЬ/);
 assert.match(message,/Температурный режим на этикетке не распознан/);
 assert.doesNotMatch(message,/4 °C|фактическая температура/i);
});
test("лишнее число строк объясняется коротко и просит переснять этикетку",()=>{
 const rows=["01.12.26, 09:03","01.12.26, 10:00","02.12.26, 03:03","02.12.26, 04:00"];
 const message=check({...item,dateRows:rows},Date.parse("2026-12-01T10:00:00Z"));
 assert.match(message,/ПРОВЕРИТЬ/);
 assert.match(message,/4 строки дат; норма зоны — 2 или 3 строки дат/);
 assert.match(message,/Переснимите этикетку крупно/);
});
test("нечитаемая этикетка не упоминает модели или ИИ",()=>{
 const message=displayLabel({name:"Фото",status:"review",issue:"Даты не подтверждены двумя моделями. Переснимите.",dateRows:[]},tz);
 assert.match(message,/ПРОВЕРИТЬ/);
 assert.match(message,/Переснимите этикетку крупно/);
 assert.doesNotMatch(message,/модел|ИИ/i);
});
test("неизвестная зона не позволяет объявить маркировку проходной",()=>{
 const at=Date.parse("2026-12-01T10:00:00Z"),photo={...item,state:"unclear",dateRows:["30.11.26, 18:38","01.12.26, 06:38"],issue:"Даты не подтверждены двумя моделями."};
 const message=check(photo,at,{kind:"unknown",key:"unknown"});
 assert.match(message,/ПРОВЕРИТЬ/);
 assert.doesNotMatch(message,/ПРЕДВАРИТЕЛЬНО|ИИ|модел/i);
});
test("неподтверждённая истёкшая дата не объявляется фактом",()=>{
 const at=Date.parse("2026-12-02T00:04:00Z"),photo={...item,state:"unclear",issue:"Даты не подтверждены двумя моделями. Переснимите."};
 const result=evaluateLabel(photo,tz,at,zone,at,hours),message=displayLabel(result,tz,at);
 assert.equal(result.expires,null);
 assert.match(message,/ПРОВЕРИТЬ/);
 assert.match(message,/Срок до 02\.12\.2026 03:03 — сверьте по этикетке/);
 assert.doesNotMatch(message,/НЕ ПРОХОДИТ|ИИ|модел/i);
});
test("одно чтение с подходящими данными не называется предварительной нормой",()=>{
 const at=Date.parse("2026-12-02T18:18:00Z"),photo={...item,name:"Маффин ТР4 шоколада",state:"unclear",issue:"Получено только одно чтение; этикетка не подтверждена.",dateRows:["27.11.26 15:33","27.11.26 21:33","11.12.26 21:33"],temperature:"+2 +6",temperatureCandidates:["+2 +6"],temperatureAgreed:false,dateRowsAgreed:false,expiryRowAgreed:false};
 const message=check(photo,at,{kind:"storage",key:"display"});
 assert.match(message,/Маффин ТР4 шоколада.*ПРОВЕРИТЬ/);
 assert.match(message,/Срок до 11\.12\.2026 21:33 — сверьте по этикетке/);
 assert.match(message,/Переснимите этикетку крупно/);
 assert.doesNotMatch(message,/ИИ|модел|предварительно|\+2…\+6|фактическая температура|дефрост/i);
});
test("подходящий режим температуры не показывается, когда есть другая неясность",()=>{
 const at=Date.parse("2026-12-02T18:01:00Z"),photo={...item,state:"unclear",issue:"Даты не подтверждены двумя моделями. Переснимите.",dateRows:["30.11.26, 18:38","01.12.26, 00:38","15.12.26, 00:38"]};
 const result=evaluateLabel(photo,tz,at,zone,at,hours),message=displayLabel(result,tz,at);
 assert.equal(result.expires,null);
 assert.match(message,/ПРОВЕРИТЬ/);
 assert.match(message,/Срок до 15\.12\.2026 00:38 — сверьте по этикетке/);
 assert.doesNotMatch(message,/\+2…\+6|ИИ|модел/i);
});
test("несоответствие режима зоне показывается как нарушение",()=>{
 const at=Date.parse("2026-12-02T00:04:00Z"),photo={...confirmed,temperature:"+7 +25",temperatureCandidates:["+7 +25"]};
 const message=check(photo,at);
 assert.match(message,/НЕ ПРОХОДИТ/);
 assert.match(message,/Режим \+7…\+25 °C не соответствует зоне \(норма \+2…\+6 °C\)/);
});
test("нормальная фактическая температура скрыта, отклонение показывается",()=>{
 const at=Date.parse("2026-12-02T00:04:00Z"),photo={...confirmed,measuredTemp:8};
 const message=check(photo,at);
 assert.match(message,/НЕ ПРОХОДИТ/);
 assert.match(message,/Температура продукта 8 °C — вне нормы/);
});
test("продукт на рабочей линии до окончания дефростации отмечается как нарушение",()=>{
 const at=Date.parse("2026-12-02T00:04:00Z"),photo={...confirmed,dateRows:["02.12.26, 01:00","02.12.26, 06:00","03.12.26, 03:03"],unlabeledDates:true};
 const message=check(photo,at);
 assert.match(message,/НЕ ПРОХОДИТ/);
 assert.match(message,/Продукт на рабочей линии до окончания дефростации/);
});
test("читаемая этикетка проходит без видимого содержимого, оборудования и термометра",()=>{
 const photo={...confirmed,productMatch:"unknown",visibleProduct:"",observedZone:"unknown",measuredTemp:null,temperatureSource:"unknown"};
 const message=check(photo);
 assert.match(message,/^🟢.*ПРОХОДИТ/);
 assert.doesNotMatch(message,/ПРОВЕРИТЬ|термометр|содержим/i);
});
test("подтверждённое несоответствие продукта нельзя скрыть послаблением для упаковки",()=>{
 const message=check({...confirmed,productMatch:"mismatch",visibleProduct:"Сыр"});
 assert.match(message,/🔴.*НЕ ПРОХОДИТ/);
 assert.match(message,/Этикетка не соответствует продукту/);
});
test("незавершённая дефростация в зоне хранения не даёт зелёный статус",()=>{
 const at=Date.parse("2026-12-02T00:04:00Z");
 const photo={...confirmed,observedZone:"prepared_storage",dateRows:["02.12.26, 01:00","02.12.26, 06:00","03.12.26, 03:03"]};
 const message=check(photo,at,{kind:"storage",key:"prepared_storage"});
 assert.doesNotMatch(message,/🟢/);
 assert.match(message,/Дефростация не завершена/);
});
test("прочитанные даты без названия не превращают неизвестную этикетку в норму",()=>{
 assert.doesNotMatch(check({...confirmed,name:"Фото",productMatch:"unknown",visibleProduct:""}),/🟢/);
});
