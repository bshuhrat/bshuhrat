import { localParts, parseDeadline } from "./utils.js";
const iso=ms=>new Date(ms).toISOString().slice(0,19)+"Z";
const short=(x,n=110)=>String(x||"").slice(0,n);
export function parseLabelHours(raw) {
 const v=String(raw||"").trim();
 if(v==="24/7") return {continuous:true};
 const m=v.match(/^(\d{2}:\d{2})\s+(\d{2}:\d{2})$/);
 if(!m || m.slice(1).some(t=>+t.slice(0,2)>23 || +t.slice(3)>59) || m[1]===m[2]) return null;
 return {open:m[1],close:m[2]};
}
function dayOffset(day,n){return new Date(Date.parse(day+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);}
function localClock(day,time,tz){return Date.parse(parseDeadline(day.split("-").reverse().join(".")+" "+time,tz));}
export function labelAlarmPlan(expires,now,tz,hours,leadMinutes=15){
 const end=Date.parse(expires);if(!Number.isFinite(end)||end<=now)return null;
 const lead=leadMinutes*60000;
 if(!hours||hours.continuous)return {remind:iso(end-lead),night:false,reopen:null,close:null,unknown:!hours};
 const day=localParts(new Date(now),tz).date,intervals=[];
 for(let n=-1;n<=3;n++){const d=dayOffset(day,n);intervals.push({open:localClock(d,hours.open,tz),close:localClock(hours.close<hours.open?dayOffset(d,1):d,hours.close,tz)});}
 const shift=intervals.find(x=>x.open<=now&&now<x.close);
 const horizon=(shift?intervals.find(x=>x.open>shift.close):intervals.find(x=>x.open>now))?.open;
 if(!Number.isFinite(horizon)||end>horizon)return null;
 const night=shift?end>=shift.close:true,close=shift?.close??null;
 return {remind:iso(night?(close===null?now:Math.min(end-lead,close-lead)):end-lead),night,reopen:night?iso(horizon):null,close:night&&close!==null?iso(close):null,unknown:false};
}
export function labelTemperature(raw){
 const t=String(raw||"").trim().replace(/−/g,"-").replace(/,/g,".").replace(/[()]/g,"").replace(/°\s*[CcСс]/gi,"").trim();
 const one=t.match(/^([+-]?\d+(?:\.\d+)?)$/);
 if(one)return {min:+one[1],max:+one[1]};
 // Между числами обязателен разделитель или знак второго числа.
 const m=t.match(/^([+-]?\d+(?:\.\d+)?)(?:\s*(?:…|\.\.|–|—|до|-)\s*|\s+)([+-]?\d+(?:\.\d+)?)$/i)||t.match(/^([+-]?\d+(?:\.\d+)?)\s*([+-]\d+(?:\.\d+)?)$/);
 return m&&+m[1]<=+m[2]?{min:+m[1],max:+m[2]}:null;
}
export const ZONE_NAMES={display:"Витрина и десертница",cash_back:"Задняя линия кассы",dough:"Раскатка",topping:"Линия начинения",packing:"Упаковка",defrost:"Зона дефростации",prepared_storage:"Хранение нарезанных ингредиентов",courier_fridge:"Холодильник курьеров"};
export function storageGuidance(range) {
 if(!range)return "";
 const {min,max}=range;
 const regime=max<0?"Место хранения с отрицательной температурой":min>=0&&max<=6?"Охлаждаемая зона": "Зона с контролируемой температурой";
 return regime+": "+(min===max?min:min+"…"+max)+" °C. Конкретное место — по стандарту пиццерии.";
}
// Только подтверждённые управляющим правила конкретной зоны.
export const LABEL_ZONE_RULES={
 display:{products:["десерты","напитки","салаты","чикен роллы","другие продукты"],dateCounts:[2,3],temperature:{min:2,max:6},openList:true},
 cash_back:{products:["соусы","сиропы","кофе","корица"],dateCounts:[2],temperature:{min:2,max:27},openList:false},
 topping:{products:["мясные ингредиенты","курица","колбасные изделия","сыры","овощи","грибы","соусы","морепродукты","другие ингредиенты"],dateCounts:[2,3],temperature:{min:2,max:6},openList:true,recordThaw:true},
 dough:{products:["тесто 20 см","тесто 25 см","тесто 30 см","тесто 35 см","другие виды теста","пицца-соус"],dateCounts:[2,3],temperature:{min:2,max:27},openList:true,fefo:true,withdrawal:true,recordThaw:true},
 packing:{products:["соусы","специи"],dateCounts:[2],temperature:{min:2,max:27},openList:false,fefo:true},
 defrost:{products:["мясные ингредиенты","курица","колбасные изделия","сыры","морепродукты","десерты","другие продукты"],dateCounts:[3],temperature:{min:2,max:6},openList:true,fefo:true,recordThaw:true,notifyThaw:true},
 prepared_storage:{products:["мясные ингредиенты","курица","колбасные изделия","сыры","овощи","грибы","соусы","морепродукты","другие ингредиенты"],dateCounts:[2,3],temperature:{min:2,max:6},openList:true,fefo:true,recordThaw:true},
 courier_fridge:{products:["десерты","напитки","салаты","чикен роллы","соусы"],dateCounts:[2,3],temperature:null,openList:false,fefo:true,recordThaw:true}
};
export function labelZonePrompt(zone){
 const rule=LABEL_ZONE_RULES[zone.key];
 if(!rule)return "";
 return "Зона: "+zone.name+". Подтверждённые продукты: "+rule.products.join(", ")+(rule.openList?". Это не закрытый список.":". Другие продукты требуют ручного подтверждения, не угадывай категорию.")+" Допустимо число дат: "+rule.dateCounts.join(" или ")+(rule.temperature?". Температура зоны +"+rule.temperature.min+"…+"+rule.temperature.max+" °C.":". Температура зоны не задана; проверяй условия по этикетке.")+" Не подставляй диапазон вместо текста этикетки или показаний термометра; считывай только то, что видно. Не угадывай содержимое и не считай перечисленные продукты посторонними."+(rule.recordThaw?" Три даты: начало дефростации, окончание дефростации, окончание срока годности. Считай все строки буквально; физическую готовность по маркировке не определяй.":"")+(zone.key==="topping"?" Для огурцов и халапеньо на этикетке должна быть надпись «без рассола». Читай её буквально; не определяй по виду продукта. Если часть названия с этой надписью закрыта или размыта, ставь state=unclear, не угадывай наличие или отсутствие надписи.":"")+(zone.key==="dough"?" Тесто: считай маркировки каждого лотка. Не считай порядок использования по положению слева/справа. Не предполагай время извлечения из холодильника. На раскатке нет отдельного холодильника. Пицца-соус имеет две отдельные этикетки одного контейнера: холодильную +2…+6 °C и рабочую на раскатке +2…+27 °C. Верни одну запись с sauceLabels: массивом двух этикеток с полями role (cold/working/unknown), dateRows, temperature. Считай каждую наклейку буквально, отдельно, со своими двумя датами; не объединяй даты и не проверяй их как последовательные строки одной этикетки. При двух однозначно читаемых режимах назначь +2…+6 роли cold, +2…+27 роли working независимо от расположения слева или справа. Если цифры режима спорны, роль unknown. Убедись по фото, что обе этикетки относятся к одному контейнеру и одному пицца-соусу; не связывай разные продукты. Если вернул их отдельными объектами, поставь sameContainer=true для обеих только когда общая ёмкость видна без сомнений, иначе false. Срок и начало рабочей наклейки сверяются с холодильной: срок на раскатке не позже холодильного.":"")+(zone.key==="packing"?" Упаковка: считай каждую отдельную этикетку соуса или специй. Две даты: начало хранения и окончание срока годности. Не угадывай порядок фактического использования по расположению.":"")+(zone.key==="defrost"?" Дефростация в процессе допустима. Вторая дата — время окончания, третья — срок годности. Не объявляй продукт готовым физически. Для FEFO считывай каждую этикетку отдельно; не угадывай очередность использования.":"")+(zone.key==="prepared_storage"?" Нарезанные и расфасованные ингредиенты: две даты — начало хранения и срок годности; три даты — начало и окончание дефростации и срок годности. Считай этикетку каждой ёмкости отдельно. Не угадывай порядок фактического использования и не подтверждай готовность незавершённой дефростации.":"")+(zone.key==="courier_fridge"?" Холодильник курьеров: считывай каждую этикетку отдельно. Не угадывай очередность FEFO. Не придумывай температуру зоны.":"");
}
// Опознаём только явно названные категории; неизвестный ассортимент не объявляем нарушением автоматически.
export function cashBackProductKnown(name){
 return /(?:соус|сироп|кофе|кофей|кориц|cinnamon|coffee|syrup|sauce)/iu.test(String(name||""));
}
export function packingProductKnown(name){
 return /(?:соус|специ|приправ|перец|паприк|орегано|базилик|кориц|соль|чеснок|sauce|spice|seasoning)/iu.test(String(name||""));
}
export function courierProductKnown(name){
 return /(?:десерт|напит|салат|чикен\s*[-– ]?\s*рол|соус|чизкейк|брауни|маффин|пирожн|лимонад|сок|кола|морс|вода|чай|dessert|salad|sauce|drink)/iu.test(String(name||""));
}
export function isPizzaSauce(name){return /(?:пицц[аы]?\s*[-– ]?\s*соус|соус\s+(?:для\s+)?пицц|pizza\s*[- ]?\s*sauce)/iu.test(String(name||""));}
// Both stickers belong to the same sauce container on the dough line. The
// working sticker may shorten, but never extend, the refrigerated shelf life.
// starts/expires are parsed ISO timestamps supplied by sauceLabelInfo.
export function checkPizzaSaucePair(cold, working, observedAt){
 const critical=[],review=[];
 if(!cold||!working)return {critical,review:["Нужны обе маркировки пицца-соуса"]};
 for(const [label,role,expected] of [[cold,"холодильной",{min:2,max:6}],[working,"раскаточной",{min:2,max:27}]]){
  const temperature=labelTemperature(label.temperature);
  if(!temperature)review.push("Не прочитан режим "+role+" маркировки");
  else if(temperature.min!==expected.min||temperature.max!==expected.max)
   critical.push("Неверный режим "+role+" маркировки: нужен +"+expected.min+"…+"+expected.max+" °C");
 }
 const coldStart=Date.parse(cold.starts),coldEnd=Date.parse(cold.expires);
 const workStart=Date.parse(working.starts),workEnd=Date.parse(working.expires);
 if(![coldStart,coldEnd,workStart,workEnd].every(Number.isFinite)){
  review.push("Не подтверждены даты обеих маркировок пицца-соуса");
  return {critical,review};
 }
 if(coldStart>=coldEnd||workStart>=workEnd)critical.push("Неверный порядок дат на маркировке пицца-соуса");
 if(workStart<coldStart)critical.push("Раскаточная маркировка началась раньше холодильной");
 if(workStart>=coldEnd)critical.push("Раскаточная маркировка началась после окончания холодильного срока");
 if(workEnd>coldEnd)critical.push("Срок на раскатке позже холодильного срока");
 if(Number.isFinite(observedAt)&&coldEnd<=observedAt)critical.push("Холодильный срок пицца-соуса истёк");
 return {critical,review};
}
const drainedToppingProduct=name=>/(?:огур(?:ец|ц|чик)|х[ао]л[ао]пен|jalape(?:n|ñ)o)/iu.test(String(name||""));
export const hasDrainedMarking=name=>/(?:^|[^\p{L}])без\s+рассола(?:$|[^\p{L}])/iu.test(String(name||""));
export function checkLabelEvidence(result,item,zone){
 const expected=labelTemperature(item.temperature),product=item.productMatch||"unknown",actualZone=item.observedZone||"unknown";
 const measured=typeof item.measuredTemp==="number"&&Number.isFinite(item.measuredTemp)&&["product","storage"].includes(item.temperatureSource)?item.measuredTemp:null;
 const reasons=[],critical=[];
 if(product==="mismatch"&&item.visibleProduct?.trim())critical.push("Продукт не соответствует маркировке: на фото "+short(item.visibleProduct,80));
 else if(product!=="match"||!item.visibleProduct?.trim())reasons.push("Соответствие продукта этикетке не подтверждено");
 if(actualZone!=="unknown"&&zone.key&&zone.key!=="unknown"&&actualZone!==zone.key)critical.push("Фото относится к другой зоне: "+(ZONE_NAMES[actualZone]||actualZone));
 else if(actualZone==="unknown")reasons.push("Фактическую зону подтвердите вручную");
 if(!expected)reasons.push("Температурный режим на этикетке не распознан");
 else if(measured===null)reasons.push("Фактическую температуру проверьте термометром");
 else if(measured<expected.min||measured>expected.max)critical.push("Показание "+measured+" °C вне диапазона этикетки "+expected.min+"…"+expected.max+" °C");
 const rule=LABEL_ZONE_RULES[zone.key];
 const zoneTemp=rule?.temperature||null;
 const zoneProductUnknown=zone.key==="cash_back"?!cashBackProductKnown(item.name)&&!cashBackProductKnown(item.visibleProduct):zone.key==="packing"?!packingProductKnown(item.name)&&!packingProductKnown(item.visibleProduct):zone.key==="courier_fridge"?!courierProductKnown(item.name)&&!courierProductKnown(item.visibleProduct):false;
 const fefoManual=!!rule?.fefo&&(zone.key!=="dough"||!isPizzaSauce(item.name));
 if(rule){
  const count=Array.isArray(item.dateRows)?item.dateRows.length:0;
  const range=zoneTemp?"+"+zoneTemp.min+"…+"+zoneTemp.max+" °C":null;
  if(!rule.dateCounts.includes(count))reasons.push(rule.dateCounts.length===1?(rule.dateCounts[0]===3?"Нужны три читаемые даты":"Нужны две читаемые даты"):"Нужны две или три читаемые даты");
  if(zoneProductUnknown)reasons.push("Проверить ассортимент зоны");
  if(zone.key==="topping"&&drainedToppingProduct(item.name)&&!hasDrainedMarking(item.name)){
   if(item.state==="ok")critical.push("На этикетке огурцов или халапеньо нет надписи «без рассола»");
   else reasons.push("Проверьте надпись «без рассола» на этикетке");
  }
  if(rule.withdrawal&&!isPizzaSauce(item.name))reasons.push("Проверить время извлечения из холодильника");
  if(fefoManual)reasons.push("Проверить порядок FEFO");
  if(zoneTemp&&expected&&(expected.min<zoneTemp.min||expected.max>zoneTemp.max))
   critical.push("Температурный режим по маркировке выходит за пределы зоны "+range);
  if(zoneTemp&&measured!==null&&(measured<zoneTemp.min||measured>zoneTemp.max))
   critical.push("Температура зоны вне "+range+": "+measured+" °C");
 }
 const extra={...result,visibleProduct:short(item.visibleProduct,100),productMatch:product,observedZone:actualZone,expectedZone:zone.key||"unknown",expectedZoneName:ZONE_NAMES[zone.key]||null,expectedTemp:expected,zoneTemp,zoneDateCounts:rule?.dateCounts||null,fefoManual,withdrawalManual:!!rule?.withdrawal&&!isPizzaSauce(item.name),zoneProductUnknown,storageGuidance:storageGuidance(expected),measuredTemp:measured,temperatureSource:item.temperatureSource||"unknown"};
 if(result.status==="critical")return {...extra,issue:[result.issue,...critical].filter(Boolean).join("; ")};
 if(critical.length)return {...extra,status:"critical",issue:critical.join("; ")};
 if(result.status==="review"||reasons.length)return {...extra,status:"review",issue:[result.issue,...reasons].filter(Boolean).join("; ")};
 return extra;
}
