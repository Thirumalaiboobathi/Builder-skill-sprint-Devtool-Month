# Latency tuning

MCP servers with p95 latency above 800ms on the health probe are marked degraded. This is a soft signal; investigate before declaring an outage.

The workshop probe uses a 3-second timeout. Anything above 2.5s gets flagged as degraded even if it eventually responded.
