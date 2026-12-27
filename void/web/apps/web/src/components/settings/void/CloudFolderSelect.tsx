// Void Code: where the threads of a project go on on this PC: what the service found, "no project", or a folder one
// picks.
import { useGT } from "gt-react";
import { FolderIcon } from "lucide-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import {
  gitHost,
  needsFolder,
  shortPath,
  type CloudPlace,
  type CloudProject,
} from "./cloudSync.logic";
import { pickFolder } from "./cloudSyncUi";

const NONE = "none";
const CLONE = "clone";
const PICK = "pick";
const HERE = "here";
const FOLDER = "folder:";

export function CloudFolderSelect({
  project,
  place,
  disabled = false,
  canClone,
  onChange,
}: {
  readonly project: CloudProject;
  readonly place: CloudPlace;
  readonly disabled?: boolean;
  /** Whether a project can be fetched from git here. */
  readonly canClone: boolean;
  readonly onChange: (place: CloudPlace) => void;
}) {
  const gt = useGT();
  const clone = project.suggestions.find((one) => one.kind === "clone");
  const folders = [
    ...new Set([
      ...(place.kind === "folder" ? [place.folder] : []),
      ...project.suggestions.flatMap((one) =>
        "folder" in one && one.kind !== "clone" ? [one.folder] : [],
      ),
    ]),
  ];
  const items = [
    ...(place.kind === "here" ? [{ value: HERE, label: gt`Project on this PC` }] : []),
    ...folders.map((folder) => ({ value: `${FOLDER}${folder}`, label: shortPath(folder) })),
    ...(clone?.kind === "clone" && (canClone || place.kind === "clone")
      ? [{ value: CLONE, label: gt`Get it from ${{ host: gitHost(clone.url) }}` }]
      : []),
    { value: PICK, label: gt`Choose a folder…` },
    { value: NONE, label: gt`Without a project` },
  ];
  const value = needsFolder(place)
    ? null
    : place.kind === "folder"
      ? `${FOLDER}${place.folder}`
      : place.kind;

  const choose = async (next: string | null) => {
    if (next === null || next === value) return;
    if (next === NONE) return onChange({ kind: "none" });
    if (next === CLONE && clone?.kind === "clone")
      return onChange({ kind: "clone", folder: clone.folder, url: clone.url });
    if (next.startsWith(FOLDER))
      return onChange({ kind: "folder", folder: next.slice(FOLDER.length), known: false });
    const folder = await pickFolder(gt);
    if (folder) onChange({ kind: "folder", folder, known: false });
  };

  return (
    <Select
      value={value}
      items={items}
      disabled={disabled}
      onValueChange={(next) => void choose(next)}
    >
      <SelectTrigger
        size="sm"
        className="w-full min-w-0 sm:w-60"
        aria-label={gt`Folder for ${{ project: project.title }}`}
        title={place.kind === "folder" ? place.folder : undefined}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <FolderIcon aria-hidden className="size-3.5" />
          <SelectValue placeholder={gt`Choose a folder…`} className="min-w-0" />
        </span>
      </SelectTrigger>
      {/* Below or above the button: laid over it, near the end of the window only one entry had room. */}
      <SelectPopup align="end" alignItemWithTrigger={false} matchTriggerWidth={false}>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
