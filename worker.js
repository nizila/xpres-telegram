const CONFIG = {
  SOURCE_CHANNEL: "xpressvpe", // نام کانال مبدا (بدون @)
  TARGET_CHANNEL: "@expressvpnlink", // نام کانال مقصد (با @)

  // لینک مستقیم عکس بنر شما در گیت‌هاب
  CUSTOM_PHOTO_URL: "https://raw.githubusercontent.com/nizila/xpres-telegram/main/banner.jpg",

  // "ALWAYS_CUSTOM"    => همیشه عکس اختصاصی خودتان را می‌گذارد
  // "SOURCE_OR_CUSTOM" => اگر پست مبدا عکس داشت همان را می‌گذارد، وگرنه عکس خودتان
  // "SOURCE_ONLY"      => فقط عکس مبدا، در غیر این صورت متن خالی
  PHOTO_MODE: "ALWAYS_CUSTOM",

  FOOTER_TEXT: "\n\n🆔 @expressvpnlink",
  REMOVE_OLD_MENTIONS: true,
  MAX_POSTS_PER_RUN: 5,
  BRIDGE_BASE_URL: "https://tg.i-c-a.su",
};

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runSync(env));
  },

  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/debug") {
      if (env.TEST_KEY && url.searchParams.get("key") !== env.TEST_KEY) {
        return new Response("Unauthorized", { status: 401 });
      }
      const diag = await runDiagnostics();
      return new Response(JSON.stringify(diag, null, 2), {
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }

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

    return new Response("Bot Worker is active.", {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  },
};

async function runDiagnostics() {
  const ch = encodeURIComponent(CONFIG.SOURCE_CHANNEL);
  const endpoints = [
    { name: "bridge_json", url: `${CONFIG.BRIDGE_BASE_URL}/json/${ch}?limit=5` },
    { name: "bridge_rss", url: `${CONFIG.BRIDGE_BASE_URL}/rss/${ch}?limit=5` },
  ];
  const results = {};

  for (const ep of endpoints) {
    try {
      const res = await fetch(ep.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          Accept: "application/json, application/xml, text/xml, */*",
        },
      });
      const body = await res.text();
      results[ep.name] = {
        status: res.status,
        length: body.length,
        preview: body.slice(0, 220),
      };
    } catch (err) {
      results[ep.name] = { error: err.message };
    }
  }
  return results;
}

