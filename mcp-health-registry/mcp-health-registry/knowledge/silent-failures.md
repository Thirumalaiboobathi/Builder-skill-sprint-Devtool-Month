# Silent failures (isError=true inside 200 OK)

MCP servers can return HTTP 200 with a JSON-RPC error object carrying isError=true. This is the MCP spec's designed behavior but it hides real failures from generic HTTP monitors.

opentel-mcp v0.4.0 detects this pattern via CallToolResult.isError and marks the OpenTelemetry span as ERROR. The workshop probe simulates the same detection.
