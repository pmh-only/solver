# Community bot integration

This document describes the original slash-command adaptation. The upstream
message commands are now also available unchanged through their original
prefix/plain-message entrypoints; see [message-bot-integration.md](message-bot-integration.md).

Reviewed upstream source snapshots:

- `pmh-only/mntserver`, `develop`, `132f604728015d3383a5302627dd263f3952e3cc`
- `pmh-only/bot`, `main`, `20a90a1af9caa2560d70b972d9ff07378abccdf3`

The imported features are independent slash commands, not `/c` subcommands. Each uses
`integration_types: [0]` (Guild Install), `contexts: [0]` (Guild), and
`default_member_permissions: null` (everyone). They cannot be installed as user apps
or invoked in DMs. Any ordinary server member can invoke them without moderation
permissions. Owner-only confirmations, protected kick targets, and moderator-only
cancellation of someone else's vote remain enforced.

The commands use a dedicated feature router, Components V2 replies, SQLite, and `/a`
settings. Existing `/a`, `/c`, and context-menu access restrictions are unchanged.
No message-content listener, privileged intents, new environment variables, or second
bot are needed. Definitions are included in the existing application-command deployment
flow; server-only installation does not require hard-coded guild IDs or a new listener.

## Command mapping

| Original | Solver |
| --- | --- |
| ping, math, currency conversion | Existing `ping`, `math`, `conv` implementations retained |
| set, list, help, now | Existing `/c set`, `/c list`; new `/help [command]`, `/now` |
| 점메추 / 저메추 | `/food [filter]`; standalone aliases `/foods`, `/점메추`, `/저메추` |
| pizza | `/pizza` (unofficial PizzINT DEFCON indicator, not an actual military alert) |
| date | `/date [member]` (Discord user picker, default: self) |
| color | `/color hex:#abc [secondary:#def]`, followed by owner confirmation |
| invite | `/invite`, followed by private owner confirmation |
| anon | `/anon message:안녕하세요` |
| emoji | `/emoji name:smile image:<attachment>` (Discord file attachment picker) |
| kickvote | `/kickvote user:@member reason:스팸` (always a public vote) |

Use `/help command:<command>` for usage. Most commands offer an optional `public`
boolean; responses are otherwise private. These independent replies do not include
generic retry/edit controls that would reroute the interaction through `/c`.
Message-prefix invocation such as `!pizza` and plain channel messages such as
`점메추` are intentionally replaced by the standalone slash commands.
Existing saved replies and calculations are not overwritten or migrated implicitly.

## Configuration through `/a`

The agent's `manage_community_settings` tool supports `get`, `update`, and `reset`
for one global configuration, with no server ID parameter. `/a` configuration remains administrator-only. Updates are validated,
persist across restarts, and take effect immediately. No new environment variables
or terminal operations are required. Example requests:

- `/a 이 서버의 추방 투표 채널을 #공론장으로, 정족수를 7명으로 설정해`
- `/a 이 서버의 일회용 초대 유효시간을 6시간, 재생성 대기를 24시간으로 설정해`
- `/a 이 서버에서 익명 메시지 기능을 비활성화해`
- `/a 이 서버 음식 추천 목록을 비빔밥(한식, 혼밥), 우동(일식, 국물)으로 바꿔`
- `/a 이 서버의 커뮤니티 기능 설정을 기본값으로 초기화해`

Settings are stored once under `community:settings`. A single old server-scoped
configuration (or equivalent copies) migrates automatically; old keys remain as
inactive backups. Conflicting old configurations fail closed until an explicit
global reset. Reset writes global defaults so backups are not silently restored.
Runtime records such as votes, invite cooldowns, and forwarded-message tracking
remain scoped by Discord IDs for ownership and message isolation; they are not
separate server configurations.

