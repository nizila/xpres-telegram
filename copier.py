import hashlib
import html
import json
import os
import re
import time
import xml.etree.ElementTree as ET
from urllib.parse import quote
import requests
from bs4 import BeautifulSoup

CONFIG = {
    "SOURCE_CHANNEL": "xpressvpe",
    "TELEMETRIO_SLUG": "1612015845-xpressvpe",
    "TARGET_CHANNEL": "@expressvpnlink",
    "KV_NAMESPACE_ID": "f64995adbdc44315a343608b4195bd36",
    # لینک مستقیم عکس بنر شما در گیت‌هاب
    "CUSTOM_PHOTO_URL": "https://raw.githubusercontent.com/nizila/xpres-telegram/main/banner.jpg",
    # "ALWAYS_CUSTOM"    => همیشه عکس اختصاصی خودتان
    # "SOURCE_OR_CUSTOM" => عکس پست مبدا، در نبود آن عکس خودتان
    # "SOURCE_ONLY"      => فقط عکس مبدا
    "PHOTO_MODE": "ALWAYS_CUSTOM",
    "FOOTER_TEXT": "\n\n🆔 @expressvpnlink",
    "REMOVE_OLD_MENTIONS": True,
    "MAX_POSTS_PER_RUN": 5,
    "BRIDGE_BASE_URL": "https://tg.i-c-a.su",
}

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
}


def require_env(name: str) -> str:
    val = os.environ.get(name, "").strip()
    if not val:
        raise RuntimeError(f"Secret '{name}' در تنظیمات GitHub Actions تعریف نشده است.")
    return val


def kv_url(account_id: str, key: str) -> str:
    return (
        f"https://api.cloudflare.com/client/v4/accounts/{account_id}"
        f"/storage/kv/namespaces/{CONFIG['KV_NAMESPACE_ID']}/values/{quote(key, safe='')}"
    )


def kv_get_raw(account_id: str, api_token: str, key: str) -> str | None:
    res = requests.get(
        kv_url(account_id, key),
        headers={"Authorization": f"Bearer {api_token}"},
        timeout=20,
    )
    if res.status_code == 404:
        return None
    if not res.ok:
        raise RuntimeError(f"خطا در خواندن Cloudflare KV ({res.status_code}): {res.text[:200]}")
    return res.text


def kv_put_raw(account_id: str, api_token: str, key: str, value: str) -> None:
    res = requests.put(
        kv_url(account_id, key),
        headers={
            "Authorization": f"Bearer {api_token}",
            "Content-Type": "text/plain; charset=utf-8",
        },
        data=value.encode("utf-8"),
        timeout=20,
    )
    if not res.ok:
        raise RuntimeError(f"خطا در ذخیره Cloudflare KV ({res.status_code}): {res.text[:200]}")


def fetch_with_retry(url: str, accept: str = "*/*") -> requests.Response:
    req_headers = {**HEADERS, "Accept": accept}
    res = requests.get(url, headers=req_headers, timeout=25)
    if res.status_code == 429:
        retry_after = res.headers.get("Retry-After", "")
        cache_status = res.headers.get("Cache-Status", "")
        print(f"هشدار 429 از {url} | Retry-After={retry_after} | Cache-Status={cache_status}")
        if retry_after.isdigit() and int(retry_after) <= 25:
            wait_sec = int(retry_after) + 1
            print(f"انتظار به مدت {wait_sec} ثانیه و تلاش مجدد...")
            time.sleep(wait_sec)
            res = requests.get(url, headers=req_headers, timeout=25)
    return res


def utf16_entities_to_html(text: str, entities: list | None) -> str:
    if not text:
        return ""
    if not isinstance(entities, list) or not entities:
        return html.escape(text)

    raw_utf16 = text.encode("utf-16-le")
    total_units = len(raw_utf16) // 2

    code_entities = [
        e for e in entities
        if isinstance(e, dict)
        and e.get("_") in ("messageEntityCode", "messageEntityPre")
        and isinstance(e.get("offset"), int)
        and isinstance(e.get("length"), int)
        and e["offset"] >= 0
        and e["length"] > 0
        and e["offset"] + e["length"] <= total_units
    ]
    if not code_entities:
        return html.escape(text)

    code_entities.sort(key=lambda e: e["offset"])
    parts: list[str] = []
    cursor = 0

    for ent in code_entities:
        off, length = ent["offset"], ent["length"]
        if off < cursor:
            continue
        if off > cursor:
            segment = raw_utf16[cursor * 2 : off * 2].decode("utf-16-le", errors="ignore")
            parts.append(html.escape(segment))
        code_seg = raw_utf16[off * 2 : (off + length) * 2].decode("utf-16-le", errors="ignore")
        parts.append(f"<code>{html.escape(code_seg)}</code>")
        cursor = off + length

    if cursor < total_units:
        tail = raw_utf16[cursor * 2 :].decode("utf-16-le", errors="ignore")
        parts.append(html.escape(tail))

    return "".join(parts)


