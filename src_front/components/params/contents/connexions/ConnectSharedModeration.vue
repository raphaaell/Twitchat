<template>
	<div class="connectsharedmoderation parameterContent">
		<Icon name="shield" class="icon" />

		<div class="head">
			<p>{{ $t("shared_moderation.header") }}</p>
			<div class="card-item secondary infos">
				<span>
					<Icon name="info" />
					<span>{{ $t("shared_moderation.visual_only") }}</span>
				</span>
			</div>
		</div>

		<div class="content">
			<form class="card-item codeForm" v-if="!$store.sharedModeration.connected" @submit.prevent="connect()">
				<ParamItem noBackground :paramData="param_code" v-model="code" autofocus />
				<div class="help">{{ $t("shared_moderation.code_help") }}</div>
				<TTButton type="submit"
					:loading="$store.sharedModeration.connecting"
					:disabled="code.trim().length == 0">{{ $t('global.connect') }}</TTButton>
			</form>

			<div class="card-item alert error" v-if="$store.sharedModeration.error" @click="clearError()">
				<div>{{ $t($store.sharedModeration.error) }}</div>
				<div class="details" v-if="$store.sharedModeration.errorDetail">{{ $store.sharedModeration.errorDetail }}</div>
			</div>

			<div class="card-item secondary" v-if="$store.sharedModeration.code && !$store.sharedModeration.connected && !$store.sharedModeration.connecting">
				{{ $t("shared_moderation.reconnecting") }}
			</div>

			<div class="card-item infos status" v-if="$store.sharedModeration.code">
				<strong v-if="$store.sharedModeration.connected && $store.sharedModeration.spaceLabel">{{ $t("shared_moderation.connected_to", {LABEL:$store.sharedModeration.spaceLabel}) }}</strong>
				<strong v-else-if="$store.sharedModeration.connected">{{ $t("shared_moderation.connected") }}</strong>
				<div>{{ $t("shared_moderation.hidden_users", {COUNT:$store.sharedModeration.hiddenUsersCount}) }}</div>
				<div>{{ $t("shared_moderation.deleted_messages", {COUNT:$store.sharedModeration.deletedMessagesCount}) }}</div>
				<TTButton class="connectBt" alert @click="disconnect()">{{ $t('global.disconnect') }}</TTButton>
			</div>

			<div class="card-item settings">
				<h3>{{ $t("shared_moderation.settings") }}</h3>
				<ParamItem noBackground :paramData="param_mode" v-model="$store.sharedModeration.mode" @change="onOptionsChange()" />
				<ParamItem noBackground :paramData="param_applyTwitch" v-model="$store.sharedModeration.applyTwitch" @change="onOptionsChange()" />
				<ParamItem noBackground :paramData="param_applyTiktok" v-model="$store.sharedModeration.applyTiktok" @change="onOptionsChange()" />
				<ParamItem noBackground :paramData="param_applyAlerts" v-model="$store.sharedModeration.applyAlerts" @change="onOptionsChange()" />
				<div class="note"><Icon name="tts" />{{ $t("shared_moderation.tts_note") }}</div>
			</div>
		</div>
	</div>
</template>

<script lang="ts">
import type { TwitchatDataTypes } from '@/types/TwitchatDataTypes';
import type { SharedModerationMode } from '@/store/StoreProxy';
import { toNative, Component, Vue } from 'vue-facing-decorator';
import ParamItem from '../../ParamItem.vue';
import TTButton from '@/components/TTButton.vue';
import Icon from '@/components/Icon.vue';

@Component({
	components:{
		Icon,
		TTButton,
		ParamItem,
	},
	emits:[],
})
class ConnectSharedModeration extends Vue {

	public code:string = "";

	public param_code:TwitchatDataTypes.ParameterData<string> = {value:"", type:"password", icon:"key", labelKey:"shared_moderation.code", maxLength:2000, isPrivate:true};
	public param_mode:TwitchatDataTypes.ParameterData<SharedModerationMode> = {value:"hide", type:"list", labelKey:"shared_moderation.param_mode", listValues:[
		{value:"hide", labelKey:"shared_moderation.mode_hide"},
		{value:"placeholder", labelKey:"shared_moderation.mode_placeholder"},
		{value:"blur", labelKey:"shared_moderation.mode_blur"},
	]};
	public param_applyTwitch:TwitchatDataTypes.ParameterData<boolean> = {value:true, type:"boolean", icon:"twitch", labelKey:"shared_moderation.param_apply_twitch"};
	public param_applyTiktok:TwitchatDataTypes.ParameterData<boolean> = {value:true, type:"boolean", icon:"tiktok", labelKey:"shared_moderation.param_apply_tiktok"};
	public param_applyAlerts:TwitchatDataTypes.ParameterData<boolean> = {value:true, type:"boolean", icon:"alert", labelKey:"shared_moderation.param_apply_alerts"};

	public async connect():Promise<void> {
		const success = await this.$store.sharedModeration.connect(this.code);
		if(success) this.code = "";
	}

	public disconnect():void {
		this.$store.sharedModeration.disconnect();
	}

	public clearError():void {
		this.$store.sharedModeration.error = "";
		this.$store.sharedModeration.errorDetail = "";
	}

	public onOptionsChange():void {
		this.$store.sharedModeration.onOptionsChange();
	}

}
export default toNative(ConnectSharedModeration);
</script>

<style scoped lang="less">
.connectsharedmoderation{
	.content {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1em;

		.codeForm {
			gap: .5em;
			display: flex;
			flex-direction: column;
			align-items: center;
			width: 100%;
			.help {
				font-size: .8em;
				font-style: italic;
				opacity: .8;
				text-align: center;
			}
		}

		.error {
			cursor: pointer;
			text-align: center;
			.details {
				font-size: .8em;
				opacity: .8;
				margin-top: .25em;
				word-break: break-word;
			}
		}

		.settings {
			gap: .5em;
			display: flex;
			flex-direction: column;
			width: 100%;
			h3 {
				text-align: center;
			}
			.note {
				gap: .5em;
				display: flex;
				flex-direction: row;
				align-items: center;
				font-size: .8em;
				font-style: italic;
				opacity: .8;
				.icon {
					height: 1em;
					width: 1em;
					flex-shrink: 0;
				}
			}
		}
	}

	.infos {
		gap: .5em;
		display: flex;
		flex-direction: column;
		align-items: center;
	}
}
</style>
