// Void Code: another password for the cloud this PC is connected with. The old one is not asked for: this PC has the key.
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../ui/button";
import { Dialog } from "../../ui/dialog";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../../ui/wizard";
import { ErrorLine, NewPasswordFields } from "./CloudSyncParts";
import { isNewPassword, isPasswordError, type CloudError } from "./cloudSync.logic";
import { cloudErrorText, showCloudError } from "./cloudSyncUi";
import type { CloudSyncHandle } from "./useCloudSync";

export function CloudSyncPasswordDialog({
  cloud,
  onClose,
}: {
  readonly cloud: CloudSyncHandle;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [password, setPassword] = useState("");
  const [repeated, setRepeated] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<CloudError | null>(null);
  const closed = useRef(false);
  const possible = isNewPassword(password, repeated);
  const inField = problem !== null && isPasswordError(problem.code);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- how it ended is said on the page when this window is gone by then
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  const change = async () => {
    if (!possible || busy) return;
    setBusy(true);
    setProblem(null);
    const answer = await cloud.post("password", { password });
    if (answer.ok) {
      toastManager.add({
        type: "success",
        title: gt`Password changed`,
        description: gt`From now on the new one counts. Keep it safe.`,
      });
      if (!closed.current) onClose();
    } else if (closed.current) showCloudError(answer.error, gt`The password was not changed`, gt);
    else {
      setProblem(answer.error);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <WizardPopup data-void-cloud-password="">
        <WizardHeader
          title={gt`Change the password`}
          description={gt`This PC is connected, so you don't need the old one for it.`}
        />
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void change();
          }}
        >
          <WizardPanel>
            <div className="space-y-4">
              {problem && !inField ? <ErrorLine>{cloudErrorText(problem, gt)}</ErrorLine> : null}
              <NewPasswordFields
                password={password}
                repeated={repeated}
                problem={inField ? cloudErrorText(problem, gt) : null}
                readOnly={busy}
                onPassword={(value) => {
                  setPassword(value);
                  setProblem(null);
                }}
                onRepeated={setRepeated}
              />
              <div className="space-y-2 text-pretty text-muted-foreground text-xs">
                <p>
                  {gt`Your other PCs stay connected and don't have to enter anything. You need the new password only when you connect a PC.`}
                </p>
                <p>
                  {gt`Does somebody know the old one? Then this is not enough: with an older copy of your cloud it would still open. Choose a new, empty folder under “Your cloud”, save your threads there and delete the old one.`}
                </p>
              </div>
            </div>
          </WizardPanel>
          <WizardFooter>
            <Button variant="ghost" onClick={onClose}>
              {gt({ context: "button, closes the dialog" })`Cancel`}
            </Button>
            <Button type="submit" variant="void-gold" disabled={!possible || busy}>
              {busy ? <Spinner size="xs" /> : null}
              {gt`Change password`}
            </Button>
          </WizardFooter>
        </form>
      </WizardPopup>
    </Dialog>
  );
}
