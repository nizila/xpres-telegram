const CONFIG = {
  SOURCE_CHANNEL: "xpressvpe", // نام کانال مبدا (بدون @)
  TARGET_CHANNEL: "@expressvpnlink", // نام کانال مقصد (با @)

  // لینک مستقیم عکسی که می‌خواهید همراه پست‌ها ارسال شود (از گیت‌هاب خودتان)
  CUSTOM_PHOTO_URL: "https://raw.githubusercontent.com/USERNAME/REPO/main/banner.jpg",

  // حالت انتخاب عکس:
  // "ALWAYS_CUSTOM"    => همیشه عکس اختصاصی خودتان را می‌گذارد (بهترین گزینه اگر عکس‌های مبدا واترمارک دارند)
  // "SOURCE_OR_CUSTOM" => اگر پست مبدا عکس داشت همان را می‌گذارد، وگرنه عکس خودتان را می‌گذارد
  // "SOURCE_ONLY"      => فقط اگر مبدا عکس داشت می‌گذارد، وگرنه فقط متن می‌فرستد
  PHOTO_MODE: "ALWAYS_CUSTOM",

  FOOTER_TEXT: "\n\n🆔 @expressvpnlink", // متن و آیدی پایین هر پست
  REMOVE_OLD_MENTIONS: true, // حذف آیدی‌ها و لینک‌های کانال‌های دیگر از متن
  MAX_POSTS_PER_RUN: 5, // حداکثر تعداد پست در هر بار اجرا (برای جلوگیری از محدودیت تلگرام)
};

export default {
  // اجرای خودکار با زمان‌بندی (Cron Trigger)
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runSync(env));
  },

  // اجرای دستی برای تست از طریق مرورگر
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/run") {
      if (env.TEST_KEY && url.searchParams.get("key") !== env.TEST_KEY) {
        return new Response("Unauthorized", { status: 401 });
      }
      try {
        const result = await runSync(env);
        return new Response(JSON.stringify(result, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ ok: false, error: err.message }, null, 2),
          { status: 500, headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      }
    }
if (url.pathname === "/debug") {
      if (env.TEST_KEY && url.searchParams.get("key") !== env.TEST_KEY) {
        return new Response("Unauthorized", { status: 401 });
      }
      const res = await fetch(`https://t.me/s/${encodeURIComponent(CONFIG.SOURCE_CHANNEL)}`, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        },
      });
      const html = await res.text();
      const info = {
        requestedChannel: CONFIG.SOURCE_CHANNEL,
        finalUrl: res.url,
        status: res.status,
        htmlLength: html.length,
        hasMessageWrap: html.includes("tgme_widget_message_wrap"),
        hasMessageText: html.includes("tgme_widget_message_text"),
        hasDataPost: html.includes("data-post="),
        title: (html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || null,
      };
      return new Response(JSON.stringify(info, null, 2), {
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
    return new Response("Bot Worker is active.", {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  },
};

async function runSync(env) {
  if (!env.BOT_TOKEN) {
    throw new Error("متغیر BOT_TOKEN در تنظیمات Cloudflare Secrets تعریف نشده است.");
  }
  if (!env.BOT_STATE) {
    throw new Error("فضای ذخیره‌سازی KV با نام BOT_STATE متصل نشده است.");
  }

  const posts = await fetchChannelPosts(CONFIG.SOURCE_CHANNEL);
  if (posts.length === 0) {
    return { ok: true, message: "هیچ پستی در صفحه عمومی کانال مبدا پیدا نشد.", sent: 0 };
  }

  const kvKey = `last_id:${CONFIG.SOURCE_CHANNEL.toLowerCase()}`;
  const storedLastId = await env.BOT_STATE.get(kvKey);
  const lastId = storedLastId ? parseInt(storedLastId, 10) : null;

  let postsToSend = [];
  if (lastId === null || !Number.isFinite(lastId)) {
    // در اولین اجرا فقط آخرین پست ارسال می‌شود تا کانال با پست‌های قدیمی پر نشود
    postsToSend = [posts[posts.length - 1]];
  } else {
    postsToSend = posts
      .filter((p) => p.id > lastId)
      .slice(0, CONFIG.MAX_POSTS_PER_RUN);
  }

  let sentCount = 0;
  let latestSentId = lastId;

  for (const post of postsToSend) {
    await sendPostToTarget(env.BOT_TOKEN, post);
    latestSentId = post.id;
    sentCount++;

    // ذخیره فوری شماره پست ارسال‌شده برای جلوگیری از ارسال تکراری
    await env.BOT_STATE.put(kvKey, String(latestSentId));

    if (sentCount < postsToSend.length) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  return {
    ok: true,
    checked: posts.length,
    sent: sentCount,
    lastId: latestSentId,
  };
}

async function fetchChannelPosts(channelUsername) {
  const url = `https://t.me/s/${encodeURIComponent(channelUsername)}`;
  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });

  if (!response.ok) {
    throw new Error(`خطا در خواندن کانال مبدا (HTTP ${response.status})`);
  }

  const html = await response.text();
  const chunks = html.split(/<div[^>]*class="[^"]*\btgme_widget_message_wrap\b[^"]*"[^>]*>/i);
  const postsMap = new Map();

  for (let i = 1; i < chunks.length; i++) {
    const block = chunks[i];

    // نادیده گرفتن پیام‌های سیستمی (مثل تغییر عکس پروفایل یا پین کردن پیام)
    if (/class="[^"]*\bservice_message\b/i.test(block)) continue;

    // استخراج شناسه عددی پست
    const postMatch = block.match(/data-post="[^/"]+\/(\d+)"/i);
    if (!postMatch) continue;
    const id = parseInt(postMatch[1], 10);
    if (!Number.isFinite(id)) continue;

    // استخراج متن اصلی پیام (جدا از متن ریپلای)
    const textMatch = block.match(
      /<div[^>]*class="[^"]*\bjs-message_text\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i
    );
    const rawHtmlText = textMatch ? textMatch[1] : "";

    // استخراج لینک عکس پست در صورت وجود
    let photoUrl = null;
    const photoTagMatch = block.match(
      /<a[^>]*class="[^"]*tgme_widget_message_photo_wrap[^"]*"[^>]*>/i
    );
    if (photoTagMatch) {
      const urlMatch = photoTagMatch[0].match(
        /background-image:\s*url\(['"]?(https?:\/\/[^'")]+)['"]?\)/i
      );
      if (urlMatch) {
        photoUrl = urlMatch[1];
      }
    }

    if (!rawHtmlText.trim() && !photoUrl) continue;

    postsMap.set(id, { id, rawHtmlText, photoUrl });
  }

  return Array.from(postsMap.values()).sort((a, b) => a.id - b.id);
}

