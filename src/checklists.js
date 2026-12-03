// Чек-листы: шаблоны для темы, ежедневная публикация, заполнение по одному пункту
// («В норме» / «Нарушение», замеры фото или числом), правка пунктов админом и напоминание после срока.
import { ensureDefaultChecklist } from "./default-checklist.js";
import { isChatAdmin } from "./photofix.js";
import { isLabelItem, activeLabelSession, startLabelSession, cancelLabelSession, retakeLabelSession, finishLabelSession } from "./labels.js";
import { esc, fmtDt, fullName, localParts, mention, nowIso, parseDeadline, splitArgs, threadOf } from "./utils.js";

const BATCH = 10;
const MAX_ITEMS = 60;
const MAX_ITEM_LENGTH = 350;
const MAX_TOTAL_ITEMS_LENGTH = 10_000;
const MIN_DUE_MINUTES = 5;
const MAX_DUE_MINUTES = 240;

const KINDS = {
  opening: { emoji: "☀️", title: "открытия", accusative: "открытие" },
  closing: { emoji: "🌙", title: "закрытия", accusative: "закрытие" },
};
const KIND_ALIASES = {
  открытие: "opening", открытия: "opening", opening: "opening", open: "opening",
  закрытие: "closing", закрытия: "closing", closing: "closing", close: "closing",
};

const kindOf = (value) => KIND_ALIASES[String(value || "").toLowerCase()] || null;
const itemsOf = (row) => JSON.parse(row.items || "[]");
const itemText = (item) => typeof item === "string" ? item : String(item?.text || "");
const itemSection = (item) => typeof item === "object" && item ? String(item.section || "") : "";
const checksMap = (checks) => new Map(checks.map((c) => [c.item_index, c]));
const shortName = (name) => String(name || "Участник").length > 24 ?
  `${String(name).slice(0, 23)}…` : String(name || "Участник");
const isoNow = () => nowIso();
const titleOf = (row) => row.title || `Чек-лист ${KINDS[row.kind]?.title || "смены"}`;

function localAt(date, time, timezone) {
  const [y, m, d] = date.split("-");
  return parseDeadline(`${d}.${m}.${y} ${time}`, timezone);
}

