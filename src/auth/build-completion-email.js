import { TRANSLATIONS } from "../../public/i18n.js";
import { localeFor, normalizeLanguage } from "../../public/languages.js";
import { escapeHtml } from "./email-service.js";
import { detectSensitiveInformation } from "./validation.js";

export const buildEmailCopy = {
  en: {
    units: ["h", "m", "s"],
    jobs: "BACKGROUND JOBS", status: "Successfully completed", heading: "Your Build is ready.",
    body: "Helmer has completed your background task. Your result is saved and ready to access.",
    task: "BUILD RESULT", fallback: "Background Build", duration: "Execution time", end: "Completed at",
    details: "Execution details", model: "Model", effort: "Reasoning effort", mode: "Execution mode",
    background: "Background", start: "Started at", result: "Result", saved: "Saved to Archive",
    action: "View Build result", hint: "Your result is available in your Helmer workspace.",
    reason: "This is an automated notification for your completed background Build. You can manage these notifications in your account settings.",
    manage: "Manage notifications", rights: "All rights reserved.", unknown: "Unavailable",
    preview: duration => (duration ? `Completed in ${duration}. ` : "") + "Your result is ready to view.",
  },
  az: {
    units: [" saat", " dəq", " san"],
    jobs: "ARXA PLAN TAPŞIRIQLARI", status: "Uğurla tamamlandı", heading: "Build nəticəniz hazırdır.",
    body: "Helmer arxa plandakı tapşırığınızı tamamladı. Nəticəniz saxlanılıb və baxış üçün hazırdır.",
    task: "BUILD NƏTİCƏSİ", fallback: "Arxa plan Build tapşırığı", duration: "İcra müddəti", end: "Tamamlanma vaxtı",
    details: "İcra təfərrüatları", model: "Model", effort: "Düşünmə səviyyəsi", mode: "İcra rejimi",
    background: "Arxa plan", start: "Başlama vaxtı", result: "Nəticə", saved: "Arxivdə saxlanıldı",
    action: "Build nəticəsinə bax", hint: "Nəticəniz Helmer iş sahənizdədir.",
    reason: "Bu avtomatik bildiriş arxa plandakı Build tapşırığınız tamamlandığı üçün göndərilib. Bildirişləri hesab ayarlarında idarə edə bilərsiniz.",
    manage: "Bildirişləri idarə edin", rights: "Bütün hüquqlar qorunur.", unknown: "Məlumat yoxdur",
    preview: duration => (duration ? `İcra müddəti ${duration}. ` : "") + "Nəticənizə baxa bilərsiniz.",
  },
  tr: {
    units: [" sa", " dk", " sn"],
    jobs: "ARKA PLAN GÖREVLERİ", status: "Başarıyla tamamlandı", heading: "Build sonucunuz hazır.",
    body: "Helmer arka plandaki görevinizi tamamladı. Sonucunuz kaydedildi ve görüntülenmeye hazır.",
    task: "BUILD SONUCU", fallback: "Arka plan Build görevi", duration: "İşlem süresi", end: "Bitiş zamanı",
    details: "İşlem ayrıntıları", model: "Model", effort: "Akıl yürütme düzeyi", mode: "Çalışma modu",
    background: "Arka plan", start: "Başlangıç zamanı", result: "Sonuç", saved: "Arşive kaydedildi",
    action: "Build sonucunu gör", hint: "Sonucunuza Helmer çalışma alanınızdan erişebilirsiniz.",
    reason: "Bu bildirim, arka plandaki Build göreviniz tamamlandığı için otomatik olarak gönderildi. Bildirimleri hesap ayarlarınızdan yönetebilirsiniz.",
    manage: "Bildirimleri yönet", rights: "Tüm hakları saklıdır.", unknown: "Bilgi yok",
    preview: duration => (duration ? `${duration} içinde tamamlandı. ` : "") + "Sonucunuzu görüntüleyebilirsiniz.",
  },
  es: {
    units: [" h", " min", " s"],
    jobs: "TAREAS EN SEGUNDO PLANO", status: "Tarea completada", heading: "Tu resultado de Build está listo.",
    body: "Helmer completó tu tarea en segundo plano. El resultado se guardó y ya puedes consultarlo.",
    task: "RESULTADO DE BUILD", fallback: "Build en segundo plano", duration: "Duración", end: "Finalización",
    details: "Detalles de la ejecución", model: "Modelo", effort: "Nivel de razonamiento", mode: "Modo de ejecución",
    background: "En segundo plano", start: "Inicio", result: "Resultado", saved: "Guardado en el archivo",
    action: "Ver resultado de Build", hint: "El resultado está disponible en tu espacio de trabajo de Helmer.",
    reason: "Recibiste esta notificación automática porque se completó tu tarea de Build en segundo plano. Puedes administrar estas notificaciones en la configuración de tu cuenta.",
    manage: "Administrar notificaciones", rights: "Todos los derechos reservados.", unknown: "No disponible",
    preview: duration => (duration ? `Tarea completada en ${duration}. ` : "") + "Ya puedes ver el resultado.",
  },
  ru: {
    units: [" ч", " мин", " с"],
    jobs: "ФОНОВЫЕ ЗАДАЧИ", status: "Успешно завершено", heading: "Результат Build готов.",
    body: "Helmer завершил фоновую задачу. Результат сохранён и доступен для просмотра.",
    task: "РЕЗУЛЬТАТ BUILD", fallback: "Фоновая задача Build", duration: "Длительность", end: "Завершение",
    details: "Подробности выполнения", model: "Модель", effort: "Глубина рассуждения", mode: "Режим работы",
    background: "В фоне", start: "Начало", result: "Результат", saved: "Сохранён в архиве",
    action: "Открыть результат Build", hint: "Результат доступен в вашей рабочей области Helmer.",
    reason: "Это автоматическое уведомление о завершении фоновой задачи Build. Управлять такими уведомлениями можно в настройках аккаунта.",
    manage: "Управлять уведомлениями", rights: "Все права защищены.", unknown: "Нет данных",
    preview: duration => (duration ? `Время выполнения — ${duration}. ` : "") + "Результат можно посмотреть.",
  },
};

