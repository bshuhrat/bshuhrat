import test from "node:test";
import assert from "node:assert/strict";
import { isLabelItem, labelExpiry, classifyLabel, evaluateLabel, labelZone, interpretLabelRows } from "../src/labels.js";
const tz="Europe/Moscow", now=Date.parse("2026-12-02T07:00:00Z");
const item=(expires,state="ok")=>({name:"Соус",expires,state,issue:""});
test("только маркировки открытия",()=>{
 assert.equal(isLabelItem({kind:"opening"},{text:"Проверить маркировку"}),true);
 assert.equal(isLabelItem({kind:"closing"},{text:"Проверить маркировку"}),false);
 assert.equal(isLabelItem({kind:"opening"},{text:"Температура"}),false);
});
test("срок сравнивается по часовому поясу ресторана",()=>{
 assert.equal(labelExpiry("2026-12-02 12:00",tz,now).at,"2026-12-02T09:00:00Z");
 assert.equal(classifyLabel(item("2026-12-02 09:59"),tz,now).status,"critical");
 assert.equal(classifyLabel(item("2026-12-02 10:00"),tz,now).status,"critical");
 assert.equal(classifyLabel(item("2026-12-02 14:00"),tz,now).status,"soon");
 assert.equal(classifyLabel(item("2026-12-02 14:01"),tz,now).status,"ok");
});
test("нечитаемая и неверная маркировка не проходит",()=>{
 assert.equal(labelExpiry("2026-02-30 12:00",tz,now),null);
 assert.equal(labelExpiry("2026-12-02 25:00",tz,now),null);
 assert.equal(classifyLabel(item(""),tz,now).status,"review");
 assert.equal(classifyLabel(item("2026-12-02 18:00","violation"),tz,now).status,"critical");
 assert.equal(classifyLabel(item("2026-12-02 18:00","unclear"),tz,now).status,"review");
});
test("год без указания явно помечен, далёкий срок не угадывается",()=>{
 assert.equal(labelExpiry("02.12 12:00",tz,now).inferred,true);
 assert.equal(labelExpiry("02.06 12:00",tz,now),null);
 assert.equal(labelExpiry("01.01 00:30",tz,Date.parse("2026-12-31T20:00:00Z")).at,"2026-12-31T21:30:00Z");
});

test("зона уточняется по пункту даже при одинаковом разделе",()=>{
 const section="Холодный цех, холодильники и морозильники";
 assert.equal(labelZone({section,text:"У ингредиентов на разморозке есть маркировка"}).kind,"defrost");
 assert.equal(labelZone({section,text:"Нарезанные и расфасованные ингредиенты: маркировка"}).kind,"storage");
 assert.equal(labelZone({section:"Зона кассы",text:"У продуктов на витрине есть маркировка"}).name,"Витрина и десертница");
 assert.equal(labelZone({section:"Зона кассы",text:"У продуктов на задней линии кассы есть маркировка"}).name,"Задняя линия кассы");
});
test("линия: неготовый продукт — критика даже после позднего подтверждения",()=>{
 const i={...item("2026-12-02 18:00"),labelType:"both",thawReady:"2026-12-02 12:00"};
 const line={kind:"working"};
 assert.equal(classifyLabel(i,tz,now,4,line).status,"critical");
 assert.equal(classifyLabel(i,tz,now+3*3600000,4,line,now).status,"critical");
 assert.equal(classifyLabel(i,tz,now+3*3600000,4,line).status,"ok");
});
test("разморозка: время готовности не является сроком списания",()=>{
 const i={...item(""),labelType:"defrost",thawStart:"2026-12-02 08:00",thawReady:"2026-12-02 12:00"};
 const z={kind:"defrost"};
 const r=classifyLabel(i,tz,now,4,z);
 assert.equal(r.status,"review");
 assert.equal(r.expires,null);
 assert.equal(classifyLabel({...i,expires:"2026-12-02 18:00"},tz,now,4,z).status,"ok");
 assert.equal(classifyLabel({...i,expires:"2026-12-02 11:00"},tz,now,4,z).status,"critical");
 assert.equal(classifyLabel({...i,expires:"2026-12-02 18:00"},tz,now+3*3600000,4,z).status,"review");
 assert.equal(classifyLabel({...i,labelType:"working"},tz,now,4,z).status,"review");
});
test("на линии дефростационная этикетка не подтверждает рабочую маркировку",()=>{
 const i={...item("2026-12-02 18:00"),labelType:"defrost",thawReady:"2026-12-02 09:00"};
 assert.equal(classifyLabel(i,tz,now,4,{kind:"working"}).status,"review");
 assert.equal(classifyLabel({...i,labelType:"both"},tz,now,4,{kind:"working"}).status,"ok");
});

test("даты с реальных этикеток в формате ДД.ММ.ГГ, ЧЧ:ММ",()=>{
 assert.equal(labelExpiry("01.12.26, 09:03",tz,now).at,"2026-12-01T06:03:00Z");
 assert.equal(labelExpiry("02.12.26, 03:03",tz,now).at,"2026-12-02T00:03:00Z");
 assert.equal(labelExpiry("30.11.26, 23:52",tz,now).at,"2026-11-30T20:52:00Z");
 assert.equal(labelExpiry("02.12.26, 23:52",tz,now).at,"2026-12-02T20:52:00Z");
});
test("подписанный срок сверяется с последней буквальной строкой и не ставит будильник при конфликте",()=>{
 const signed={name:"Томаты",state:"ok",unlabeledDates:false,labelType:"working",dateRows:["01.12.26, 09:03","02.12.26, 03:03"],expires:"2026-12-03 03:03",temperature:"+2 +6",productMatch:"match",visibleProduct:"Томаты",observedZone:"topping",measuredTemp:4,temperatureSource:"storage"};
 const result=evaluateLabel(signed,tz,now,{kind:"working",key:"topping"},now,null);
 assert.equal(result.status,"review");
 assert.equal(result.rowMappingConflict,true);
 assert.equal(result.expires,null);
 assert.equal(result.alarm,null);
});

