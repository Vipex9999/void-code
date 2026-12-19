// V4: the sidebar names the computer of a thread only when there is more than one to tell apart. With a single
// environment every row would repeat the same name ("VipexPC"), so the rows, the search and the "move to" menus get
// no label at all.

export interface VoidEnvironmentIdentity<Id> {
  readonly environmentId: Id;
  readonly label: string;
}

export function voidEnvironmentLabels<Id>(
  environments: ReadonlyArray<VoidEnvironmentIdentity<Id>>,
): Map<Id, string> {
  const labels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  return labels.size > 1 ? labels : new Map();
}
