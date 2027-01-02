import { Fragment } from "react";

import type { FolderTreeNode } from "./folder-api";

export function FolderPath({ names }: { names: readonly string[] }) {
  return names.map((name, level) => (
    <Fragment key={names.slice(0, level + 1).join("/")}>
      {level > 0 ? " / " : null}
      <bdi>{name}</bdi>
    </Fragment>
  ));
}

export function FolderName({ folder }: { folder: FolderTreeNode }) {
  return (
    <FolderPath
      names={folder.hasDuplicateName ? folder.pathSegments : [folder.name]}
    />
  );
}
