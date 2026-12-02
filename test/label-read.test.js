import test from "node:test";
import assert from "node:assert/strict";
import {reconcileLabelReads} from "../src/reports.js";
import {sessionButtons} from "../src/labels.js";
const a={name:"Томаты",state:"ok",unlabeledDates:true,dateRows:["01.12.26, 09:03","02.12.26, 03:03"],expires:"",thawStart:"",thawReady:"",temperature:"+2 +6",productMatch:"match",visibleProduct:"Томаты",observedZone:"topping",measuredTemp:5,temperatureSource:"storage"};
test("independent reads agree on literal dates or reject",()=>{
 assert.equal(reconcileLabelReads([a],[{...a,dateRows:["2026-12-01 09:03","2026-12-02 03:03"]}]).length,1);
 assert.equal(reconcileLabelReads([a],[{...a,dateRows:["01.12.26, 09:03","02.12.26, 08:03"]}]),null);
 assert.equal(reconcileLabelReads([a],[a,a]),null);
 assert.equal(reconcileLabelReads([a],[{...a,observedZone:"defrost"}])[0].observedZone,"unknown");
 assert.equal(reconcileLabelReads([a],[{...a,measuredTemp:7}])[0].measuredTemp,null);
 assert.equal(reconcileLabelReads([a],null),null);
});
test("upload button is optional secure mini app or chat fallback",()=>{
 assert.equal(sessionButtons({cfg:{labelMiniApp:true,botUsername:"MyBot"}},1,0,5).inline_keyboard[0][0].url,"https://t.me/MyBot?startapp=label_5");
 assert.equal(sessionButtons({cfg:{}},1,0,5).inline_keyboard[0][0].callback_data,"lu:5");
});
