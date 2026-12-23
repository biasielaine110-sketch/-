export async function onRequest(context) {
    const buildId = String(context.env?.CF_PAGES_COMMIT_SHA || context.env?.GITHUB_SHA || context.env?.BUILD_ID || "").trim();
    if (!buildId) {
        return new Response(JSON.stringify({ ok: false, error: "site version unavailable" }), {
            status: 503,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store, max-age=0" },
        });
    }
    return new Response(JSON.stringify({ ok: true, buildId }), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store, max-age=0" },
    });
}
