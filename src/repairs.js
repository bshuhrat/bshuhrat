// Тема поломок: бот замечает сообщения о поломках, просит оформить заявку во внешней системе
// и уточняет статус в течение 14 дней после сообщения о поломке.
import { isChatAdmin } from "./photofix.js";
import { esc, fmtDt, fullName, localParts, mention, threadOf } from "./utils.js";

// Начала слов и фраз о поломках в пиццерии: «слома» ловит «сломалась», «сломался», «сломали»…
export const DEFAULT_REPAIR_KEYWORDS = [
  // общее
  "слома", "поломк", "неисправ", "не работает", "не работают", "не работал", "перестал",
  "барахлит", "ремонт", "сбой",
  // нагрев и холод: печь, холодильники, морозилки
  "не включа", "не включил", "не выключа", "не греет", "не нагрева", "не разогрева", "плохо греет",
  "не печет", "не пропека", "не охлажда", "плохо охлажда", "не морозит", "не холодит",
  "не держит температур",
  // электрика
  "сгорел", "перегор", "искрит", "коротит", "замыкани", "выбивает", "выбило", "нет света",
  "нет электричеств", "моргает", "мигает",
  // вода и канализация
  "течет", "протека", "протек", "капает", "лужа", "засор", "забился", "забилась", "не сливает",
  "не смывает", "нет воды", "нет горячей воды", "прорвал", "потоп",
  // газ
  "запах газа", "пахнет газом", "утечк",
  // механика и мебель
  "заклинил", "клинит", "не крутит", "не вращает", "гудит", "скрипит", "трещин", "треснул",
  "разбил", "отвалил", "оторвал", "шатается", "не открывает", "не закрывает",
  // оборудование пиццерии
  "печь не", "тестомес не", "холодильник не", "морозилка не", "морозильник не", "вытяжка не",
  "вентиляция не", "кондиционер не", "посудомойка не", "посудомоечная не", "фритюр не",
  "миксер не", "раскатка не", "слайсер не", "весы не",
  // касса и техника
  "касса не", "терминал не", "принтер не", "не печатает", "не пробивает", "нет интернета",
  "интернет не", "вайфай не", "wi-fi не", "зависает", "завис", "глючит",
];

const EXCERPT = 120;
const CHECK_BATCH = 10; // проверок статуса за один запуск планировщика

const norm = (s) => String(s || "").toLowerCase().replace(/ё/g, "е");
const excerpt = (s) => (s.length > EXCERPT ? s.slice(0, EXCERPT) + "…" : s);
const isoAt = (ms) => new Date(ms).toISOString().slice(0, 19) + "Z";
const isoIn = (ms) => isoAt(Date.now() + ms);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const MAX_AGE = 14 * DAY;
const reminderDeadline = (r) => Date.parse(r.created_at) + MAX_AGE;
const nextCheck = (r, hours) => isoAt(Math.min(Date.now() + hours * HOUR, reminderDeadline(r)));

// Последний интервал повторяется, пока заявка на контроле.
function delayHours(ctx, n) {
  const schedule = ctx.cfg.repairScheduleHours.length ? ctx.cfg.repairScheduleHours : [72, 120];
  return schedule[Math.min(n, schedule.length - 1)];
}

export function isRepairTopic(ctx, chatId, threadId) {
  const t = ctx.cfg.repairTopic;
  return Boolean(t) && t.chatId === chatId && t.threadId === threadId;
}

// Ключевое слово, найденное в тексте (начало слова + любое окончание), или null
export function findRepairKeyword(text, keywords) {
  const t = norm(text);
  for (const kw of keywords) {
    const k = norm(kw).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    if (k && new RegExp(`(^|[^\\p{L}\\p{N}_])${k}`, "u").test(t)) return kw;
  }
  return null;
}

export async function repairKeywords(ctx, chatId) {
  const custom = await ctx.db.repairKeywordRows(chatId);
  const off = new Set(custom.filter((r) => !r.enabled).map((r) => r.keyword));
  const added = custom.filter((r) => r.enabled).map((r) => r.keyword);
  return [...new Set([...DEFAULT_REPAIR_KEYWORDS, ...added])].filter((k) => !off.has(k));
}