Settings: `disabledCommands`, `kickvoteChannelId` (default `null`: any channel),
`kickvoteThreshold` (7), `kickvoteIdleMinutes` (30), `inviteMaxAgeHours` (12),
`inviteCooldownHours` (24-hour rolling window), `anonymousName` (`???`), and
`foods` (null uses the imported default menu). A corrupt configuration fails closed;
reset it through `/a` to recover. An active vote snapshots its quorum and idle
duration; disabling the feature or changing its permitted channel blocks further votes.

Discord still requires the bot's permissions and role hierarchy to permit each action.
Secondary role colors additionally depend on Discord's server feature availability.

## Public HTML uploads

When configured, a new human message in a channel visible to `@everyone` can
publish its `.html` and `.htm` attachments or HTML code blocks. Use an `html`
fence for snippets; an unlabelled fence also works when it starts with
recognizable HTML markup. The bot replies in the same channel with unsigned
public links, up to 10 uploads per message and 1 MiB per upload. Private threads
and restricted channels are excluded. Deleting the Discord message does not
unpublish its HTML.

Administrators can check the setting with `/a prompt:/html-hosting` or disable
new uploads with `/a prompt:/html-hosting off`. To configure it, pass a JSON
object after `/html-hosting` with `endpoint`, `publicBaseUrl` (the public HTTPS
URL of the bucket), `bucket`, `accessKeyId`, and `secretAccessKey`. `region`
defaults to `us-east-1`. For lab, use `https://s3.pmh.codes`, the `discordtest`
bucket, and `https://discord-html.s3.pmh.codes` as the public base. The command
is private, stores credentials encrypted, and does not send them to the agent.

Use credentials that can put objects under `community-html/` and read the
bucket policy. Applying the policy also requires permission to update it if the
rule is missing. The rule allows anonymous `s3:GetObject` for that prefix only.
Raw objects are served as downloads; the lab public hostname opens them inline
with a browser sandbox. The bot checks each unsigned URL before sharing it.

To reply with go short links in lab, set
`/a prompt:/html-hosting shortener {"mcpUrl":"http://go-service.go.svc.cluster.local:8081/mcp","publicBaseUrl":"https://pmh.codes"}`.
The bot registers only verified public HTML URLs with go and replies with the
RustFS URL if go is unavailable. Use `/a prompt:/html-hosting shortener off`
to return to direct links for new uploads.

## Safety differences from upstream

- Private by default. Anonymous invocation and invite generation have no public option;
  invite URLs are never returned on public copies of confirmation messages.
- Anonymous messages suppress mentions, use a temporary webhook, and attempt deletion
  even on send failure. Discord audit logs can identify the webhook creator: this is
  not a promise of anonymity from server administrators.
- Color roles have no permissions; only bot-recorded user roles are reused, with
  safety checks. An arbitrary existing `color-<id>` role is never adopted by name.
- Emoji input is limited to trusted HTTPS Discord CDN origins with redirects rejected,
  a 10-second timeout, a 1 MiB download limit, PNG/JPEG/BMP dimension validation before
  decoding, a 4096px/16MP input limit, and a 128px/256KiB output limit. Downloads
  are capped at four concurrent transfers and image decoding at two jobs. No existing
  emojis are deleted automatically, even when names match or the server is full.
- Invoking `/kickvote` explicitly starts a public, guild/channel-scoped vote, one vote per actual non-bot
  member, and cannot target the voter themself, bots, administrators, or unkickable
  members. The opener or a moderator can cancel. At quorum the target is checked again,
  the vote is consumed before the kick, and API failures close the vote without retries.
  No five-second delayed kick or collector loop is used.
- Pending confirmations expire after 10 minutes. Votes expire after the configured
  inactivity interval. Expiration is checked lazily, so an untouched expired message
  can still display its old buttons; clicking it produces a private expired notice.
  Records persist across restarts, are purged on reads/creation, and transient state
  is capped at 200 records. Invite cooldowns are server/user-scoped and persistent.

## Upstream license

The food menu in `src/features/community/commands/foods.ts` is adapted from `pmh-only/bot`:

MIT License

Copyright (c) 2026 Minhyeok Park

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
