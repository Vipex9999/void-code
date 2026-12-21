// T3 Code's CLI installs and updates itself, and its background service, from T3 Code's releases. There is no Void Code
// in them: following one would put T3 Code in the place of this app, on Void Code's data.

/** True in every Void Code build. A function, so the code behind it stays checked and tested. */
export const voidUpdatesInApp = (): boolean => true;

export const VOID_UPDATES_IN_APP =
  "Void Code updates itself in the app, and `void` always runs the version the app has. Open the app to update; the command line has no download of its own.";

export const VOID_COMMAND_FROM_APP =
  "The `void` command comes with the Void Code app. Install or remove it in the app's settings; the command line has no download of its own.";

export const VOID_NO_SERVICE =
  "Void Code has no background service: the app runs the server while it is open. To run one without the app, keep `void serve` running.";