def fetch_from_bridge_json(channel: str) -> list[dict]:
    ch = quote(channel)
    url = f"{CONFIG['BRIDGE_BASE_URL']}/json/{ch}?limit=15"
    res = fetch_with_retry(url, accept="application/json")
    if not res.ok:
        raise RuntimeError(f"HTTP {res.status_code}")

    data = res.json()
    raw_messages = data.get("messages")
    if isinstance(raw_messages, dict):
        raw_messages = list(raw_messages.values())
    if not isinstance(raw_messages, list):
        raise RuntimeError(f"ساختار نامعتبر: {str(data)[:150]}")

    posts: dict[int, dict] = {}
    for msg in raw_messages:
        if not isinstance(msg, dict):
            continue
        if msg.get("_") == "messageService" or msg.get("action"):
            continue
        msg_id = msg.get("id")
        if not isinstance(msg_id, int):
            continue

        plain = msg.get("message") or ""
        raw_html = utf16_entities_to_html(plain, msg.get("entities"))
        media = msg.get("media")
        has_photo = isinstance(media, dict) and (
            media.get("_") == "messageMediaPhoto" or bool(media.get("photo"))
        )
        photo_url = f"{CONFIG['BRIDGE_BASE_URL']}/media/{ch}/{msg_id}" if has_photo else None

        if not plain.strip() and not photo_url:
            continue
        posts[msg_id] = {"id": msg_id, "raw_html": raw_html, "photo_url": photo_url}

    return [posts[k] for k in sorted(posts.keys())]


def fetch_from_rss(url: str) -> list[dict]:
    res = fetch_with_retry(url, accept="application/rss+xml, application/xml, text/xml")
    if not res.ok:
        raise RuntimeError(f"HTTP {res.status_code}")

    root = ET.fromstring(res.text)
    posts: dict[int, dict] = {}

    for item in root.findall(".//item"):
        link = (item.findtext("link") or "").strip()
        guid = (item.findtext("guid") or "").strip()
        id_match = re.search(r"(?:/|[?&]id=)(\d+)(?:[/?#&]|$)", link or guid)
        if not id_match:
            continue
        msg_id = int(id_match.group(1))
        desc = item.findtext("description") or ""

        photo_url = None
        img_match = re.search(r'<img[^>]+src=["\'](https?://[^"\']+)["\']', desc, re.I)
        if img_match:
            photo_url = img_match.group(1)
        else:
            enc = item.find("enclosure")
            if enc is not None and (enc.attrib.get("type", "").startswith("image/")):
                photo_url = enc.attrib.get("url")

        if not desc.strip() and not photo_url:
            continue
        posts[msg_id] = {"id": msg_id, "raw_html": desc, "photo_url": photo_url}

    return [posts[k] for k in sorted(posts.keys())]


def fetch_from_telemetrio(channel: str, slug: str) -> list[dict]:
    urls = [
        f"https://telemetr.io/en/channels/{slug}/posts",
        f"https://telemetr.io/en/channels/{slug}",
    ]
    last_err = "no response"

    for url in urls:
        res = requests.get(url, headers={**HEADERS, "Accept": "text/html"}, timeout=25)
        if not res.ok:
            last_err = f"HTTP {res.status_code} ({url})"
            continue

        soup = BeautifulSoup(res.text, "html.parser")
        extracted: list[dict] = []
        seen_blocks: set[str] = set()

        # روش ۱: استخراج از JSON داخلی صفحه (در صورت وجود)
        for script in soup.find_all("script"):
            content = script.string or ""
            if not content or channel.lower() not in content.lower():
                continue
            for m in re.finditer(r'"(?:text|message|caption)"\s*:\s*"((?:\\.|[^"\\]){20,3000})"', content):
                try:
                    decoded = json.loads(f'"{m.group(1)}"')
                except Exception:
                    continue
                if channel.lower() in decoded.lower() or "vpn" in decoded.lower():
                    key = make_fingerprint(decoded)
                    if key not in seen_blocks:
                        seen_blocks.add(key)
                        extracted.append({"id": None, "raw_html": html.escape(decoded), "photo_url": None})

        # روش ۲: استخراج مستقیم بلوک‌های پست که شامل لینک کانال مبدا هستند
        if not extracted:
            pattern = re.compile(rf"t\.me/{re.escape(channel)}", re.I)
            matches = soup.find_all(string=pattern)
            for node in matches:
                el = node.parent
                best = None
                while el and el.name not in ("body", "html", "[document]"):
                    txt = el.get_text("\n", strip=True)
                    count = len(pattern.findall(txt))
                    if count == 1 and 20 <= len(txt) <= 2500:
                        best = el
                    elif count > 1:
                        break
                    el = el.parent

                if best is not None:
                    raw_text = best.get_text("\n", strip=True)
                    key = make_fingerprint(raw_text)
                    if key not in seen_blocks:
                        seen_blocks.add(key)
                        img = best.find("img", src=re.compile(r"^https?://"))
                        photo_url = img["src"] if img and "avatar" not in img["src"].lower() else None
                        extracted.append({"id": None, "raw_html": html.escape(raw_text), "photo_url": photo_url})

        if extracted:
            # Telemetrio پست‌ها را از جدید به قدیم نشان می‌دهد؛ برعکس می‌کنیم تا جدیدترین آخر باشد
            extracted.reverse()
            return extracted

        last_err = f"0 posts parsed from {url} (len={len(res.text)})"

    raise RuntimeError(last_err)


