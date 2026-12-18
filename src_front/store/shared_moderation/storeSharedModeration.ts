import EventBus from '@/events/EventBus';
import GlobalEvent from '@/events/GlobalEvent';
import type { TwitchatDataTypes } from '@/types/TwitchatDataTypes';
import {
	buildSharedModIndex,
	computeSharedModFlag,
	decodeSharedModCode,
	emptySharedModIndex,
	matchSharedMod,
	messageKey,
	parseDeletedMessageDoc,
	parseHiddenUserDoc,
	SHARED_MOD_DELETED_WINDOW_MS,
	type SharedModCodeConfig,
	type SharedModDeletedMessage,
	type SharedModHiddenUser,
	type SharedModIndex,
	type SharedModOptions,
} from '@/utils/sharedModeration/SharedModerationMatcher';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { collection, doc, getDoc, getFirestore, onSnapshot, query, where, type Firestore, type Unsubscribe } from 'firebase/firestore';
import { acceptHMRUpdate, defineStore, type PiniaCustomProperties, type _GettersTree, type _StoreWithGetters, type _StoreWithState } from 'pinia';
import type { UnwrapRef } from 'vue';
import TTSUtils from '@/utils/TTSUtils';
import Database from '../Database';
import DataStore from '../DataStore';
import type { ISharedModerationActions, ISharedModerationGetters, ISharedModerationState, SharedModerationMode } from '../StoreProxy';
import StoreProxy from '../StoreProxy';

/**
 * Name of the Firebase app. A named app is used so it never collides
 * with any other Firebase usage.
 */
const FIREBASE_APP_NAME = "twitchat-shared-moderation";
const CONNECT_TIMEOUT_MS = 20000;
const RETRY_MIN_MS = 30000;
const RETRY_MAX_MS = 5 * 60 * 1000;

let app:FirebaseApp|null = null;
let db:Firestore|null = null;
let unsubscribers:Unsubscribe[] = [];
let connectToken = 0;
let retryTimeout = -1;
let retryDelay = RETRY_MIN_MS;
let refreshTimeout = -1;
/** spaceId the in-memory lists belong to */
let currentSpaceId = "";
let hiddenUsers = new Map<string, SharedModHiddenUser>();
let deletedMessages = new Map<string, SharedModDeletedMessage>();
/** Deleted messages explicitly restored by moderators during this session */
let restoredKeys = new Set<string>();
let index:SharedModIndex = emptySharedModIndex();