const tomato={name:"Томаты свежие Локальный",dateRows:["01.12.26, 09:03","02.12.26, 03:03"],unlabeledDates:true,temperature:"+2 +6",state:"ok",issue:""};
const crust={name:"Корж для пиццы Репин ДТ",dateRows:["30.11.26, 20:52","30.11.26, 23:52","02.12.26, 23:52"],unlabeledDates:true,temperature:"+7 +25",state:"ok",issue:""};
const line={kind:"working"}, defrost={kind:"defrost"};
const ms=x=>Date.parse(labelExpiry(x,tz,now).at);
test("томаты: две даты, реальные строки; просрочка и будильник",()=>{
 const t=interpretLabelRows(tomato,tz,now);
 assert.equal(t.storageStart,tomato.dateRows[0]);
 assert.equal(t.expires,tomato.dateRows[1]);
 assert.equal(t.labelType,"working");
 const before=classifyLabel(tomato,tz,ms("02.12.26, 01:00"),4,line);
 assert.equal(before.status,"soon");
 assert.equal(before.expires,"2026-12-02T00:03:00Z");
 assert.equal(Date.parse(before.expires)-ms("02.12.26, 01:00"),123*60000);
 assert.equal(classifyLabel(tomato,tz,ms("02.12.26, 03:03"),4,line).status,"critical");
 assert.equal(classifyLabel(tomato,tz,ms("02.12.26, 01:00"),4,defrost).status,"critical");
});
test("корж: три даты, дефростация не подменяет срок списания",()=>{
 const p=interpretLabelRows(crust,tz,now);
 assert.equal(p.thawStart,crust.dateRows[0]);
 assert.equal(p.thawReady,crust.dateRows[1]);
 assert.equal(p.expires,crust.dateRows[2]);
 const at=ms("30.11.26, 22:00");
 assert.equal(classifyLabel(crust,tz,at,4,line).status,"critical");
 assert.equal(classifyLabel(crust,tz,at,4,defrost).status,"ok");
 assert.equal(classifyLabel(crust,tz,ms("01.12.26, 00:01"),4,line,at).status,"critical");
 assert.equal(classifyLabel(crust,tz,ms("01.12.26, 00:01"),4,line).status,"ok");
 assert.equal(classifyLabel(crust,tz,ms("01.12.26, 00:01"),4,defrost).status,"review");
 const soon=classifyLabel(crust,tz,ms("02.12.26, 20:00"),4,line);
 assert.equal(soon.status,"soon");
 assert.equal(soon.expires,"2026-12-02T20:52:00Z");
 assert.equal(soon.thawReady,"2026-11-30T20:52:00Z");
 assert.equal(classifyLabel(crust,tz,ms("02.12.26, 23:52"),4,line).status,"critical");
});
test("неполная маркировка не получает срок, порядок дат проверяется",()=>{
 for(const bad of [{...tomato,dateRows:[tomato.dateRows[0]]},{...crust,dateRows:[crust.dateRows[0],"",crust.dateRows[2]]},{...tomato,state:"unclear"},{...crust,dateRows:[...crust.dateRows,"03.12.26, 12:00"]}]){
   const r=classifyLabel(bad,tz,now,4,line);
   assert.equal(r.status,"review");assert.equal(r.expires,null);
 }
 assert.equal(classifyLabel({...tomato,dateRows:[tomato.dateRows[1],tomato.dateRows[0]]},tz,ms("01.12.26, 01:00"),4,line).status,"critical");
 assert.equal(classifyLabel(tomato,tz,ms("01.12.26, 09:02"),4,line).status,"critical");
 assert.equal(classifyLabel({...crust,dateRows:[crust.dateRows[1],crust.dateRows[0],crust.dateRows[2]]},tz,ms("01.12.26, 00:01"),4,line).status,"critical");
 assert.equal(classifyLabel({...crust,state:"violation"},tz,now,4,line).status,"critical");
});

test("нечитаемая этикетка с подписанными датами требует пересъёмки даже после указанного срока",()=>{
  const unreadable={...item("2026-12-01 10:00","unclear"),labelType:"both",thawReady:"2026-12-03 12:00"};
  const result=classifyLabel(unreadable,tz,now,4,line);
  assert.equal(result.status,"review");
  assert.equal(result.expires,null);
  assert.equal(result.thawReady,null);
});

test("при позднем подтверждении год срока определяется на дату снимка",()=>{
  const observed=Date.parse("2026-12-31T12:00:00Z");
  const confirmed=Date.parse("2027-01-11T12:00:00Z");
  const result=classifyLabel(item("01.01 00:30"),tz,confirmed,4,line,observed);
  assert.equal(result.expires,null); // предполагаемый год не создаёт подтверждённый срок
  assert.equal(result.inferred,true);
  assert.equal(result.status,"review");
  assert.equal(classifyLabel(item("10.01 00:30"),tz,confirmed,4,line,observed).expires,null);
});
