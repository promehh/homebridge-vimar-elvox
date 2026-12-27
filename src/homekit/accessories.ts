/** The accessories: the video doorbell with its lock, and one accessory per actuator. */
import type { API, CameraControllerOptions, DoorbellOptions, PlatformAccessory, Service } from 'homebridge';
import type { Plant } from '../vimar/plant.js';
import { type SafeLog, errText } from '../vimar/redact.js';
import type { FfmpegInfo } from './ffmpeg.js';
import { Snapshots } from './snapshot.js';
import { StreamingDelegate } from './streaming.js';

export const VERSION = '1.0.21';

export function setInfo(api: API, accessory: PlatformAccessory, model: string, serial: string): void {
  const { Service, Characteristic } = api.hap;
  accessory.getService(Service.AccessoryInformation)!
    .setCharacteristic(Characteristic.Manufacturer, 'Elvox / Vimar')
    .setCharacteristic(Characteristic.Model, model)
    .setCharacteristic(Characteristic.SerialNumber, serial)
    .setCharacteristic(Characteristic.FirmwareRevision, VERSION);
}

/** A lock that opens on command and shows itself closed again after a moment: the plant tells no state. */
export function setupLock(api: API, service: Service, relockSeconds: number, open: () => Promise<void>, log: SafeLog): void {
  const { Characteristic, HapStatusError, HAPStatus } = api.hap;
  const { SECURED, UNSECURED } = Characteristic.LockCurrentState;
  let timer: NodeJS.Timeout | undefined;
  const current = service.getCharacteristic(Characteristic.LockCurrentState);
  const target = service.getCharacteristic(Characteristic.LockTargetState);
  const secure = () => {
    target.updateValue(SECURED);
    current.updateValue(SECURED);
  };
  secure();
  target.onSet(async (v) => {
    clearTimeout(timer);
    if (v === SECURED) {
      secure();
      return;
    }
    timer = setTimeout(secure, relockSeconds * 1000);
    try {
      await open();
      current.updateValue(UNSECURED);
      clearTimeout(timer);
      timer = setTimeout(secure, relockSeconds * 1000);
    } catch (e) {
      log.error(`apertura non riuscita: ${errText(e)}`);
      clearTimeout(timer);
      timer = setTimeout(secure, 500);
      throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
  });
}

/** A button: on, then off by itself. */
export function setupButton(api: API, service: Service, press: () => Promise<void>, log: SafeLog, onSeconds = 1): void {
  const { Characteristic, HapStatusError, HAPStatus } = api.hap;
  const on = service.getCharacteristic(Characteristic.On);
  on.updateValue(false);
  let timer: NodeJS.Timeout | undefined;
  on.onSet(async (v) => {
    if (!v) {
      if (timer) { clearTimeout(timer); timer = undefined; }
      return;
    }
    if (timer) { clearTimeout(timer); }
    timer = setTimeout(() => { timer = undefined; on.updateValue(false); }, Math.max(1, onSeconds) * 1000);
    try {
      await press();
    } catch (e) {
      log.error(`comando non riuscito: ${errText(e)}`);
      throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
  });
}

export interface DoorbellConfig {
  doorName: string;
  lock: boolean;
  relockSeconds: number;
  /** Panel gid this doorbell belongs to; '' = the main panel. */
  panel?: string;
}

export class Doorbell {
  private readonly streaming: StreamingDelegate;

  constructor(api: API, accessory: PlatformAccessory, plant: Plant, ffmpeg: FfmpegInfo | undefined, c: DoorbellConfig, log: SafeLog) {
    const { hap } = api;
    const { Service, Characteristic } = hap;
    const snapshots = new Snapshots(ffmpeg, log);
    this.streaming = new StreamingDelegate(api, plant, ffmpeg, snapshots, log, c.panel ?? '');
    const options: CameraControllerOptions & DoorbellOptions = {
      name: accessory.displayName,
      cameraStreamCount: 2,
      delegate: this.streaming,
      streamingOptions: {
        supportedCryptoSuites: [hap.SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
        video: {
          codec: {
            profiles: [hap.H264Profile.BASELINE, hap.H264Profile.MAIN],
            levels: [hap.H264Level.LEVEL3_1, hap.H264Level.LEVEL3_2, hap.H264Level.LEVEL4_0],
          },
          resolutions: [
            [1280, 960, 25], [1280, 720, 25], [1024, 768, 25], [640, 480, 25], [640, 360, 25], [480, 360, 25], [480, 270, 25],
            [320, 240, 25], [320, 240, 15], [320, 180, 25],
          ],
        },
        audio: {
          twoWayAudio: true,
          codecs: [{ type: hap.AudioStreamingCodecType.AAC_ELD, samplerate: hap.AudioStreamingSamplerate.KHZ_16, audioChannels: 1 }],
        },
      },
    };
    const controller = new hap.DoorbellController(options);
    this.streaming.controller = controller;
    accessory.configureController(controller);

    // The snapshot decoder starts with the media, so that the ring notification has its picture.
    plant.on('media', (m, door) => {
      if (door === (c.panel ?? '')) {
        snapshots.attach(m);
      }
    });
    plant.on('ring', (caller) => {
      // Each panel rings its own doorbell; unknown callers ring the main one.
      if (plant.doorOf(caller) === (c.panel ?? '')) {
        this.streaming.rang();
        controller.ringDoorbell();
      }
    });

    const old = accessory.getService(Service.LockMechanism);
    if (c.lock) {
      const lock = old ?? accessory.addService(Service.LockMechanism, c.doorName);
      lock.setCharacteristic(Characteristic.Name, c.doorName);
      // Tells HomeKit that this lock belongs to this doorbell. The Doorbell stays the primary service,
      // as in a video doorbell. After configureController(): only then are the services the published ones.
      accessory.getService(Service.Doorbell)?.addLinkedService(lock);
      setupLock(api, lock, c.relockSeconds, () => (c.panel ? plant.openDoorFor(c.panel) : plant.openDoor()), log);
    } else if (old) {
      accessory.removeService(old);
    }
  }

  stop(): void {
    this.streaming.stop();
  }
}
