import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge';
export declare class VimarElvoxPlatform implements DynamicPlatformPlugin {
    private readonly config;
    private readonly api;
    private readonly log;
    private readonly cached;
    private readonly plants;
    private readonly doorbells;
    /** Accessories in use now: the other cached ones are leftovers of an old configuration. */
    private readonly used;
    constructor(log: Logging, config: PlatformConfig, api: API);
    configureAccessory(accessory: PlatformAccessory): void;
    private launch;
    private credentials;
    private addPlant;
    /** The doorbell of the first panel. */
    private addDoorbell;
    private doorbellId;
    /** Every doorbell of this plant in the bridge, and nothing else: the first by its id, the others by their panel. */
    private removeDoorbells;
    private publish;
    private remove;
    /** Extra panels from the phonebook, each as its own bridged doorbell. */
    private syncPanels;
    /** Actuators of the configuration, then those of the phonebook that are not already there. */
    private syncActuators;
}
