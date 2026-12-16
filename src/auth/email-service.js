import fs from "node:fs/promises";
import path from "node:path";
import nodemailer from "nodemailer";
import { localeFor, normalizeLanguage } from "../../public/languages.js";

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[character]);
}

export const accountEmailCopy = {
  az: {
    hello: "Salam", account: "Helmer istifadəçisi",
    verifySubject: "Helmer e-poçt təsdiqi", verifyHeading: "E-poçtunu təsdiqlə",
    verifyText: "Helmer hesabını təsdiqləmək üçün kodun:", verifyHtml: "hesabını aktivləşdirmək üçün aşağıdakı kodu daxil et.",
    verifyFooter: "Kod 10 dəqiqə ərzində etibarlıdır. Bu sorğunu sən etməmisənsə, mesajı nəzərə alma.",
    resetSubject: "Helmer şifrəsini yenilə", resetHeading: "Şifrəni yenilə",
    resetText: "Helmer şifrəsini yeniləmək üçün bu keçiddən istifadə et:", resetHtml: "Helmer hesabının şifrəsini yeniləmək üçün aşağıdakı düymədən istifadə et.",
    resetFooter: "Keçid 20 dəqiqə ərzində etibarlıdır və yalnız bir dəfə işləyir. Bu sorğunu sən etməmisənsə, mesajı nəzərə alma.",
  },
  en: {
    hello: "Hello", account: "Helmer user",
    verifySubject: "Verify your Helmer email", verifyHeading: "Verify your email",
    verifyText: "Your Helmer account verification code is:", verifyHtml: "enter the code below to activate your account.",
    verifyFooter: "This code is valid for 10 minutes. If you didn’t request it, ignore this email.",
    resetSubject: "Reset your Helmer password", resetHeading: "Reset your password",
    resetText: "Use this link to reset your Helmer password:", resetHtml: "use the button below to reset your Helmer password.",
    resetFooter: "This link is valid for 20 minutes and can only be used once. If you didn’t request it, ignore this email.",
  },
  tr: {
    hello: "Merhaba", account: "Helmer kullanıcısı",
    verifySubject: "Helmer e-posta doğrulaması", verifyHeading: "E-postanızı doğrulayın",
    verifyText: "Helmer hesabınızı doğrulama kodunuz:", verifyHtml: "hesabınızı etkinleştirmek için aşağıdaki kodu girin.",
    verifyFooter: "Kod 10 dakika geçerlidir. Bu isteği siz yapmadıysanız e-postayı dikkate almayın.",
    resetSubject: "Helmer parolanızı sıfırlayın", resetHeading: "Parolayı sıfırla",
    resetText: "Helmer parolanızı sıfırlamak için bu bağlantıyı kullanın:", resetHtml: "Helmer parolanızı sıfırlamak için aşağıdaki düğmeyi kullanın.",
    resetFooter: "Bağlantı 20 dakika geçerlidir ve yalnızca bir kez kullanılabilir. Bu isteği siz yapmadıysanız e-postayı dikkate almayın.",
  },
  es: {
    hello: "Hola,", account: "usuario de Helmer",
    verifySubject: "Verifica tu correo de Helmer", verifyHeading: "Verifica tu correo",
    verifyText: "Tu código de verificación de la cuenta de Helmer es:", verifyHtml: "ingresa el siguiente código para activar tu cuenta.",
    verifyFooter: "El código es válido durante 10 minutos. Si no lo solicitaste, ignora este correo.",
    resetSubject: "Restablece tu contraseña de Helmer", resetHeading: "Restablecer contraseña",
    resetText: "Usa este enlace para restablecer tu contraseña de Helmer:", resetHtml: "usa el botón de abajo para restablecer tu contraseña de Helmer.",
    resetFooter: "El enlace es válido durante 20 minutos y solo se puede usar una vez. Si no lo solicitaste, ignora este correo.",
  },
  ru: {
    hello: "Здравствуйте,", account: "пользователь Helmer",
    verifySubject: "Подтвердите электронную почту в Helmer", verifyHeading: "Подтвердите почту",
    verifyText: "Ваш код подтверждения аккаунта Helmer:", verifyHtml: "введите код ниже, чтобы активировать аккаунт.",
    verifyFooter: "Код действует 10 минут. Если вы его не запрашивали, проигнорируйте это письмо.",
    resetSubject: "Сброс пароля Helmer", resetHeading: "Сбросить пароль",
    resetText: "Чтобы сбросить пароль Helmer, перейдите по ссылке:", resetHtml: "нажмите кнопку ниже, чтобы сбросить пароль Helmer.",
    resetFooter: "Ссылка действует 20 минут и может быть использована только один раз. Если вы её не запрашивали, проигнорируйте это письмо.",
  },
};

