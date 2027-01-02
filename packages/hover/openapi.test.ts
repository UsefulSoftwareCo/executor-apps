// Hover's pages write fields that take several values in a way that no request could fill.
import assert from "node:assert/strict";
import { test } from "node:test";
import { options } from "./openapi.ts";

test("the blueprint upload takes lists of files, elevation names and deliverables", () => {
  const { paths } = options.source.document as unknown as { paths: Record<string, Record<string, any>> };
  for (const { schema } of Object.values<any>(paths["/api/v1/blueprints"]!.post.requestBody.content)) {
    const { job, job_attributes } = schema.properties;
    for (const field of [job.properties.files, job.properties.file_attachments_attributes, job_attributes.properties.name, job_attributes.properties.deliverable_id])
      assert.equal(field.type, "array");
  }
  assert.equal(JSON.stringify(paths).includes('"":'), false);
});