def fetch_channel_posts() -> tuple[str, list[dict], list[str]]:
    ch = CONFIG["SOURCE_CHANNEL"]
    errors: list[str] = []

    sources = [
        ("tg.i-c-a.su/json", lambda: fetch_from_bridge_json(ch)),
        ("tg.i-c-a.su/rss", lambda: fetch_from_rss(f"{CONFIG['BRIDGE_BASE_URL']}/rss/{quote(ch)}?limit=15")),
        ("telemetr.io", lambda: fetch_from_telemetrio(ch, CONFIG["TELEMETRIO_SLUG"])),
        ("rsshub", lambda: fetch_from_rss(f"https://rsshub.pseudoyu.com/telegram/channel/{quote(ch)}")),
    ]

    for name, fn in sources:
        try:
            posts = fn()
            if posts:
                return name, posts, errors
            errors.append(f"{name}: 0 posts")
        except Exception as err:
            errors.append(f"{name}: {err}")

    return "none", [], errors


def format_body_html(raw_html: str) -> tuple[str, str]:
    if not raw_html:
        return "", ""

    text = re.sub(r"<br\s*/?>", "\n", raw_html, flags=re.I)
    text = re.sub(r"</(?:p|div)>", "\n", text, flags=re.I)
    code_blocks: list[str] = []

    def save_code(match: re.Match) -> str:
        inner = re.sub(r"<[^>]+>", "", match.group(1))
        idx = len(code_blocks)
        code_blocks.append(html.unescape(inner))
        return f"__CODE_BLOCK_{idx}__"

    text = re.sub(r"<pre[^>]*>([\s\S]*?)</pre>", save_code, text, flags=re.I)
    text = re.sub(r"<code[^>]*>([\s\S]*?)</code>", save_code, text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = html.unescape(text)

    if CONFIG["REMOVE_OLD_MENTIONS"]:
        text = re.sub(
            r"(?:https?://)?(?:www\.)?(?:t\.me|telegram\.me)/[a-zA-Z0-9_/+?=-]+",
            "",
            text,
            flags=re.I,
        )
        # حذف آیدی کانال‌ها بدون آسیب به ایمیل‌ها و پسوردها
        text = re.sub(
            r"(?<!:\s)(?:^|(?<=\s))@[a-zA-Z][a-zA-Z0-9_]{3,}(?=$|\s|[.,!?;)\]])",
            "",
            text,
        )
    else:
        src_esc = re.escape(CONFIG["SOURCE_CHANNEL"])
        text = re.sub(rf"@{src_esc}", CONFIG["TARGET_CHANNEL"], text, flags=re.I)
        text = re.sub(
            rf"(?:https?://)?(?:t\.me|telegram\.me)/{src_esc}",
            CONFIG["TARGET_CHANNEL"],
            text,
            flags=re.I,
        )

    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()

    plain_text = re.sub(r"__CODE_BLOCK_(\d+)__", lambda m: code_blocks[int(m.group(1))], text)
    safe_html = html.escape(text)
    safe_html = re.sub(
        r"__CODE_BLOCK_(\d+)__",
        lambda m: f"<code>{html.escape(code_blocks[int(m.group(1))])}</code>",
        safe_html,
    )
    return safe_html, plain_text


def make_fingerprint(raw_text: str) -> str:
    _, plain = format_body_html(raw_text)
    normalized = re.sub(r"\s+", " ", plain).strip().lower()
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:16]


def build_final_message(raw_html: str, max_len: int) -> str:
    footer_plain = CONFIG["FOOTER_TEXT"] or ""
    footer_html = html.escape(footer_plain)
    max_body_len = max(50, max_len - len(footer_plain) - 5)

    body_html, body_plain = format_body_html(raw_html)
    if len(body_plain) > max_body_len:
        body_html = html.escape(body_plain[: max_body_len - 3].rstrip() + "...")

    if not body_html.strip():
        return footer_html.strip()
    return f"{body_html}{footer_html}"


