// Void Code: small parts the setup of Cloud Sync, its new start and its dialog for another password share.
import { useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { cn } from "../../../lib/utils";
import { Input } from "../../ui/input";
import { Spinner } from "../../ui/spinner";
import { VoidNotice } from "../../void/ui/VoidNotice";
import { SettingsGroup } from "../SettingsGroup";
import { MIN_PASSWORD, newPasswordProblem } from "./cloudSync.logic";

export function Waiting({ children }: { readonly children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 text-muted-foreground text-sm">
      <Spinner size="xs" tone="muted" />
      {children}
    </p>
  );
}

export function ErrorLine({
  children,
  action,
}: {
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <SettingsGroup>
      <VoidNotice placement="settings" tone="needs-you" action={action}>
        {children}
      </VoidNotice>
    </SettingsGroup>
  );
}

export function Field({
  label,
  hint,
  invalid = false,
  value,
  onChange,
  ...input
}: {
  readonly label: string;
  readonly hint?: ReactNode;
  readonly invalid?: boolean;
  readonly value: string;
  readonly type?: "text" | "password";
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly autoFocus?: boolean;
  readonly maxLength?: number;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="block font-medium text-xs">
        {label}
      </label>
      <Input
        nativeInput
        id={id}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
        {...input}
      />
      {hint ? (
        <p
          id={`${id}-hint`}
          className={cn(
            "text-xs",
            invalid ? "text-destructive-foreground" : "text-muted-foreground",
          )}
        >
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** A new password twice, and that it has to be kept. */
export function NewPasswordFields({
  password,
  repeated,
  problem,
  readOnly,
  onPassword,
  onRepeated,
}: {
  readonly password: string;
  readonly repeated: string;
  /** What the service says about it; null: nothing. */
  readonly problem: string | null;
  readonly readOnly: boolean;
  readonly onPassword: (value: string) => void;
  readonly onRepeated: (value: string) => void;
}) {
  const gt = useGT();
  // Said once the field was left, not while one is still typing.
  const [left, setLeft] = useState(false);
  const wrong = newPasswordProblem(password, repeated);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2" onBlur={() => setLeft(true)}>
        <Field
          label={gt`New password`}
          type="password"
          value={password}
          readOnly={readOnly}
          autoFocus
          invalid={problem !== null || (left && wrong === "short")}
          hint={
            problem ??
            gt`At least ${{ count: MIN_PASSWORD }} characters. A few words in a row are easy to remember.`
          }
          onChange={onPassword}
        />
        <Field
          label={gt`Once more`}
          type="password"
          value={repeated}
          readOnly={readOnly}
          invalid={wrong === "different"}
          hint={wrong === "different" ? gt`The two are not the same yet.` : undefined}
          onChange={onRepeated}
        />
      </div>
      <SettingsGroup>
        <VoidNotice
          placement="settings"
          tone="needs-you"
          icon={<TriangleAlertIcon aria-hidden className="text-warning" />}
        >
          <strong className="font-medium">
            {gt`Without this password nobody gets to the data any more, we included.`}
          </strong>{" "}
          {gt`Write it down or keep it in your password manager.`}
        </VoidNotice>
      </SettingsGroup>
    </>
  );
}