function messageLink(chatId, threadId, messageId) {
  const chat = String(chatId).replace(/^-100/, "");
  return `https://t.me/c/${chat}/${threadId ? `${threadId}/` : ""}${messageId}`;
}

function age(fromIso, until = Date.now()) {
  const ms = until - Date.parse(fromIso);
  const d = Math.floor(ms / DAY);
  const h = Math.floor((ms % DAY) / HOUR);
  return d ? `${d} дн. ${h} ч` : `${h} ч`;
}

// ---------- тексты и кнопки ----------

const btn = (text, data, style) => ({ text, callback_data: data, ...(style ? { style } : {}) });
const quote = (r) => `«${esc(excerpt(r.text))}» — ${mention(r.user_id, r.user_name)}`;

function firstText(ctx, r) {
  return "🛠 <b>Нужна заявка</b>\n" +
    `Похоже на поломку («${esc(r.keyword)}»).\n` +
    `${mention(r.user_id, r.user_name)}, пожалуйста, <b>оформите заявку</b>.\n\n` +
    `Через ${delayHours(ctx, 0)} ч я уточню, починили ли.`;
}
// «Сделать заявку»: со ссылкой на систему (REPAIR_SYSTEM_URL) или с подсказкой, пока ссылки нет
function firstKeyboard(ctx, id) {
  const url = ctx.cfg.repairSystemUrl;
  const button = url ? { text: "📝 Сделать заявку", url } : btn("📝 Сделать заявку", `rp:${id}:make`);
  return { inline_keyboard: [[{ ...button, style: "primary" }]] };
}

function checkText(r) {
  return `⏰ <b>Какой статус?</b>\n${quote(r)}\nПрошло: ${age(r.created_at)}\n\nПочинили?`;
}
function checkKeyboard(id, cycle, pending = false) {
  const rows = [[btn("✅ Починили", `rp:${id}:fixed`, "success"), btn("❌ Не поломка", `rp:${id}:notbug`)]];
  if (!pending) rows.push([btn("⏳ Ещё не исправили", `rp:${id}:pending:${cycle}`)]);
  return { inline_keyboard: rows };
}

function statusView(ctx, r, onOriginal = false) {
  const pending = r.check_message_id == null;
  const markup = checkKeyboard(r.id, r.checks, pending);
  if (onOriginal) markup.inline_keyboard.unshift(...firstKeyboard(ctx, r.id).inline_keyboard);
  const notice = Date.parse(r.next_check_at) >= reminderDeadline(r)
    ? "Срок контроля истечёт раньше следующего напоминания."
    : `Следующее напоминание — ${fmtDt(r.next_check_at, ctx.cfg.timezone)} или позже в часы уведомлений.`;
  const text = pending ? `⏳ <b>Ещё не исправили</b>\n${quote(r)}\nПрошло: ${age(r.created_at)}\n${notice}` : checkText(r);
  return { text, markup };
}

function fixedText(r, photo) {
  return `✅ <b>Починили</b>\n${quote(r)}\n` +
    `Отметил(а): ${mention(r.closed_by_id, r.closed_by_name)} · была открыта ${age(r.created_at, Date.parse(r.closed_at))}\n\n` +
    (photo ? "📸 Фото после ремонта добавлено." : "📸 По желанию: пришлите фото после ремонта ответом на это сообщение.");
}

const ACTION_QUESTION = { fixed: "<b>починили</b>", notbug: "<b>это не поломка</b>" };
const ACTION_CONFIRM = { fixed: "✅ Да, починили", notbug: "✅ Да, не поломка" };

