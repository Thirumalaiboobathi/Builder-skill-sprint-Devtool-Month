# Level 3 Notes - AI Help Desk

## Planned implementation

- Customer and agent roles
- Customer uploads docs, opens tickets, chats with an AI agent
- Agent sees all tickets and replies
- Realtime updates for both sides

## Blocks to use

- AuthCognito
- DistributedTable
- FileBucket
- KnowledgeBase
- Agent
- Realtime
- Logger
- Metrics
- Tracer

## Important flow

1. Upload document to FileBucket
2. Ingest to KnowledgeBase
3. Preserve the original customer question text for retrieval
4. Persist conversation and publish reactivity updates