function summary(lang, execution, timeZone) {
  const c = buildEmailCopy[lang];
  const { buildModels, buildEfforts } = TRANSLATIONS[lang];
  const { startedAt, completedAt, mode, effort } = execution;
  const label = (dict, key) => typeof key === "string" && Object.hasOwn(dict, key) ? dict[key] : c.unknown;
  const locale = localeFor(lang);
  const valid = ms => Number.isSafeInteger(ms) && ms > 0 && ms <= 8.64e15;
  const start = valid(startedAt) && (!valid(completedAt) || startedAt <= completedAt) ? startedAt : null;
  const end = valid(completedAt) ? completedAt : null;
  let zone = "UTC";
  if (typeof timeZone === "string" && timeZone) {
    try { zone = new Intl.DateTimeFormat(locale, { timeZone }).resolvedOptions().timeZone; } catch {}
  }
  const format = (ms, options) => ms ? new Intl.DateTimeFormat(locale, { timeZone: zone, ...options }).format(ms) : c.unknown;
  const clock = { hourCycle: "h23", hour: "2-digit", minute: "2-digit" };
  const date = ms => format(ms, { day: "numeric", month: "short", year: "numeric" });
  const stamp = ms => format(ms, { ...clock, second: "2-digit" });
  const offset = end && zone !== "UTC" ? new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "shortOffset" })
    .formatToParts(end).find(part => part.type === "timeZoneName")?.value : "UTC";
  let duration;
  if (start && end) {
    const s = Math.floor((end - start) / 1000);
    const units = c.units;
    duration = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
      .map((n, i) => n || i === 2 ? n + units[i] : "").filter(Boolean).join(" ");
  }
  const rows = [
    [c.model, label(buildModels, mode)],
    [c.effort, mode === "auto" || effort === "auto" ? buildModels.auto : label(buildEfforts, effort)],
    [c.mode, c.background],
    [c.start, start && date(start) !== date(end) ? `${date(start)} · ${stamp(start)}` : stamp(start)],
    [c.end, stamp(end)], [c.result, c.saved],
  ];
  return { duration, clock: format(end, clock), date: end ? `${date(end)} · ${offset || zone}` : zone, rows };
}

const font = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const table = 'role="presentation" border="0" cellpadding="0" cellspacing="0"';
const rule = "1px solid #E8E9ED";

function interFaces(host) {
  return [400, 500, 600].map(weight => ["latin-ext", "latin"].map(subset =>
    `@font-face{font-family:Inter;font-style:normal;font-weight:${weight};font-display:swap;src:url("${host}/fonts/inter-${subset}-${weight}-normal.woff2") format("woff2");unicode-range:${subset === "latin" ? "U+0000-00FF,U+0131,U+2000-206F,U+20AC" : "U+0100-02FF,U+0300-036F,U+1E00-1EFF"};}`
  ).join("\n")).join("\n");
}

function safeTitle(title, fallback) {
  const name = typeof title === "string" ? title.normalize("NFKC").trim() : "";
  if (!name || name.length > 140 || /[\p{C}\p{Zl}\p{Zp}<>@]|\p{L}\.\p{L}|:\/\//u.test(name) ||
      detectSensitiveInformation(name).isSensitive) return fallback;
  return name;
}

