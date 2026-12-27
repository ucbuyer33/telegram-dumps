from datetime import datetime, timezone
from fetch_common import sync_targets

targets = {
    "RedmiNote10ProChannel": datetime(2025, 1, 1, 0, 0, tzinfo=timezone.utc),
    "RedmiNote10ProDiscussion": datetime(2025, 1, 1, 0, 0, tzinfo=timezone.utc),
}

sync_targets(targets, filter_noise_channels={"RedmiNote10ProDiscussion"})
