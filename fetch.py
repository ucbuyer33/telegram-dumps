import os
from datetime import datetime, timezone
from telethon.sync import TelegramClient
from telethon.sessions import StringSession

api_id = int(os.environ["API_ID"])
api_hash = os.environ["API_HASH"]
session_str = os.environ["STRING_SESSION"]

START_DATE = datetime(2026, 11, 22, 0, 0, tzinfo=timezone.utc)
targets = ["OxygenOSSweetUpdates", "OxygenOSSweet"]

os.makedirs("dumps", exist_ok=True)

with TelegramClient(StringSession(session_str), api_id, api_hash) as client:
    for username in targets:
        messages = []
        for msg in client.iter_messages(username):
            if msg.date < START_DATE:
                break
            if not msg.text:
                continue

            text = msg.text.strip()
            # Filter out short filler replies and bot commands in the discussion group
            if username == "OxygenOSSweet" and (len(text) < 4 or text.startswith("/")):
                continue

            sender = getattr(msg.sender, "first_name", "") or username
            reply_tag = f" [replying to #{msg.reply_to_msg_id}]" if msg.reply_to_msg_id else ""
            messages.append(
                f"[{msg.date:%Y-%m-%d %H:%M}] #{msg.id} ({sender}){reply_tag}: {text}\n{'-'*40}\n"
            )

        # Reverse so conversations read chronologically from oldest to newest
        messages.reverse()
        with open(f"dumps/{username}.txt", "w", encoding="utf-8") as f:
            f.writelines(messages)

        print(f"{username}: saved {len(messages)} clean messages since {START_DATE:%Y-%m-%d}")