// Отправка/правка с цветными кнопками; без цвета, если Telegram их не принял
function plain(markup) {
  return {
    inline_keyboard: markup.inline_keyboard.map((row) =>
      row.map(({ text, callback_data, url }) => (url ? { text, url } : { text, callback_data }))),
  };
}
async function sendWithButtons(ctx, chatId, text, opts, markup) {
  return (await ctx.tg.send(chatId, text, { ...opts, markup })) ||
    ctx.tg.send(chatId, text, { ...opts, markup: plain(markup) });
}
async function editWithButtons(ctx, chatId, messageId, text, markup) {
  return (await ctx.tg.edit(chatId, messageId, text, markup)) ||
    ctx.tg.edit(chatId, messageId, text, plain(markup));
}

const checkIds = (r) => [...new Set(JSON.parse(r.check_message_ids || "[]"))].filter(id => id !== r.bot_message_id);

async function retireMessage(ctx, r, id, text) {
  if (id && !(await ctx.tg.del(r.chat_id, id))) await ctx.tg.edit(r.chat_id, id, text);
}

async function cancelTracking(ctx, r) {
  if (!(await ctx.db.closeRepair(r.id, "cancelled", null, null, null))) return;
  for (const id of [r.bot_message_id, ...checkIds(r)]) await retireMessage(ctx, r, id, "Снято с контроля.");
}

// Истечение срока снимает заявку с контроля бота. Статус ремонта во внешней системе неизвестен.
async function expireRepair(ctx, r) {
  if (!(await ctx.db.closeRepair(r.id, "expired", null, null, null))) return;
  const text = `⌛ <b>Истекли 14 дней контроля</b>\n${quote(r)}\nИсправление не подтверждено.`;
  if (r.bot_message_id) await ctx.tg.edit(r.chat_id, r.bot_message_id, text);
  for (const id of checkIds(r)) {
    await retireMessage(ctx, r, id, "Срок контроля истёк. Напоминания завершены.");
  }
}

// ---------- сообщения в теме ----------

// true — сообщение обработано модулем поломок
export async function handleRepairMessage(ctx, msg) {
  const chatId = msg.chat.id;
  const threadId = threadOf(msg);
  if (!isRepairTopic(ctx, chatId, threadId)) return false;

  // Ответы в обсуждении уже известной поломки новую заявку не создают
  if (msg.reply_to_message) {
    const related = await ctx.db.repairByAnyMessage(chatId, msg.reply_to_message.message_id);
    if (related) {
      // Фото «после ремонта» — ответом на сообщение о том, что починили (по желанию)
      if (msg.photo && related.status === "fixed" && related.close_message_id === msg.reply_to_message.message_id) {
        await ctx.db.setRepairPhoto(related.id, msg.photo.at(-1).file_id);
        await ctx.tg.edit(chatId, related.close_message_id, fixedText(related, true));
      }
      return true;
    }
  }

  const text = msg.text || msg.caption || "";
  if (!text) return false;
  const keyword = findRepairKeyword(text, await repairKeywords(ctx, chatId));
  if (!keyword) return false;

  const user = msg.from;
  const id = await ctx.db.createRepair({
    chatId, threadId, messageId: msg.message_id, userId: user.id, userName: fullName(user),
    text, keyword, nextCheckAt: isoIn(delayHours(ctx, 0) * HOUR),
  });
  if (!id) return true; // это сообщение уже зарегистрировано
  const r = await ctx.db.getRepair(id);
  const sent = await sendWithButtons(ctx, chatId, firstText(ctx, r),
    { thread: threadId, replyTo: msg.message_id }, firstKeyboard(ctx, id));
  if (sent) await ctx.db.setRepairBotMessage(id, sent.message_id);
  return true;
}

