# AWS UG Madurai Builders Skill Sprint - June 2026

This workspace is prepared for the AWS Builders Skill Sprint tracks:

- Level 1: Personal Bookmark Manager
- Level 2: Live Polls
- Level 3: AI Help Desk
- Open Project: MCP Server Health Registry

## Demo videos

All four demo walkthroughs are in the shared submissions folder:

**https://drive.google.com/drive/folders/1NGSGSowGD2VaY-U_5YbiDrSdT8UazAAX?usp=sharing**

Each video runs against the app's own `npm run dev`, uses two browser
contexts where the challenge asks for it, and demonstrates every
graded verification-matrix row.

## Projects

| Track          | Folder                                | Blocks used                                             |
| -------------- | ------------------------------------- | ------------------------------------------------------- |
| Level 1        | `level-1-bookmarks/`                  | AuthBasic, DistributedTable                             |
| Level 2        | `level-2-polls/`                      | AuthBasic, DistributedTable, Realtime, CronJob          |
| Level 3        | `level-3-helpdesk/level-3-helpdesk/`  | AuthCognito, DistributedTable, FileBucket,              |
|                |                                       | KnowledgeBase, Agent, Realtime, Logger, Metrics         |
| Open Project   | `mcp-health-registry/`                | AuthCognito, DistributedTable × 4, CronJob, Realtime,   |
|                |                                       | KnowledgeBase, Agent, Logger, Metrics                   |

## Workspace structure

- level-1-bookmarks/
- level-2-polls/
- level-3-helpdesk/
- open-project/
- scripts/

## Quick start

Open PowerShell 7 in this folder and run:

```powershell
Set-Location "d:\AWS user grp mad\DevTool Month"
./scripts/setup-sprint.ps1
```

## Notes

Each level has a starter notes file where the implementation plan and deliverables can be tracked as the app is built.
