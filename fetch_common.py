import json
import os
from telethon.sync import TelegramClient
from telethon.sessions import StringSession

try:
    from telethon.tl.functions.messages import GetForumTopicsRequest
except ImportError:
    from telethon.tl.functions.channels import GetForumTopicsRequest

NOTABLE_EXTS = (
    ".zip", ".apk", ".apks", ".xapk", ".img", ".bin", ".tar",
    ".gz", ".xz", ".7z", ".rar", ".sh", ".json", ".txt", ".pdf", ".xml"
)
SEP = "-" * 40


def get_topic_map(client, entity):
    topic_map = {1: "General"}
    if not getattr(entity, "forum", False):
        return topic_map
    try:
        res = client(GetForumTopicsRequest(
            channel=entity, offset_date=0, offset_id=0, offset_topic=0, limit=100
        ))
        for t in res.topics:
            topic_map[t.id] = t.title
    except Exception:
        pass
    return topic_map


def get_last_saved_id(jsonl_path):
    if not os.path.exists(jsonl_path):
        return 0
    last_id = 0
    with open(jsonl_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
                if rec.get("id", 0) > last_id:
                    last_id = rec["id"]
            except Exception:
                continue
    return last_id


def extract_file_info(msg):
    f = getattr(msg, "file", None)
    if not f or not getattr(f, "name", None):
        return None
    name = f.name
    low = name.lower()
    if low.endswith(NOTABLE_EXTS):
        return {
            "name": name,
            "size": getattr(f, "size", None) or 0,
            "mime": getattr(f, "mime_type", "") or "",
        }
    return None


def extract_reactions(msg):
    rx = getattr(msg, "reactions", None)
    results = getattr(rx, "results", None) if rx else None
    if not results:
        return 0
    return sum(getattr(r, "count", 0) for r in results)


def format_txt_record(rec):
    ts = rec["ts"][:16].replace("T", " ")
    topic_tag = f" [{rec['topic']}]" if rec.get("topic") else ""
    reply_tag = f" [replying to #{rec['reply_to']}]" if rec.get("reply_to") else ""
    file_tag = ""
    if rec.get("file"):
        mb = rec["file"]["size"] / (1024 * 1024)
        size_str = f"{mb:.1f} MB" if mb >= 1 else f"{max(1, rec['file']['size'] // 1024)} KB"
        file_tag = f"\n[Attachment: {rec['file']['name']} ({size_str})]"
    body = (rec.get("text") or "").strip()
    return f"[{ts}]{topic_tag} #{rec['id']} ({rec['sender']}){reply_tag}: {body}{file_tag}\n{SEP}\n"


def sync_targets(targets, filter_noise_channels=None):
    api_id = int(os.environ["API_ID"])
    api_hash = os.environ["API_HASH"]
    session_str = os.environ["STRING_SESSION"]
    filter_noise = set(filter_noise_channels or [])

    os.makedirs("dumps", exist_ok=True)

    with TelegramClient(StringSession(session_str), api_id, api_hash) as client:
        for username, start_date in targets.items():
            jsonl_path = f"dumps/{username}.jsonl"
            txt_path = f"dumps/{username}.txt"

            entity = client.get_entity(username)
            is_forum = getattr(entity, "forum", False)
            topic_map = get_topic_map(client, entity)
            last_id = get_last_saved_id(jsonl_path)

            new_records = []
            if last_id > 0:
                iterator = client.iter_messages(entity, min_id=last_id, reverse=True)
            else:
                iterator = client.iter_messages(entity)

            for msg in iterator:
                if last_id == 0 and msg.date < start_date:
                    break

                text = (msg.text or "").strip()
                file_info = extract_file_info(msg)

                if not text and not file_info:
                    continue
                if (
                    username in filter_noise
                    and not file_info
                    and (len(text) < 4 or text.startswith("/"))
                ):
                    continue

                sender = getattr(msg.sender, "first_name", "") or username
                topic_name = ""
                actual_reply_id = msg.reply_to_msg_id

                if is_forum:
                    r = msg.reply_to
                    if r and getattr(r, "forum_topic", False):
                        topic_id = r.reply_to_top_id or r.reply_to_msg_id or 1
                        actual_reply_id = r.reply_to_msg_id if r.reply_to_top_id else None
                    else:
                        topic_id = 1
                    topic_name = topic_map.get(topic_id, f"Topic #{topic_id}")

                new_records.append({
                    "id": msg.id,
                    "ts": msg.date.isoformat(),
                    "topic": topic_name,
                    "sender": sender,
                    "reply_to": actual_reply_id,
                    "text": text,
                    "file": file_info,
                    "reactions": extract_reactions(msg),
                })

            if last_id == 0:
                new_records.reverse()
                mode = "w"
            else:
                mode = "a"

            if new_records or last_id == 0:
                with open(jsonl_path, mode, encoding="utf-8") as jf:
                    for rec in new_records:
                        jf.write(json.dumps(rec, ensure_ascii=False) + "\n")
                with open(txt_path, mode, encoding="utf-8") as tf:
                    for rec in new_records:
                        tf.write(format_txt_record(rec))

            tag = f"incremental > #{last_id}" if last_id > 0 else f"full since {start_date:%Y-%m-%d}"
            print(f"{username}: +{len(new_records)} msgs ({tag})")
            
