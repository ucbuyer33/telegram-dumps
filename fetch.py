import os
from datetime import datetime, timezone
from telethon.sync import TelegramClient
from telethon.sessions import StringSession
from telethon.tl.functions.channels import GetForumTopicsRequest

api_id = int(os.environ["API_ID"])
api_hash = os.environ["API_HASH"]
session_str = os.environ["STRING_SESSION"]

# Configure each channel/group and its custom start date (UTC)
targets = {
    "OxygenOSSweetUpdates": datetime(2026, 11, 22, 0, 0, tzinfo=timezone.utc),
    "OxygenOSSweet": datetime(2026, 11, 22, 0, 0, tzinfo=timezone.utc),
    "maxDumpsSupport": datetime(2026, 8, 23, 0, 0, tzinfo=timezone.utc),
}

os.makedirs("dumps", exist_ok=True)


def get_topic_map(client, entity):
    """Map forum topic IDs to topic titles (e.g., Releases, Bug Is Features)."""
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


with TelegramClient(StringSession(session_str), api_id, api_hash) as client:
    for username, start_date in targets.items():
        entity = client.get_entity(username)
        is_forum = getattr(entity, "forum", False)
        topic_map = get_topic_map(client, entity)

        messages = []
        for msg in client.iter_messages(entity):
            if msg.date < start_date:
                break
            if not msg.text:
                continue

            text = msg.text.strip()
            # Filter out short filler replies and bot commands in discussion groups
            if username != "OxygenOSSweetUpdates" and (len(text) < 4 or text.startswith("/")):
                continue

            sender = getattr(msg.sender, "first_name", "") or username

            # Resolve forum topic label if the group uses Topics
            topic_tag = ""
            if is_forum:
                r = msg.reply_to
                if r and getattr(r, "forum_topic", False):
                    topic_id = r.reply_to_top_id or r.reply_to_msg_id or 1
                else:
                    topic_id = 1
                topic_tag = f" [{topic_map.get(topic_id, f'Topic #{topic_id}')}]"

            reply_tag = f" [replying to #{msg.reply_to_msg_id}]" if msg.reply_to_msg_id else ""
            messages.append(
                f"[{msg.date:%Y-%m-%d %H:%M}]{topic_tag} #{msg.id} ({sender}){reply_tag}: {text}\n{'-'*40}\n"
            )

        # Write oldest to newest for chronological reading
        messages.reverse()
        with open(f"dumps/{username}.txt", "w", encoding="utf-8") as f:
            f.writelines(messages)

        print(f"{username}: saved {len(messages)} clean messages since {start_date:%Y-%m-%d}")
        
