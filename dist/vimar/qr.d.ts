export interface Credentials {
    user: string;
    password: string;
    /** SIP domain of the account on the Vimar cloud. */
    domain: string;
    /** Cloud proxy host. */
    proxy: string;
    gid: string;
    plantType: string;
    productCode: string;
}
export declare class QrError extends Error {
}
export declare function decodeQr(text: string): Record<string, string>;
export declare function credentialsFromQr(text: string): Credentials;
/** These values end up in SIP request lines and headers: nothing that could split them gets through. */
export declare function checkCredentials(c: Credentials): Credentials;
/** Reads the QR text from a JPEG or PNG photo on the Homebridge host. Everything stays on this machine. */
export declare function readQrImage(path: string): string;
