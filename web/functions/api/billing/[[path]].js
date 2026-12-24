import { createGenerationEventStore, createKvBillingStore, handleBillingRequest } from "../../_lib/billing-api.js";

export async function onRequest(context) {
    const env = context.env || {};
    const store = createKvBillingStore(env.TEMP_MEDIA_KV);
    const generationEvents = createGenerationEventStore(env.TEMP_MEDIA_KV);
    return handleBillingRequest(context.request, store, env, { generationEvents });
}
