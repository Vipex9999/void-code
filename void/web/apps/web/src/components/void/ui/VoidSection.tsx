import type { ReactNode } from "react";

import { SettingsSection } from "../../settings/settingsLayout";

/** A heading, one sentence on what it is for, then the rows: T3 Code's own settings section, nothing drawn anew. */
export function VoidSection({
  title,
  description,
  icon,
  headerAction,
  id,
  children,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly icon?: ReactNode;
  readonly headerAction?: ReactNode;
  readonly id?: string;
  readonly children: ReactNode;
}) {
  return (
    <SettingsSection
      title={title}
      description={description}
      icon={icon}
      headerAction={headerAction}
      {...(id ? { id } : {})}
    >
      {children}
    </SettingsSection>
  );
}
