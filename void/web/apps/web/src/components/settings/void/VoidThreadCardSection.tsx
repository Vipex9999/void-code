// Two of the many things the card with the thread details can show, on the page where one looks for limits. T3 Code has
// them only in a menu: in the row "Thread details" of another page, and with a right click on the card itself. Both ways
// write the same setting.
import { useGT } from "gt-react";

import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../../hooks/useSettings";
import {
  resolveThreadDetailsVisibility,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
} from "../../chat/threadDetailsItems";
import { Switch } from "../../ui/switch";
import { SettingsRow, SettingsSection } from "../settingsLayout";
import { useSearchableSetting } from "../settingsSearch";

function show(id: "usage" | "context", visible: boolean) {
  const item = THREAD_DETAILS_ITEMS.find((entry) => entry.id === id)!;
  updateClientSettings({
    threadDetailsItems: setThreadDetailsItem(getClientSettings(), item, visible),
  });
}

export function VoidThreadCardSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const visibility = useClientSettings(resolveThreadDetailsVisibility);
  return (
    <SettingsSection id="void-thread-card" title={gt`Card beside the chat`}>
      <SettingsRow
        {...setting("void-thread-card-limits")}
        description={gt`Shows your 5-hour and weekly limits at the top right, in the card with the thread details. A right click on the card shows and hides everything else in it.`}
        control={
          <Switch
            checked={visibility.usage}
            onCheckedChange={(checked) => show("usage", checked)}
            aria-label={gt`Limits in the card beside the chat`}
          />
        }
      />
      <SettingsRow
        {...setting("void-thread-card-context")}
        description={gt`Shows in the same card how full the context window of the open thread is.`}
        control={
          <Switch
            checked={visibility.context}
            onCheckedChange={(checked) => show("context", checked)}
            aria-label={gt`Context window in the card beside the chat`}
          />
        }
      />
    </SettingsSection>
  );
}