function validTime(value) {
  const m = String(value || "").match(/^(\d{1,2}):(\d{2})$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

function parseItems(raw) {
  const items = String(raw || "").split(/[;\n]+/).map((s) => s.trim()).filter(Boolean);
  if (!items.length) return { error: "Добавьте хотя бы один пункт после символа <code>|</code>." };
  if (items.length > MAX_ITEMS) return { error: `В одном чек-листе может быть не больше ${MAX_ITEMS} пунктов.` };
  if (items.some((s) => s.length > MAX_ITEM_LENGTH)) {
    return { error: `Каждый пункт должен быть короче ${MAX_ITEM_LENGTH + 1} символов.` };
  }
  if (items.reduce((sum, s) => sum + s.length, 0) > MAX_TOTAL_ITEMS_LENGTH) {
    return { error: "Слишком длинный чек-лист: сократите общий текст пунктов до 10000 символов." };
  }
  return { items };
}

const btn = (text, data, style) => ({ text, callback_data: data, ...(style ? { style } : {}) });

// ---------- пункт: текст, важность, нужен ли замер ----------

// «… (D3)» — важность; «Напиши в комментарии показания и сфотографируй» — нужен замер (бот попросит сам)
export function parseItem(item) {
  let text = itemText(item).trim();
  let level = typeof item === "object" && item ? Number(item.level) || 0 : 0;
  const code = text.match(/\s*\(D([123])\)\s*$/i);
  if (code) {
    level = level || Number(code[1]);
    text = text.slice(0, code.index).trim();
  }
  let measure = typeof item === "object" && item ? Boolean(item.measure) : false;
  if (/напиши в комментарии показани|сфотографируй|приложи фото/i.test(text)) measure = true;
  text = text
    .replace(/\.?\s*Приложи фото[^.]*\.?/gi, ".")
    .replace(/\.?\s*Напиши в комментарии показания и сфотографируй\.?/gi, "")
    .replace(/\.\s*\./g, ".")
    .replace(/\s*\.\s*$/, "")
    .trim();
  return { section: itemSection(item), text, level, measure };
}

const LEVEL_ICON = { 3: "🔴 ", 2: "🟠 " };
const labelOf = (p) => `${LEVEL_ICON[p.level] || ""}${p.measure ? "🌡 " : ""}`;
const shortOf = (text, n = 70) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

// Ответ по пункту: ok — в норме, fail — нарушение (старые отметки без результата считаются «в норме»)
const resultOf = (check) => check ? (check.result || "ok") : null;
const timeOf = (iso, tz) => (iso ? localParts(new Date(iso), tz).time : "");
const dayOf = (run) => run.local_date.split("-").reverse().slice(0, 2).join(".");

function progressBar(done, total) {
  const filled = total ? Math.round((10 * done) / total) : 0;
  return "▓".repeat(filled) + "░".repeat(10 - filled);
}

// Следующий пункт без ответа после index (по кругу); -1 — ответили на все
function nextUnanswered(run, checked, index) {
  const total = itemsOf(run).length;
  for (let step = 1; step <= total; step++) {
    const i = (index + step) % total;
    if (!checked.has(i)) return i;
  }
  return -1;
}

function sectionsOf(run, checked) {
  const list = [];
  itemsOf(run).forEach((item, index) => {
    const name = itemSection(item) || "Пункты";
    let s = list.find((x) => x.name === name);
    if (!s) list.push(s = { name, first: index, total: 0, done: 0, fails: 0, firstOpen: -1 });
    s.total++;
    const r = resultOf(checked.get(index));
    if (r) s.done++;
    if (r === "fail") s.fails++;
    if (!r && s.firstOpen < 0) s.firstOpen = index;
  });
  return list;
}

// ---------- сообщение чек-листа ----------

function headerLines(ctx, run, checks) {
  const meta = KINDS[run.kind] || { emoji: "📋" };
  const total = itemsOf(run).length;
  const fails = checks.filter((c) => resultOf(c) === "fail").length;
  return [
    `${meta.emoji} <b>${esc(titleOf(run))}</b> · ${dayOf(run)}`,
    `${progressBar(checks.length, total)} <b>${checks.length} из ${total}</b> · до ${timeOf(run.due_at, ctx.cfg.timezone)}` +
      (fails ? ` · ❌ ${fails}` : ""),
  ];
}

function summaryLines(ctx, run, checks) {
  const tz = ctx.cfg.timezone;
  const items = itemsOf(run);
  const lines = [];
  const fails = checks.filter((c) => resultOf(c) === "fail");
  const labelChecks = checks.filter(c => isLabelItem(run, parseItem(items[c.item_index])) && /^(?:Маркировка|ИИ):/.test(c.note||""));
  const measures = checks.filter((c) => (c.note || c.photo_file_id) && resultOf(c) === "ok" && !labelChecks.includes(c));
  lines.push("", `✅ В норме: <b>${checks.length - fails.length}</b> · ❌ Нарушений: <b>${fails.length}</b>`);
  if (fails.length) {
    lines.push("", "<b>❌ Нарушения:</b>");
    for (const c of fails) {
      const p = parseItem(items[c.item_index]);
      lines.push(`• ${c.item_index + 1}. ${esc(shortOf(p.text))}` +
        (c.note ? ` — «${esc(shortOf(c.note, 120))}»` : "") + (c.photo_file_id ? " 📸" : ""));
    }
  }
  if (labelChecks.length) {
    lines.push("", "<b>🏷 Проверка маркировок:</b>");
    for (const c of labelChecks) lines.push(`• ${c.item_index + 1}. ${esc(shortOf(c.note, 160))}`);
  }
  if (measures.length) {
    lines.push("", "<b>🌡 Замеры:</b>");
    for (const c of measures) {
      const p = parseItem(items[c.item_index]);
      lines.push(`• ${c.item_index + 1}. ${esc(shortOf(p.text, 50))}: ${esc(shortOf(c.note || "фото", 60))}` +
        (c.photo_file_id ? " 📸" : ""));
    }
  }
  if (run.completed_by_name) {
    lines.push("", `🎉 Завершил(а): ${mention(run.completed_by_id, shortName(run.completed_by_name))} · ` +
      `${timeOf(run.completed_at, tz)}`);
  }
  return lines;
}

// view: "item" — текущий пункт, "sections" — список разделов
function runText(ctx, run, checks, view = "item") {
  const lines = headerLines(ctx, run, checks);
  const checked = checksMap(checks);
  if (run.status === "done") return [...lines, ...summaryLines(ctx, run, checks)].join("\n").slice(0, 4000);
  if (run.status === "cancelled") return [...lines, "", "🚫 <b>Чек-лист отменён.</b>"].join("\n");

  if (view === "sections") {
    lines.push("", "📋 <b>Разделы</b> — выберите, куда перейти:");
    for (const s of sectionsOf(run, checked)) {
      lines.push(`${s.done === s.total ? "✅" : "▫️"} ${esc(s.name)} — ${s.done}/${s.total}` +
        (s.fails ? ` · ❌ ${s.fails}` : ""));
    }
    lines.push("", "<i>🔴 критично · 🟠 важно · 🌡 нужен замер</i>");
    return lines.join("\n");
  }

  const items = itemsOf(run);
  const index = Math.min(Math.max(run.cursor || 0, 0), items.length - 1);
  const p = parseItem(items[index]);
  const section = sectionsOf(run, checked).find((s) => s.name === (p.section || "Пункты"));
  lines.push("");
  if (section) lines.push(`📌 <b>${esc(section.name)}</b> · пункт ${index - section.first + 1} из ${section.total}`);
  lines.push(`${labelOf(p)}<b>${index + 1}.</b> ${esc(p.text)}`);
  if (isLabelItem(run, p)) lines.push("<i>🏷 Проверьте все продукты зоны вручную или отправьте фото маркировок на проверку.</i>");
  else if (p.measure) lines.push("<i>🌡 Нужен замер: нажмите «Внести показание» и пришлите фото или число.</i>");
  const check = checked.get(index);
  if (check) {
    const tz = ctx.cfg.timezone;
    lines.push("", (resultOf(check) === "fail" ? "❌ Нарушение" : "✅ В норме") +
      ` — ${mention(check.user_id, shortName(check.user_name))}, ${timeOf(check.checked_at, tz)}` +
      (check.note ? `: «${esc(shortOf(check.note, 120))}»` : "") + (check.photo_file_id ? " 📸" : ""));
  }
  return lines.join("\n");
}

function keyboard(run, checks, view = "item") {
  if (run.status !== "open") return { inline_keyboard: [] };
  const id = run.id;
  if (view === "sections") {
    const rows = sectionsOf(run, checksMap(checks)).map((s) => [btn(
      `${s.done === s.total ? "✅" : "▫️"} ${shortOf(s.name, 30)} · ${s.done}/${s.total}`,
      `cl:${id}:go:${s.firstOpen >= 0 ? s.firstOpen : s.first}`,
    )]);
    rows.push([btn("↩️ К текущему пункту", `cl:${id}:go:${run.cursor || 0}`)]);
    return { inline_keyboard: rows };
  }
  const index = run.cursor || 0;
  const p = parseItem(itemsOf(run)[index]);
  const total = itemsOf(run).length;
  return {
    inline_keyboard: [
      isLabelItem(run, p)
        ? [btn("✅ Всё в норме", `cl:${id}:ok:${index}`, "success"), btn("❌ Нарушение", `cl:${id}:no:${index}`, "danger")]
        : p.measure
          ? [btn("🌡 Внести показание", `cl:${id}:ms:${index}`, "success"), btn("❌ Не в норме", `cl:${id}:no:${index}`, "danger")]
          : [btn("✅ В норме", `cl:${id}:ok:${index}`, "success"), btn("❌ Нарушение", `cl:${id}:no:${index}`, "danger")],
      ...(isLabelItem(run, p) ? [[btn("📸 Проверить маркировку", `cl:${id}:la:${index}`)]] : []),
      [
        btn("◀️ Назад", `cl:${id}:go:${(index - 1 + total) % total}`),
        btn("📋 Разделы", `cl:${id}:sec`),
        btn("Дальше ▶️", `cl:${id}:go:${(index + 1) % total}`),
      ],
      [btn("✏️ Исправить пункт", `cl:${id}:ed:${index}`)],
    ],
  };
}

function plain(markup) {
  return {
    inline_keyboard: markup.inline_keyboard.map((row) =>
      row.map(({ text, callback_data }) => ({ text, callback_data }))),
  };
}

async function sendWithButtons(ctx, chatId, text, opts, markup) {
  return (await ctx.tg.send(chatId, text, { ...opts, markup })) ||
    ctx.tg.send(chatId, text, { ...opts, markup: plain(markup) });
}

async function render(ctx, run, view = "item") {
  const checks = await ctx.db.checklistChecks(run.id);
  const text = runText(ctx, run, checks, view);
  const markup = keyboard(run, checks, view);
  return (await ctx.tg.edit(run.chat_id, run.message_id, text, markup)) ||
    ctx.tg.edit(run.chat_id, run.message_id, text, plain(markup));
}

// Все пункты отвечены — закрываем чек-лист
async function completeIfDone(ctx, run, user) {
  const checks = await ctx.db.checklistChecks(run.id);
  if (checks.length < itemsOf(run).length) return false;
  if (await ctx.db.one("SELECT id FROM label_sessions WHERE run_id=? AND status IN ('active','finalizing') LIMIT 1",run.id)) return false;
  if (!(await ctx.db.completeChecklistRun(run.id, user.id, fullName(user)))) return false;
  if (run.reminder_message_id) await ctx.tg.del(run.chat_id, run.reminder_message_id);
  await render(ctx, await ctx.db.getChecklistRun(run.id));
  return true;
}

// Запрос ответа на сообщение (замер, комментарий к нарушению, новый текст пункта)
async function askReply(ctx, run, call, index, kind, text) {
  const sent = await ctx.tg.send(run.chat_id, text, {
    thread: run.thread_id,
    replyTo: run.message_id,
    markup: { force_reply: true, selective: true, input_field_placeholder: kind === "edit" ? "Новый текст пункта" : "Фото или текст" },
  });
  if (sent) {
    await ctx.db.addChecklistPrompt({
      chatId: run.chat_id, messageId: sent.message_id, runId: run.id, itemIndex: index, kind, userId: call.from.id,
    });
  }
  return sent;
}

async function publishRun(ctx, run) {
  const sent = await sendWithButtons(ctx, run.chat_id, runText(ctx, run, []),
    { thread: run.thread_id }, keyboard(run, []));
  if (sent) await ctx.db.setChecklistRunMessage(run.id, sent.message_id);
  return sent;
}

// Создаёт запуск на сегодня. Планировщик и ручной запуск используют один путь,
// а уникальный индекс не даёт опубликовать один шаблон дважды в тот же день.
async function startRun(ctx, template, scheduled) {
  const localDate = localParts(new Date(), ctx.cfg.timezone).date;
  // Отменённый вручную или удалением сообщения запуск не возрождаем в тот же день.
  if (scheduled && await ctx.db.checklistAnyRunForDate(template.id, localDate)) {
    return { run: null, created: false };
  }
  const existing = await ctx.db.checklistRunForDate(template.id, localDate);
  if (existing) return { run: existing, created: false };
  const start = scheduled ? localAt(localDate, template.start_time, ctx.cfg.timezone) : isoNow();
  const dueAt = new Date(Date.parse(start) + template.due_minutes * 60_000).toISOString().slice(0, 19) + "Z";
  const id = await ctx.db.createChecklistRun(template, localDate, dueAt);
  if (!id) return { run: await ctx.db.checklistRunForDate(template.id, localDate), created: false };
  const run = await ctx.db.getChecklistRun(id);
  await publishRun(ctx, run);
  return { run: await ctx.db.getChecklistRun(id), created: true };
}

function usage() {
  return "Настройка чек-листа:\n" +
    "<code>/checklist_set открытие 09:00 45 | Проверить оборудование; Подготовить зал</code>\n" +
    "<code>/checklist_set закрытие 22:00 30 | Помыть поверхности; Выключить оборудование</code>\n\n" +
    "Время — ежедневная публикация, следующее число — срок в минутах (5–240). " +
    `До ${MAX_ITEMS} пунктов, разделитель — <code>;</code> или новая строка.`;
}

async function showStatus(ctx, msg) {
  const templates = await ctx.db.checklistTemplates(msg.chat.id, threadOf(msg));
  if (!templates.length) {
    await ctx.tg.reply(msg, "В этой теме чек-листы ещё не настроены.\n\n" + usage());
    return;
  }
  const today = localParts(new Date(), ctx.cfg.timezone).date;
  const lines = ["📋 <b>Чек-листы этой темы</b>"];
  for (const template of templates) {
    const run = await ctx.db.checklistRunForDate(template.id, today);
    const items = itemsOf(template);
    let state = "сегодня ещё не публиковался";
    if (run) {
      const checks = await ctx.db.checklistChecks(run.id);
      state = run.status === "open" ? `выполнено ${checks.length} из ${items.length}` :
        run.status === "done" ? "✅ выполнен" : "отменён";
    }
    lines.push(`\n<b>${esc(titleOf(template))}</b> — ${state}`);
    lines.push(`Публикация: ${template.start_time} · срок ${template.due_minutes} мин. · ` +
      (template.enabled ? "расписание включено" : "расписание выключено"));
    const sections = [...new Set(items.map(itemSection).filter(Boolean))];
    if (sections.length) lines.push(`Разделы: ${esc(sections.join(" · "))}`);
    items.slice(0, 5).forEach((item, i) => {
      const text = itemText(item);
      lines.push(`${i + 1}. ${esc(text.length > 100 ? `${text.slice(0, 99)}…` : text)}`);
    });
    if (items.length > 5) lines.push(`… и ещё ${items.length - 5} пункт(ов).`);
  }
  await ctx.tg.reply(msg, lines.join("\n").slice(0, 4000));
}

// Команды участников и администраторов. Настройкой могут управлять ADMIN_IDS и админы группы.
export async function handleChecklistCommand(ctx, msg, cmd, args, admin) {
  if (cmd === "checklists" || cmd === "checklist_status") {
    await showStatus(ctx, msg);
    return true;
  }
  const known = ["checklist", "checklist_set", "checklist_cancel", "checklist_off", "checklist_on", "punkt_add"];
  if (!known.includes(cmd)) return false;
  if (!(admin || await isChatAdmin(ctx, msg.chat.id, msg.from.id))) {
    await ctx.tg.reply(msg, "Настраивать и запускать чек-листы могут только администраторы.");
    return true;
  }

  const chatId = msg.chat.id;
  const threadId = threadOf(msg);

  // /punkt_add Раздел | текст — добавить пункт в конец раздела (со следующего обхода)
  if (cmd === "punkt_add") {
    const [section, text] = splitArgs(args, 2);
    const templates = await ctx.db.checklistTemplates(chatId, threadId);
    const template = templates.find((t) => t.kind === "opening") || templates[0];
    if (!template || !section || !text) {
      await ctx.tg.reply(msg, "Использование: <code>/punkt_add Зона кассы | Кофемашина чистая (D1)</code>" +
        (template ? "" : "\nВ этой теме ещё нет чек-листа."));
      return true;
    }
    const items = itemsOf(template);
    const p = parseItem({ section, text });
    const item = { section, text: p.text, level: p.level, measure: p.measure };
    let at = items.length;
    for (let i = items.length - 1; i >= 0; i--) {
      if (itemSection(items[i]).toLowerCase() === section.toLowerCase()) {
        at = i + 1;
        item.section = itemSection(items[i]);
        break;
      }
    }
    items.splice(at, 0, item);
    await ctx.db.setChecklistTemplateItems(template.id, items);
    await ctx.tg.reply(msg, `✅ Пункт добавлен в раздел «${esc(item.section)}» (№${at + 1}) — со следующего обхода.`);
    return true;
  }

  if (cmd === "checklist_set") {
    const [head, rawItems] = splitArgs(args, 2);
    const match = head.match(/^(\S+)\s+(\S+)(?:\s+(\d+))?$/);
    const kind = match ? kindOf(match[1]) : null;
    const startTime = match ? validTime(match[2]) : null;
    const dueMinutes = match?.[3] ? Number(match[3]) : 45;
    if (!kind || !startTime || dueMinutes < MIN_DUE_MINUTES || dueMinutes > MAX_DUE_MINUTES) {
      await ctx.tg.reply(msg, usage());
      return true;
    }
    const parsed = parseItems(rawItems);
    if (parsed.error) {
      await ctx.tg.reply(msg, parsed.error + "\n\n" + usage());
      return true;
    }
    await ctx.db.upsertChecklistTemplate({
      chatId, threadId, kind, items: parsed.items, startTime, dueMinutes,
    });
    await ctx.tg.reply(msg,
      `✅ Чек-лист ${KINDS[kind].title} сохранён: ${parsed.items.length} пункт(ов).\n` +
      `Ежедневно в <b>${startTime}</b>, срок — <b>${dueMinutes} мин.</b>\n` +
      `Запустить сейчас: <code>/checklist ${KINDS[kind].accusative}</code>`);
    return true;
  }

  const kind = kindOf(args);
  if (!kind) {
    await ctx.tg.reply(msg, `Укажите «открытие» или «закрытие», например: <code>/${cmd} открытие</code>`);
    return true;
  }
  const template = await ctx.db.checklistTemplate(chatId, threadId, kind);
  if (!template) {
    await ctx.tg.reply(msg, `Чек-лист ${KINDS[kind].title} в этой теме ещё не настроен.\n\n` + usage());
    return true;
  }

  if (cmd === "checklist_off" || cmd === "checklist_on") {
    const enabled = cmd === "checklist_on";
    await ctx.db.setChecklistTemplateEnabled(template.id, enabled);
    await ctx.tg.reply(msg, enabled
      ? `✅ Автоматическая публикация чек-листа ${KINDS[kind].title} включена (${template.start_time}).`
      : `⏸ Автоматическая публикация чек-листа ${KINDS[kind].title} выключена. Уже опубликованный чек-лист остаётся активным.`);
    return true;
  }

  if (cmd === "checklist_cancel") {
    const run = await ctx.db.openChecklistRun(template.id);
    if (!run) {
      await ctx.tg.reply(msg, `Сейчас нет активного чек-листа ${KINDS[kind].title}.`);
      return true;
    }
    await ctx.db.cancelChecklistRun(run.id);
    if (run.message_id) await render(ctx, { ...run, status: "cancelled" });
    await ctx.tg.reply(msg, `🚫 Чек-лист ${KINDS[kind].title} отменён. Теперь его можно запустить заново.`);
    return true;
  }

  const { run, created } = await startRun(ctx, template, false);
  if (created) {
    await ctx.tg.reply(msg, run.message_id
      ? `✅ ${esc(titleOf(template))} опубликован.`
      : "Не удалось опубликовать чек-лист — проверьте права бота.");
  } else if (run.status === "done") {
    await ctx.tg.reply(msg, `${esc(titleOf(template))} сегодня уже выполнен.`);
  } else {
    await ctx.tg.reply(msg, `${esc(titleOf(template))} уже опубликован — отмечайте пункты в его сообщении.`);
  }
  return true;
}

// Кнопки: cl:<run>:ok|no|ms|go|ed:<пункт>, cl:<run>:sec.
// Кнопки прежней версии (cl:<run>:<пункт>, cl:<run>:i:…, cl:<run>:p:…) просто открывают текущий пункт.
export async function onChecklistButton(ctx, call) {
  const [, rawRun, action, rawIndex] = call.data.split(":");
  let run = await ctx.db.getChecklistRun(Number(rawRun));
  if (!run || run.chat_id !== call.message.chat.id) {
    await ctx.tg.answer(call.id, "Чек-лист не найден.", true);
    return;
  }
  if (run.status !== "open") {
    await ctx.tg.answer(call.id, run.status === "done" ? "Чек-лист уже выполнен." : "Чек-лист отменён.", true);
    return;
  }
  const items = itemsOf(run);
  const index = Number(rawIndex);
  const validIndex = Number.isInteger(index) && index >= 0 && index < items.length;
  const p = validIndex ? parseItem(items[index]) : null;

  if(run.kind==="label_standalone") {
    if(!validIndex || !["lf","lc","lx"].includes(action) || !isLabelItem(run,p)) {await ctx.tg.answer(call.id,"Действие недоступно.",true);return;}
    if(action==="lc") await retakeLabelSession(ctx,run,index,p,call);
    else if(action==="lx") await cancelLabelSession(ctx,run,index,call);
    else await finishLabelSession(ctx,run,index,p,call);
    return;
  }
  if (action === "sec") {
    await render(ctx, run, "sections");
    await ctx.tg.answer(call.id);
    return;
  }
  if (!validIndex) {
    await render(ctx, run);
    await ctx.tg.answer(call.id);
    return;
  }

  if (action === "go") {
    await ctx.db.setChecklistCursor(run.id, index);
    await render(ctx, { ...run, cursor: index });
    await ctx.tg.answer(call.id);
    return;
  }

  if (["la", "lf", "lc", "lx"].includes(action)) {
    if (!isLabelItem(run, p)) {
      await ctx.tg.answer(call.id, "Это не пункт маркировки.", true);
      return;
    }
    if (action === "la") { await startLabelSession(ctx, run, index, p, call); return; }
    if (action === "lc") { await retakeLabelSession(ctx, run, index, p, call); return; }
    if (action === "lx") { await cancelLabelSession(ctx, run, index, call); return; }
    if (!(await finishLabelSession(ctx, run, index, p, call))) return;
    const next = nextUnanswered(run, checksMap(await ctx.db.checklistChecks(run.id)), index);
    if (next >= 0) await ctx.db.setChecklistCursor(run.id, next);
    run = await ctx.db.getChecklistRun(run.id);
    if (!(await completeIfDone(ctx, run, call.from))) await render(ctx, run);
    return;
  }
  if (isLabelItem(run, p) && ["ok", "no", "ms", "ed"].includes(action)) {
    if (await activeLabelSession(ctx, run.id, index)) {
      await ctx.tg.answer(call.id, "Сначала завершите или отмените проверку по фото.", true);
      return;
    }
    if (action === "ok") {
      const current = (await ctx.db.checklistChecks(run.id)).find(c => c.item_index === index);
      if (current?.result === "fail" && /^(?:Маркировка|ИИ):/.test(current.note||"")) {
        await ctx.tg.answer(call.id, "Проведите повторную проверку маркировок после исправления.", true);
        return;
      }
    }
  }

  if (action === "ok" || action === "no") {
    await ctx.db.setChecklistAnswer(run.id, index, call.from.id, fullName(call.from), action === "ok" ? "ok" : "fail");
    const checked = checksMap(await ctx.db.checklistChecks(run.id));
    const next = nextUnanswered(run, checked, index);
    if (next >= 0) await ctx.db.setChecklistCursor(run.id, next);
    run = await ctx.db.getChecklistRun(run.id);
    if (action === "no") {
      await askReply(ctx, run, call, index, "fail",
        `❌ <b>${index + 1}.</b> ${esc(shortOf(p.text))}\n${mention(call.from.id, fullName(call.from))}, ` +
        "что не так? Пришлите комментарий или фото ответом на это сообщение (по желанию).");
    }
    if (!(await completeIfDone(ctx, run, call.from))) await render(ctx, run);
    await ctx.tg.answer(call.id, action === "ok" ? "✅ В норме" : "❌ Отмечено нарушение");
    return;
  }

  if (action === "ms") {
    await askReply(ctx, run, call, index, "measure",
      `🌡 <b>${index + 1}.</b> ${esc(p.text)}\n${mention(call.from.id, fullName(call.from))}, ` +
      "пришлите фото термометра и/или показание ответом на это сообщение.");
    await ctx.tg.answer(call.id, "Пришлите фото или показание ответом на сообщение бота.");
    return;
  }

  if (action === "ed") {
    if (!(await isChatAdmin(ctx, run.chat_id, call.from.id))) {
      await ctx.tg.answer(call.id, "Исправлять пункты могут только администраторы.", true);
      return;
    }
    await askReply(ctx, run, call, index, "edit",
      `✏️ <b>Пункт ${index + 1}</b> сейчас:\n«${esc(p.text)}»\n\n` +
      "Пришлите новый текст ответом на это сообщение. Важность можно указать в конце: (D3) — 🔴, (D2) — 🟠.\n" +
      "Чтобы убрать пункт, ответьте словом <code>удалить</code>.");
    await ctx.tg.answer(call.id);
  }
}

// Ответы на запросы бота: показание, комментарий к нарушению, новый текст пункта. true — обработано
export async function handleChecklistReply(ctx, msg) {
  if (!msg.reply_to_message) return false;
  const prompt = await ctx.db.checklistPrompt(msg.chat.id, msg.reply_to_message.message_id);
  if (!prompt) return false;
  let run = await ctx.db.getChecklistRun(prompt.run_id);
  if (!run) return false;
  const note = (msg.text || msg.caption || "").trim();
  const photo = msg.photo?.length ? msg.photo.at(-1).file_id : null;
  const index = prompt.item_index;

  if (prompt.kind === "edit") {
    if (!(await isChatAdmin(ctx, msg.chat.id, msg.from.id))) return true;
    if (!note) return true;
    const result = await editTemplateItem(ctx, run, index, note);
    await ctx.db.deleteChecklistPrompt(msg.chat.id, prompt.message_id);
    await ctx.tg.del(msg.chat.id, prompt.message_id);
    await ctx.tg.del(msg.chat.id, msg.message_id);
    if (result === "deleted") {
      await ctx.tg.reply(msg, `🗑 Пункт ${index + 1} убран из чек-листа — изменения со следующего обхода.`);
    } else if (run.status === "open") {
      await render(ctx, await ctx.db.getChecklistRun(run.id));
    }
    return true;
  }

  if (!note && !photo) {
    await ctx.tg.reply(msg, "Пришлите фото или текст ответом на сообщение бота.");
    return true;
  }
  if (prompt.kind === "measure") {
    await ctx.db.setChecklistAnswer(run.id, index, msg.from.id, fullName(msg.from), "ok");
  }
  await ctx.db.setChecklistNote(run.id, index, note || null, photo);
  await ctx.db.deleteChecklistPrompt(msg.chat.id, prompt.message_id);
  await ctx.tg.del(msg.chat.id, prompt.message_id);

  run = await ctx.db.getChecklistRun(run.id);
  if (run.status === "open") {
    // Замер на текущем пункте — переходим к следующему
    if (prompt.kind === "measure" && (run.cursor || 0) === index) {
      const next = nextUnanswered(run, checksMap(await ctx.db.checklistChecks(run.id)), index);
      if (next >= 0) await ctx.db.setChecklistCursor(run.id, next);
      run = await ctx.db.getChecklistRun(run.id);
    }
    if (!(await completeIfDone(ctx, run, msg.from))) await render(ctx, run);
  } else {
    await render(ctx, run);
  }
  return true;
}

// Правка пункта в шаблоне (и в сегодняшнем чек-листе, если просто новый текст)
async function editTemplateItem(ctx, run, index, newText) {
  const template = await ctx.db.getChecklistTemplateById(run.template_id);
  const runItems = itemsOf(run);
  const old = runItems[index];
  if (!template) return "missing";
  const tplItems = itemsOf(template);
  let tplIndex = tplItems.findIndex((it) => itemText(it) === itemText(old));
  if (tplIndex < 0) tplIndex = index < tplItems.length ? index : -1;

  if (/^удалить$/i.test(newText.trim())) {
    if (tplIndex >= 0) tplItems.splice(tplIndex, 1);
    await ctx.db.setChecklistTemplateItems(template.id, tplItems);
    return "deleted";
  }
  const prev = parseItem(old);
  const next = parseItem({ section: prev.section, text: newText });
  const item = { section: prev.section, text: next.text, level: next.level || prev.level, measure: next.measure || prev.measure };
  if (tplIndex >= 0) tplItems[tplIndex] = item;
  await ctx.db.setChecklistTemplateItems(template.id, tplItems);
  if (run.status === "open") {
    runItems[index] = item;
    await ctx.db.setChecklistRunItems(run.id, runItems);
  }
  return "edited";
}

// Планировщик: публикация по местному времени и одно напоминание после срока.
export async function checkChecklists(ctx) {
  await ensureDefaultChecklist(ctx);
  const local = localParts(new Date(), ctx.cfg.timezone);
  for (const template of await ctx.db.enabledChecklistTemplates()) {
    if (local.time >= template.start_time) await startRun(ctx, template, true);
  }

  for (const run of await ctx.db.dueChecklistRuns(isoNow(), BATCH)) {
    const checks = await ctx.db.checklistChecks(run.id);
    if (run.message_id && await ctx.tg.messageGone(run.chat_id, run.message_id, keyboard(run, checks))) {
      await ctx.db.cancelChecklistRun(run.id);
      continue;
    }
    const checked = checksMap(checks);
    const missing = itemsOf(run).map((item, index) => ({ item, index }))
      .filter(({ index }) => !checked.has(index));
    const lines = [
      `⏰ <b>Срок: ${esc(titleOf(run))}</b>`,
      `Выполнено ${checks.length} из ${itemsOf(run).length}.`,
      "",
      "<b>Осталось:</b>",
      ...missing.slice(0, 5).map(({ item, index }) => `▫️ ${index + 1}. ${esc(shortOf(parseItem(item).text))}`),
    ];
    if (missing.length > 5) lines.push(`… и ещё ${missing.length - 5}. Продолжите в сообщении чек-листа.`);
    const sent = await ctx.tg.send(run.chat_id, lines.join("\n"),
      { thread: run.thread_id, replyTo: run.message_id });
    await ctx.db.markChecklistRunReminded(run.id, sent?.message_id || null);
  }
}
