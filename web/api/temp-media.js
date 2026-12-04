import { handleTempMediaRequest } from "../functions/_lib/temp-media.js";

export const config = {
    api: {
        bodyParser: false,
    },
    maxDuration: 60,
};

async function readNodeBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
}

export default async function handler(req, res) {
    try {
        // Vercel Node: rebuild a Fetch Request. For multipart, pipe the raw body.
        const proto = req.headers["x-forwarded-proto"] || "https";
        const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
        const url = `${proto}://${host}${req.url}`;
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers || {})) {
            if (value == null) continue;
            if (Array.isArray(value)) value.forEach((item) => headers.append(key, String(item)));
            else headers.set(key, String(value));
        }
        const method = req.method || "GET";
        let request;
        if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
            request = new Request(url, { method, headers });
        } else {
            const body = await readNodeBody(req);
            request = new Request(url, { method, headers, body });
        }
        const response = await handleTempMediaRequest(request, process.env);
        res.statusCode = response.status;
        response.headers.forEach((value, key) => {
            if (key.toLowerCase() === "transfer-encoding") return;
            res.setHeader(key, value);
        });
        const buf = Buffer.from(await response.arrayBuffer());
        res.end(buf);
    } catch (error) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
}
