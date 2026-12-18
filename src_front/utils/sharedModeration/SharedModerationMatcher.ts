/**
 * Shared moderation: pure logic (no Vue, no store, no Firebase).
 *
 * Moderators working in another application write to Firestore which people
 * are hidden and which messages are deleted. Twitchat only reads these lists
 * and hides matching messages on the streamer's side, visually only.
 *
 * Contract (must stay identical on both sides):
 *  - Connection code: "rmod1." + base64url(JSON {p:projectId, k:apiKey, s:spaceId})
 *  - live-spaces/{spaceId}/hidden-users/{platform}_{userId}
 *      {platform:'twitch'|'tiktok', userId, login (lowercase), displayName, by, byName, at}
 *  - live-spaces/{spaceId}/deleted-messages/{platform}_{messageId}
 *      {platform, messageId, userId, login, displayName, text, by, byName, at}
 *  - Hidden person: same platform AND (same userId OR same login, case insensitive)
 *  - Deleted message: same platform AND messageId equal to the message id
 *  - deleted-messages are only read on the last 48 hours
 *
 * Kept free of imports so it can be unit tested with plain Node.
 */

export const SHARED_MOD_CODE_PREFIX = "rmod1.";
export const SHARED_MOD_DELETED_WINDOW_MS = 48 * 60 * 60 * 1000;

export type SharedModPlatform = "twitch" | "tiktok";
export const SHARED_MOD_PLATFORMS:SharedModPlatform[] = ["twitch", "tiktok"];

export interface SharedModCodeConfig {
	projectId:string;
	apiKey:string;
	spaceId:string;
}

export type SharedModCodeError = "empty" | "prefix" | "encoding" | "json" | "fields";

export type SharedModCodeResult = { ok:true, config:SharedModCodeConfig } | { ok:false, error:SharedModCodeError };

export interface SharedModHiddenUser {
	platform:SharedModPlatform;
	userId:string;
	login:string;
}

export interface SharedModDeletedMessage {
	platform:SharedModPlatform;
	messageId:string;
	at:number;
}

export interface SharedModIndex {
	/** "platform_userId" */
	userIds:Set<string>;
	/** "platform_login" (lowercase) */
	logins:Set<string>;
	/** "platform_messageId" */
	messageIds:Set<string>;
}

export interface SharedModOptions {
	/** false when the feature is off (no code): nothing is hidden */
	active:boolean;
	applyTwitch:boolean;
	applyTiktok:boolean;
	/** Also hide alerts (follows, gifts, likes, shares, subs...) of hidden people */
	applyAlerts:boolean;
}

/**
 * Minimal shape of a Twitchat message this module needs.
 */
export interface SharedModMatchableMessage {
	id:string;
	type:string;
	date:number;
	platform:string;
	user?:{ id?:string|number, login?:string } | null;
	sharedModHidden?:boolean;
	sharedModReason?:"user" | "message";
}

/**
 * Message types considered as "chat" (always filtered for hidden people).
 * Every other type carrying a "user" is an alert, only filtered if "applyAlerts" is on.
 */
export const SHARED_MOD_CHAT_TYPES:ReadonlySet<string> = new Set(["message", "whisper"]);

/**
 * Decodes and validates a connection code.
 */
