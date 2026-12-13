const CONFIG = {
  TARGET_CHANNEL: "@expressvpnlinks", // کانال مقصد (با @)

  // لینک مستقیم عکس بنر شما در گیت‌هاب
  CUSTOM_PHOTO_URL: "https://raw.githubusercontent.com/nizila/xpres-telegram/main/banner.jpg",

  // حالت انتخاب عکس:
  // "ALWAYS_CUSTOM"    => همیشه عکس اختصاصی خودتان را می‌گذارد
  // "SOURCE_OR_CUSTOM" => اگر پست فورواردی عکس داشت همان را می‌گذارد، وگرنه بنر خودتان
  // "SOURCE_ONLY"      => فقط اگر پست فورواردی عکس داشت می‌گذارد
  PHOTO_MODE: "ALWAYS_CUSTOM",

  FOOTER_TEXT: "\n\n🆔 @expressvpnlinks", // متن و آیدی پایین هر پست
  REMOVE_OLD_MENTIONS: true, // حذف آیدی و لینک کانال‌های دیگر
};

const VALID_SECRET_RE = /^[A-Za-z0-9_-]{1,256}$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
if (url.pathname === "/check") {
      if (env.TEST_KEY && url.searchParams.get("key") !== env.TEST_KEY) {
        return new Response("Unauthorized", { status: 401 });
      }
      if (!env.BOT_TOKEN) {
        return jsonResponse({ ok: false, error: "BOT_TOKEN تعریف نشده است." }, 500);
      }

      const report = { target_in_code: CONFIG.TARGET_CHANNEL };
      try {
        const me = await telegramApi(env.BOT_TOKEN, "getMe", {});
        report.bot = {
          id: me.result.id,
          name: me.result.first_name,
          username: `@${me.result.username}`,
        };

        const chat = await telegramApi(env.BOT_TOKEN, "getChat", {
          chat_id: CONFIG.TARGET_CHANNEL,
        });
        report.target_chat = {
          id: chat.result.id,
          type: chat.result.type,
          title: chat.result.title,
          username: chat.result.username ? `@${chat.result.username}` : null,
        };

        try {
          const member = await telegramApi(env.BOT_TOKEN, "getChatMember", {
            chat_id: CONFIG.TARGET_CHANNEL,
            user_id: me.result.id,
          });
          report.bot_status_in_channel = {
            status: member.result.status,
            can_post_messages: member.result.can_post_messages ?? null,
          };
        } catch (mErr) {
          report.bot_status_in_channel = { error: mErr.message };
        }
      } catch (err) {
        report.error = err.message;
      }
      return jsonResponse(report);
    }
    // ۱. فعال‌سازی یک‌باره Webhook از طریق مرورگر
    if (url.pathname === "/set-webhook") {
      if (env.TEST_KEY && url.searchParams.get("key") !== env.TEST_KEY) {
        return new Response("Unauthorized", { status: 401 });
      }
      if (!env.BOT_TOKEN) {
        return jsonResponse({ ok: false, error: "BOT_TOKEN در کلودفلر تعریف نشده است." }, 500);
      }

      const webhookUrl = `${url.origin}/webhook`;
      const payload = {
        url: webhookUrl,
        allowed_updates: ["message"],
        drop_pending_updates: true,
      };
      if (env.TEST_KEY && VALID_SECRET_RE.test(env.TEST_KEY)) {
        payload.secret_token = env.TEST_KEY;
      }

      try {
        const res = await telegramApi(env.BOT_TOKEN, "setWebhook", payload);
        return jsonResponse({ ok: true, webhookUrl, telegram: res });
      } catch (err) {
        return jsonResponse({ ok: false, error: err.message }, 500);
      }
    }

    // ۲. دریافت پیام‌های فورواردی از تلگرام
    if (url.pathname === "/webhook" && request.method === "POST") {
      if (env.TEST_KEY && VALID_SECRET_RE.test(env.TEST_KEY)) {
        const headerToken = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
        if (headerToken !== env.TEST_KEY) {
          return new Response("Forbidden", { status: 403 });
        }
      }

      try {
        const update = await request.json();
        await handleUpdate(update, env);
      } catch (err) {
        console.error("Webhook error:", err);
      }
      // همیشه 200 برمی‌گردانیم تا تلگرام پیام را دوباره تکرار نکند
      return new Response("OK", { status: 200 });
    }

    return new Response("ExpressVPN Publisher Bot is active.", {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  },
};

