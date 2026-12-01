import test from "node:test";
import assert from "node:assert/strict";
import { isLabelItem, labelExpiry, classifyLabel } from "../src/labels.js";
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