async function runSync(env) {
  if (!env.BOT_TOKEN) {
    throw new Error("متغیر BOT_TOKEN در تنظیمات Cloudflare Secrets تعریف نشده است.");
  }
  if (!env.BOT_STATE) {
    throw new Error("فضای ذخیره‌سازی KV با نام BOT_STATE متصل نشده است.");
  }

  const { source, posts, errors } = await fetchChannelPosts(CONFIG.SOURCE_CHANNEL);
  if (posts.length === 0) {
    return {
      ok: false,
      message: "هیچ پستی از هیچ منبعی دریافت نشد.",
      errors,
      sent: 0,
    };
  }

  const kvKey = `last_id:${CONFIG.SOURCE_CHANNEL.toLowerCase()}`;
  const storedLastId = await env.BOT_STATE.get(kvKey);
  const lastId = storedLastId ? parseInt(storedLastId, 10) : null;

  let postsToSend = [];
  if (lastId === null || !Number.isFinite(lastId)) {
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

    await env.BOT_STATE.put(kvKey, String(latestSentId));

    if (sentCount < postsToSend.length) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  return {
    ok: true,
    source,
    checked: posts.length,
    sent: sentCount,
    lastId: latestSentId,
  };
}

async function fetchChannelPosts(channelUsername) {
  const errors = [];

  // منبع ۱: سرویس JSON بر پایه MadelineProto (بدون نیاز به باز بودن t.me/s)
  try {
    const jsonPosts = await fetchFromBridgeJson(channelUsername);
    if (jsonPosts.length > 0) {
      return { source: "tg.i-c-a.su/json", posts: jsonPosts, errors };
    }
    errors.push("bridge_json: 0 posts returned");
  } catch (err) {
    errors.push(`bridge_json: ${err.message}`);
  }

  // منبع ۲: خروجی RSS همان سرویس به عنوان پشتیبان
  try {
    const rssPosts = await fetchFromBridgeRss(channelUsername);
    if (rssPosts.length > 0) {
      return { source: "tg.i-c-a.su/rss", posts: rssPosts, errors };
    }
    errors.push("bridge_rss: 0 posts returned");
  } catch (err) {
    errors.push(`bridge_rss: ${err.message}`);
  }

  // منبع ۳: پیش‌نمایش عمومی تلگرام (در صورت تغییر کانال مبدا در آینده)
  try {
    const webPosts = await fetchFromTelegramWeb(channelUsername);
    if (webPosts.length > 0) {
      return { source: "t.me/s", posts: webPosts, errors };
    }
    errors.push("t.me/s: 0 posts returned");
  } catch (err) {
    errors.push(`t.me/s: ${err.message}`);
  }

  return { source: "none", posts: [], errors };
}

async function fetchFromBridgeJson(channelUsername) {
  const ch = encodeURIComponent(channelUsername);
  const url = `${CONFIG.BRIDGE_BASE_URL}/json/${ch}?limit=15`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      Accept: "application/json",
    },
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const data = await res.json();
  if (data.errors && !data.messages) {
    throw new Error(JSON.stringify(data.errors));
  }

  const rawMessages = Array.isArray(data.messages)
    ? data.messages
    : data.messages && typeof data.messages === "object"
      ? Object.values(data.messages)
      : [];

  const postsMap = new Map();

  for (const msg of rawMessages) {
    if (!msg || typeof msg !== "object") continue;
    if (msg._ === "messageService" || msg.action) continue;

    const id = parseInt(msg.id, 10);
    if (!Number.isFinite(id)) continue;

    const plainMessage = typeof msg.message === "string" ? msg.message : "";
    const rawHtmlText = entitiesToHtml(plainMessage, msg.entities);

    const hasPhoto = Boolean(
      msg.media &&
        (msg.media._ === "messageMediaPhoto" || msg.media.photo)
    );
    const photoUrl = hasPhoto
      ? `${CONFIG.BRIDGE_BASE_URL}/media/${ch}/${id}`
      : null;

    if (!plainMessage.trim() && !photoUrl) continue;

    postsMap.set(id, { id, rawHtmlText, photoUrl });
  }

  return Array.from(postsMap.values()).sort((a, b) => a.id - b.id);
}