function resolvePhotoUrl(post) {
  const hasCustom =
    CONFIG.CUSTOM_PHOTO_URL &&
    CONFIG.CUSTOM_PHOTO_URL.startsWith("http") &&
    !CONFIG.CUSTOM_PHOTO_URL.includes("USERNAME/REPO");

  if (CONFIG.PHOTO_MODE === "ALWAYS_CUSTOM") {
    return hasCustom ? CONFIG.CUSTOM_PHOTO_URL : post.photoUrl;
  }
  if (CONFIG.PHOTO_MODE === "SOURCE_OR_CUSTOM") {
    return post.photoUrl || (hasCustom ? CONFIG.CUSTOM_PHOTO_URL : null);
  }
  return post.photoUrl || null;
}

async function sendPostToTarget(botToken, post) {
  const photoUrl = resolvePhotoUrl(post);

  if (photoUrl) {
    const caption = buildFinalMessage(post.rawHtmlText, 1024);
    try {
      await telegramApi(botToken, "sendPhoto", {
        chat_id: CONFIG.TARGET_CHANNEL,
        photo: photoUrl,
        caption,
        parse_mode: "HTML",
      });
      return;
    } catch (err) {
      const msg = err.message || "";
      // اگر خطا مربوط به توکن یا دسترسی ادمین بود، متوقف شو و گزارش بده
      if (/unauthorized|chat not found|not enough rights|kicked|forbidden/i.test(msg)) {
        throw err;
      }
      // اگر فقط لینک عکس مشکل داشت، پست را به صورت متنی بفرست تا از دست نرود
    }
  }

  const text = buildFinalMessage(post.rawHtmlText, 4096);
  await telegramApi(botToken, "sendMessage", {
    chat_id: CONFIG.TARGET_CHANNEL,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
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

function buildFinalMessage(rawHtml, maxLen) {
  const footerPlain = CONFIG.FOOTER_TEXT || "";
  const footerHtml = escapeHtml(footerPlain);
  const maxBodyLen = Math.max(50, maxLen - footerPlain.length - 5);

  let bodyHtml = formatBodyHtml(rawHtml);
  const plainBody = bodyHtml.replace(/<\/?code>/g, "");

  if (plainBody.length > maxBodyLen) {
    const sliced = plainBody
      .slice(0, maxBodyLen - 3)
      .replace(/&[a-zA-Z0-9#]*$/, "");
    bodyHtml = `${sliced}...`;
  }

  if (!bodyHtml.trim()) {
    return footerHtml.trim();
  }
  return `${bodyHtml}${footerHtml}`;
}

function formatBodyHtml(rawHtml) {
  if (!rawHtml) return "";

  let text = rawHtml.replace(/<br\s*\/?>/gi, "\n");

  // محافظت از تگ‌های <code> (برای کپی سریع کدها و اکانت‌ها)
  const codeBlocks = [];
  text = text.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    const cleanInner = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""));
    const index = codeBlocks.push(cleanInner) - 1;
    return `__CODE_BLOCK_${index}__`;
  });

  // حذف بقیه تگ‌های HTML
  text = text.replace(/<[^>]+>/g, "");
  text = decodeHtmlEntities(text);

  // پاکسازی لینک‌ها و آیدی‌های کانال مبدا (بدون آسیب به ایمیل‌ها)
  if (CONFIG.REMOVE_OLD_MENTIONS) {
    text = text.replace(
      /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/[a-zA-Z0-9_/+?=-]+/gi,
      ""
    );
    text = text.replace(
      /(?<![a-zA-Z0-9._%+-])@[a-zA-Z0-9_]{4,}(?!\.[a-zA-Z]{2,})/g,
      ""
    );
  } else {
    const srcEscaped = CONFIG.SOURCE_CHANNEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`@${srcEscaped}`, "gi"), CONFIG.TARGET_CHANNEL);
    text = text.replace(
      new RegExp(`(?:https?:\\/\\/)?(?:t\\.me|telegram\\.me)\\/${srcEscaped}`, "gi"),
      CONFIG.TARGET_CHANNEL
    );
  }

  text = text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  let safeHtml = escapeHtml(text);

  safeHtml = safeHtml.replace(/__CODE_BLOCK_(\d+)__/g, (_, idx) => {
    const content = codeBlocks[Number(idx)] ?? "";
    return `<code>${escapeHtml(content)}</code>`;
  });

  return safeHtml;
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function decodeHtmlEntities(str) {
  const named = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
    "&apos;": "'",
    "&nbsp;": " ",
  };
  return str
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (m) => named[m.toLowerCase()] || m)
    .replace(/&#(\d+);/g, (m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : m;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : m;
    });
}
