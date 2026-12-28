import Constants from "expo-constants";

/** app.config.ts writes "test" or "release"; anything else counts as a test build. */
export const isTestBuild = Constants.expoConfig?.extra?.voidBuild !== "release";

/** This app's own version, the same number as the PC app of the same release ("0.1.16-void.10"). */
export const phoneVersion: string = Constants.expoConfig?.version ?? "0.0.0";

/**
 * Whether T3's relay may know this phone. It can only wake T3's own app: Google ties push messages to one
 * project, and ours is not T3's. So there is nothing to register, and app.config.ts turns it off.
 */
export const usesPushRelay = Constants.expoConfig?.extra?.pushRelay !== false;