export const legalEmailCopy = {
  az: {
    title: "Hüquqi Problem Bildirişi", badge: "Hüquqi Bildiriş", general: "Ümumi", date: "Tarix",
    issue: "Problem Növü", unspecified: "Qeyd edilməyib", user: "İstifadəçi", anonymous: "Anonim",
    id: "İstifadəçi ID", session: "Sessiya", email: "E-poçt", unknown: "Məlum deyil", guest: "Qonaq",
    model: "Model", ip: "IP Ünvanı", agent: "İstifadəçi agenti", description: "İstifadəçinin Şikayəti / Təsvir",
    response: "İstinad Edilən AI Cavabı", empty: "(Cavab konteksti yoxdur)",
    footer: "Bu bildiriş Helmer cavab generasiyası ekranından avtomatik göndərilmişdir.",
  },
  en: {
    title: "Legal issue report", badge: "Legal notice", general: "General", date: "Date",
    issue: "Issue type", unspecified: "Not provided", user: "User", anonymous: "Anonymous",
    id: "User ID", session: "Session", email: "Email", unknown: "Unknown", guest: "Guest",
    model: "Model", ip: "IP address", agent: "User agent", description: "User complaint / Description",
    response: "Referenced AI response", empty: "(No response context)",
    footer: "This notice was sent automatically from the Helmer response screen.",
  },
  tr: {
    title: "Yasal sorun bildirimi", badge: "Yasal bildirim", general: "Genel", date: "Tarih",
    issue: "Sorun türü", unspecified: "Belirtilmedi", user: "Kullanıcı", anonymous: "Anonim",
    id: "Kullanıcı kimliği", session: "Oturum", email: "E-posta", unknown: "Bilinmiyor", guest: "Misafir",
    model: "Model", ip: "IP adresi", agent: "Tarayıcı bilgileri", description: "Kullanıcı şikâyeti / Açıklama",
    response: "İlgili yapay zekâ yanıtı", empty: "(Yanıt bilgisi yok)",
    footer: "Bu bildirim Helmer yanıt ekranından otomatik olarak gönderildi.",
  },
  es: {
    title: "Reporte de un problema legal", badge: "Aviso legal", general: "General", date: "Fecha",
    issue: "Tipo de problema", unspecified: "Sin especificar", user: "Usuario", anonymous: "Anónimo",
    id: "ID de usuario", session: "Sesión", email: "Correo", unknown: "Desconocido", guest: "Invitado",
    model: "Modelo", ip: "Dirección IP", agent: "Agente de usuario", description: "Reclamo del usuario / Descripción",
    response: "Respuesta de la IA en cuestión", empty: "(Sin contexto de respuesta)",
    footer: "Este aviso se envió automáticamente desde la pantalla de respuestas de Helmer.",
  },
  ru: {
    title: "Сообщение о правовой проблеме", badge: "Правовое уведомление", general: "Общее", date: "Дата",
    issue: "Тип проблемы", unspecified: "Не указано", user: "Пользователь", anonymous: "Аноним",
    id: "ID пользователя", session: "Сеанс", email: "Эл. почта", unknown: "Неизвестно", guest: "Гость",
    model: "Модель", ip: "IP-адрес", agent: "Данные браузера", description: "Жалоба пользователя / Описание",
    response: "Ответ ИИ, к которому относится жалоба", empty: "(Контекст ответа отсутствует)",
    footer: "Уведомление отправлено автоматически со страницы ответа Helmer.",
  },
};