export const storeSharedModeration = defineStore('sharedModeration', {
	state: () => ({
		connected:false,
		connecting:false,
		error:"",
		errorDetail:"",
		code:"",
		spaceLabel:"",
		mode:"hide",
		applyTwitch:true,
		applyTiktok:true,
		applyAlerts:true,
		hiddenUsersCount:0,
		deletedMessagesCount:0,
	} as ISharedModerationState),



	getters: {
	} as ISharedModerationGetters
	& ThisType<UnwrapRef<ISharedModerationState> & _StoreWithGetters<ISharedModerationGetters> & PiniaCustomProperties>
	& _GettersTree<ISharedModerationState>,



	actions: {
		populateData():void {
			//CAREFUL: may be called multiple times (ex: after remote data import)
			const json = DataStore.get(DataStore.SHARED_MODERATION);
			if(!json) return;
			let data:IStoreData;
			try {
				data = JSON.parse(json) as IStoreData;
			}catch(error) {
				return;
			}
			const prevOptions = JSON.stringify(this.getOptions());
			if(data.mode == "hide" || data.mode == "placeholder" || data.mode == "blur") this.mode = data.mode;
			if(typeof data.applyTwitch == "boolean") this.applyTwitch = data.applyTwitch;
			if(typeof data.applyTiktok == "boolean") this.applyTiktok = data.applyTiktok;
			if(typeof data.applyAlerts == "boolean") this.applyAlerts = data.applyAlerts;

			const code = data.code || "";
			const decoded = decodeSharedModCode(code);
			if(!decoded.ok) {
				if(JSON.stringify(this.getOptions()) != prevOptions) this.refreshMessages();
				return;
			}

			//Already connected (or connecting) with this code, nothing more to do
			if(code == this.code && (this.connected || this.connecting)) {
				if(JSON.stringify(this.getOptions()) != prevOptions) this.refreshMessages();
				return;
			}

			//Start hiding right away with the last known lists, before Firestore answers
			this.code = code;
			loadCache(decoded.config.spaceId);
			this.updateCounts();
			this.refreshMessages();
			this.connect(code, true);
		},

		async connect(code?:string, isAuto:boolean = false):Promise<boolean> {
			window.clearTimeout(retryTimeout);
			const codeToUse = (code ?? this.code).trim();
			const decoded = decodeSharedModCode(codeToUse);
			if(!decoded.ok) {
				this.error = "shared_moderation.errors."+decoded.error;
				this.errorDetail = "";
				return false;
			}
			const config = decoded.config;
			const token = ++connectToken;

			this.connecting = true;
			this.connected = false;
			this.error = "";
			this.errorDetail = "";

			await teardown();
			if(token != connectToken) return false;

			//Another space: forget the lists of the previous one
			if(config.spaceId != currentSpaceId) {
				resetLists(config.spaceId);
				loadCache(config.spaceId);
			}

			try {
				app = initializeApp({ apiKey:config.apiKey, projectId:config.projectId }, FIREBASE_APP_NAME);
				db = getFirestore(app);

				const spaceSnap = await withTimeout(getDoc(doc(db, "live-spaces", config.spaceId)), CONNECT_TIMEOUT_MS);
				if(token != connectToken) return false;
				if(!spaceSnap.exists()) {
					throw new SharedModError("not_found");
				}
				const spaceData = spaceSnap.data() as {label?:unknown};
				this.spaceLabel = typeof spaceData.label == "string"? spaceData.label : "";
			}catch(error) {
				if(token != connectToken) return false;
				this.connecting = false;
				this.setError(error);
				await teardown();
				//A wrong code typed in the form isn't saved.
				//A saved code (auto connect) is kept, with the last known lists,
				//so hidden messages stay hidden, and connection is retried later.
				if(isAuto || codeToUse == this.code) {
					this.scheduleRetry(codeToUse);
				}else if(this.code) {
					//A new code failed: go back to the lists of the saved one
					const prev = decodeSharedModCode(this.code);
					if(prev.ok) {
						loadCache(prev.config.spaceId);
						this.updateCounts();
						this.refreshMessages();
					}
					this.scheduleRetry(this.code);
				}
				return false;
			}

			this.code = codeToUse;
			this.saveConfigs();
			this.subscribe(config, token);
			this.connected = true;
			this.connecting = false;
			retryDelay = RETRY_MIN_MS;
			this.updateCounts();
			this.refreshMessages();
			return true;
		},

		subscribe(config:SharedModCodeConfig, token:number):void {
			if(!db) return;
			const spaceRef = doc(db, "live-spaces", config.spaceId);

			const onError = (error:unknown) => {
				if(token != connectToken) return;
				console.error("[Shared moderation] Firestore listener error", error);
				this.connected = false;
				this.setError(error);
				teardown();
				this.scheduleRetry(this.code);
			};

			unsubscribers.push(onSnapshot(collection(spaceRef, "hidden-users"), (snap) => {
				if(token != connectToken) return;
				const next = new Map<string, SharedModHiddenUser>();
				snap.forEach(d => {
					const entry = parseHiddenUserDoc(d.data());
					if(entry) next.set(d.id, entry);
				});
				hiddenUsers = next;
				this.onListsChange();
			}, onError));

			const windowStart = Date.now() - SHARED_MOD_DELETED_WINDOW_MS;
			const deletedQuery = query(collection(spaceRef, "deleted-messages"), where("at", ">=", windowStart));
			unsubscribers.push(onSnapshot(deletedQuery, (snap) => {
				if(token != connectToken) return;
				snap.docChanges().forEach(change => {
					const entry = parseDeletedMessageDoc(change.doc.data());
					if(!entry) return;
					const key = messageKey(entry.platform, entry.messageId);
					if(change.type == "removed") restoredKeys.add(key);
					else restoredKeys.delete(key);
				});
				const next = new Map<string, SharedModDeletedMessage>();
				snap.forEach(d => {
					const entry = parseDeletedMessageDoc(d.data());
					if(entry) next.set(d.id, entry);
				});
				deletedMessages = next;
				this.onListsChange();
			}, onError));
		},

		disconnect():void {
			window.clearTimeout(retryTimeout);
			connectToken++;
			teardown();
			this.connected = false;
			this.connecting = false;
			this.error = "";
			this.errorDetail = "";
			this.code = "";
			this.spaceLabel = "";
			resetLists("");
			DataStore.remove(DataStore.SHARED_MODERATION_CACHE);
			this.saveConfigs();
			this.updateCounts();
			this.refreshMessages();
		},

		saveConfigs():void {
			const data:IStoreData = {
				code:this.code,
				mode:this.mode,
				applyTwitch:this.applyTwitch,
				applyTiktok:this.applyTiktok,
				applyAlerts:this.applyAlerts,
			};
			DataStore.set(DataStore.SHARED_MODERATION, data);
		},

		onOptionsChange():void {
			this.saveConfigs();
			this.refreshMessages();
		},

		isHidden(message:TwitchatDataTypes.ChatMessageTypes):boolean {
			return matchSharedMod(message as Parameters<typeof matchSharedMod>[0], index, this.getOptions()) !== null;
		},

		flagMessage(message:TwitchatDataTypes.ChatMessageTypes):boolean {
			const reason = matchSharedMod(message as Parameters<typeof matchSharedMod>[0], index, this.getOptions());
			if(reason) {
				message.sharedModHidden = true;
				message.sharedModReason = reason;
				return true;
			}
			return false;
		},

		refreshMessages():void {
			window.clearTimeout(refreshTimeout);
			refreshTimeout = window.setTimeout(() => this.reflagMessages(), 50);
		},

		reflagMessages():void {
			const sChat = StoreProxy.chat;
			if(!sChat) return;
			const options = this.getOptions();
			const windowStart = Date.now() - SHARED_MOD_DELETED_WINDOW_MS;
			const saveHistory = StoreProxy.params?.features.saveHistory.value === true;
			const messages = sChat.messages;
			let newlyHidden = false;
			for (let i = 0; i < messages.length; i++) {
				const m = messages[i]!;
				const res = computeSharedModFlag(m as Parameters<typeof computeSharedModFlag>[0], index, options, windowStart, restoredKeys);
				const prevHidden = m.sharedModHidden === true;
				if(res.hidden == prevHidden && (!res.hidden || m.sharedModReason == res.reason)) continue;
				if(res.hidden) {
					newlyHidden ||= !prevHidden;
					m.sharedModHidden = true;
					m.sharedModReason = res.reason;
				}else{
					delete m.sharedModHidden;
					delete m.sharedModReason;
				}
				//Keep the history database in sync so a reload doesn't show it back
				if(saveHistory && m.fake !== true) {
					Database.instance.updateMessage(m).catch(()=>{/* ignore */});
				}
			}
			if(newlyHidden) TTSUtils.instance.stopIfHidden();
			//Always refresh: display mode may have changed too
			EventBus.instance.dispatchEvent(new GlobalEvent(GlobalEvent.SHARED_MODERATION_UPDATE));
		},

		onListsChange():void {
			index = buildSharedModIndex(hiddenUsers.values(), deletedMessages.values());
			this.updateCounts();
			saveCache();
			this.refreshMessages();
		},

		updateCounts():void {
			this.hiddenUsersCount = hiddenUsers.size;
			this.deletedMessagesCount = deletedMessages.size;
		},

		getOptions():SharedModOptions {
			return {
				active:this.code.length > 0,
				applyTwitch:this.applyTwitch !== false,
				applyTiktok:this.applyTiktok !== false,
				applyAlerts:this.applyAlerts !== false,
			};
		},

		setError(error:unknown):void {
			let key = "unknown";
			let detail = "";
			if(error instanceof SharedModError) {
				key = error.key;
			}else if(error && typeof error == "object") {
				const e = error as {code?:string, message?:string};
				const code = (e.code || "").replace(/^firestore\//, "");
				detail = [code, e.message].filter(v=>!!v).join(" - ");
				switch(code) {
					case "permission-denied":
					case "unauthenticated": key = "permission"; break;
					case "not-found": key = "not_found"; break;
					case "unavailable":
					case "deadline-exceeded": key = "network"; break;
					case "invalid-argument":
					case "failed-precondition": key = "config"; break;
				}
				if(/api[ -_]?key/i.test(e.message || "")) key = "config";
			}
			this.error = "shared_moderation.errors."+key;
			this.errorDetail = detail.substring(0, 300);
		},

		scheduleRetry(code:string):void {
			window.clearTimeout(retryTimeout);
			if(!code) return;
			const delay = retryDelay;
			retryDelay = Math.min(RETRY_MAX_MS, retryDelay * 2);
			retryTimeout = window.setTimeout(() => {
				if(this.code != code || this.connected || this.connecting) return;
				this.connect(code, true);
			}, delay);
		},
	} as ISharedModerationActions
	& ThisType<ISharedModerationActions
		& UnwrapRef<ISharedModerationState>
		& _StoreWithState<"sharedModeration", ISharedModerationState, ISharedModerationGetters, ISharedModerationActions>
		& _StoreWithGetters<ISharedModerationGetters>
		& PiniaCustomProperties
	>,
})

class SharedModError extends Error {
	constructor(public key:string) {
		super(key);
	}
}

async function teardown():Promise<void> {
	unsubscribers.forEach(u => {
		try { u(); }catch(error) { /* ignore */ }
	});
	unsubscribers = [];
	const prevApp = app;
	app = null;
	db = null;
	if(prevApp) {
		try {
			await deleteApp(prevApp);
		}catch(error) { /* ignore */ }
	}
}

function resetLists(spaceId:string):void {
	currentSpaceId = spaceId;
	hiddenUsers = new Map();
	deletedMessages = new Map();
	restoredKeys = new Set();
	index = emptySharedModIndex();
}

function withTimeout<T>(promise:Promise<T>, ms:number):Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const to = window.setTimeout(() => reject(new SharedModError("network")), ms);
		promise.then(v => { window.clearTimeout(to); resolve(v); },
					e => { window.clearTimeout(to); reject(e); });
	});
}

