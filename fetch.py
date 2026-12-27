from datetime import datetime, timezone
from fetch_common import sync_targets

targets = {
    "OxygenOSSweetUpdates": datetime(2026, 11, 22, 0, 0, tzinfo=timezone.utc),
    "OxygenOSSweet": datetime(2026, 11, 22, 0, 0, tzinfo=timezone.utc),
    "maxDumpsSupport": datetime(2026, 8, 23, 0, 0, tzinfo=timezone.utc),
}

sync_targets(targets, filter_noise_channels={"OxygenOSSweet", "maxDumpsSupport"})
