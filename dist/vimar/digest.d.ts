export declare function parseChallenge(value: string): Record<string, string>;
export declare class DigestAuth {
    private readonly user;
    private readonly password;
    private readonly defaultRealm;
    /** nc per nonce: always 1, a reused challenge looks like a replay. */
    private readonly counts;
    constructor(user: string, password: string, defaultRealm: string);
    header(method: string, uri: string, challenge: string): string;
}
