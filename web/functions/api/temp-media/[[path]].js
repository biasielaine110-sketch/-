import { handleTempMediaRequest } from "../../_lib/temp-media.js";

export async function onRequest(context) {
    return handleTempMediaRequest(context.request, context.env || {});
}
