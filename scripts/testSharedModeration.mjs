/**
 * Unit tests of the shared moderation pure logic.
 * Run: node --experimental-strip-types scripts/testSharedModeration.mjs
 */
import assert from "node:assert/strict";
import {
	buildSharedModIndex,
	computeSharedModFlag,
	decodeSharedModCode,
	encodeSharedModCode,
	isSharedModHidden,
	matchSharedMod,
	parseDeletedMessageDoc,
	parseHiddenUserDoc,
} from "../src_front/utils/sharedModeration/SharedModerationMatcher.ts";

let passed = 0;
function test(name, fn) {
	try {
		fn();
		passed++;
		console.log("  ok   " + name);
	}catch(error) {
		console.log("  FAIL " + name);
		throw error;
	}
}

const SPACE = "Ab3dEf6hIj9lMn2pQr5tUv8xYz1bCd4F";
const CONFIG = { projectId:"demo-project-1", apiKey:"AIzaSyDemoKeyDemoKeyDemoKeyDemoKey12", spaceId:SPACE };
const ON = { active:true, applyTwitch:true, applyTiktok:true, applyAlerts:true };

const users = [
	parseHiddenUserDoc({ platform:"twitch", userId:"1234", login:"badguy", displayName:"BadGuy", by:"u", byName:"Mod", at:1 }),
	parseHiddenUserDoc({ platform:"tiktok", userId:"7000000000000000001", login:"Troll.Account", displayName:"Troll", by:"u", byName:"Mod", at:1 }),
];
const deleted = [
	parseDeletedMessageDoc({ platform:"twitch", messageId:"abc-def", userId:"55", login:"someone", text:"bad", at:Date.now() }),
	parseDeletedMessageDoc({ platform:"tiktok", messageId:"7311111111111111111", userId:"66", login:"other", text:"bad", at:Date.now() }),
];
const index = buildSharedModIndex(users, deleted);

function msg(platform, id, user, type = "message", date = Date.now()) {
	return { id, type, date, platform, user };
}

console.log("Connection code");
test("valid code round trip", () => {
	const code = encodeSharedModCode(CONFIG);
	assert.ok(code.startsWith("rmod1."));
	assert.ok(!/[+/=]/.test(code.substring(6)), "base64url without + / =");
	const res = decodeSharedModCode(code);
	assert.deepEqual(res, { ok:true, config:CONFIG });
});
test("code with spaces, newlines and quotes around", () => {
	const code = encodeSharedModCode(CONFIG);
	const res = decodeSharedModCode("  \"" + code.substring(0, 20) + "\n" + code.substring(20) + "\"  ");
	assert.equal(res.ok, true);
});
test("hand-made base64url payload (other side's encoder)", () => {
	const json = JSON.stringify({ p:"demo-project-1", k:"AIzaSyDemoKeyDemoKeyDemoKeyDemoKey12", s:SPACE });
	const code = "rmod1." + Buffer.from(json, "utf8").toString("base64url");
	assert.deepEqual(decodeSharedModCode(code), { ok:true, config:CONFIG });
});
test("invalid: empty", () => assert.deepEqual(decodeSharedModCode("   "), { ok:false, error:"empty" }));
test("invalid: wrong prefix", () => assert.deepEqual(decodeSharedModCode("rmod2.abc"), { ok:false, error:"prefix" }));
test("invalid: not base64url", () => assert.deepEqual(decodeSharedModCode("rmod1.abc$%"), { ok:false, error:"encoding" }));
test("invalid: not JSON", () => {
	const code = "rmod1." + Buffer.from("hello world", "utf8").toString("base64url");
	assert.deepEqual(decodeSharedModCode(code), { ok:false, error:"json" });
});
test("invalid: missing field", () => {
	const code = "rmod1." + Buffer.from(JSON.stringify({ p:"demo-project-1", k:"AIzaSyDemoKeyDemoKeyDemoKeyDemoKey12" }), "utf8").toString("base64url");
	assert.deepEqual(decodeSharedModCode(code), { ok:false, error:"fields" });
});
test("invalid: truncated code (spaceId too short)", () => {
	const code = encodeSharedModCode({ ...CONFIG, spaceId:SPACE.substring(0, 20) });
	assert.deepEqual(decodeSharedModCode(code), { ok:false, error:"fields" });
});
test("invalid: truncated base64", () => {
	const code = encodeSharedModCode(CONFIG);
	assert.equal(decodeSharedModCode(code.substring(0, code.length - 10)).ok, false);
});

