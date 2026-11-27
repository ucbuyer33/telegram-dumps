import os
from datetime import datetime, timezone
from telethon.sync import TelegramClient
from telethon.sessions import StringSession

api_id = int(os.environ["API_ID"])
api_hash = os.environ["API_HASH"]
session_str = os.environ["STRING_SESSION"]

# Dump everything starting from 22/11/2026 (00:00 UTC) up to the latest message
START_DATE = datetime(2026, 11, 22, 0, 0, tzinfo=timezone.utc)

targets = [
    "OxygenOSSweetUpdates",
    "OxygenOSSweet",
]

os.makedirs("dumps", exist_ok=True)

with TelegramClient(StringSession(session_str), api_id, api_hash) as client:
    for username in targets:
        count = 0
        with open(f"dumps/{username}.txt", "w", encoding="utf-8") as f:
            for msg in client.iter_messages(username):
                if msg.date < START_DATE:
                    break
                if msg.text:
                    sender = getattr(msg.sender, "first_name", "") or username
                    f.write(f"[{msg.date:%Y-%m-%d %H:%M}] ({sender}): {msg.text}\n{'-'*40}\n")
                    count += 1
        print(f"{username}: saved {count} messages since {START_DATE:%Y-%m-%d}")
        
