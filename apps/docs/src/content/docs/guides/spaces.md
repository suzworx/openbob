---
title: Share with Spaces
description: "Share threads, tasks, notes and calendars with a partner or a family, and ask Bob in a thread."
---

A **space** is who something is shared with. Every thread, task, calendar and note belongs to exactly one
space, and membership in that space is the unit of access. There are no per-item permissions.

| Space kind | Members | Use |
| --- | --- | --- |
| `private` | Just you | Your own conversations ("General") and items |
| `pair` | Two people | A partner or a friend |
| `group` | A family-sized group | Family or housemates |

The database enforces this with one helper, `bob_private.is_space_member(space_id)`, which every shared
table's row-level security policy uses. See [Data model and RLS](/concepts/data-and-security/).

## Inviting people

You invite people by email (`POST /api/spaces/:id/invitations`). The invitee opens the link and accepts
(`POST /api/invitations/:token/accept`). The account-less preview of an invitation
(`GET /api/invitations/:token`) is the one invitation route outside the sign-in guard. Inviting an address
that has no account first creates a confirmed account for it, because public signup is off.

Members can be removed, ownership can be transferred (`PUT /api/spaces/:id/owner`) and a space can be
archived.

## Threads and asking Bob

A **thread** is a conversation inside a pair or group space. Members post messages to it, and anyone can
address Bob in it with **`@bob`**. A small parser decides whether a message addresses Bob, without calling
a model. Then one "ask Bob" run (an *invocation*):

1. checks that you are an active member and claims the thread's run;
2. builds context from the thread history and the space's tasks and agenda;
3. binds tools to that space and to you, so a tool's input has no `space_id` or `user_id` field to fill in;
4. runs the agent, checks authorization again, and saves the reply.

In a shared space Bob never reads or writes **personal memory**. Your private memories stay in your private
space.

## Doing things by hand or through Bob

Creating a task with the web app and asking "@bob add milk to the list" end up calling the same store
function, with the same authorization and the same row-level security. The agent is a second caller of the
same commands, not a second implementation.

## Conversation-only group chats

You can also share a single chat with other people. This makes a snapshot in a dedicated group space bound
to exactly one conversation. Reusable links store only hashes, and joining is an explicit acceptance.
Group chat runs use the shared chat history, without personal memory, private integrations or the space's
productivity tools.

## Safety rails

A space owner or admin can turn on **Family** or **Custom** safety rails for a space from its **Safety**
tab. They are off by default and apply only to that space's conversations. See
[Safety rails for a space](/guides/safety-rails/).

## The active space

Each account also has an **active space** pointer, separate from the active conversation. The web app and
the device can both set it (`PUT /api/devices/active-space`, or `select_space` on the device). Archiving a
space, leaving it or being removed from it clears a thread pointer that pointed into it.