async function handleUpdate(update, env) {
  const msg = update?.message;
  if (!msg || !msg.from || msg.chat?.type !== "private") return;
  if (!env.BOT_TOKEN) return;

  const chatId = msg.chat.id;
  const userId = String(msg.from.id);
  const adminIds = (env.ADMIN_ID || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  // تا زمانی که ADMIN_ID ثبت نشده، برای امنیت هیچ پستی منتشر نمی‌شود و آیدی عددی شما را نمایش می‌دهد
  if (adminIds.length === 0) {
    await replySafe(
      env.BOT_TOKEN,
      chatId,
      `🔒 ربات هنوز روی اکانت شما قفل نشده است.\n\nآیدی عددی شما: <code>${userId}</code>\n\nاین عدد را در پنل کلودفلر در بخش <b>Variables and Secrets</b> با نام <code>ADMIN_ID</code> (از نوع Secret) ذخیره کنید، سپس پست‌ها را فوروارد کنید.`
    );
    return;
  }

  // نادیده گرفتن پیام افراد غیرمجاز
  if (!adminIds.includes(userId)) {
    return;
  }

  // دستور راهنما و نمایش وضعیت
  if (msg.text && /^\/(start|help|id)\b/i.test(msg.text.trim())) {
    await replySafe(
      env.BOT_TOKEN,
      chatId,
      `✅ ربات فعال و آماده است.\nآیدی شما: <code>${userId}</code>\nکانال مقصد: ${escapeHtml(CONFIG.TARGET_CHANNEL)}\n\nهر پستی از @xpressvpe یا هر جای دیگر برای من فوروارد کنید تا تگ‌های قبلی پاک شود و با بنر و آیدی کانال خودتان منتشر شود.`
    );
    return;
  }

  const rawText = msg.text ?? msg.caption ?? "";
  const entities = msg.entities ?? msg.caption_entities ?? [];

  // جلوگیری از انتشار چندباره بنر خالی هنگام فوروارد کردن آلبوم چندعکسی
  if (msg.media_group_id && !rawText.trim() && CONFIG.PHOTO_MODE === "ALWAYS_CUSTOM") {
    return;
  }

  try {
    const { data, warning } = await publishMessage(env.BOT_TOKEN, msg, rawText, entities);
    const channelSlug = CONFIG.TARGET_CHANNEL.replace(/^@/, "");
    const messageId = data?.result?.message_id;
    const postLink = messageId ? `\n🔗 https://t.me/${channelSlug}/${messageId}` : "";
    const warnLine = warning ? `\n\n⚠️ ${escapeHtml(warning)}` : "";

    await replySafe(
      env.BOT_TOKEN,
      chatId,
      `✅ با موفقیت در کانال منتشر شد.${postLink}${warnLine}`
    );
  } catch (err) {
    await replySafe(
      env.BOT_TOKEN,
      chatId,
      `❌ خطا در انتشار پست:\n<code>${escapeHtml(err.message || "خطای نامشخص")}</code>`
    );
  }
}

async function publishMessage(botToken, msg, rawText, entities) {
  // اگر پست شامل فایل (مثلاً فایل کانفیگ یا اپلیکیشن) باشد، خود فایل با کپشن تمیزشده ارسال می‌شود
  if (msg.document?.file_id) {
    const caption = buildFinalMessage(rawText, entities, 1024);
    const data = await telegramApi(botToken, "sendDocument", {
      chat_id: CONFIG.TARGET_CHANNEL,
      document: msg.document.file_id,
      caption,
      parse_mode: "HTML",
    });
    return { data, warning: null };
  }

  // اگر پست ویدیو باشد، ویدیو با کپشن تمیزشده ارسال می‌شود
  if (msg.video?.file_id) {
    const caption = buildFinalMessage(rawText, entities, 1024);
    const data = await telegramApi(botToken, "sendVideo", {
      chat_id: CONFIG.TARGET_CHANNEL,
      video: msg.video.file_id,
      caption,
      parse_mode: "HTML",
    });
    return { data, warning: null };
  }

  // انتخاب عکس برای پست‌های متنی یا عکسی
  const photoToSend = resolvePhoto(msg);
  if (!rawText.trim() && !photoToSend) {
    throw new Error("این پیام متن یا رسانه قابل انتشاری ندارد.");
  }

  if (photoToSend) {
    const caption = buildFinalMessage(rawText, entities, 1024);
    try {
      const data = await telegramApi(botToken, "sendPhoto", {
        chat_id: CONFIG.TARGET_CHANNEL,
        photo: photoToSend,
        caption,
        parse_mode: "HTML",
      });
      return { data, warning: null };
    } catch (err) {
      const errMsg = err.message || "";
      if (/unauthorized|chat not found|not enough rights|kicked|forbidden/i.test(errMsg)) {
        throw err;
      }
      // اگر لینک عکس بنر در دسترس نبود، پست به صورت متنی منتشر شود و به شما هشدار دهد
      if (!rawText.trim()) throw err;
      const text = buildFinalMessage(rawText, entities, 4096);
      const data = await telegramApi(botToken, "sendMessage", {
        chat_id: CONFIG.TARGET_CHANNEL,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
      return {
        data,
        warning: `عکس بنر بارگذاری نشد (${errMsg}) و پست بدون عکس ارسال شد.`,
      };
    }
  }

  const text = buildFinalMessage(rawText, entities, 4096);
  const data = await telegramApi(botToken, "sendMessage", {
    chat_id: CONFIG.TARGET_CHANNEL,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
  return { data, warning: null };
}

function resolvePhoto(msg) {
  const sourcePhotoId =
    Array.isArray(msg.photo) && msg.photo.length > 0
      ? msg.photo[msg.photo.length - 1].file_id
      : null;

  const hasCustom =
    CONFIG.CUSTOM_PHOTO_URL &&
    CONFIG.CUSTOM_PHOTO_URL.startsWith("http") &&
    !CONFIG.CUSTOM_PHOTO_URL.includes("USERNAME/REPO");

  if (CONFIG.PHOTO_MODE === "ALWAYS_CUSTOM") {
    return hasCustom ? CONFIG.CUSTOM_PHOTO_URL : sourcePhotoId;
  }
  if (CONFIG.PHOTO_MODE === "SOURCE_OR_CUSTOM") {
    return sourcePhotoId || (hasCustom ? CONFIG.CUSTOM_PHOTO_URL : null);
  }
  return sourcePhotoId;
}

function buildFinalMessage(rawText, entities, maxLen) {
  const footerPlain = CONFIG.FOOTER_TEXT || "";
  const footerHtml = escapeHtml(footerPlain);
  const maxBodyLen = Math.max(50, maxLen - footerPlain.length - 2);

  const { html, plain } = formatBody(rawText, entities);

  let bodyHtml = html;
  if (plain.length > maxBodyLen) {
    const sliced = plain
      .slice(0, maxBodyLen - 3)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
    bodyHtml = `${escapeHtml(sliced)}...`;
  }

  if (!bodyHtml.trim()) {
    return footerHtml.trim();
  }
  return `${bodyHtml}${footerHtml}`;
}

function formatBody(rawText, entities) {
  if (!rawText) return { html: "", plain: "" };

  const codeBlocks = [];
  let textWithPlaceholders = rawText;

  // محافظت از تگ‌های code و pre (برای کپی سریع اکانت‌ها و کدها بدون دستکاری)
  if (Array.isArray(entities) && entities.length > 0) {
    const codeEntities = entities
      .filter(
        (e) =>
          e &&
          (e.type === "code" || e.type === "pre") &&
          Number.isInteger(e.offset) &&
          Number.isInteger(e.length) &&
          e.offset >= 0 &&
          e.length > 0 &&
          e.offset + e.length <= rawText.length
      )
      .sort((a, b) => a.offset - b.offset);

    if (codeEntities.length > 0) {
      let built = "";
      let cursor = 0;
      for (const ent of codeEntities) {
        if (ent.offset < cursor) continue;
        if (ent.offset > cursor) {
          built += rawText.slice(cursor, ent.offset);
        }
        const idx =
          codeBlocks.push({
            tag: ent.type === "pre" ? "pre" : "code",
            content: rawText.slice(ent.offset, ent.offset + ent.length),
          }) - 1;
        built += `\u0000CB_${idx}\u0000`;
        cursor = ent.offset + ent.length;
      }
      if (cursor < rawText.length) {
        built += rawText.slice(cursor);
      }
      textWithPlaceholders = built;
    }
  }

  let cleaned = textWithPlaceholders;

  // حذف لینک‌ها و آیدی‌های کانال‌های دیگر (بدون آسیب به ایمیل‌ها و پسوردها)
  if (CONFIG.REMOVE_OLD_MENTIONS) {
    cleaned = cleaned.replace(
      /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/[a-zA-Z0-9_/+?=-]+/gi,
      ""
    );
    cleaned = cleaned.replace(
      /(?<![a-zA-Z0-9._%+-:@])(?<!:\s)@[a-zA-Z][a-zA-Z0-9_]{3,31}(?!\.[a-zA-Z]{2,})/g,
      ""
    );
  }

  cleaned = cleaned
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const plain = cleaned.replace(/\u0000CB_(\d+)\u0000/g, (_, idx) => {
    return codeBlocks[Number(idx)]?.content ?? "";
  });

  const html = escapeHtml(cleaned).replace(/\u0000CB_(\d+)\u0000/g, (_, idx) => {
    const block = codeBlocks[Number(idx)];
    if (!block) return "";
    const safeContent = escapeHtml(block.content);
    return block.tag === "pre"
      ? `<pre>${safeContent}</pre>`
      : `<code>${safeContent}</code>`;
  });

  return { html, plain };
}

async function replySafe(botToken, chatId, htmlText) {
  try {
    await telegramApi(botToken, "sendMessage", {
      chat_id: chatId,
      text: htmlText,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
  } catch (err) {
    console.error("Reply error:", err);
  }
}

async function telegramApi(botToken, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(`Telegram ${method} error: ${data.description || res.status}`);
  }
  return data;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
