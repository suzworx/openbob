---
title: "Web app (apps/ui-v2)"
description: "The React 19 and Vite web client on the Astryx design system: layout, commands and rules."
---

`@bob/ui-v2` is the browser client: chat and voice, spaces and threads, tasks, notes, agenda, memory,
devices, notifications, search and settings.

| | |
| --- | --- |
| Stack | React 19, Vite, the Astryx design system |
| Entry | `src/main.tsx`; routes in `src/app/routes.ts` |
| Features | One folder per feature in `src/features/` (`chat/`, `voice/`, `spaces/`, `productivity/`, `memory/`, `devices/`, `account/`, `notifications/`…), each with its API client, hooks, components and tests |
| Run | `npm run dev:ui` (port 5173, `BOB_WEB_PORT` to change); proxies `/api` to port 7444 |
| Test | `npm test --workspace @bob/ui-v2` (Vitest, jsdom, Testing Library); `npm run test:e2e` (Playwright) |
| Build | `npm run build --workspace @bob/ui-v2` to `dist/` |

## Rules

- **Astryx components only**, template first (`apps/ui-v2/CLAUDE.md`).
- **Zero workspace imports**, except the API's `web-schemas.ts` for the wire types. `@/*` is an alias for
  `src/`.
- The browser holds only the Supabase URL and publishable key, read from `GET /api/public-config`.
- `localhost` is a secure context, so the microphone works there; plain-HTTP LAN addresses are not.

Read next: [Talk to Bob on the web](/guides/web-app/), [Troubleshooting: web app](/guides/troubleshooting/web-app/).