// Кнопки: rp:<id>:make | pending | fixed | notbug — и подтверждение rp:<id>:<действие>!:<user> / back:<user>
export async function onRepairButton(ctx, call) {
  const [, rawId, action, argument] = call.data.split(":");
  const r = await ctx.db.getRepair(Number(rawId));
  const chatId = call.message.chat.id;
  const messageId = call.message.message_id;
  const name = fullName(call.from);
  if (!r || r.chat_id !== chatId) {
    await ctx.tg.answer(call.id, "Заявка не найдена.", true);
    return;
  }
  if (r.status === "open" && Date.now() >= reminderDeadline(r)) {
    await expireRepair(ctx, r);
    await ctx.tg.answer(call.id, "Истёк 14-дневный срок контроля.", true);
    return;
  }
  if (r.status !== "open") {
    await ctx.tg.answer(call.id, "По этой поломке уже есть ответ.", true);
    await ctx.tg.safe("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
    return;
  }
  if (r.repair_lease_until && Date.parse(r.repair_lease_until) > Date.now()) {
    await ctx.tg.answer(call.id, "Карточка обновляется. Попробуйте ещё раз через минуту.");
    return;
  }
  const onOriginal = messageId === r.bot_message_id;
  if (action === "make") {
    // Кнопки на карточках, отправленных до настройки ссылки, ещё содержат callback.
    if (ctx.cfg.repairSystemUrl) {
      await ctx.tg.safe("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId,
        reply_markup: plain(onOriginal && r.checks && !checkIds(r).length
          ? statusView(ctx, r, true).markup : firstKeyboard(ctx, r.id)) });
      await ctx.tg.answer(call.id, "Нажмите «Сделать заявку», чтобы открыть систему.");
    } else {
      await ctx.tg.answer(call.id, "Ссылка на систему заявок скоро появится здесь. Пока оформите заявку как обычно.", true);
    }
    return;
  }
  const currentId = checkIds(r).at(-1) || (r.checks ? r.bot_message_id : null);
  if (messageId !== currentId) {
    await ctx.tg.answer(call.id, "Эта карточка уже обновлена.");
    return;
  }
  if (action === "pending") {
    const next = nextCheck(r, delayHours(ctx, r.checks));
    // Ранние версии не включали номер напоминания в данные кнопки.
    const cycle = argument ? Number(argument) : r.checks;
    if (!(await ctx.db.postponeRepair(r.id, messageId, next, cycle))) {
      await ctx.tg.answer(call.id, "Это напоминание уже обработано.");
      return;
    }
    const view = statusView(ctx, { ...r, check_message_id: null, next_check_at: next }, onOriginal);
    await editWithButtons(ctx, chatId, messageId, view.text, view.markup);
    await ctx.tg.answer(call.id, "Отмечено. Заявка остаётся на контроле.");
    return;
  }
  // Подтверждение и «Назад» — только тот, кто начал, чтобы никто не перепутал
  if (argument && Number(argument) !== call.from.id) {
    await ctx.tg.answer(call.id, "Подтвердить может только тот, кто нажал кнопку.", true);
    return;
  }

  if (action === "fixed" || action === "notbug") {
    await editWithButtons(ctx, chatId, messageId,
      `${checkText(r)}\n\n❓ ${mention(call.from.id, name)}, подтвердите: ` +
        `«${esc(excerpt(r.text))}» — ${ACTION_QUESTION[action]}?`,
      { inline_keyboard: [[
        btn(ACTION_CONFIRM[action], `rp:${r.id}:${action}!:${call.from.id}`, "success"),
        btn("↩️ Назад", `rp:${r.id}:back:${call.from.id}`),
      ]] });
    await ctx.tg.answer(call.id);
    return;
  }

  if (action === "back") {
    const view = statusView(ctx, r, onOriginal);
    await editWithButtons(ctx, chatId, messageId, view.text, view.markup);
    await ctx.tg.answer(call.id);
    return;
  }

  if (action === "fixed!") {
    // Итог — в первом сообщении бота; к нему же можно прислать фото после ремонта
    if (!(await ctx.db.closeRepair(r.id, "fixed", call.from.id, name, r.bot_message_id))) {
      await ctx.tg.answer(call.id, "По этой поломке уже есть ответ.", true);
      return;
    }
    for (const id of checkIds(r)) await retireMessage(ctx, r, id, "✅ Починили. Напоминания завершены.");
    if (r.bot_message_id) {
      const closed = await ctx.db.getRepair(r.id);
      await ctx.tg.edit(chatId, r.bot_message_id, fixedText(closed, Boolean(closed.photo_file_id)));
    }
    await ctx.tg.answer(call.id, "Отмечено: починили. Спасибо!");
    return;
  }

  if (action === "notbug!") {
    if (!(await ctx.db.closeRepair(r.id, "rejected", call.from.id, name, null))) {
      await ctx.tg.answer(call.id, "По этой поломке уже есть ответ.", true);
      return;
    }
    // Ложное срабатывание — убираем все сообщения бота по ней
    for (const id of new Set([r.bot_message_id, ...checkIds(r), messageId])) {
      await retireMessage(ctx, r, id, "Отмечено: не поломка. Снято с контроля.");
    }
    await ctx.tg.answer(call.id, "Понял, это не поломка.");
  }
}

