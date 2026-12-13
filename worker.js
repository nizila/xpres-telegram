const CONFIG = {
  TARGET_CHANNEL: "@expressvpnlinks", // کانال مقصد (با @)

  // لیست عکس‌های ExpressVPN (می‌توانید لینک مستقیم یا file_id تلگرام بگذارید)
  // اگر بیش از یک عکس بگذارید، برای هر پست به‌صورت تصادفی یکی انتخاب می‌شود
  CUSTOM_PHOTOS: [
    "https://raw.githubusercontent.com/nizila/xpres-telegram/main/banner.jpg",
  ],

  // حالت انتخاب عکس:
  // "ALWAYS_CUSTOM"    => همیشه عکس اختصاصی ExpressVPN شما را می‌گذارد
  // "SOURCE_OR_CUSTOM" => اگر پست فورواردی عکس داشت همان را می‌گذارد، وگرنه عکس شما
  // "SOURCE_ONLY"      => فقط عکس خود پست فورواردی
  PHOTO_MODE: "ALWAYS_CUSTOM",

  FOOTER_TEXT: "\n\n🆔 @expressvpnlinks", // متن و آیدی پایین هر پست
  REMOVE_OLD_MENTIONS: true, // حذف آیدی و لینک کانال‌های دیگر
  REMOVE_HASHTAGS: true, // حذف هشتگ‌های کانال مبدا (مثل #𝗘𝗫𝗣𝗥𝗘𝗦𝗦𝗩𝗣𝗡)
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

  if (adminIds.length === 0) {
    await replySafe(
      env.BOT_TOKEN,
      chatId,
      `🔒 ربات هنوز روی اکانت شما قفل نشده است.\n\nآیدی عددی شما: <code>${userId}</code>\n\nاین عدد را در پنل کلودفلر در بخش <b>Variables and Secrets</b> با نام <code>ADMIN_ID</code> ذخیره کنید.`
    );
    return;
  }

  if (!adminIds.includes(userId)) {
    return;
  }

  // استخراج file_id هر عکس با ارسال عکس به همراه کپشن /photoid
  if (
    Array.isArray(msg.photo) &&
    msg.photo.length > 0 &&
    msg.caption &&
    /^\/(photoid|getphoto)\b/i.test(msg.caption.trim())
  ) {
    const fileId = msg.photo[msg.photo.length - 1].file_id;
    await replySafe(
      env.BOT_TOKEN,
      chatId,
      `🖼 <b>کد عکس (file_id):</b>\n<code>${escapeHtml(fileId)}</code>\n\nاین کد را داخل لیست <code>CUSTOM_PHOTOS</code> در فایل <code>worker.js</code> قرار دهید.`
    );
    return;
  }

  if (msg.text && /^\/(start|help|id)\b/i.test(msg.text.trim())) {
    await replySafe(
      env.BOT_TOKEN,
      chatId,
      `✅ ربات فعال و آماده است.\nآیدی شما: <code>${userId}</code>\nکانال مقصد: ${escapeHtml(CONFIG.TARGET_CHANNEL)}\n\n• برای انتشار پست، پیام را فوروارد کنید.\n• برای گرفتن کد عکس بنر، یک عکس با کپشن <code>/photoid</code> بفرستید.`
    );
    return;
  }

  const rawText = msg.text ?? msg.caption ?? "";
  const entities = msg.entities ?? msg.caption_entities ?? [];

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

  const validCustomPhotos = (CONFIG.CUSTOM_PHOTOS || [])
    .map((p) => (typeof p === "string" ? p.trim() : ""))
    .filter((p) => p && !p.includes("USERNAME/REPO"));

  const customPhoto =
    validCustomPhotos.length > 0
      ? validCustomPhotos[Math.floor(Math.random() * validCustomPhotos.length)]
      : null;

  if (CONFIG.PHOTO_MODE === "ALWAYS_CUSTOM") {
    return customPhoto || sourcePhotoId;
  }
  if (CONFIG.PHOTO_MODE === "SOURCE_OR_CUSTOM") {
    return sourcePhotoId || customPhoto;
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

  // محافظت از خطوط ایمیل و پسورد تا کاراکترهای @ و # داخل پسوردها پاک نشوند
  const credLineRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\s*:/;
  const cleanedLines = textWithPlaceholders.split("\n").map((line) => {
    if (credLineRe.test(line)) {
      return line;
    }

    let out = line;

    if (CONFIG.REMOVE_OLD_MENTIONS) {
      out = out.replace(
        /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/[a-zA-Z0-9_/+?=-]+/gi,
        ""
      );
      out = out.replace(
        /(?<![a-zA-Z0-9._%+-:@])(?<!:[ \t]+)@[a-zA-Z][a-zA-Z0-9_]{3,31}(?!\.[a-zA-Z]{2,})/g,
        ""
      );
    }

    // حذف هشتگ‌های معمولی، فارسی و فونت‌های خاص یونیکد (مثل #𝗘𝗫𝗣𝗥𝗘𝗦𝗦𝗩𝗣𝗡)
    if (CONFIG.REMOVE_HASHTAGS) {
      out = out.replace(
        /(?<![\p{L}\p{N}_:])(?<!:[ \t]+)#(?=[^\s]*\p{L})[\p{L}\p{N}_\u200c-]+/gu,
        ""
      );
    }

    return out;
  });

  const cleaned = cleanedLines
    .join("\n")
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