def resolve_photo_url(post: dict) -> str | None:
    custom = CONFIG["CUSTOM_PHOTO_URL"]
    has_custom = custom.startswith("http") and "USERNAME/REPO" not in custom
    mode = CONFIG["PHOTO_MODE"]

    if mode == "ALWAYS_CUSTOM":
        return custom if has_custom else post.get("photo_url")
    if mode == "SOURCE_OR_CUSTOM":
        return post.get("photo_url") or (custom if has_custom else None)
    return post.get("photo_url")


def telegram_api(bot_token: str, method: str, payload: dict) -> dict:
    res = requests.post(
        f"https://api.telegram.org/bot{bot_token}/{method}",
        json=payload,
        timeout=30,
    )
    data = res.json()
    if not res.ok or not data.get("ok"):
        raise RuntimeError(f"Telegram {method} error: {data.get('description', res.status_code)}")
    return data


def send_post(bot_token: str, post: dict) -> None:
    photo_url = resolve_photo_url(post)
    if photo_url:
        caption = build_final_message(post["raw_html"], 1024)
        try:
            telegram_api(
                bot_token,
                "sendPhoto",
                {
                    "chat_id": CONFIG["TARGET_CHANNEL"],
                    "photo": photo_url,
                    "caption": caption,
                    "parse_mode": "HTML",
                },
            )
            return
        except RuntimeError as err:
            if re.search(r"unauthorized|chat not found|not enough rights|kicked|forbidden", str(err), re.I):
                raise
            print(f"خطا در ارسال عکس ({err})؛ ارسال به صورت متنی انجام می‌شود.")

    text = build_final_message(post["raw_html"], 4096)
    telegram_api(
        bot_token,
        "sendMessage",
        {
            "chat_id": CONFIG["TARGET_CHANNEL"],
            "text": text,
            "parse_mode": "HTML",
            "disable_web_page_preview": True,
        },
    )


def main() -> None:
    bot_token = require_env("BOT_TOKEN")
    cf_account = require_env("CLOUDFLARE_ACCOUNT_ID")
    cf_token = require_env("CLOUDFLARE_API_TOKEN")

    source, posts, errors = fetch_channel_posts()
    print(f"منبع موفق: {source} | تعداد پست دریافت‌شده: {len(posts)}")
    if errors:
        print("گزارش خطای منابع دیگر:", json.dumps(errors, ensure_ascii=False))

    if not posts:
        raise RuntimeError("هیچ پستی از منابع بدون اکانت دریافت نشد: " + " | ".join(errors))

    ch_key = CONFIG["SOURCE_CHANNEL"].lower()
    last_id_raw = kv_get_raw(cf_account, cf_token, f"last_id:{ch_key}")
    last_id = int(last_id_raw.strip()) if last_id_raw and last_id_raw.strip().isdigit() else None

    hashes_raw = kv_get_raw(cf_account, cf_token, f"seen_hashes:{ch_key}")
    seen_hashes: list[str] = []
    if hashes_raw:
        try:
            parsed = json.loads(hashes_raw)
            if isinstance(parsed, list):
                seen_hashes = [str(x) for x in parsed]
        except Exception:
            pass
    seen_set = set(seen_hashes)

    is_first_run = last_id is None and len(seen_hashes) == 0

    if is_first_run:
        # در اولین اجرا فقط آخرین پست ارسال می‌شود تا کانال با پست‌های قدیمی پر نشود
        posts_to_send = [posts[-1]]
        for p in posts[:-1]:
            fp = make_fingerprint(p["raw_html"])
            if fp not in seen_set:
                seen_hashes.append(fp)
                seen_set.add(fp)
    else:
        posts_to_send = []
        for p in posts:
            fp = make_fingerprint(p["raw_html"])
            if fp in seen_set:
                continue
            if p["id"] is not None and last_id is not None and p["id"] <= last_id:
                continue
            posts_to_send.append(p)
        posts_to_send = posts_to_send[: CONFIG["MAX_POSTS_PER_RUN"]]

    if not posts_to_send:
        print("پست جدیدی وجود ندارد.")
        return

    for idx, post in enumerate(posts_to_send):
        send_post(bot_token, post)
        fp = make_fingerprint(post["raw_html"])
        if fp not in seen_set:
            seen_hashes.append(fp)
            seen_set.add(fp)

        kv_put_raw(cf_account, cf_token, f"seen_hashes:{ch_key}", json.dumps(seen_hashes[-100:]))
        if post["id"] is not None:
            last_id = max(last_id or 0, post["id"])
            kv_put_raw(cf_account, cf_token, f"last_id:{ch_key}", str(last_id))

        print(f"پست جدید ارسال و ثبت شد (id={post['id']}, hash={fp}).")
        if idx + 1 < len(posts_to_send):
            time.sleep(1.5)


if __name__ == "__main__":
    main()