// ---------- команды в теме поломок ----------

export async function handleRepairCommand(ctx, msg, cmd, args, admin) {
  const chatId = msg.chat.id;
  if (!isRepairTopic(ctx, chatId, threadOf(msg))) return false;
  const tg = ctx.tg;

  if (cmd === "zayavki" || cmd === "repairs") {
    const open = await ctx.db.openRepairs(chatId, isoIn(-MAX_AGE));
    if (!open.length) {
      await tg.reply(msg, "🎉 Незакрытых поломок нет.");
      return true;
    }
    const lines = [`🛠 <b>Незакрытые поломки (${open.length})</b>`];
    for (const r of open) {
      lines.push(`• <a href="${messageLink(chatId, r.thread_id, r.message_id)}">«${esc(excerpt(r.text))}»</a>` +
        ` — ${esc(r.user_name)}, открыта ${age(r.created_at)}`);
    }
    await tg.reply(msg, lines.join("\n").slice(0, 4000));
    return true;
  }

  if (cmd === "kw") {
    const list = await repairKeywords(ctx, chatId);
    await tg.reply(msg, `🔑 <b>Слова, на которые бот реагирует (${list.length})</b>\n` +
      esc(list.join(", ")).slice(0, 3800) +
      (admin ? "\n\nДобавить: <code>/kw_add слово</code>\nУбрать: <code>/kw_del слово</code>" : ""));
    return true;
  }

  // Слова меняют админы бота (ADMIN_IDS) и администраторы группы
  if ((cmd === "kw_add" || cmd === "kw_del") && (admin || await isChatAdmin(ctx, chatId, msg.from.id))) {
    const kw = norm(args).trim();
    if (!kw) {
      await tg.reply(msg, `Использование: <code>/${cmd} не работает</code>`);
      return true;
    }
    await ctx.db.setRepairKeyword(chatId, kw, cmd === "kw_add");
    await tg.reply(msg, cmd === "kw_add"
      ? `✅ Теперь бот реагирует на «${esc(kw)}».`
      : `🗑 Бот больше не реагирует на «${esc(kw)}».`);
    return true;
  }
  return false;
}

// ---------- планировщик: уточнение статуса ----------

// Через 48 ч Telegram уже не позволяет удалить сообщение. До этого срока переносим
// кнопки в исходную карточку: сотрудник может ответить между напоминаниями.
async function foldOldReminders(ctx) {
  const rows = await ctx.db.cleanupDueRepairs(isoIn(-36 * HOUR), isoIn(0), CHECK_BATCH);
  for (const r of rows) {
    const id = checkIds(r).at(-1);
    if (!id || !r.bot_message_id) continue;
    const lease = isoIn(3 * 60_000);
    if (!(await ctx.db.claimRepairCleanup(r.id, id, r.checks, r.next_check_at, lease))) continue;
    if (await ctx.tg.messageGone(r.chat_id, id, statusView(ctx, r).markup) ||
        await ctx.tg.messageGone(r.chat_id, r.bot_message_id, firstKeyboard(ctx, r.id))) {
      await cancelTracking(ctx, r);
      continue;
    }
    const view = statusView(ctx, r, true);
    if (!(await editWithButtons(ctx, r.chat_id, r.bot_message_id, view.text, view.markup))) continue;
    if (await ctx.db.foldRepairReminder(r.id, id, lease)) {
      await retireMessage(ctx, r, id, "Статус можно отметить в исходной карточке заявки.");
    }
  }
}

