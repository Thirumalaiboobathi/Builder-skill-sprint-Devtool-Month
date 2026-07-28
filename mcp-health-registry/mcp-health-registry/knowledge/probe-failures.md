# Probe failure taxonomy

Consecutive 5xx codes usually mean the MCP server crashed on startup — check its stdio handshake logs.

A response of 200 with an empty `tools` array typically indicates the server started but failed tool registration. This is the "silent success" pattern documented in the opentel-mcp README.

Connection refused (ECONNREFUSED) means the process is not listening — restart via `mcp-pulse restart <serverId>` if the server is enrolled in mcp-pulse.
