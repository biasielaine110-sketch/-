import { createKvBillingStore, handleBillingRequest } from "../../_lib/billing-api.js";

export async function onRequest(context) {
    const env = context.env || {};
    const store = createKvBillingStore(env.TEMP_MEDIA_KV);
    return handleBillingRequest(context.request, store, env);
}