export function buildCompletionEmail({ language, title, savedId, appUrl, execution = {}, timeZone = undefined }) {
  const origin = new URL(appUrl);
  if (!/^[0-9a-f-]{36}$/i.test(savedId) || origin.username || origin.password ||
      !(origin.protocol === "https:" || (origin.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(origin.hostname) && process.env.NODE_ENV !== "production"))) {
    throw new Error("Invalid Build email destination");
  }
  const url = new URL("/login", origin);
  url.searchParams.set("returnTo", `/workspace?buildResult=${savedId}`);
  const lang = normalizeLanguage(language);
  const c = buildEmailCopy[lang];
  const { duration, clock, date, rows } = summary(lang, execution, timeZone);
  const name = safeTitle(title, c.fallback);
  const subject = `${c.heading.slice(0, -1)} — ${name}`;
  const preheader = c.preview(duration);
  const preferences = new URL("/login", origin);
  preferences.searchParams.set("returnTo", "/settings?tab=experience&section=notifications");
  const copyright = `© ${new Date().getUTCFullYear()} Helmer. ${c.rights}`;
  const text = [
    "Helmer", c.jobs, c.status, c.heading, c.body, c.task, name,
    `${c.duration} — ${duration || c.unknown}`, `${c.end} — ${clock} · ${date}`,
    c.details, ...rows.map(row => row.join(" — ")), c.action, url.href, c.hint,
    c.reason, c.manage, preferences.href, "helmeros.com", copyright,
  ].join("\n\n");
  const detailRows = rows.map(([key, value], i) => {
    const style = `padding:13px 0;${i ? "border-top:" + rule : ""}`;
    return `<tr><td class="rule muted" width="47%" style="${style};color:#686B73">${key}</td>
      <td class="rule ink" align="right" style="${style};font-weight:500;color:#101114">${escapeHtml(value)}</td></tr>`;
  }).join("");
  const html = `<!doctype html>
<html lang="${lang}" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="x-apple-disable-message-reformatting">
<title>${escapeHtml(subject)}</title>
<!--[if !mso]><!-->
<style>
${interFaces(origin.origin)}
</style>
<!--<![endif]-->
<!--[if mso]><style>td,p,h1,a,strong{font-family:Arial,sans-serif!important}</style><![endif]-->
<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media only screen and (max-width:520px){
  .page{padding:0!important}.pad{padding:24px 20px!important}
  .summary{padding:16px!important}.metric{font-size:24px!important;overflow-wrap:anywhere}
  .small{font-size:12px!important}.jobs{font-size:10px!important;letter-spacing:.5px!important}
  .details{font-size:13px!important}.cta{font-size:14px!important}
}
@media (prefers-color-scheme:dark){
  .canvas{background-color:#0c1018!important}.surface{background-color:#171c25!important}
  .summary,.footer{background-color:#212835!important}
  .ink{color:#f5f7fb!important}.muted{color:#bec7d6!important}
  .rule{border-color:#394150!important}.success{color:#74dfaa!important}
}
[data-ogsc] .ink{color:#f5f7fb!important}
[data-ogsc] .muted{color:#bec7d6!important}
[data-ogsb] .surface{background-color:#171c25!important}
[data-ogsb] .summary,[data-ogsb] .footer{background-color:#212835!important}
</style></head>
<body class="canvas" style="margin:0;padding:0;background-color:#F5F5F7;font-family:${font};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(preheader)}</div>
<table ${table} width="100%" bgcolor="#F5F5F7" class="canvas"><tr><td align="center" class="page" style="padding:32px 12px">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table ${table} class="surface" align="center" width="100%" bgcolor="#FFFFFF" style="max-width:600px;table-layout:fixed;text-align:left;border-radius:16px;background-color:#FFFFFF">
<tr><td class="pad" style="padding:32px;font:400 15px/24px ${font};color:#101114">
<table ${table} width="100%" style="font:400 15px/24px ${font};table-layout:fixed">
<tr><td class="rule" style="padding-bottom:24px;border-bottom:${rule}">
  <table ${table} width="100%"><tr>
    <td class="ink" style="font:600 22px/28px ${font};letter-spacing:-.025em;color:#101114">Helmer</td>
    <td class="jobs muted" align="right" style="font:500 11px/16px ${font};letter-spacing:1px;color:#686B73">${c.jobs}</td>
  </tr></table>
</td></tr>
<tr><td class="success" style="padding:36px 0 16px;color:#16834B;font:500 13px/20px ${font}">
  <span style="display:inline-block;width:15px;line-height:15px;background-color:#16834B;color:#fff;text-align:center;border-radius:50%;font-size:11px">&#10003;</span>&nbsp; ${c.status}
</td></tr>
<tr><td><h1 class="ink" style="margin:0;font:600 30px/37px ${font};letter-spacing:-.95px;color:#101114">${c.heading}</h1></td></tr>
<tr><td class="muted" style="padding:10px 0 22px;color:#686B73;font:400 15px/24px ${font}">${c.body}</td></tr>
<tr><td class="summary" bgcolor="#F6F7F9" style="background-color:#F6F7F9;border-radius:12px;padding:20px">
  <table ${table} width="100%" style="table-layout:fixed;font-family:${font}"><tr>
    <td width="46" valign="middle">
      <table ${table}><tr><td class="surface rule" align="center" width="34" height="36" bgcolor="#FFFFFF" style="border:${rule};border-radius:8px">
        <table ${table}><tr><td width="11" height="14" align="center" class="ink" style="border:1.5px solid #101B30;border-radius:3px;color:#101B30;font:500 10px/12px Arial">=</td></tr></table>
      </td></tr></table>
    </td>
    <td style="word-break:break-word;overflow-wrap:anywhere">
      <div class="muted" style="color:#686B73;font:500 11px/17px ${font};letter-spacing:.8px">${c.task}</div>
      <div class="ink" style="padding-top:4px;color:#101114;font:600 16px/23px ${font};letter-spacing:-.25px">${escapeHtml(name)}</div>
    </td>
  </tr></table>
  <table ${table} width="100%" style="font:400 13px/20px ${font};table-layout:fixed">
    <tr><td colspan="2" height="18" style="line-height:18px">&nbsp;</td></tr>
    <tr><td class="rule muted small" style="border-top:${rule};padding-top:16px;color:#686B73">${c.duration}</td>
      <td class="rule muted small" style="border-top:${rule};padding-top:16px;color:#686B73">${c.end}</td></tr>
    <tr><td class="metric ink" style="padding-top:5px;font:600 24px/30px ${font};color:#101114;letter-spacing:-.6px">${duration || c.unknown}</td>
      <td class="metric ink" style="padding-top:5px;font:600 24px/30px ${font};color:#101114;letter-spacing:-.6px">${clock}</td></tr>
    <tr><td></td><td class="muted" style="padding-top:5px;color:#686B73;font:400 12px/18px ${font}">${escapeHtml(date)}</td></tr>
  </table>
</td></tr>
<tr><td class="ink" style="padding:26px 0 2px;font:600 16px/24px ${font};letter-spacing:-.3px;color:#101114">${c.details}</td></tr>
<tr><td><table ${table} width="100%" class="details" style="font:400 14px/21px ${font};table-layout:fixed">${detailRows}</table></td></tr>
<tr><td style="padding-top:12px">
  <!--[if mso]>
  <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapeHtml(url.href)}" style="height:50px;width:536px;v-text-anchor:middle" arcsize="100%" stroke="f" fillcolor="#101B30">
    <w:anchorlock/><center style="font-family:Arial,sans-serif;font-size:15px;font-weight:500;color:#ffffff">${c.action}&nbsp; &#8594;</center>
  </v:roundrect>
  <![endif]-->
  <!--[if !mso]><!-->
  <table ${table} class="button" width="100%"><tr><td align="center" bgcolor="#101B30" class="cta" style="background-color:#101B30;border-radius:999px">
    <a href="${escapeHtml(url.href)}" class="cta" style="display:block;background-color:#101B30;border-radius:999px;color:#ffffff;font-family:${font};font-size:15px;font-weight:500;height:50px;line-height:50px;text-decoration:none;padding:0 28px">${c.action}&nbsp; &#8594;</a>
  </td></tr></table>
  <!--<![endif]-->
</td></tr>
<tr><td align="center" class="muted" style="padding-top:14px;font:400 12px/19px ${font};color:#686B73">${c.hint}</td></tr>
</table></td></tr>
<tr><td class="pad footer" bgcolor="#F6F7F9" style="padding:24px 32px;background-color:#F6F7F9;border-radius:0 0 16px 16px">
  <table ${table} width="100%" style="font:400 12px/19px ${font};color:#686B73">
  <tr><td class="ink" style="font:600 16px/22px ${font};letter-spacing:-.025em;color:#101114">Helmer</td></tr>
  <tr><td class="muted" style="padding:10px 0 12px">${c.reason}</td></tr>
  <tr><td class="muted"><a class="ink" style="color:#101B30;text-decoration:underline" href="${escapeHtml(preferences.href)}">${c.manage}</a>&nbsp; · &nbsp;<a class="ink" style="color:#101B30;text-decoration:none" href="https://helmeros.com/">helmeros.com</a></td></tr>
  <tr><td class="muted" style="padding-top:10px">${copyright}</td></tr>
  </table>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
  return { subject, text, html };
}
