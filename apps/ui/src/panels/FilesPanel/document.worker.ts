import { serve } from "../../render/session.ts";
import { documentReader, type Reader, type ReadRequest } from "./documents.ts";

let reader: Reader | undefined;
serve(async (request: ReadRequest) => {
  if ("file" in request) reader = await documentReader(request.file, request.path);
  if (!reader) throw new Error("invalid");
  return reader("index" in request ? request.index : 0);
});
