export const PLATFORM_NAME = 'VimarElvox';
export const PLUGIN_NAME = 'homebridge-vimar-elvox';

/** What the VIEW app announces itself as: the relay and the Tab treat it as one of the app's phones. */
export const SIP_USER_AGENT = 'TOGA_Googlesdk_gphone64_arm64_Android34/1.0|AppVer:2.4.0|ProtVer:1.0|';
export const HTTP_USER_AGENT = 'TOGA/2.4.0';
export const DEFAULT_CLOUD_PROXY = 'ipvdes.vimar.cloud';
export const CLOUD_SIP_PORT = 7042;

export const DEFAULT_CAMERA_TARGET = '55100';
export const DEFAULT_DOOR_TARGET = '55001';
export const DEFAULT_DOOR_COMMAND = 'OPEN_2F';
/** "The entrance that is calling now", behind the gateway of a building with several panels. */
export const OPEN_CURRENT_TARGET = '60002';
export const OPEN_CURRENT_COMMAND = 'OPEN_CURRENT';
/** Where GET_INIT_STATUS goes when the user sets nothing (PICG of 2F and 2FV2 plants). */
export const DEFAULT_STATUS_TARGETS = ['55001', '60001'];
