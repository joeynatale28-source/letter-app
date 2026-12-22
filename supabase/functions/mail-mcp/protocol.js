// Letter's MCP tools for Muse. Stateless JSON-RPC, the same shape as Daylight's, Shelf's and Recall's.
// There is no send tool, by design: Muse drafts, and Joey reviews and sends from Letter himself.
export const supportedVersions = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'];
const object = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = { type: 'string' }, num = { type: 'number' }, bool = { type: 'boolean' };
const ids = { type: 'array', items: { type: 'string' }, description: 'Message ids (the id field from list_threads, search_mail or read_thread). Up to 100.' };
// scope: read | search | draft | triage | organize. Settings → AI access shows Read, Search, Draft and Organize;
// Organize covers both triage and organize.
const opt = (name, description, inputSchema, scope) => ({
  name, title: name.split('_').map((x) => x[0].toUpperCase() + x.slice(1)).join(' '), description, inputSchema, scope,
  annotations: { readOnlyHint: scope === 'read' || scope === 'search', destructiveHint: false, idempotentHint: scope === 'read' || scope === 'search', openWorldHint: false },
});
const folder = { type: 'string', enum: ['inbox', 'starred', 'snoozed', 'sent', 'drafts', 'archive', 'spam', 'trash'] };
export const tools = [
  opt('list_accounts', 'List Joey\'s connected mail accounts (id, provider gmail/outlook, email, label, status).', object(), 'read'),
  opt('list_threads', 'List conversations newest first. folder defaults to inbox. Optional unread_only, account_id, category (primary, updates, promotions, social) and limit (default 25, max 100). For the next page pass before = next_before. sender_check says whether the sender passed their domain’s check.', object({ folder, unread_only: bool, account_id: str, category: { type: 'string', enum: ['primary', 'updates', 'promotions', 'social'] }, limit: num, before: str }), 'read'),
  opt('search_mail', 'Search all of Joey\'s mail in Letter (sender, subject, preview text). Supports from:, to:, subject:, is:unread, has:attachment. Returns matching messages; for more pass before = next_before.', object({ query: str, limit: num, before: str }, ['query']), 'search'),
  opt('read_thread', 'Read a whole conversation: every message with sender, recipients, date, plain text body and attachment names. Pass a message id from any list.', object({ message_id: str }, ['message_id']), 'read'),
  opt('triage_summary', 'A morning triage of the Inbox: unread from people (not newsletters), likely needs a reply, flagged as possible spam or phishing, mail that looks like it holds an event, and counts by category.', object(), 'read'),
  opt('list_labels', 'List labels (Gmail labels and Outlook categories) per account.', object(), 'read'),
  opt('list_rules', 'List Joey\'s filter rules and blocked / unsubscribed senders.', object(), 'read'),
  opt('list_drafts', 'List drafts waiting in Letter, including the ones you wrote (source muse).', object({ limit: num }), 'read'),
  opt('list_shelf_files', 'Find files in Joey\'s Shelf (Drive and Photos) by name, to attach to a draft.', object({ query: str, limit: num }), 'read'),
  opt('archive', 'Archive messages (out of the Inbox, kept in Archive). Undo is in Letter → Settings → AI access.', object({ message_ids: ids }, ['message_ids']), 'triage'),
  opt('mark_read', 'Mark messages read (read true) or unread (read false).', object({ message_ids: ids, read: bool }, ['message_ids', 'read']), 'triage'),
  opt('star', 'Star (starred true) or unstar messages.', object({ message_ids: ids, starred: bool }, ['message_ids', 'starred']), 'triage'),
  opt('snooze', 'Snooze messages until a time (ISO date-time). They leave the Inbox and come back then.', object({ message_ids: ids, until: str }, ['message_ids', 'until']), 'triage'),
  opt('label', 'Add a label to messages by name (it is created on the account if it does not exist), or remove it with remove true.', object({ message_ids: ids, label: str, remove: bool }, ['message_ids', 'label']), 'triage'),
  opt('move_to_inbox', 'Move messages back to the Inbox.', object({ message_ids: ids }, ['message_ids']), 'triage'),
  opt('report_spam', 'Move messages to Spam (reversible with not_spam). Never deletes.', object({ message_ids: ids }, ['message_ids']), 'triage'),
  opt('not_spam', 'Move messages out of Spam to the Inbox and trust their senders.', object({ message_ids: ids }, ['message_ids']), 'triage'),
  opt('draft_reply', 'Write a reply as a draft. It is NOT sent: Joey sees it marked "Drafted by Muse" in Letter and sends it himself. body is plain text or simple HTML. reply_all includes everyone.', object({ message_id: str, body: str, reply_all: bool }, ['message_id', 'body']), 'draft'),
  opt('draft_message', 'Write a new message as a draft from one of Joey\'s accounts (account_id from list_accounts). It is NOT sent.', object({ account_id: str, to: { type: 'array', items: str }, cc: { type: 'array', items: str }, subject: str, body: str }, ['account_id', 'to', 'subject', 'body']), 'draft'),
  opt('update_draft', 'Change a draft you wrote (subject or body). Only drafts with source muse.', object({ draft_id: str, subject: str, body: str }, ['draft_id']), 'draft'),
  opt('attach_from_shelf', 'Attach a Shelf file (file_id from list_shelf_files) to a draft you wrote.', object({ draft_id: str, file_id: str }, ['draft_id', 'file_id']), 'draft'),
  opt('create_rule', 'Create a filter rule for new mail. Match on from (address or @domain), subject and/or to (contains). Actions: label (name), archive, read, star, spam.', object({ name: str, from: str, subject: str, to: str, label: str, archive: bool, read: bool, star: bool, spam: bool }), 'organize'),
  opt('block_sender', 'Block a sender (email or @domain): their Inbox mail moves to Spam and future mail goes there too. Reversible.', object({ address: str }, ['address']), 'organize'),
  opt('unblock_sender', 'Remove a block on a sender (email or @domain).', object({ address: str }, ['address']), 'organize'),
  opt('unsubscribe', 'Unsubscribe from the mailing list a message came from, using the list’s own unsubscribe link. It never sends mail: if the list only takes email, or needs a web page, the result says what Joey has to do. cleanup: keep (default), archive or trash older mail from that sender. Reversible in Letter.', object({ message_id: str, cleanup: { type: 'string', enum: ['keep', 'archive', 'trash'] } }, ['message_id']), 'organize'),
  opt('create_daylight_event', 'Add an event to Joey\'s Daylight calendar, for example from an invitation in an email. Timed: starts_at/ends_at ISO date-times (America/New_York unless an offset is given). All-day: all_day true with dates. Optional location, description, message_id (the email it came from).', object({ title: str, starts_at: str, ends_at: str, all_day: bool, location: str, description: str, message_id: str }, ['title', 'starts_at']), 'organize'),
];
const publicTool = ({ scope, ...rest }) => rest;
export const allowed = (grant, scope) => !!grant?.can_read && (scope === 'read' || !!grant['can_' + scope]);
export function availableTools(grant) { return tools.filter((t) => allowed(grant, t.scope)).map(publicTool); }
export function rpcError(id, code, message) { return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }; }
export function validArgs(def, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'Arguments must be an object';
  const schema = def.inputSchema;
  for (const key of schema.required || []) if (!(key in args) || args[key] === null || args[key] === '') return `${key} is required`;
  for (const [key, val] of Object.entries(args)) {
    const prop = schema.properties[key]; if (!prop) return `Unknown argument: ${key}`;
    if (val === null) continue;
    const typ = prop.type;
    if (typ === 'array' ? !Array.isArray(val) : typeof val !== typ) return `${key} must be ${typ === 'array' ? 'a list' : 'a ' + typ}`;
    if (prop.enum && !prop.enum.includes(val)) return `${key} must be one of ${prop.enum.join(', ')}`;
  }
  return '';
}
const INFO = { name: 'letter', version: '1.0.0' };
const INSTRUCTIONS = 'Letter is Joey\'s unified inbox (several Gmail and Outlook accounts). You can read, search, write drafts and organize (archive, mark read, star, snooze, label, spam, rules, block senders, add events to Daylight), but only what Joey switched on in Letter → Settings → AI access. You cannot send mail: there is no send tool. Drafts you write wait in Letter marked "Drafted by Muse" for Joey to review and send. Every action is logged and Joey can undo it. Never delete mail.';
export async function dispatchMcp(message, grant, invoke) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return { status: 400, data: rpcError(message?.id, -32600, 'Invalid JSON-RPC request') };
  const modern = message.params?._meta?.['io.modelcontextprotocol/protocolVersion'] === '2026-07-28' || message.method === 'server/discover';
  const id = message.id ?? null;
  const reply = (result) => ({ status: 200, data: { jsonrpc: '2.0', id, result } });
  if (message.method === 'server/discover') return reply({ resultType: 'complete', supportedVersions, capabilities: { tools: { listChanged: false } }, _meta: { 'io.modelcontextprotocol/serverInfo': INFO }, instructions: INSTRUCTIONS, cacheScope: 'private', ttlMs: 15000 });
  if (message.method === 'initialize') {
    const offered = message.params?.protocolVersion;
    return reply({ protocolVersion: supportedVersions.includes(offered) ? offered : '2025-11-25', capabilities: { tools: { listChanged: false } }, serverInfo: INFO, instructions: INSTRUCTIONS });
  }
  if (message.method.startsWith('notifications/')) return { status: 202, data: null };
  if (message.method === 'ping') return reply({});
  if (message.method === 'tools/list') return reply(modern ? { resultType: 'complete', tools: availableTools(grant), cacheScope: 'private', ttlMs: 15000 } : { tools: availableTools(grant) });
  if (message.method === 'tools/call') {
    const name = message.params?.name;
    const def = tools.find((t) => t.name === name);
    if (!def) return { status: 200, data: rpcError(id, -32601, 'Unknown tool') };
    if (!allowed(grant, def.scope)) return reply({ isError: true, content: [{ type: 'text', text: `Joey hasn't allowed "${def.scope}" for this assistant. He can switch it on in Letter → Settings → AI access.` }] });
    const args = message.params?.arguments || {};
    const bad = validArgs(def, args);
    if (bad) return reply({ isError: true, content: [{ type: 'text', text: 'Invalid tool arguments: ' + bad }] });
    try {
      const value = await invoke(name, args, def.scope);
      const content = [{ type: 'text', text: JSON.stringify(value) }];
      return reply(modern ? { resultType: 'complete', content } : { content });
    } catch (err) { return reply({ isError: true, content: [{ type: 'text', text: String(err?.message || 'Tool failed').slice(0, 700) }] }); }
  }
  return { status: 200, data: rpcError(id, -32601, 'Method not found') };
}