export class PasswordResetEmailService {
  constructor({ dataDir = undefined, env = process.env } = {}) {
    this.dataDir = dataDir;
    this.env = env;
    this.inFlight = new Set();
    this.transport = env.SMTP_HOST
      ? nodemailer.createTransport({
          host: env.SMTP_HOST,
          port: Number(env.SMTP_PORT || 587),
          secure: String(env.SMTP_SECURE || "false") === "true",
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 15000,
          auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD || env.SMTP_PASS } : undefined,
        })
      : null;
  }

  _track(promise) {
    this.inFlight.add(promise);
    return promise.finally(() => {
      this.inFlight.delete(promise);
    });
  }

  async drain(timeoutMs = 1500) {
    if (!this.inFlight.size) return;
    let timer;
    await Promise.race([
      Promise.allSettled([...this.inFlight]),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
  }

  async sendWithResend({ to, subject, text, html, replyTo = undefined, idempotencyKey = undefined }) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${this.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "User-Agent": "helmer/1.0",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: this.env.EMAIL_FROM || "Helmer <onboarding@resend.dev>",
        to: [to],
        subject,
        text,
        html,
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Object.assign(new Error(`Resend email delivery failed (${response.status})`), {
        providerStatus: response.status,
      });
    }
  }

  get usesSmtp() {
    return !this.env.RESEND_API_KEY && Boolean(this.transport);
  }

  async deliver({ to, subject, text, html, replyTo = undefined, idempotencyKey = undefined }) {
    if (this.env.RESEND_API_KEY) return this._track(this.sendWithResend({ to, subject, text, html, replyTo, idempotencyKey }));
    if (this.transport) {
      return this._track(this.transport.sendMail({
        from: this.env.EMAIL_FROM || "Helmer <no-reply@helmeros.com>",
        to,
        subject,
        text,
        html,
        replyTo,
        ...(idempotencyKey ? {
          messageId: `<${idempotencyKey}@helmeros.com>`,
          headers: { "Resend-Idempotency-Key": idempotencyKey },
        } : {}),
      }));
    }
    if (this.env.NODE_ENV !== "test") throw new Error("Email transport is not configured.");
    const outboxPath = path.join(this.dataDir, "email-outbox.json");
    await fs.mkdir(this.dataDir, { recursive: true });
    let outbox = [];
    try { outbox = JSON.parse(await fs.readFile(outboxPath, "utf8")); } catch {}
    outbox.push({ to, replyTo, subject, text, html, createdAt: new Date().toISOString() });
    await fs.writeFile(outboxPath, `${JSON.stringify(outbox, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  }

  async sendEmailVerificationCode({ email, fullName, code, language = undefined }) {
    const lang = normalizeLanguage(language);
    const c = accountEmailCopy[lang];
    const greeting = `${c.hello} ${fullName || c.account},`;
    const subject = c.verifySubject;
    const text = `${greeting}\n\n${c.verifyText} ${code}\n\n${c.verifyFooter}`;
    const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"></head><body style="margin:0;background:#f5f6f8;color:#171b24;font-family:Inter,Arial,sans-serif"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="padding:40px 16px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:auto;background:#fff;border:1px solid #e4e7ec;border-radius:16px"><tr><td style="padding:34px"><div style="font-weight:700;margin-bottom:32px">Helmer</div><h1 style="margin:0 0 12px;font-size:25px">${c.verifyHeading}</h1><p style="margin:0 0 24px;color:#667085;line-height:1.65">${escapeHtml(greeting)} ${c.verifyHtml}</p><div style="font-size:32px;letter-spacing:8px;font-weight:700;background:#f3f4f6;border-radius:10px;padding:16px;text-align:center">${escapeHtml(code)}</div><p style="margin:24px 0 0;color:#98a2b3;font-size:12px;line-height:1.6">${c.verifyFooter}</p></td></tr></table></td></tr></table></body></html>`;
    await this.deliver({ to: email, subject, text, html });
  }

  async sendPasswordResetEmail({ email, fullName, resetUrl, language = undefined }) {
    const url = new URL(resetUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Invalid password reset destination");
    }
    const lang = normalizeLanguage(language);
    const c = accountEmailCopy[lang];
    const greeting = `${c.hello} ${fullName || c.account},`;
    const subject = c.resetSubject;
    const text = `${greeting}\n\n${c.resetText}\n${resetUrl}\n\n${c.resetFooter}`;
    const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"></head><body style="margin:0;background:#f5f6f8;color:#171b24;font-family:Inter,Arial,sans-serif"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="padding:40px 16px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:auto;background:#fff;border:1px solid #e4e7ec;border-radius:16px"><tr><td style="padding:34px"><div style="font-weight:700;margin-bottom:32px">Helmer</div><h1 style="margin:0 0 12px;font-size:25px;letter-spacing:-.5px">${c.resetHeading}</h1><p style="margin:0 0 24px;color:#667085;line-height:1.65">${escapeHtml(greeting)} ${c.resetHtml}</p><a href="${escapeHtml(resetUrl)}" style="display:inline-block;padding:12px 18px;border-radius:10px;background:#111827;color:#fff;text-decoration:none;font-size:14px;font-weight:600">${c.resetHeading}</a><p style="margin:24px 0 0;color:#98a2b3;font-size:12px;line-height:1.6">${c.resetFooter}</p></td></tr></table></td></tr></table></body></html>`;
    await this.deliver({ to: email, subject, text, html });
  }

  async sendLegalReportEmail({
    language = undefined,
    issueType,
    description,
    userEmail = undefined,
    userName = undefined,
    userId = undefined,
    model = undefined,
    messageContent = undefined,
    timestamp = new Date().toISOString(),
    userAgent = undefined,
    ip = undefined,
  }) {
    const recipient = this.env.LEGAL_REPORT_EMAIL?.trim();
    if (!recipient) throw new Error("LEGAL_REPORT_EMAIL is required.");
    const lang = normalizeLanguage(language);
    const c = legalEmailCopy[lang];
    const subject = `[Helmer] ${c.title}: ${issueType || c.general}`.replace(/[\r\n]+/g, " ");
    const date = new Date(timestamp);
    const formatted = Number.isNaN(date.getTime()) ? c.unknown : new Intl.DateTimeFormat(localeFor(lang), {
      dateStyle: "medium", timeStyle: "long", timeZone: "UTC",
    }).format(date);
    const text = `Helmer - ${c.title}\n\n`
      + `${c.date}: ${formatted} (${timestamp})\n`
      + `${c.issue}: ${issueType || c.unspecified}\n`
      + `${c.user}: ${userName || c.anonymous} (${userEmail || c.unspecified})\n`
      + `${c.id} / ${c.session}: ${userId || c.unknown}\n`
      + `${c.model}: ${model || c.unknown}\n`
      + `${c.ip}: ${ip || c.unknown}\n`
      + `${c.agent}: ${userAgent || c.unknown}\n\n`
      + `--- ${c.description} ---\n${description}\n\n`
      + `--- ${c.response} ---\n${messageContent || c.empty}\n`;

    const html = `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <style>
    body { margin:0; background:#f4f6f8; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif; color:#1e293b; }
    .container { max-width:620px; margin:30px auto; background:#ffffff; border-radius:14px; border:1px solid #e2e8f0; overflow:hidden; box-shadow:0 4px 12px rgba(0,0,0,0.05); }
    .header { background:#0f172a; padding:24px 32px; color:#ffffff; }
    .badge { display:inline-block; padding:4px 10px; background:#ef4444; color:#fff; border-radius:6px; font-size:12px; font-weight:600; text-transform:uppercase; margin-bottom:8px; }
    .title { font-size:20px; font-weight:700; margin:0; color:#ffffff; }
    .content { padding:32px; font-size:14px; line-height:1.6; }
    .section-title { font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.5px; color:#64748b; margin:20px 0 8px; }
    .card-box { background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:16px; margin-bottom:16px; white-space:pre-wrap; word-break:break-word; }
    .ai-box { background:#f1f5f9; border-left:4px solid #3b82f6; font-size:13px; color:#334155; max-height:300px; overflow-y:auto; }
    .meta-table { width:100%; border-collapse:collapse; margin-bottom:16px; }
    .meta-table td { padding:6px 0; font-size:13px; border-bottom:1px solid #f1f5f9; }
    .meta-table td.label { color:#64748b; width:130px; font-weight:500; }
    .meta-table td.value { color:#0f172a; font-weight:600; }
    .footer { padding:20px 32px; background:#f8fafc; border-top:1px solid #e2e8f0; font-size:12px; color:#94a3b8; text-align:center; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="badge">${c.badge}</div>
      <h1 class="title">Helmer ${c.title}</h1>
    </div>
    <div class="content">
      <table class="meta-table">
        <tr><td class="label">${c.issue}:</td><td class="value">${escapeHtml(issueType || c.general)}</td></tr>
        <tr><td class="label">${c.date}:</td><td class="value">${escapeHtml(formatted)}</td></tr>
        <tr><td class="label">${c.user}:</td><td class="value">${escapeHtml(userName || c.anonymous)}</td></tr>
        <tr><td class="label">${c.email}:</td><td class="value">${userEmail ? `<a href="mailto:${escapeHtml(userEmail)}">${escapeHtml(userEmail)}</a>` : c.unspecified}</td></tr>
        <tr><td class="label">${c.model}:</td><td class="value">${escapeHtml(model || c.unknown)}</td></tr>
        <tr><td class="label">${c.id}:</td><td class="value">${escapeHtml(userId || c.guest)}</td></tr>
        <tr><td class="label">${c.ip}:</td><td class="value">${escapeHtml(ip || c.unknown)}</td></tr>
      </table>

      <div class="section-title">${c.description}:</div>
      <div class="card-box" style="border-left:4px solid #ef4444; font-weight:500;">${escapeHtml(description)}</div>

      <div class="section-title">${c.response}:</div>
      <div class="card-box ai-box">${escapeHtml(messageContent || c.empty)}</div>
    </div>
    <div class="footer">
      ${c.footer}
    </div>
  </div>
</body>
</html>`;

    if (this.env.RESEND_API_KEY) {
      await this.sendWithResend({ to: recipient, subject, text, html, replyTo: userEmail || undefined });
      return;
    }

    if (this.transport) {
      await this.transport.sendMail({
        from: this.env.EMAIL_FROM || "Helmer Legal <no-reply@helmeros.com>",
        to: recipient,
        replyTo: userEmail || undefined,
        subject,
        text,
        html,
      });
      return;
    }

    if (this.env.NODE_ENV !== "test") {
      throw new Error("Email transport is not configured.");
    }

    const outboxPath = path.join(this.dataDir, "email-outbox.json");
    await fs.mkdir(this.dataDir, { recursive: true });
    let outbox = [];
    try { outbox = JSON.parse(await fs.readFile(outboxPath, "utf8")); } catch {}
    outbox.push({ to: recipient, replyTo: userEmail || undefined, subject, text, html, createdAt: timestamp });
    await fs.writeFile(outboxPath, `${JSON.stringify(outbox, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  }
}
