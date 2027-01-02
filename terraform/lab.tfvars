# The emulator. Only what has to differ from AWS.
account_id          = "000000000000"
deletion_protection = false

# Floci rewrites its whole log file every time it saves, and these never stop
# growing: after an hour they kept the disk busy.
cluster_log_types = []