async function fetchFromBridgeRss(channelUsername) {
  const ch = encodeURIComponent(channelUsername);
  const url = `${CONFIG.BRIDGE_BASE_URL}/rss/${ch}?limit=15`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      Accept: "application/rss+xml, application/xml, text/xml",
    },
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const xml = await res.text();
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const postsMap = new Map();

  for (const item of itemMatches) {
    const link = extractXmlTag(item, "link");
    const guid = extractXmlTag(item, "guid");
    const idMatch = (link || guid).match(/(?:\/|[?&]id=)(\d+)(?:[/?#&]|$)/);
    if (!idMatch) continue;

    const id = parseInt(idMatch[1], 10);
    if (!Number.isFinite(id)) continue;

    const descHtml = extractXmlTag(item, "description");
    let photoUrl = null;
    const imgMatch = descHtml.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    if (imgMatch) {
      photoUrl = imgMatch[1];
    } else {
      const encMatch = item.match(/<enclosure[^>]+url=["'](https?:\/\/[^"']+)["'][^>]*type=["']image\//i);
      if (encMatch) photoUrl = encMatch[1];
    }

    if (!descHtml.trim() && !photoUrl) continue;
    postsMap.set(id, { id, rawHtmlText: descHtml, photoUrl });
  }

  return Array.from(postsMap.values()).sort((a, b) => a.id - b.id);
}

async function fetchFromTelegramWeb(channelUsername) {
  const url = `https://t.me/s/${encodeURIComponent(channelUsername)}`;
  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const html = await response.text();
  const chunks = html.split(/<div[^>]*class="[^"]*\btgme_widget_message_wrap\b[^"]*"[^>]*>/i);
  const postsMap = new Map();

  for (let i = 1; i < chunks.length; i++) {
    const block = chunks[i];
    if (/class="[^"]*\bservice_message\b/i.test(block)) continue;

    const postMatch = block.match(/data-post="[^/"]+\/(\d+)"/i);
    if (!postMatch) continue;
    const id = parseInt(postMatch[1], 10);
    if (!Number.isFinite(id)) continue;

    const textMatch = block.match(
      /<div[^>]*class="[^"]*\bjs-message_text\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i
    );
    const rawHtmlText = textMatch ? textMatch[1] : "";

    let photoUrl = null;
    const photoTagMatch = block.match(
      /<a[^>]*class="[^"]*tgme_widget_message_photo_wrap[^"]*"[^>]*>/i
    );
    if (photoTagMatch) {
      const urlMatch = photoTagMatch[0].match(
        /background-image:\s*url\(['"]?(https?:\/\/[^'")]+)['"]?\)/i
      );
      if (urlMatch) photoUrl = urlMatch[1];
    }

    if (!rawHtmlText.trim() && !photoUrl) continue;
    postsMap.set(id, { id, rawHtmlText, photoUrl });
  }

  return Array.from(postsMap.values()).sort((a, b) => a.id - b.id);
}

function entitiesToHtml(text, entities) {
  if (!text) return "";
  if (!Array.isArray(entities) || entities.length === 0) {
    return escapeHtml(text);
  }

  const codeEntities = entities
    .filter(
      (e) =>
        e &&
        (e._ === "messageEntityCode" || e._ === "messageEntityPre") &&
        Number.isInteger(e.offset) &&
        Number.isInteger(e.length) &&
        e.offset >= 0 &&
        e.length > 0 &&
        e.offset + e.length <= text.length
    )
    .sort((a, b) => a.offset - b.offset);

  if (codeEntities.length === 0) {
    return escapeHtml(text);
  }

  let result = "";
  let cursor = 0;

  for (const ent of codeEntities) {
    if (ent.offset < cursor) continue;
    if (ent.offset > cursor) {
      result += escapeHtml(text.slice(cursor, ent.offset));
    }
    const codeSlice = text.slice(ent.offset, ent.offset + ent.length);
    result += `<code>${escapeHtml(codeSlice)}</code>`;
    cursor = ent.offset + ent.length;
  }

  if (cursor < text.length) {
    result += escapeHtml(text.slice(cursor));
  }

  return result;
}

function extractXmlTag(block, tagName) {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = block.match(re);
  if (!match) return "";
  const val = match[1].trim();
  const cdataMatch = val.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  if (cdataMatch) return cdataMatch[1];
  return decodeHtmlEntities(val);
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
      if (/unauthorized|chat not found|not enough rights|kicked|forbidden/i.test(msg)) {
        throw err;
      }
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

  let text = rawHtml
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div)>/gi, "\n");

  const codeBlocks = [];
  text = text.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    const cleanInner = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""));
    const index = codeBlocks.push(cleanInner) - 1;
    return `__CODE_BLOCK_${index}__`;
  });

  text = text.replace(/<[^>]+>/g, "");
  text = decodeHtmlEntities(text);

  if (CONFIG.REMOVE_OLD_MENTIONS) {
    text = text.replace(
      /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/[a-zA-Z0-9_/+?=-]+/gi,
      ""
    );
    // حذف آیدی کانال‌ها بدون آسیب به ایمیل‌ها یا پسوردهای بعد از دونقطه
    text = text.replace(
      /(?<![a-zA-Z0-9._%+-:])(?<!:\s)@[a-zA-Z0-9_]{4,}(?!\.[a-zA-Z]{2,})/g,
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