export async function checkRepairs(ctx) {
  const { photoRemindFrom, photoRemindTo, timezone } = ctx.cfg;
  const cutoff = isoIn(-MAX_AGE);
  for (const r of await ctx.db.overdueRepairs(cutoff, CHECK_BATCH)) await expireRepair(ctx, r);

  await foldOldReminders(ctx);
  const now = localParts(new Date(), timezone).time;
  if (now < photoRemindFrom || now > photoRemindTo) return;

  const firstCutoff = isoIn(-delayHours(ctx, 0) * HOUR);
  for (const r of await ctx.db.dueRepairs(isoIn(0), CHECK_BATCH, cutoff, firstCutoff)) {
    const lease = isoIn(3 * 60_000);
    if (!(await ctx.db.claimRepairReminder(r.id, r.next_check_at, lease))) continue;
    const previous = checkIds(r);
    const last = previous.at(-1);
    const folded = r.bot_message_id && r.checks > 0 && !last;
    const anchorMarkup = folded ? statusView(ctx, r, true).markup : firstKeyboard(ctx, r.id);
    let gone = r.bot_message_id && await ctx.tg.messageGone(r.chat_id, r.bot_message_id, anchorMarkup);
    for (const id of previous) {
      if (await ctx.tg.messageGone(r.chat_id, id)) gone = true;
    }
    if (gone) {
      await cancelTracking(ctx, r);
      continue;
    }
    if (Date.now() >= reminderDeadline(r)) {
      await expireRepair(ctx, r);
      continue;
    }

    // Если пропустили окно удаления, обновляем последнее напоминание на месте.
    const reuse = Boolean(last && (!r.check_sent_at || Date.now() - Date.parse(r.check_sent_at) >= 48 * HOUR));
    const text = checkText(r);
    const markup = checkKeyboard(r.id, r.checks + 1);
    let currentId;
    if (reuse) {
      if (await editWithButtons(ctx, r.chat_id, last, text, markup)) currentId = last;
    } else {
      const sent = await sendWithButtons(ctx, r.chat_id, text, { thread: r.thread_id, replyTo: r.message_id }, markup);
      currentId = sent?.message_id;
    }
    if (!currentId) continue;

    if (!(await ctx.db.finishRepairReminder(r.id, lease, currentId, nextCheck(r, delayHours(ctx, r.checks + 1)), reuse))) {
      if (!reuse) await ctx.tg.del(r.chat_id, currentId);
      continue;
    }
    for (const id of previous) {
      if (id !== currentId) await retireMessage(ctx, r, id, "Напоминание обновлено.");
    }
    if (folded) {
      await editWithButtons(ctx, r.chat_id, r.bot_message_id, `🛠 <b>Заявка на контроле</b>\n${quote(r)}`,
        firstKeyboard(ctx, r.id));
    }
  }
}

// ---------- закреп с подсказкой в теме поломок ----------

const HELP_TEXT = `📌 <b>Тема «Заявки» — как работает бот</b>

🛠 Напишите о поломке — бот попросит оформить заявку и потом уточнит, починили ли.

/zayavki — незакрытые поломки
/kw — слова, на которые реагирует бот

👮 Для админов:
/kw_add <i>слово</i> — добавить слово
/kw_del <i>слово</i> — убрать слово`;

// Один раз публикует и закрепляет в теме подсказку с командами (закреп виден при открытии темы)
export async function ensureRepairHelp(ctx) {
  const t = ctx.cfg.repairTopic;
  if (!t) return;
  const key = `repair_help:${t.chatId}:${t.threadId}`;
  if (await ctx.db.getSetting(key)) return;
  const sent = await ctx.tg.send(t.chatId, HELP_TEXT, { thread: t.threadId });
  if (!sent) return; // попробуем на следующем запуске
  await ctx.db.setSetting(key, String(sent.message_id));
  await ctx.tg.safe("pinChatMessage", { chat_id: t.chatId, message_id: sent.message_id, disable_notification: true });
}
