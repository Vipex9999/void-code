// Void Code: reads and writes which skills are hidden in Void Code alone (HideInVoid.ts).
import { useRef, useState } from "react";

import { usePrimarySettings, useUpdatePrimarySettings } from "../../../../hooks/useSettings";
import { hiddenIds, withHidden } from "./HideInVoid";
import type { Skill } from "./skills.logic";

export interface HideInVoid {
  /** The ids of the hidden ones. */
  readonly hidden: ReadonlySet<string>;
  readonly saving: boolean;
  /** Hides skills or shows them again; false when it could not be saved, which has already been said then. */
  readonly setHidden: (skills: readonly Skill[], hide: boolean) => Promise<boolean>;
}

export function useHideInVoid(skills: readonly Skill[], onSaved: () => void): HideInVoid {
  const names = usePrimarySettings((settings) => settings.disabledSkills);
  const update = useUpdatePrimarySettings();
  const [saving, setSaving] = useState(false);
  // The setting is one whole list: what was just saved counts until the server has sent it back.
  const sent = useRef<{ readonly from: readonly string[]; readonly to: readonly string[] } | null>(
    null,
  );

  const setHidden = async (changed: readonly Skill[], hide: boolean): Promise<boolean> => {
    const from = sent.current?.from === names ? sent.current.to : names;
    const to = withHidden(from, changed, hide);
    if (to === from) return true;
    setSaving(true);
    const saved = await new Promise<boolean>((resolve) =>
      update(
        { disabledSkills: [...to] },
        { onSaved: () => resolve(true), onFailed: () => resolve(false) },
      ),
    );
    setSaving(false);
    if (!saved) return false;
    sent.current = { from: names, to };
    onSaved();
    return true;
  };

  return { hidden: hiddenIds(names, skills), saving, setHidden };
}