/**
 * Last known lists, kept locally so hidden messages stay hidden on startup
 * before Firestore answers (or if it can't be reached).
 */
function saveCache():void {
	if(!currentSpaceId) return;
	const data:ICacheData = {
		spaceId:currentSpaceId,
		users:Array.from(hiddenUsers.entries()),
		messages:Array.from(deletedMessages.entries()),
	};
	DataStore.set(DataStore.SHARED_MODERATION_CACHE, data, false);
}

function loadCache(spaceId:string):void {
	if(currentSpaceId == spaceId && (hiddenUsers.size > 0 || deletedMessages.size > 0)) return;
	resetLists(spaceId);
	const json = DataStore.get(DataStore.SHARED_MODERATION_CACHE);
	if(!json) return;
	try {
		const data = JSON.parse(json) as ICacheData;
		if(data.spaceId != spaceId) return;
		for (const [id, raw] of data.users || []) {
			const entry = parseHiddenUserDoc(raw as unknown as Record<string, unknown>);
			if(entry) hiddenUsers.set(id, entry);
		}
		for (const [id, raw] of data.messages || []) {
			const entry = parseDeletedMessageDoc(raw as unknown as Record<string, unknown>);
			if(entry) deletedMessages.set(id, entry);
		}
		index = buildSharedModIndex(hiddenUsers.values(), deletedMessages.values());
	}catch(error) {
		//Corrupted cache, ignore it
	}
}

interface IStoreData {
	code:string;
	mode:SharedModerationMode;
	applyTwitch:boolean;
	applyTiktok:boolean;
	applyAlerts:boolean;
}

interface ICacheData {
	spaceId:string;
	users:[string, SharedModHiddenUser][];
	messages:[string, SharedModDeletedMessage][];
}

if(import.meta.hot) {
	import.meta.hot.accept(acceptHMRUpdate(storeSharedModeration, import.meta.hot))
}
