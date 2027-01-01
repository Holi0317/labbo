import { file, type FileResource } from "../resource/file/file.model.ts";
import type { WorkflowScope } from "../runtime/workflow.ts";

/** Converge one file instance; specs stay attached to their app declarations. */
export function managedFile(scope: WorkflowScope, resource: FileResource) {
  return scope.apply(file, resource.key, { spec: resource.spec });
}