export function decodeSharedModCode(raw:string|null|undefined):SharedModCodeResult {
	//Remove any whitespace or quotes that may come with a copy/paste
	const code = (raw || "").replace(/[\s"'`]/g, "");
	if(code.length === 0) return { ok:false, error:"empty" };
	if(code.indexOf(SHARED_MOD_CODE_PREFIX) !== 0) return { ok:false, error:"prefix" };

	const payload = code.substring(SHARED_MOD_CODE_PREFIX.length);
	if(!/^[A-Za-z0-9_-]+$/.test(payload)) return { ok:false, error:"encoding" };

	let jsonStr = "";
	try {
		let b64 = payload.replace(/-/g, "+").replace(/_/g, "/");
		while(b64.length % 4 !== 0) b64 += "=";
		const binary = atob(b64);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		jsonStr = new TextDecoder("utf-8", { fatal:true }).decode(bytes);
	}catch(error) {
		return { ok:false, error:"encoding" };
	}

	let json:unknown;
	try {
		json = JSON.parse(jsonStr);
	}catch(error) {
		return { ok:false, error:"json" };
	}
	if(!json || typeof json !== "object" || Array.isArray(json)) return { ok:false, error:"json" };

	const data = json as { p?:unknown, k?:unknown, s?:unknown };
	const projectId = typeof data.p === "string"? data.p.trim() : "";
	const apiKey = typeof data.k === "string"? data.k.trim() : "";
	const spaceId = typeof data.s === "string"? data.s.trim() : "";
	//Firebase project IDs: lowercase letters, digits, hyphens
	if(!/^[a-z0-9][a-z0-9-]{2,62}$/.test(projectId)) return { ok:false, error:"fields" };
	//Firebase web API keys ("AIza...")
	if(!/^[A-Za-z0-9_-]{20,100}$/.test(apiKey)) return { ok:false, error:"fields" };
	//Space ID: 32 random alphanumeric characters
	if(!/^[A-Za-z0-9]{32}$/.test(spaceId)) return { ok:false, error:"fields" };

	return { ok:true, config:{ projectId, apiKey, spaceId } };
}

/**
 * Encodes a connection code (used by tests and debugging tools).
 */
export function encodeSharedModCode(config:SharedModCodeConfig):string {
	const json = JSON.stringify({ p:config.projectId, k:config.apiKey, s:config.spaceId });
	const bytes = new TextEncoder().encode(json);
	let binary = "";
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
	return SHARED_MOD_CODE_PREFIX + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function isSharedModPlatform(value:unknown):value is SharedModPlatform {
	return value === "twitch" || value === "tiktok";
}

/**
 * Normalizes a login for comparison: lowercase, no leading "@", trimmed.
 */
export function normalizeLogin(login:unknown):string {
	if(typeof login !== "string" && typeof login !== "number") return "";
	return String(login).trim().replace(/^@+/, "").toLowerCase();
}

/**
 * Parses a hidden-users document. Returns null if it's not usable.
 */
export function parseHiddenUserDoc(data:Record<string, unknown>|undefined|null):SharedModHiddenUser|null {
	if(!data || !isSharedModPlatform(data.platform)) return null;
	const userId = (typeof data.userId === "string" || typeof data.userId === "number")? String(data.userId).trim() : "";
	const login = normalizeLogin(data.login);
	if(!userId && !login) return null;
	return { platform:data.platform, userId, login };
}

/**
 * Parses a deleted-messages document. Returns null if it's not usable.
 */
export function parseDeletedMessageDoc(data:Record<string, unknown>|undefined|null):SharedModDeletedMessage|null {
	if(!data || !isSharedModPlatform(data.platform)) return null;
	const messageId = (typeof data.messageId === "string" || typeof data.messageId === "number")? String(data.messageId).trim() : "";
	if(!messageId) return null;
	const at = typeof data.at === "number"? data.at : 0;
	return { platform:data.platform, messageId, at };
}

export function messageKey(platform:string, messageId:string|number):string {
	return platform + "_" + String(messageId);
}

/**
 * Builds the lookup index from the lists read from Firestore.
 */
export function buildSharedModIndex(users:Iterable<SharedModHiddenUser>, messages:Iterable<SharedModDeletedMessage>):SharedModIndex {
	const index:SharedModIndex = { userIds:new Set(), logins:new Set(), messageIds:new Set() };
	for (const u of users) {
		if(u.userId) index.userIds.add(u.platform + "_" + u.userId);
		if(u.login) index.logins.add(u.platform + "_" + u.login);
	}
	for (const m of messages) {
		index.messageIds.add(messageKey(m.platform, m.messageId));
	}
	return index;
}

export function emptySharedModIndex():SharedModIndex {
	return { userIds:new Set(), logins:new Set(), messageIds:new Set() };
}

function platformEnabled(platform:string, options:SharedModOptions):platform is SharedModPlatform {
	if(platform === "twitch") return options.applyTwitch;
	if(platform === "tiktok") return options.applyTiktok;
	return false;
}

/**
 * Tells why a message should be hidden right now, or null if it should not.
 * "message": its id is in the deleted list.
 * "user": its author is hidden.
 */
export function matchSharedMod(message:SharedModMatchableMessage, index:SharedModIndex, options:SharedModOptions):"user" | "message" | null {
	if(!options.active || !message) return null;
	const platform = message.platform;
	if(!platformEnabled(platform, options)) return null;

	if(message.id !== undefined && message.id !== null && index.messageIds.has(messageKey(platform, message.id))) {
		return "message";
	}

	const user = message.user;
	if(!user) return null;
	if(!SHARED_MOD_CHAT_TYPES.has(message.type) && !options.applyAlerts) return null;

	if(user.id !== undefined && user.id !== null && String(user.id) !== "" && index.userIds.has(platform + "_" + String(user.id))) {
		return "user";
	}
	const login = normalizeLogin(user.login);
	if(login && index.logins.has(platform + "_" + login)) {
		return "user";
	}
	return null;
}

/**
 * Shortcut: is this message hidden by the shared moderation?
 */
export function isSharedModHidden(message:SharedModMatchableMessage, index:SharedModIndex, options:SharedModOptions):boolean {
	return matchSharedMod(message, index, options) !== null;
}

/**
 * Computes the flag to store on a message already in the list.
 *
 * Deleted-messages are only read on the last 48h. A message older than that
 * which was hidden because its id was deleted keeps its flag, unless the
 * moderators explicitly restored it during this session (restoredKeys).
 */
export function computeSharedModFlag(message:SharedModMatchableMessage,
									index:SharedModIndex,
									options:SharedModOptions,
									windowStart:number,
									restoredKeys:ReadonlySet<string>):{ hidden:boolean, reason?:"user" | "message" } {
	const reason = matchSharedMod(message, index, options);
	if(reason) return { hidden:true, reason };

	if(options.active
	&& message.sharedModHidden === true
	&& message.sharedModReason === "message"
	&& message.date < windowStart
	&& platformEnabled(message.platform, options)
	&& !restoredKeys.has(messageKey(message.platform, message.id))) {
		return { hidden:true, reason:"message" };
	}
	return { hidden:false };
}
