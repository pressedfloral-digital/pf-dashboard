/** Slack Web API calls for the dashboard's bot (SLACK_BOT_TOKEN). Server only. */
const API = 'https://slack.com/api';

export interface SlackUser { id: string; name: string }

/** `maybeSent` when Slack's answer leaves it unclear whether the message went out. */
export class SlackError extends Error {
  maybeSent: boolean;
  constructor(message: string, maybeSent = false) {
    super(message);
    this.maybeSent = maybeSent;
  }
}

export const slackConnected = () => !!process.env.SLACK_BOT_TOKEN;

const FRIENDLY: Record<string, string> = {
  invalid_auth: 'Slack didn’t accept the dashboard’s token (SLACK_BOT_TOKEN).',
  token_revoked: 'The dashboard’s Slack access was removed. The Slack app needs to be installed again.',
  account_inactive: 'The dashboard’s Slack access was removed. The Slack app needs to be installed again.',
  missing_scope: 'The Slack app is missing a permission. It needs chat:write, im:write and users:read.',
  user_not_found: 'That Slack account no longer exists.',
  user_disabled: 'That Slack account is deactivated.',
  ratelimited: 'Slack is busy. Wait a minute and try again.',
};
// Slack says these can follow a message that did go out.
const UNCLEAR = new Set(['fatal_error', 'internal_error', 'request_timeout', 'service_unavailable']);

async function call<T>(method: string, params: Record<string, unknown>, form = false): Promise<T> {
  let data: { ok?: boolean; error?: string } & T;
  try {
    const res = await fetch(`${API}/${method}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}`,
        'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8',
      },
      body: form ? new URLSearchParams(params as Record<string, string>).toString() : JSON.stringify(params),
      signal: AbortSignal.timeout(10_000),
      cache: 'no-store',
    });
    if (res.status === 429) throw new SlackError(FRIENDLY.ratelimited);
    data = await res.json();
  } catch (e) {
    if (e instanceof SlackError) throw e;
    throw new SlackError('Slack didn’t respond.', true);
  }
  if (!data.ok) {
    const code = data.error ?? 'unknown_error';
    throw new SlackError(FRIENDLY[code] ?? `Slack refused the request (${code}).`, UNCLEAR.has(code));
  }
  return data;
}

interface Member { id: string; deleted?: boolean; is_bot?: boolean; real_name?: string; name?: string; profile?: { real_name?: string; display_name?: string } }
let cache: { at: number; users: SlackUser[] } | null = null;

/** Everyone active in the workspace, by name. Cached for 10 minutes. */
export async function listSlackUsers(): Promise<SlackUser[]> {
  if (cache && Date.now() - cache.at < 600_000) return cache.users;
  const users: SlackUser[] = [];
  let cursor = '';
  do {
    const page = await call<{ members: Member[]; response_metadata?: { next_cursor?: string } }>(
      'users.list', { limit: '200', ...(cursor ? { cursor } : {}) }, true);
    for (const m of page.members) {
      if (m.deleted || m.is_bot || m.id === 'USLACKBOT') continue;
      const full = m.profile?.real_name || m.real_name || m.name || m.id;
      const shown = m.profile?.display_name;
      users.push({ id: m.id, name: shown && shown !== full ? `${full} (${shown})` : full });
    }
    cursor = page.response_metadata?.next_cursor ?? '';
  } while (cursor);
  users.sort((a, b) => a.name.localeCompare(b.name));
  cache = { at: Date.now(), users };
  return users;
}

export async function sendSlackDm(userId: string, message: { text: string; blocks: unknown[] }): Promise<void> {
  let channel: string;
  try {
    channel = (await call<{ channel: { id: string } }>('conversations.open', { users: userId })).channel.id;
  } catch (e) {
    // Nothing has been posted yet, whatever went wrong.
    throw new SlackError((e as Error).message);
  }
  await call('chat.postMessage', { channel, ...message, unfurl_links: false, unfurl_media: false });
}