console.log("Hidden people");
test("userId match (twitch)", () => {
	assert.equal(matchSharedMod(msg("twitch", "m1", { id:"1234", login:"renamed" }), index, ON), "user");
});
test("userId match with numeric id", () => {
	const idx = buildSharedModIndex([parseHiddenUserDoc({ platform:"twitch", userId:1234, login:"" })], []);
	assert.equal(isSharedModHidden(msg("twitch", "m1", { id:"1234", login:"x" }), idx, ON), true);
});
test("login-only match, case insensitive (tiktok, id differs)", () => {
	assert.equal(matchSharedMod(msg("tiktok", "m2", { id:"7000000000000000000", login:"troll.account" }), index, ON), "user");
	assert.equal(matchSharedMod(msg("tiktok", "m3", { id:"1", login:"TROLL.ACCOUNT" }), index, ON), "user");
	assert.equal(matchSharedMod(msg("twitch", "m4", { id:"999", login:"BadGuy" }), index, ON), "user");
});
test("login with leading @", () => {
	assert.equal(matchSharedMod(msg("twitch", "m4", { id:"999", login:"@badguy" }), index, ON), "user");
});
test("platform mismatch: same id/login on the other platform is not hidden", () => {
	assert.equal(matchSharedMod(msg("tiktok", "m5", { id:"1234", login:"badguy" }), index, ON), null);
	assert.equal(matchSharedMod(msg("twitch", "m6", { id:"7000000000000000001", login:"troll.account" }), index, ON), null);
	assert.equal(matchSharedMod(msg("youtube", "m7", { id:"1234", login:"badguy" }), index, ON), null);
});
test("other people are not hidden", () => {
	assert.equal(matchSharedMod(msg("twitch", "m8", { id:"42", login:"nice" }), index, ON), null);
});

console.log("Deleted messages");
test("message id match", () => {
	assert.equal(matchSharedMod(msg("twitch", "abc-def", { id:"55", login:"someone" }), index, ON), "message");
	assert.equal(matchSharedMod(msg("tiktok", "7311111111111111111", { id:"66", login:"other" }), index, ON), "message");
});
test("message id on other platform does not match", () => {
	assert.equal(matchSharedMod(msg("tiktok", "abc-def", { id:"55", login:"someone" }), index, ON), null);
});
test("other messages of the same person stay visible", () => {
	assert.equal(matchSharedMod(msg("twitch", "abc-xyz", { id:"55", login:"someone" }), index, ON), null);
});

console.log("Options");
test("inactive: nothing hidden", () => {
	assert.equal(matchSharedMod(msg("twitch", "abc-def", { id:"1234", login:"badguy" }), index, { ...ON, active:false }), null);
});
test("applyTwitch off / applyTiktok off", () => {
	assert.equal(matchSharedMod(msg("twitch", "m1", { id:"1234" }), index, { ...ON, applyTwitch:false }), null);
	assert.equal(matchSharedMod(msg("tiktok", "m1", { login:"troll.account" }), index, { ...ON, applyTiktok:false }), null);
	assert.equal(matchSharedMod(msg("twitch", "m1", { id:"1234" }), index, { ...ON, applyTiktok:false }), "user");
});
test("alerts: hidden with applyAlerts, shown without", () => {
	const gift = msg("tiktok", "g1", { id:"1", login:"troll.account" }, "tiktok_gift");
	assert.equal(matchSharedMod(gift, index, ON), "user");
	assert.equal(matchSharedMod(gift, index, { ...ON, applyAlerts:false }), null);
	//chat stays hidden without applyAlerts
	assert.equal(matchSharedMod(msg("tiktok", "c1", { id:"1", login:"troll.account" }), index, { ...ON, applyAlerts:false }), "user");
});
test("message without user", () => {
	assert.equal(matchSharedMod({ id:"x", type:"notice", date:0, platform:"twitch" }, index, ON), null);
});

console.log("Re-flagging (history)");
const windowStart = Date.now() - 48 * 3600 * 1000;
test("un-hiding a person clears the flag", () => {
	const m = { ...msg("twitch", "m1", { id:"1234", login:"badguy" }), sharedModHidden:true, sharedModReason:"user" };
	const empty = buildSharedModIndex([], []);
	assert.deepEqual(computeSharedModFlag(m, empty, ON, windowStart, new Set()), { hidden:false });
});
test("old deleted message keeps its flag after the 48h window", () => {
	const old = Date.now() - 72 * 3600 * 1000;
	const m = { ...msg("twitch", "old-1", { id:"9", login:"x" }, "message", old), sharedModHidden:true, sharedModReason:"message" };
	const empty = buildSharedModIndex([], []);
	assert.deepEqual(computeSharedModFlag(m, empty, ON, windowStart, new Set()), { hidden:true, reason:"message" });
	//...unless restored during this session
	assert.deepEqual(computeSharedModFlag(m, empty, ON, windowStart, new Set(["twitch_old-1"])), { hidden:false });
	//...or the feature is turned off
	assert.deepEqual(computeSharedModFlag(m, empty, { ...ON, active:false }, windowStart, new Set()), { hidden:false });
});
test("recent deleted message removed from the list is shown back", () => {
	const m = { ...msg("twitch", "abc-def", { id:"9", login:"x" }), sharedModHidden:true, sharedModReason:"message" };
	const empty = buildSharedModIndex([], []);
	assert.deepEqual(computeSharedModFlag(m, empty, ON, windowStart, new Set()), { hidden:false });
});

console.log("Document parsing");
test("bad documents are ignored", () => {
	assert.equal(parseHiddenUserDoc({ platform:"youtube", userId:"1", login:"a" }), null);
	assert.equal(parseHiddenUserDoc({ platform:"twitch" }), null);
	assert.equal(parseDeletedMessageDoc({ platform:"tiktok" }), null);
	assert.equal(parseDeletedMessageDoc(null), null);
});

console.log("\n" + passed + " tests passed");
