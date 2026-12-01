import test from "node:test";
import assert from "node:assert/strict";
import { isLabelItem, labelExpiry, classifyLabel, labelZone } from "../src/labels.js";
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
test("неподписанные строки не создают ложную просрочку или будильник",()=>{
 const r=classifyLabel({...item("02.12.26, 03:03"),dateRows:["01.12.26, 09:03","02.12.26, 03:03"],unlabeledDates:true,temperature:"+2 +6"},tz,now,4,{kind:"working"});
 assert.equal(r.status,"review");
 assert.equal(r.expires,null);
 assert.equal(r.dateRows.length,2);
 const p=classifyLabel({...item("02.12.26, 23:52"),thawReady:"30.11.26, 23:52",dateRows:["30.11.26, 20:52","30.11.26, 23:52","02.12.26, 23:52"],unlabeledDates:true},tz,now);
 assert.equal(p.status,"review");
 assert.equal(p.thawReady,null);
});
