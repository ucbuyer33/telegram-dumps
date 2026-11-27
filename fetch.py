import os
from telethon.sync import TelegramClient
from telethon.sessions import StringSession

api_id = int(os.environ["API_ID"])
api_hash = os.environ["API_HASH"]
session_str = os.environ["STRING_SESSION"]

targets = {
    "OxygenOSSweetUpdates": 100,
    "OxygenOSSweet": 500,
}

os.makedirs("dumps", exist_ok=True)

with TelegramClient(StringSession(session_str), api_id, api_hash) as client:
    for username, msg_limit in targets.items():
        with open(f"dumps/{username}.txt", "w", encoding="utf-8") as f:
            for msg in client.iter_messages(username, limit=msg_limit):
                if msg.text:
                    sender = getattr(msg.sender, "first_name", "") or username
                    f.write(f"[{msg.date:%Y-%m-%d %H:%M}] ({sender}): {msg.text}\n{'-'*40}\n")
